import { basename, extname } from 'node:path';
import { makeHttpError } from './security.mjs';

export const SAVE_AS_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
export const MAX_RAW_FILE_BYTES = 128 * 1024 * 1024; // 128 MB safety guard
const BASE64_FLAT_RE = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * Check whether a pre-stripped string is syntactically valid standard Base64.
 */
export function isValidBase64(str) {
  return (
    typeof str === 'string' &&
    str.length > 0 &&
    str.length % 4 === 0 &&
    BASE64_FLAT_RE.test(str)
  );
}

/**
 * Decode a Base64 payload into a non-empty Buffer within `maxBytes`, rejecting malformed input.
 */
export function decodeBase64Payload(rawContent, maxBytes = MAX_RAW_FILE_BYTES) {
  if (typeof rawContent !== 'string') {
    throw makeHttpError(400, 'Invalid base64 payload');
  }
  const cleanB64 = rawContent.replace(/\s+/g, '');
  if (!isValidBase64(cleanB64)) {
    throw makeHttpError(400, 'Invalid base64 payload');
  }
  const pad = cleanB64.endsWith('==') ? 2 : cleanB64.endsWith('=') ? 1 : 0;
  const exactBytes = (cleanB64.length / 4) * 3 - pad;
  if (exactBytes > maxBytes) {
    throw makeHttpError(413, `Payload too large (${exactBytes} bytes)`);
  }
  const buf = Buffer.from(cleanB64, 'base64');
  if (buf.length === 0) {
    throw makeHttpError(400, 'Refusing to write empty binary payload');
  }
  return buf;
}

/**
 * Parse a single RFC 9110 `Range: bytes=...` header against `fileSize`.
 */
export function parseByteRange(rangeHeader, fileSize) {
  if (typeof rangeHeader !== 'string' || !Number.isSafeInteger(fileSize) || fileSize <= 0) {
    return { ok: false };
  }
  const trimmed = rangeHeader.trim();
  const match = /^bytes=(\d*)-(\d*)$/i.exec(trimmed);
  if (trimmed.includes(',') || !match || (!match[1] && !match[2])) {
    return { ok: false };
  }
  const [, startStr, endStr] = match;
  let start;
  let end;
  if (startStr === '') {
    const suffixLen = Number(endStr);
    if (!Number.isSafeInteger(suffixLen) || suffixLen <= 0) {
      return { ok: false };
    }
    start = Math.max(0, fileSize - suffixLen);
    end = fileSize - 1;
  } else {
    start = Number(startStr);
    end = endStr === '' ? fileSize - 1 : Math.min(Number(endStr), fileSize - 1);
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      start >= fileSize ||
      start > end
    ) {
      return { ok: false };
    }
  }
  return { ok: true, start, end };
}

/**
 * Validate and decompose a single-segment image filename for `/api/file/save-as`.
 */
export function validateSaveAsFileName(rawName, { platform = process.platform } = {}) {
  const cleanName = typeof rawName === 'string' ? rawName.trim() : '';
  const invalidWindowsName = platform === 'win32' && (
    /[<>"|?*\u0001-\u001f]/.test(cleanName) ||
    /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])\s*\./i.test(cleanName)
  );
  if (
    !cleanName || cleanName.length > 180 || /[\0/\\:]/.test(cleanName) ||
    cleanName === '.' || cleanName === '..' || basename(cleanName) !== cleanName ||
    invalidWindowsName
  ) {
    throw makeHttpError(400, 'Invalid image file name');
  }
  const ext = extname(cleanName);
  if (!SAVE_AS_IMAGE_EXTS.has(ext.toLowerCase())) {
    throw makeHttpError(400, 'Unsupported image extension (allowed: .png, .jpg, .jpeg, .webp)');
  }
  const stem = cleanName.slice(0, -ext.length);
  return { cleanName, ext, stem };
}
