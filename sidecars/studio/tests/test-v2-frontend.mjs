import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = resolve(__dirname, '..', 'public');

function loadScript(win, relPath) {
  const code = readFileSync(join(PUBLIC_DIR, relPath), 'utf8');
  const script = win.document.createElement('script');
  script.textContent = code;
  win.document.head.appendChild(script);
}

function createBaseDom() {
  const dom = new JSDOM(`<!DOCTYPE html><html><body>
    <div id="ws-app">
      <header class="ws-topbar"><div class="ws-topbar-right"><button id="appearanceBtn"></button></div></header>
      <div id="previewHeader"><div class="ws-preview-actions"><span id="previewEngineBadge"></span></div></div>
      <div id="previewPane"><div id="previewStage"></div><div id="previewEmptyState"><div id="welcomeRecentDocs"></div></div></div>
      <div id="stagedCommentsPopover"><div id="stagedCommentsList"></div><button id="stagedCommentsCloseBtn"></button></div>
      <button id="quoteCommentBtn"></button>
      <div class="ws-traj-toolbar"><div id="trajList"></div></div>
    </div>
  </body></html>`, { url: 'http://127.0.0.1/', runScripts: 'dangerously' });
  dom.window.TextEncoder = TextEncoder;
  dom.window.TextDecoder = TextDecoder;
  return dom;
}

async function runTests() {
  // 1. i18n zh-CN-v2 vs en-v2 1:1 key parity
  {
    const dicts = {};
    const win = { WSI18n: { register: (lang, obj) => { dicts[lang] = obj; } } };
    new Function('window', readFileSync(join(PUBLIC_DIR, 'i18n/zh-CN-v2.js'), 'utf8'))(win);
    new Function('window', readFileSync(join(PUBLIC_DIR, 'i18n/en-v2.js'), 'utf8'))(win);
    const zh = Object.keys(dicts['zh-CN']).sort();
    const en = Object.keys(dicts.en).sort();
    assert.deepEqual(zh, en, 'zh-CN-v2 and en-v2 must have identical keys');
  }

  // 2. Diff engine & revision store
  {
    const dom = createBaseDom();
    const { window: win } = dom;
    loadScript(win, 'revision-store.js');
    loadScript(win, 'diff-engine.js');

    const d1 = win.WSDiffEngine.computeDiff('a\nb\nc\n', 'a\nB2\nc\nd\n');
    assert.equal(d1.added, 2);
    assert.equal(d1.removed, 1);
    assert.ok(d1.hunks.length >= 1);
    const spans = win.WSDiffEngine.computeInlineSpans('hello world', 'hello brave world');
    assert.ok(spans.some((s) => s.type === 'add' && s.text.includes('brave')));
    const quote = win.WSDiffEngine.formatHunkForQuote({ relPath: 'a.md' }, d1.hunks[0]);
    assert.ok(quote.includes('a.md'));

    const large = Array.from({ length: 6500 }, (_, i) => `line ${i}`).join('\n');
    const trunc = win.WSDiffEngine.computeDiff(large, `${large}\nextra`);
    assert.equal(trunc.truncated, true);

    for (let i = 0; i < 8; i++) {
      win.WSRevisionStore.record('f.md', { version: `v${i}`, mtimeMs: i, content: `c${i}`, source: 'saved' });
    }
    assert.equal(win.WSRevisionStore.list('f.md').length, 6, 'Ring buffer caps at 6');
    win.WSRevisionStore.record('f.md', { version: 'v7', mtimeMs: 7, content: 'c7', source: 'saved' });
    assert.equal(win.WSRevisionStore.list('f.md').length, 6, 'Consecutive dedup preserves cap');
  }

  // 3. DiffReview: XSS safety & double-external-change invalidation
  {
    const dom = createBaseDom();
    const { window: win } = dom;
    let draft = 'local <img src=x onerror=alert(1)>';
    let saveCalls = 0;
    const state = {
      activeFile: { path: '/ws/doc.md', name: 'doc.md', category: 'markdown', version: 'v1', mtimeMs: 100 },
      previewOpenSeq: 1,
      conversationId: 'c1',
      workspaceGen: 1,
      loadedBaseVersion: 'v1',
      loadedBaseMtimeMs: 100,
    };
    win.WSStudioBridge = {
      getState: () => state,
      getActiveController: () => ({ isDirty: () => true, getDraftContent: () => draft, getLoadedContent: () => 'base' }),
      getConversationId: () => 'c1',
      getWorkspaceGen: () => 1,
      saveActiveFile: async () => { saveCalls++; return { success: true }; },
      confirmAction: async () => true,
      reloadActiveFile: async () => {},
      openQuoteModal: () => {},
    };
    win.WSShared = {
      apiFetch: async () => new Response('<script>alert(1)</script>\n<img src=x onerror=alert(2)>', {
        status: 200,
        headers: { 'X-File-Version': 'v2', 'X-File-Mtime': '200' },
      }),
    };
    loadScript(win, 'revision-store.js');
    loadScript(win, 'diff-engine.js');
    loadScript(win, 'diff-review.js');

    win.WSDiffReview.onExternalChange({ path: '/ws/doc.md', version: 'v2', mtimeMs: 200 });
    assert.ok(win.document.getElementById('externalConflictBanner'), 'Banner shown on external change');
    assert.equal(state.loadedBaseVersion, 'v1', 'loadedBaseVersion must NOT be mutated by external change');

    assert.equal(win.WSDiffReview.open(), true);
    await new Promise((r) => setTimeout(r, 30));
    const panel = win.document.getElementById('diffReviewPanel');
    assert.ok(panel, 'Diff panel mounted');
    assert.equal(panel.querySelectorAll('img, script').length, 0, 'XSS payloads must render as text nodes only');

    // Second external change must invalidate pending resolveSaveConflict
    const p = win.WSDiffReview.resolveSaveConflict({ file: state.activeFile, conflictVersion: 'v2', conflictMtimeMs: 200, content: draft });
    win.WSDiffReview.onExternalChange({ path: '/ws/doc.md', version: 'v3', mtimeMs: 300 });
    assert.equal(await p, 'cancel', 'Second external change must cancel prior conflict resolution');
  }

  // 4. MdOutline & CommandPalette fuzzyScore
  {
    const dom = createBaseDom();
    const { window: win } = dom;
    loadScript(win, 'md-outline.js');
    loadScript(win, 'shortcuts-modal.js');
    loadScript(win, 'command-palette.js');

    const sub = win.document.createElement('div');
    const art = win.document.createElement('article');
    art.innerHTML = '<h1>One</h1><h2>Two</h2>';
    const cleanup = win.WSMdOutline.mount(sub, art);
    assert.ok(sub.querySelector('.ws-md-outline-toggle'), 'Outline mounts for >=2 headings');
    cleanup();
    assert.equal(sub.querySelector('.ws-md-outline-toggle'), null, 'Outline cleanup removes DOM');

    assert.ok(win.WSCommandPalette.fuzzyScore('report.md', 'rep') > win.WSCommandPalette.fuzzyScore('my_r_e_p.txt', 'rep'));
  }

  console.log('[test-v2-frontend] ALL PASSED');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
