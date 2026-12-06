import { realpathSync, statSync } from 'node:fs';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { isUnderRoot, makeHttpError, normalizeCase, uriToLocalPath } from './security.mjs';
import { resolveConversationId, unquoteArg } from './transcript.mjs';
import { getCachedTranscriptObjects } from './transcript-jsonl.mjs';

const WRITE_TOOLS = new Set([
  'write_file', 'edit_file', 'replace_file_content', 'multi_replace_file_content',
  'create_file', 'save_file', 'apply_edits', 'mcp_agy-dart_fast_apply_edits',
]);
const READ_TOOLS = new Set([
  'read_file', 'view_file', 'view_file_outline', 'view_code_item', 'read_slices',
  'list_dir', 'grep_search', 'find_by_name',
]);
const PRIORITY = { write: 3, read: 2, mention: 1 };
const PATH_FIELD = /^(?:path|uri|url|file(?:name)?|dir(?:ectory)?|target)s?$/i;
const PATH_SUFFIX = /(?:[_-](?:paths?|uris?|urls?|files?|filenames?|dirs?)|(?:Path|Uri|URI|Url|URL|File|Filename|FileName|Dir|Directory)s?)$/;

// The transcript reader keeps its path resolver private. Check both real ancestors before opening the log.
function findTranscriptFile(appDataDir, conversationId) {
  try {
    const brain = realpathSync(join(appDataDir, 'brain'));
    const conversation = realpathSync(join(brain, conversationId));
    if (normalizeCase(conversation) === normalizeCase(brain) || !isUnderRoot(conversation, brain)) {
      return null;
    }
    const file = realpathSync(join(conversation, '.system_generated', 'logs', 'transcript.jsonl'));
    if (!isUnderRoot(file, conversation)) return null;
    const stat = statSync(file);
    return stat.isFile() ? { file, stat } : null;
  } catch (err) {
    if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(err?.code)) return null;
    throw err;
  }
}

function createPathMatcher(target, roots, authorize) {
  const key = normalizeCase(target);
  const name = normalizeCase(basename(target));
  const cache = new Map();
  return (raw, bare = false) => {
    const candidate = unquoteArg(raw);
    if (!candidate || candidate.length > 4096 || candidate.includes('\0')) return false;
    if (bare && !/[./\\:]/.test(candidate) && normalizeCase(candidate) !== name) return false;
    if (cache.has(candidate)) return cache.get(candidate);

    const isFileUri = /^file:\/\//i.test(candidate);
    if (!isFileUri && /^[a-z][\w+.-]*:\/\//i.test(candidate)) return false;
    const paths = isFileUri || isAbsolute(candidate)
      ? [uriToLocalPath(candidate)]
      : roots.map((root) => resolve(root, candidate));
    const matched = paths.some((path) => {
      if (!path) return false;
      if (normalizeCase(path) === key) return true;
      // Canonicalize aliases using the same scope as the requested file.
      try {
        return normalizeCase(authorize(path)) === key;
      } catch {
        return false;
      }
    });
    if (cache.size < 4096) cache.set(candidate, matched);
    return matched;
  };
}

function mentionsPath(text, matchesPath) {
  if (typeof text !== 'string' || !text) return false;
  // Quoted paths, Markdown link destinations, and bare paths in prose or commands.
  const references = /"([^"\r\n]{1,4096})"|'([^'\r\n]{1,4096})'|\x60([^\x60\r\n]{1,4096})\x60|\]\((?:<([^>\r\n]{1,4096})>|([^)\r\n]{1,4096}))\)|[^\s"'\x60<>()\[\]{},;=]+/g;
  for (const match of text.matchAll(references)) {
    const candidate = match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5];
    if (candidate != null) {
      if (matchesPath(candidate)) return true;
      continue;
    }
    const token = match[0].replace(/[.!?:]+$/, '');
    if (matchesPath(token, true)) return true;
  }
  return false;
}

function parseArguments(args) {
  if (typeof args !== 'string') return args;
  try {
    return JSON.parse(args);
  } catch {
    return null;
  }
}

function hasPathReference(value, matchesPath, { direct = false, commands = false } = {}) {
  const pending = [{ value, direct }];
  while (pending.length) {
    const next = pending.pop();
    if (typeof next.value === 'string') {
      if (next.direct && matchesPath(next.value)) return true;
    } else if (Array.isArray(next.value)) {
      for (const item of next.value) pending.push({ value: item, direct: next.direct });
    } else if (next.value && typeof next.value === 'object') {
      for (const [key, item] of Object.entries(next.value)) {
        if (commands && /^(?:command|command_?line)$/i.test(key) && mentionsPath(unquoteArg(item), matchesPath)) {
          return true;
        }
        pending.push({ value: item, direct: PATH_FIELD.test(key) || PATH_SUFFIX.test(key) });
      }
    }
  }
  return false;
}

function stepKind(step) {
  if (step.type === 'ERROR_MESSAGE' || step.status === 'ERROR') return 'error';
  if (step.type === 'USER_INPUT') return 'user';
  if (step.type === 'PLANNER_RESPONSE') return 'assistant';
  if (step.type === 'GENERIC' || step.type === 'TOOL_RESULT') return 'tool_result';
  return 'system';
}

function classifyReference(step, matchesPath) {
  let match = null;
  for (const call of Array.isArray(step.tool_calls) ? step.tool_calls : []) {
    const toolName = String(call?.name || call?.function?.name || '');
    const relation = WRITE_TOOLS.has(toolName) ? 'write' : READ_TOOLS.has(toolName) ? 'read' : 'mention';
    if (match && PRIORITY[match.relation] >= PRIORITY[relation]) continue;
    const args = parseArguments(call?.args ?? call?.arguments ?? call?.function?.arguments);
    if (hasPathReference(args, matchesPath, { commands: true }) || hasPathReference(call, matchesPath)) {
      match = { relation, toolName };
      if (relation === 'write') break;
    }
  }
  if (match) return match;
  const artifacts = [step.artifacts, step.artifact, step.media, step.files, step.attachments, step.references];
  if (hasPathReference(artifacts, matchesPath, { direct: true })
      || [step.content, step.text, step.thinking, step.error].some((text) => mentionsPath(text, matchesPath))) {
    return { relation: 'mention', toolName: '' };
  }
  return null;
}

export function readFileTranscriptHistory(appDataDir, requestedId, targetPath, { security, workspaceRoots = [] } = {}) {
  if (typeof targetPath !== 'string' || !targetPath.trim()) {
    throw makeHttpError(400, 'Missing file parameter');
  }
  if (!security?.assertAllowedPath) throw makeHttpError(403, 'File read access is required');

  const { conversationId, source } = resolveConversationId(appDataDir, requestedId);
  const authorize = (file) => security.assertAllowedPath(file, {
    appDataDir, convId: conversationId, allowExternalPreview: true, mustExist: false,
  });
  const file = authorize(targetPath);
  const response = { conversationId, source, file, entries: [] };
  const transcript = conversationId && findTranscriptFile(appDataDir, conversationId);
  if (!transcript) return response;

  let steps;
  try {
    steps = getCachedTranscriptObjects(appDataDir, conversationId, transcript.file, transcript.stat, {
      bypassCache: false,
    });
  } catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return response;
    throw err;
  }
  const matchesPath = createPathMatcher(file, workspaceRoots, authorize);
  const entries = new Map();
  for (const [lineIndex, step] of steps.entries()) {
    const match = classifyReference(step, matchesPath);
    if (!match) continue;
    const stepIndex = Number.isFinite(step.step_index) ? step.step_index : lineIndex;
    const previous = entries.get(stepIndex);
    if (previous && PRIORITY[previous.relation] >= PRIORITY[match.relation]) continue;
    const { relation, toolName } = match;
    entries.set(stepIndex, {
      stepIndex,
      timestamp: String(step.created_at || ''),
      stepKind: stepKind(step),
      relation,
      toolName,
      summary: toolName ? toolName + ': ' + basename(file) : 'Referenced ' + basename(file),
    });
  }
  response.entries = [...entries.values()].sort((a, b) => a.stepIndex - b.stepIndex);
  return response;
}
