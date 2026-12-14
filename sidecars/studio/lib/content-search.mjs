import { constants, open, readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { isUnderRoot, makeHttpError, normalizeCase } from './security.mjs';
import { classifyFile, isIgnoredName } from './workspace.mjs';

const SEARCHABLE_CATEGORIES = new Set(['markdown', 'text', 'code', 'html']);
const SEARCHABLE_EXTENSIONS = new Set(['.csv', '.tsv']);
const CANDIDATE_LIMIT = 100;
const SNIPPET_LENGTH = 240;
const WORKSPACE_ACCESS = {
  mustExist: false,
  allowBrain: false,
  allowCrossConvBrain: false,
  allowBrainSystemGenerated: false,
  allowExternalPreview: false,
};
const READ_FLAGS = process.platform === 'win32'
  ? constants.O_RDONLY
  : constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

async function* walkWorkspace(root, showIgnored, signal) {
  const pending = [root];
  const visited = new Set();
  while (pending.length && !signal?.aborted) {
    const dir = pending.pop();
    let entries;
    try {
      const canonical = await realpath(dir);
      if (!isUnderRoot(canonical, root) || visited.has(normalizeCase(canonical))) continue;
      if (!showIgnored && path.relative(root, canonical).split(path.sep).some(isIgnoredName)) continue;
      visited.add(normalizeCase(canonical));
      entries = await readdir(canonical, { withFileTypes: true });
      for (const entry of entries) {
        if (signal?.aborted) return;
        if (!showIgnored && isIgnoredName(entry.name)) continue;
        const file = path.join(canonical, entry.name);
        if (entry.isDirectory()) {
          pending.push(file);
        } else if (entry.isFile()) {
          yield file;
        } else if (entry.isSymbolicLink()) {
          const target = await realpath(file).catch(() => '');
          if (!target || !isUnderRoot(target, root)) continue;
          if (!showIgnored && path.relative(root, target).split(path.sep).some(isIgnoredName)) continue;
          const info = await stat(target).catch(() => null);
          if (info?.isDirectory()) pending.push(file);
          else if (info?.isFile()) yield file;
        }
      }
    } catch (err) {
      if (dir === root) throw err;
    }
  }
}

async function readText(file, maxBytes, signal) {
  const handle = await open(file, READ_FLAGS);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > maxBytes) return null;
    // Read at most the observed size plus one byte to detect a file that grew during the scan.
    const buffer = Buffer.alloc(info.size + 1);
    let length = 0;
    while (length < buffer.length && !signal?.aborted) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > info.size || buffer.subarray(0, Math.min(length, 4096)).includes(0)) return null;
    return buffer.toString('utf8', 0, length);
  } finally {
    await handle.close();
  }
}

function matchOffsets(line, folded, start, length) {
  if (line.length === folded.length) return [start, length];
  // Case conversion can expand a character, so translate back to source offsets.
  const end = start + length;
  let source = 0;
  let lower = 0;
  let matchStart;
  for (const char of line) {
    lower += char.toLowerCase().length;
    if (matchStart == null && lower > start) matchStart = source;
    source += char.length;
    if (lower >= end) break;
  }
  return [matchStart, source - matchStart];
}

function findLines(text, query, meta, matches, limit) {
  const lines = text.split(/\r\n|\n|\r/);
  for (const [index, line] of lines.entries()) {
    const folded = line.toLowerCase();
    const start = folded.indexOf(query);
    if (start === -1) continue;
    if (matches.length === limit) return true;
    const [offset, length] = matchOffsets(line, folded, start, query.length);
    const left = Math.max(0, Math.floor((SNIPPET_LENGTH - length) / 2));
    const snippetStart = Math.min(Math.max(0, offset - left), Math.max(0, line.length - SNIPPET_LENGTH));
    const lineText = line.slice(snippetStart, snippetStart + SNIPPET_LENGTH);
    matches.push({
      ...meta, line: index + 1, col: offset + 1, lineText,
      matchStart: offset - snippetStart, matchLen: Math.min(length, SNIPPET_LENGTH),
    });
  }
  return false;
}

function boundedInteger(value, fallback, min) {
  return Number.isSafeInteger(value) && value >= min ? value : fallback;
}

export async function searchWorkspaceContent({
  roots = [], rootPath = '', query, scope = 'workspace', candidatePaths = [], showIgnored = false,
  limit = 80, maxFiles = 600, maxFileBytes = 512 * 1024, security, signal,
} = {}) {
  const started = Date.now();
  if (typeof query !== 'string' || !query.trim() || query.length > 200) {
    throw makeHttpError(400, 'Search query must contain between 1 and 200 characters');
  }
  if (scope !== 'workspace' && scope !== 'open' && scope !== 'produced') {
    throw makeHttpError(400, 'Invalid search scope');
  }
  if (!Array.isArray(candidatePaths) || candidatePaths.slice(0, CANDIDATE_LIMIT).some((file) => typeof file !== 'string')) {
    throw makeHttpError(400, 'Invalid files parameter');
  }
  if (!security?.assertAllowedPath) throw makeHttpError(403, 'File read access is required');

  limit = boundedInteger(limit, 80, 1);
  maxFiles = boundedInteger(maxFiles, 600, 0);
  maxFileBytes = boundedInteger(maxFileBytes, 512 * 1024, 0);
  const workspace = scope === 'workspace';
  const root = workspace ? security.assertAllowedRoot(rootPath) : '';
  const candidates = workspace ? walkWorkspace(root, showIgnored, signal) : candidatePaths.slice(0, CANDIDATE_LIMIT);
  const access = workspace ? WORKSPACE_ACCESS : { mustExist: false, allowExternalPreview: true };
  const needle = query.toLowerCase();
  const matches = [];
  const seen = new Set();
  let visitedFiles = 0;
  let scannedFiles = 0;
  let skippedFiles = 0;
  let truncated = !workspace && candidatePaths.length > CANDIDATE_LIMIT;
  for await (const candidate of candidates) {
    if (++visitedFiles % 20 === 0) await setImmediate();
    if (signal?.aborted) break;
    let file;
    try {
      file = security.assertAllowedPath(candidate, access);
    } catch {
      continue;
    }
    if (workspace && !isUnderRoot(file, root)) continue;
    const name = path.basename(file);
    const ext = path.extname(name).toLowerCase();
    const category = classifyFile(name);
    if (!SEARCHABLE_CATEGORIES.has(category) && !SEARCHABLE_EXTENSIONS.has(ext)) continue;
    const fileKey = normalizeCase(file);
    if (seen.has(fileKey)) continue;
    if (seen.size >= maxFiles || matches.length >= limit) {
      truncated = true;
      break;
    }
    seen.add(fileKey);

    const text = await readText(file, maxFileBytes, signal).catch(() => null);
    if (signal?.aborted) break;
    if (text === null) {
      skippedFiles++;
      continue;
    }
    scannedFiles++;
    const relativeRoot = root || roots.find((candidateRoot) => isUnderRoot(file, candidateRoot));
    const relPath = relativeRoot ? path.relative(relativeRoot, file).split(path.sep).join('/') : name;
    if (findLines(text, needle, { path: file, relPath, name, ext, category }, matches, limit)) {
      truncated = true;
      break;
    }
  }
  return { query, scope, matches, truncated: truncated || Boolean(signal?.aborted), scannedFiles, skippedFiles, elapsedMs: Date.now() - started };
}
