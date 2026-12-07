import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { makeHttpError } from './security.mjs';

export const VALID_ANNOTATION_CATEGORIES = new Set([
  'docx', 'pdf', 'markdown', 'code', 'text', 'pptx', 'xlsx', 'image', 'other',
]);
export const VALID_ANNOTATION_STATUSES = new Set(['staged', 'sent', 'resolved']);
export const MAX_ANNOTATIONS_PER_FILE = 200;
export const MAX_ANNOTATIONS_TOTAL = 2000;

const CATS = VALID_ANNOTATION_CATEGORIES;
const STATS = VALID_ANNOTATION_STATUSES;
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const STR_LIM = { prefix: 120, suffix: 120, comment: 4000, locationLabel: 200 };
const UPD_KEYS = new Set(['text', 'anchor', 'status', ...Object.keys(STR_LIM)]);
const ADD_KEYS = new Set(['id', 'filePath', 'fileName', 'relPath', 'category', ...UPD_KEYS]);

const bad = (m) => makeHttpError(400, m);
const has = Object.hasOwn;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
  && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
const clone = (x) => ({ ...x, anchor: x.anchor ? structuredClone(x.anchor) : null });
const sentFor = (st, prev, now) => (st === 'sent' ? (prev ?? now) : st === 'staged' ? null : (prev ?? null));

function assertObj(v, label, allowed) {
  if (!isObj(v)) throw bad(`Invalid ${label}`);
  for (const k of Object.getOwnPropertyNames(v)) {
    if (BAD_KEYS.has(k) || (allowed && !allowed.has(k))) throw bad(`Invalid key: ${k}`);
  }
}

export function normalizeFileKey(filePath) {
  const s = typeof filePath === 'string' ? filePath.trim() : '';
  const out = s && s.length <= 2048 && !s.includes('\0') ? resolve(s) : '';
  if (!out || out.length > 2048 || out.includes('\0')) throw bad('Invalid filePath');
  return out;
}

function checkId(v, req = false) {
  if (v === undefined && !req) return randomUUID();
  const id = typeof v === 'string' ? v.trim() : '';
  if (!id || id.length > 128 || /[\0\r\n]/.test(id) || BAD_KEYS.has(id)) throw bad('Invalid id');
  return id;
}

function checkStr(v, field, max, req = false, noNull = false) {
  if (v === undefined) { if (req) throw bad(`Missing ${field}`); return ''; }
  if (typeof v !== 'string' || (noNull && v.includes('\0')) || (req && !v.trim()) || v.length > max) throw bad(`Invalid ${field}`);
  return v;
}

function checkEnum(v, set, field, fallback) {
  if (v === undefined) { if (fallback !== undefined) return fallback; throw bad(`Invalid ${field}`); }
  if (typeof v !== 'string' || !set.has(v)) throw bad(`Invalid ${field}`);
  return v;
}

function cleanAnchor(v, d) {
  if (d > 6) throw bad('Anchor depth exceeded');
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
  if (typeof v === 'number') { if (!Number.isFinite(v)) throw bad('Invalid anchor'); return v; }
  if (Array.isArray(v)) return v.map((x) => cleanAnchor(x, d + 1));
  if (!isObj(v)) throw bad('Invalid anchor');
  const out = {};
  for (const k of Object.getOwnPropertyNames(v)) {
    if (BAD_KEYS.has(k)) throw bad(`Forbidden key: ${k}`);
    if (v[k] !== undefined) out[k] = cleanAnchor(v[k], d + 1);
  }
  return out;
}

function checkAnchor(v) {
  if (v === undefined || v === null) return null;
  if (!isObj(v)) throw bad('Invalid anchor');
  const clean = cleanAnchor(v, 0);
  if (Buffer.byteLength(JSON.stringify(clean), 'utf8') > 4096) throw bad('Anchor too large');
  return clean;
}

function parseStoredItem(raw, fk) {
  try {
    if (!isObj(raw)) return null;
    const id = checkId(raw.id, true);
    const filePath = normalizeFileKey(typeof raw.filePath === 'string' ? raw.filePath : fk);
    const text = checkStr(raw.text, 'text', 4000, true);
    let anchor = null;
    if (raw.anchor != null) { try { anchor = checkAnchor(raw.anchor); } catch {} }
    const createdAt = Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now();
    const item = {
      id, filePath, text, anchor, createdAt,
      fileName: (typeof raw.fileName === 'string' ? raw.fileName.slice(0, 512).trim() : '') || basename(filePath) || filePath,
      relPath: typeof raw.relPath === 'string' && !raw.relPath.includes('\0') ? raw.relPath.slice(0, 2048) : '',
      category: CATS.has(raw.category) ? raw.category : 'other',
      status: STATS.has(raw.status) ? raw.status : 'staged',
      updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : createdAt,
      sentAt: Number.isFinite(raw.sentAt) ? raw.sentAt : null,
    };
    for (const [k, max] of Object.entries(STR_LIM)) item[k] = typeof raw[k] === 'string' ? raw[k].slice(0, max) : '';
    return item;
  } catch { return null; }
}

export class AnnotationsStore {
  #dataDir;
  #filePath;

  constructor({ dataDir } = {}) {
    this.#dataDir = resolve(dataDir || join(tmpdir(), 'sidecar-studio-data'));
    this.#filePath = join(this.#dataDir, 'doc-annotations.json');
  }

  getFilePath() { return this.#filePath; }

  #load() {
    const empty = () => ({ version: 1, files: Object.create(null) });
    if (!existsSync(this.#filePath)) return empty();
    try {
      const parsed = JSON.parse(readFileSync(this.#filePath, 'utf8'));
      if (!isObj(parsed) || !isObj(parsed.files)) return empty();
      const files = Object.create(null);
      const seen = new Set();
      for (const k of Object.getOwnPropertyNames(parsed.files)) {
        if (BAD_KEYS.has(k) || !Array.isArray(parsed.files[k])) continue;
        let fk;
        try { fk = normalizeFileKey(k); } catch { continue; }
        for (const raw of parsed.files[k]) {
          const item = parseStoredItem(raw, fk);
          if (item && !seen.has(item.id)) { seen.add(item.id); (files[item.filePath] ||= []).push(item); }
        }
      }
      return { version: 1, files };
    } catch { return empty(); }
  }

  #save(store) {
    mkdirSync(this.#dataDir, { recursive: true });
    const tmp = `${this.#filePath}.${process.pid}.${Date.now()}.${randomBytes(4).toString('hex')}.tmp`;
    try {
      writeFileSync(tmp, `${JSON.stringify({ version: 1, files: store.files }, null, 2)}\n`, 'utf8');
      renameSync(tmp, this.#filePath);
    } finally { rmSync(tmp, { force: true }); }
  }

  #find(store, id) {
    for (const [fileKey, list] of Object.entries(store.files)) {
      const idx = list.findIndex((x) => x.id === id);
      if (idx !== -1) return { fileKey, list, idx, item: list[idx] };
    }
    return null;
  }

  listByFile(filePath) {
    return (this.#load().files[normalizeFileKey(filePath)] || []).map(clone).sort((a, b) => a.createdAt - b.createdAt);
  }

  create(payload) {
    assertObj(payload, 'payload', ADD_KEYS);
    const filePath = normalizeFileKey(payload.filePath);
    const id = checkId(payload.id);
    const status = checkEnum(payload.status, STATS, 'status', 'staged');
    const fields = {
      id, filePath, status,
      fileName: checkStr(payload.fileName, 'fileName', 512, false, true).trim() || basename(filePath) || filePath,
      relPath: checkStr(payload.relPath, 'relPath', 2048, false, true),
      category: checkEnum(payload.category, CATS, 'category', 'other'),
      text: checkStr(payload.text, 'text', 4000, true),
      anchor: checkAnchor(payload.anchor),
    };
    for (const [k, max] of Object.entries(STR_LIM)) fields[k] = checkStr(payload[k], k, max);
    const store = this.#load();
    const now = Date.now();
    const ex = this.#find(store, id);
    if (ex) {
      if (ex.fileKey !== filePath) throw bad('Annotation id exists for another file');
      const next = { ...fields, createdAt: ex.item.createdAt, updatedAt: now, sentAt: sentFor(status, ex.item.sentAt, now) };
      ex.list[ex.idx] = next;
      this.#save(store);
      return clone(next);
    }
    const list = store.files[filePath] || [];
    if (list.length >= MAX_ANNOTATIONS_PER_FILE) throw bad('File limit exceeded');
    if (Object.values(store.files).reduce((n, a) => n + a.length, 0) >= MAX_ANNOTATIONS_TOTAL) throw bad('Global limit exceeded');
    const item = { ...fields, createdAt: now, updatedAt: now, sentAt: status === 'sent' ? now : null };
    store.files[filePath] = [...list, item];
    this.#save(store);
    return clone(item);
  }

  update(id, patch) {
    assertObj(patch, 'patch', UPD_KEYS);
    const diff = {};
    if (has(patch, 'text')) diff.text = checkStr(patch.text, 'text', 4000, true);
    for (const [k, max] of Object.entries(STR_LIM)) if (has(patch, k)) diff[k] = checkStr(patch[k], k, max);
    if (has(patch, 'anchor')) diff.anchor = checkAnchor(patch.anchor);
    if (has(patch, 'status')) diff.status = checkEnum(patch.status, STATS, 'status');
    const store = this.#load();
    const found = this.#find(store, checkId(id, true));
    if (!found) throw makeHttpError(404, 'Annotation not found');
    const now = Date.now();
    const next = { ...found.item, ...diff, updatedAt: now };
    if (has(diff, 'status')) next.sentAt = diff.status === 'sent' ? now : diff.status === 'staged' ? null : next.sentAt;
    found.list[found.idx] = next;
    this.#save(store);
    return clone(next);
  }

  remove(id) {
    const store = this.#load();
    const found = this.#find(store, checkId(id, true));
    if (!found) throw makeHttpError(404, 'Annotation not found');
    const [removed] = found.list.splice(found.idx, 1);
    if (!found.list.length) delete store.files[found.fileKey];
    this.#save(store);
    return clone(removed);
  }

  markSent(ids) {
    if (!Array.isArray(ids) || ids.length > MAX_ANNOTATIONS_TOTAL) throw bad('Invalid ids');
    const set = new Set(ids.map((x) => checkId(x, true)));
    if (!set.size) return [];
    const store = this.#load();
    const now = Date.now();
    const updated = [];
    for (const list of Object.values(store.files)) {
      for (const item of list) {
        if (!set.has(item.id)) continue;
        Object.assign(item, { status: 'sent', sentAt: now, updatedAt: now });
        updated.push(clone(item));
      }
    }
    if (updated.length) this.#save(store);
    return updated.sort((a, b) => a.createdAt - b.createdAt);
  }

  clearFile(filePath, options = {}) {
    const fk = normalizeFileKey(filePath);
    const status = options?.status;
    if (status !== undefined) checkEnum(status, STATS, 'status');
    const store = this.#load();
    const list = store.files[fk];
    if (!list?.length) return { removedCount: 0, remainingCount: 0 };
    const kept = status === undefined ? [] : list.filter((x) => x.status !== status);
    const removedCount = list.length - kept.length;
    if (removedCount) {
      if (kept.length) store.files[fk] = kept;
      else delete store.files[fk];
      this.#save(store);
    }
    return { removedCount, remainingCount: kept.length };
  }
}
