import {
  closeSync,
  createReadStream,
  openSync,
  readSync,
} from 'node:fs';
import { createInterface } from 'node:readline';

const STEP_INDEX_HEAD_RE = /^\s*\{\s*"step_index"\s*:\s*(\d+)\b/;
export const MAX_FULL_STEP_INDEX_BYTES = 32 * 1024 * 1024;

const transcriptStepCache = new Map(); // convId -> { size, mtimeMs, byteOffset, headHex, tailHex, parsedObjects }
const fullStepIndexCache = new Map(); // filePath -> { size, mtimeMs, offsets: Map<number, { start, end }> }

export function readRangeFromFd(fd, start, end) {
  const len = Math.max(0, end - start);
  if (!len) return Buffer.alloc(0);
  const buf = Buffer.allocUnsafe(len);
  let totalRead = 0;
  while (totalRead < len) {
    const n = readSync(fd, buf, totalRead, len - totalRead, start + totalRead);
    if (n <= 0) break;
    totalRead += n;
  }
  return totalRead === len ? buf : buf.subarray(0, totalRead);
}

export function readFileSlice(filePath, start, end) {
  const len = Math.max(0, end - start);
  if (!len) return Buffer.alloc(0);
  const fd = openSync(filePath, 'r');
  try {
    return readRangeFromFd(fd, start, end);
  } finally {
    closeSync(fd);
  }
}

export function parseJsonlLines(buf, baseOffset = 0) {
  const objs = [];
  let pos = 0;
  let consumedBytes = 0;
  while (pos < buf.length) {
    const nlIdx = buf.indexOf(0x0a, pos);
    const hasNl = nlIdx !== -1;
    const endPos = hasNl ? nlIdx : buf.length;
    const lineStr = buf.subarray(pos, endPos).toString('utf8').trim();
    if (lineStr) {
      try {
        const obj = JSON.parse(lineStr);
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
          objs.push(obj);
          consumedBytes = hasNl ? endPos + 1 : endPos;
        } else if (hasNl) {
          consumedBytes = endPos + 1;
        }
      } catch {
        // Incomplete/torn line at tail: stop advancing consumedBytes if at EOF
        if (hasNl) consumedBytes = endPos + 1;
      }
    } else if (hasNl) {
      consumedBytes = endPos + 1;
    }
    if (!hasNl) break;
    pos = endPos + 1;
  }
  return { objs, nextOffset: baseOffset + consumedBytes };
}

export function getCachedTranscriptObjects(appDataDir, conversationId, file, st, { bypassCache = false } = {}) {
  const key = `${appDataDir}::${conversationId}`;
  if (bypassCache) {
    transcriptStepCache.delete(key);
  }
  const cached = bypassCache ? null : transcriptStepCache.get(key);
  const fd = openSync(file, 'r');
  try {
    const headLen = Math.min(64, st.size);
    const headHex = headLen > 0 ? readRangeFromFd(fd, 0, headLen).toString('hex') : '';

    if (cached && headHex === cached.headHex && st.size >= cached.byteOffset) {
      const tailLen = Math.min(64, cached.byteOffset);
      const tailStart = cached.byteOffset - tailLen;
      const curTailHex = tailLen > 0 ? readRangeFromFd(fd, tailStart, cached.byteOffset).toString('hex') : '';

      if (curTailHex === cached.tailHex) {
        if (st.size === cached.size && Math.abs(st.mtimeMs - cached.mtimeMs) < 0.001) {
          return cached.parsedObjects;
        }
        if (st.size > cached.size) {
          const appendBuf = readRangeFromFd(fd, cached.byteOffset, st.size);
          const { objs: newObjs, nextOffset } = parseJsonlLines(appendBuf, cached.byteOffset);
          const parsedObjects = cached.parsedObjects.concat(newObjs);
          const nextTailLen = Math.min(64, nextOffset);
          let nextTailHex = '';
          if (nextTailLen > 0) {
            const consumedAppend = nextOffset - cached.byteOffset;
            nextTailHex = consumedAppend >= nextTailLen
              ? appendBuf.subarray(consumedAppend - nextTailLen, consumedAppend).toString('hex')
              : readRangeFromFd(fd, nextOffset - nextTailLen, nextOffset).toString('hex');
          }
          transcriptStepCache.delete(key);
          transcriptStepCache.set(key, {
            size: st.size,
            mtimeMs: st.mtimeMs,
            byteOffset: nextOffset,
            headHex,
            tailHex: nextTailHex,
            parsedObjects,
          });
          return parsedObjects;
        }
      }
    }

    const fullBuf = readRangeFromFd(fd, 0, st.size);
    const { objs: parsedObjects, nextOffset } = parseJsonlLines(fullBuf, 0);
    const nextTailLen = Math.min(64, nextOffset);
    const tailHex =
      nextTailLen > 0 ? fullBuf.subarray(nextOffset - nextTailLen, nextOffset).toString('hex') : '';
    transcriptStepCache.delete(key);
    if (transcriptStepCache.size >= 20) {
      transcriptStepCache.delete(transcriptStepCache.keys().next().value);
    }
    transcriptStepCache.set(key, {
      size: st.size,
      mtimeMs: st.mtimeMs,
      byteOffset: nextOffset,
      headHex,
      tailHex,
      parsedObjects,
    });
    return parsedObjects;
  } finally {
    closeSync(fd);
  }
}

export function getFullStepOffsets(filePath, st) {
  const cached = fullStepIndexCache.get(filePath);
  if (cached && cached.size === st.size && Math.abs(cached.mtimeMs - st.mtimeMs) < 0.001) {
    fullStepIndexCache.delete(filePath);
    fullStepIndexCache.set(filePath, cached);
    return cached.offsets;
  }

  const buf = readFileSlice(filePath, 0, st.size);
  const offsets = new Map();
  let pos = 0;
  let lineCount = 0;
  while (pos < buf.length) {
    const nlIdx = buf.indexOf(0x0a, pos);
    const endPos = nlIdx !== -1 ? nlIdx : buf.length;
    let start = pos;
    let end = endPos;
    while (start < end && (buf[start] === 0x20 || buf[start] === 0x09 || buf[start] === 0x0d)) start++;
    while (end > start && (buf[end - 1] === 0x20 || buf[end - 1] === 0x09 || buf[end - 1] === 0x0d)) end--;
    if (end > start) {
      const headSlice = buf.subarray(start, Math.min(end, start + 64)).toString('utf8');
      const m = STEP_INDEX_HEAD_RE.exec(headSlice);
      let idx;
      if (m) {
        idx = Number(m[1]);
      } else {
        try {
          const obj = JSON.parse(buf.subarray(start, end).toString('utf8'));
          idx = Number.isFinite(obj?.step_index) ? obj.step_index : lineCount;
        } catch {
          idx = -1;
        }
      }
      if (idx >= 0 && !offsets.has(idx)) {
        offsets.set(idx, { start, end });
      }
      lineCount++;
    }
    if (nlIdx === -1) break;
    pos = nlIdx + 1;
  }

  fullStepIndexCache.delete(filePath);
  if (fullStepIndexCache.size >= 8) {
    fullStepIndexCache.delete(fullStepIndexCache.keys().next().value);
  }
  fullStepIndexCache.set(filePath, { size: st.size, mtimeMs: st.mtimeMs, offsets });
  return offsets;
}

export async function scanFullStepStreaming(path, conversationId, useFull, targetIdx) {
  const stream = createReadStream(path, { encoding: 'utf8' });
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  let lineCount = 0;
  try {
    for await (const rawLine of rl) {
      const line = rawLine.trim();
      if (!line) continue;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        lineCount++;
        continue;
      }
      const idx = Number.isFinite(obj?.step_index) ? obj.step_index : lineCount;
      if (idx === targetIdx) {
        rl.close();
        stream.destroy();
        return {
          conversationId,
          fromFullFile: useFull,
          step_index: idx,
          content: typeof obj.content === 'string' ? obj.content : '',
          thinking: typeof obj.thinking === 'string' ? obj.thinking : '',
          tool_calls: Array.isArray(obj.tool_calls) ? obj.tool_calls : [],
          error: typeof obj.error === 'string' ? obj.error : '',
        };
      }
      lineCount++;
    }
  } finally {
    try {
      rl.close();
      stream.destroy();
    } catch {}
  }
  return null;
}
