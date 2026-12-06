(function (global) {
  'use strict';
  const MAX_PER_FILE = 6;
  const MAX_SNAPSHOT_BYTES = 2 * 1024 * 1024;
  const MAX_TOTAL_BYTES = 16 * 1024 * 1024;
  const files = new Map();
  const ordered = new Map();
  const encoder = new TextEncoder();
  let totalBytes = 0;
  let serial = 0;

  function remove(path, entry) {
    const entries = files.get(path);
    entries.splice(entries.indexOf(entry), 1);
    if (!entries.length) files.delete(path);
    ordered.delete(entry);
    totalBytes -= entry.bytes;
  }

  function record(path, { version = '', mtimeMs, content, source } = {}) {
    if (!path || typeof content !== 'string' || content.length > MAX_SNAPSHOT_BYTES) return null;
    const entries = files.get(path) || [];
    const latest = entries.at(-1);
    if (latest && latest.version === version && latest.content === content) return latest;
    const bytes = encoder.encode(content).length;
    if (bytes > MAX_SNAPSHOT_BYTES) return null;
    const entry = Object.freeze({ id: String(++serial), version, mtimeMs, content, source, bytes });
    if (entries.length === MAX_PER_FILE) remove(path, entries[0]);
    entries.push(entry);
    files.set(path, entries);
    ordered.set(entry, path);
    totalBytes += bytes;
    const active = global.WSStudioBridge?.getState?.()?.activeFile?.path || path;
    for (const [oldest, owner] of ordered) {
      if (totalBytes <= MAX_TOTAL_BYTES && ordered.size <= 4096) break;
      if (owner !== active) remove(owner, oldest);
    }
    return entry;
  }

  global.WSRevisionStore = {
    record, list: path => [...(files.get(path) || [])],
    getLatest: path => files.get(path)?.at(-1) ?? null,
    getPrevious: path => files.get(path)?.at(-2) ?? null,
    getById: (path, id) => files.get(path)?.find(entry => entry.id === id) ?? null,
    clearFile(path) { for (const entry of [...(files.get(path) || [])]) remove(path, entry); },
    clearAll() { ordered.clear(); files.clear(); totalBytes = 0; },
    getStats: () => ({ totalBytes, fileCount: files.size, snapshotCount: ordered.size }),
  };
})(window);
