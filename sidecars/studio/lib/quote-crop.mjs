import { randomBytes } from 'node:crypto';
import {
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, extname, join, relative } from 'node:path';
import { CONV_ID_RE, isUnderRoot, localPathToUri, makeHttpError } from './security.mjs';

const MAX_QUOTE_PNG_BYTES = 8 * 1024 * 1024; // 8 MiB
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const BASE64_FLAT_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const NO_CONV_MSG = '当前尚未绑定活跃对话会话，请先发起对话后再框选批注';

function decodePngPayload(data) {
  if (data?.encoding !== undefined && data.encoding !== 'base64') {
    throw makeHttpError(400, 'Invalid PNG image payload');
  }
  if (typeof data?.content !== 'string' || !data.content.trim()) {
    throw makeHttpError(400, 'Invalid PNG image payload');
  }
  const stripped = data.content
    .trim()
    .replace(/^data:image\/png;base64,/i, '')
    .replace(/\s+/g, '');
  if (!stripped || stripped.length % 4 !== 0 || !BASE64_FLAT_RE.test(stripped)) {
    throw makeHttpError(400, 'Invalid PNG image payload');
  }
  const pad = stripped.endsWith('==') ? 2 : stripped.endsWith('=') ? 1 : 0;
  const exactBytes = (stripped.length / 4) * 3 - pad;
  if (exactBytes <= 8 || exactBytes > MAX_QUOTE_PNG_BYTES) {
    throw makeHttpError(400, 'Invalid PNG image payload');
  }
  const buf = Buffer.from(stripped, 'base64');
  if (
    buf.length <= 8 ||
    buf.length > MAX_QUOTE_PNG_BYTES ||
    !buf.subarray(0, 8).equals(PNG_MAGIC)
  ) {
    throw makeHttpError(400, 'Invalid PNG image payload');
  }
  return buf;
}

function sanitizeSourceStem(realSource) {
  const raw = basename(realSource, extname(realSource));
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f-\u009f/\\:*?"<>|]+/g, '_')
    .replace(/\s+/g, '_')
    .replace(/^[._]+|[._]+$/g, '');
  let stem = '';
  for (const ch of cleaned) {
    if (stem.length + ch.length > 40) break;
    stem += ch;
  }
  return stem.replace(/[._]+$/g, '') || 'doc';
}

function hasSystemGeneratedSegment(pathStr) {
  return pathStr
    .split(/[/\\]+/)
    .filter(Boolean)
    .some((seg) => seg.toLowerCase().replace(/[. ]+$/, '') === '.system_generated');
}

export function saveQuoteCrop(
  data,
  { security, appDataDir, effectiveConvId, assertWorkspaceGen, isGlobalAuxMode }
) {
  assertWorkspaceGen(data);

  const rawRequested = data?.conversationId;
  if (rawRequested !== undefined && rawRequested !== null && typeof rawRequested !== 'string') {
    throw makeHttpError(403, 'Conversation mismatch');
  }
  const requestedConv = typeof rawRequested === 'string' ? rawRequested.trim() : '';
  const resolvedConv = effectiveConvId(requestedConv);
  const convId = typeof resolvedConv === 'string' ? resolvedConv.trim() : '';

  if (requestedConv && convId && requestedConv !== convId) {
    throw makeHttpError(403, 'Conversation mismatch');
  }
  if (!convId || !CONV_ID_RE.test(convId)) {
    throw makeHttpError(409, NO_CONV_MSG, { code: 'NO_ACTIVE_CONVERSATION' });
  }
  const activeBrainDir = security.getBrainConvDir(appDataDir, convId);
  if (!activeBrainDir) {
    throw makeHttpError(409, NO_CONV_MSG, { code: 'NO_ACTIVE_CONVERSATION' });
  }

  const realSource = security.assertAllowedPath(data?.sourcePath || '', {
    appDataDir,
    convId,
    mustExist: true,
    expectFile: true,
    allowBrain: true,
    allowCrossConvBrain: Boolean(isGlobalAuxMode?.()),
    allowExternalPreview: true,
    allowBrainSystemGenerated: false,
  });

  const buf = decodePngPayload(data);

  const scratchDir = join(activeBrainDir, 'scratch');
  const quotesDirCandidate = join(scratchDir, 'sidecar-quotes');
  for (const dirPath of [scratchDir, quotesDirCandidate]) {
    const lst = lstatSync(dirPath, { throwIfNoEntry: false });
    if (lst && (lst.isSymbolicLink() || !lst.isDirectory())) {
      throw makeHttpError(403, 'Quote storage path must be a regular directory');
    }
  }
  mkdirSync(quotesDirCandidate, { recursive: true });
  const quotesDirReal = realpathSync(quotesDirCandidate);
  const relDir = relative(activeBrainDir, quotesDirReal);
  if (
    !relDir ||
    relDir.startsWith('..') ||
    !isUnderRoot(quotesDirReal, activeBrainDir) ||
    hasSystemGeneratedSegment(relDir) ||
    hasSystemGeneratedSegment(quotesDirReal) ||
    !statSync(quotesDirReal).isDirectory()
  ) {
    throw makeHttpError(403, 'Invalid quote storage directory');
  }

  const stem = sanitizeSourceStem(realSource);
  const pageSuffix = Number.isInteger(data?.page) && data.page > 0 ? `_p${data.page}` : '';
  const fileName = `${stem}${pageSuffix}_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}.png`;
  const targetPath = join(quotesDirReal, fileName);
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.${randomBytes(4).toString('hex')}.ws-tmp`;

  let ownsTemp = false;
  try {
    const fd = openSync(tmpPath, 'wx');
    ownsTemp = true;
    try {
      writeFileSync(fd, buf);
    } finally {
      closeSync(fd);
    }
    renameSync(tmpPath, targetPath);
    ownsTemp = false;
  } finally {
    if (ownsTemp) {
      try {
        unlinkSync(tmpPath);
      } catch {}
    }
  }

  const targetRealPath = realpathSync(targetPath);
  if (!isUnderRoot(targetRealPath, quotesDirReal) || hasSystemGeneratedSegment(targetRealPath)) {
    try {
      unlinkSync(targetPath);
    } catch {}
    throw makeHttpError(403, 'Saved quote file escaped storage directory');
  }
  const st = statSync(targetRealPath);

  return {
    success: true,
    conversationId: convId,
    file: {
      name: fileName,
      path: targetRealPath,
      relPath: `scratch/sidecar-quotes/${fileName}`,
      uri: localPathToUri(targetRealPath),
      ext: '.png',
      category: 'image',
      size: st.size,
      mtimeMs: st.mtimeMs,
      accessScope: 'brain',
      readOnly: true,
      canSave: false,
      canSaveAs: true,
      canOpenLocal: true,
    },
  };
}
