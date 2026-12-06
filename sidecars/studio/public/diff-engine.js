(function (global) {
  'use strict';
  const MAX_DIFF_LINES = 6000;
  const MAX_DIFF_CHARS = 512000;

  function edits(before, after) {
    let prefix = 0, leftEnd = before.length, rightEnd = after.length;
    while (prefix < leftEnd && prefix < rightEnd && before[prefix] === after[prefix]) prefix++;
    while (leftEnd > prefix && rightEnd > prefix && before[leftEnd - 1] === after[rightEnd - 1]) { leftEnd--; rightEnd--; }
    const width = rightEnd - prefix;
    const directions = new Uint8Array((leftEnd - prefix) * width);
    const lengths = new Uint16Array(width + 1);
    for (let left = leftEnd - 1; left >= prefix; left--) {
      let diagonal = 0;
      for (let right = width - 1; right >= 0; right--) {
        const down = lengths[right];
        const match = before[left] === after[prefix + right];
        directions[(left - prefix) * width + right] = match ? 0 : down >= lengths[right + 1] ? 1 : 2;
        lengths[right] = match ? diagonal + 1 : Math.max(down, lengths[right + 1]);
        diagonal = down;
      }
    }
    let left = 0, right = 0;
    const rows = [];
    function emit(type) {
      const text = type === 'add' ? after[right] : before[left];
      rows.push({ type, text, oldLine: type === 'add' ? null : ++left, newLine: type === 'del' ? null : ++right });
    }
    while (left < prefix) emit('equal');
    while (left < leftEnd && right < rightEnd) emit(['equal', 'del', 'add'][directions[(left - prefix) * width + right - prefix]]);
    while (left < leftEnd) emit('del');
    while (right < rightEnd) emit('add');
    while (left < before.length) emit('equal');
    return rows;
  }

  function computeInlineSpans(oldLine, newLine) {
    const coarse = () => [{ type: 'del', text: oldLine }, { type: 'add', text: newLine }];
    if (oldLine.length + newLine.length > 2048) return coarse();
    const words = text => text.match(/[\p{L}\p{N}_]+|\s+|[^\s]/gu) || [];
    const left = words(oldLine), right = words(newLine);
    if (left.length * right.length > 8192) return coarse();
    const spans = [];
    for (const { type, text } of edits(left, right)) {
      if (spans.at(-1)?.type === type) spans.at(-1).text += text;
      else spans.push({ type, text });
    }
    return spans;
  }

  function computeDiff(oldText, newText, { contextLines = 3 } = {}) {
    const result = { rows: [], hunks: [], added: 0, removed: 0, truncated: true };
    if (oldText.length + newText.length > MAX_DIFF_CHARS) return result;
    const lines = text => text ? text.split(/\r?\n/, MAX_DIFF_LINES + 1) : [];
    const before = lines(oldText), after = lines(newText);
    if (before.length + after.length > MAX_DIFF_LINES) return result;
    const rows = result.rows = edits(before, after);
    result.truncated = false;
    const context = Math.min(MAX_DIFF_LINES, Math.max(0, Math.floor(Number(contextLines) || 0)));
    let hunk;
    for (const [index, row] of rows.entries()) {
      if (row.type === 'equal') continue;
      result[row.type === 'add' ? 'added' : 'removed']++;
      const start = Math.max(0, index - context), end = Math.min(rows.length, index + context + 1);
      if (!hunk || start > hunk.end) { hunk = { start, end }; result.hunks.push(hunk); }
      else hunk.end = end;
    }
    for (const item of result.hunks) item.lines = rows.slice(item.start, item.end);
    return result;
  }

  function formatHunkForQuote(fileMeta, hunk) {
    const prefix = { equal: ' ', add: '+', del: '-' };
    const label = fileMeta.relPath || fileMeta.path || fileMeta.name || '';
    const range = key => {
      const lines = hunk.lines.map(row => row[key]).filter(Number.isInteger);
      return `${lines[0] || 0},${lines.length}`;
    };
    return `${label}\n@@ -${range('oldLine')} +${range('newLine')} @@\n` + hunk.lines.map(row => prefix[row.type] + row.text).join('\n');
  }
  global.WSDiffEngine = { computeDiff, computeInlineSpans, formatHunkForQuote };
})(window);
