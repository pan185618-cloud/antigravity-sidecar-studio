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

async function withMarkdownPreview(mode, check, { resizeObserver = true, source } = {}) {
  const dom = createBaseDom();
  const { window: win } = dom;
  const { document } = win;
  const stage = document.getElementById('previewStage');
  const toolbar = document.querySelector('.ws-preview-actions');
  const longLine = 'x'.repeat(200);
  const markdown = source ?? [
    'Intro', ['```', ...Array(6).fill(longLine), '```'].join('\n'),
    ['> ```', '> ' + longLine, '> ```'].join('\n'),
    '- Item\n\n  ```\n  short\n  ```',
    '| Header |\n| --- |\n| Value |', '$$x^2$$',
  ].join('\n\n');
  const layout = { width: 180, charWidth: 4, lineHeight: 20 };
  const observers = [];
  if (resizeObserver) {
    win.ResizeObserver = class {
      targets = new Set();
      constructor(callback) {
        this.notify = () => callback([...this.targets].map((target) => ({ target })));
        observers.push(this);
      }
      observe(target) { this.targets.add(target); }
      unobserve(target) { this.targets.delete(target); }
      disconnect() { this.targets.clear(); }
    };
  }
  // JSDOM has no layout. Give each code block a viewport and intrinsic size.
  const intrinsicLines = (pre) => pre.textContent.trimEnd().split('\n');
  const measuredPres = new WeakSet();
  Object.defineProperties(win.HTMLPreElement.prototype, {
    clientWidth: { get() { return Number.parseInt(this.style.width, 10) || layout.width; } },
    scrollWidth: { get() {
      if (layout.deferNewPre !== false && layout.deferNewPre != null && !measuredPres.has(this)) {
        return this.clientWidth + (typeof layout.deferNewPre === 'number' ? layout.deferNewPre : 0);
      }
      measuredPres.add(this);
      return Math.max(this.clientWidth, ...intrinsicLines(this).map((line) => line.length * layout.charWidth));
    } },
    clientHeight: { get() { return intrinsicLines(this).length * layout.lineHeight; } },
  });
  const scrollOffsets = new WeakMap();
  const clampScrollLeft = (element, left) => {
    let max;
    if (element.tagName === 'PRE') {
      max = element.scrollWidth - element.clientWidth;
    } else if (element.matches('.ws-md-code-scroll-track')) {
      if (element.parentElement.hidden) return 0;
      const width = Number.parseInt(element.firstElementChild.style.width, 10) || 0;
      max = Math.max(0, width - element.clientWidth);
    } else {
      return left;
    }
    return (element.style.direction || element.dir) === 'rtl'
      ? Math.max(-max, Math.min(0, left))
      : Math.max(0, Math.min(max, left));
  };
  Object.defineProperties(win.HTMLElement.prototype, {
    clientWidth: { get() { return Number.parseInt(this.style.width, 10) || layout.width; } },
    scrollLeft: {
      get() {
        const left = clampScrollLeft(this, scrollOffsets.get(this) || 0);
        scrollOffsets.set(this, left);
        return left;
      },
      set(left) { scrollOffsets.set(this, clampScrollLeft(this, left)); },
    },
  });
  win.HTMLElement.prototype.scrollIntoView = () => {};
  win.fetch = async () => new Response(markdown);
  win.WSMdFontSize = { get: () => 14 };
  document.body.insertAdjacentHTML('beforeend', `
    <div id="appearancePopover"><div class="ws-md-font-controls">
      <button data-font-action="decrease"></button>
      <button data-font-action="reset"></button>
      <button data-font-action="increase"></button>
    </div></div>`);
  for (const path of [
    '../node_modules/marked/lib/marked.umd.js', '../node_modules/dompurify/dist/purify.min.js',
    'shared.js', 'compact-chrome.js', 'md-outline.js', 'previewers/markdown-math.js',
    'previewers/markdown-code-scrollbar.js', 'previewers/text-viewer.js',
  ]) loadScript(win, path);

  let viewer;
  try {
    viewer = await win.WSModules.renderTextOrImagePreview({
      file: { path: 'test.md', ext: '.md', category: 'markdown' },
      stageEl: stage,
      toolbarEl: toolbar,
      prevState: { mdMode: mode, autoSave: false },
      onSaveFile: async () => ({ success: true }),
    });
    const dispatch = (element, event) => element.dispatchEvent(new win.Event(event, { bubbles: true }));
    const selectMode = (label) => [...toolbar.querySelectorAll('.ws-seg button')]
      .find((button) => button.textContent === label).click();
    const blocks = () => [...stage.querySelectorAll('.ws-md-body pre')].map((pre) => {
      const wrapper = pre.parentElement;
      assert.ok(wrapper.matches('.ws-md-code-block'), 'Each Markdown pre has an integrated wrapper');
      const tray = wrapper.querySelector('.ws-md-code-scrollbar');
      assert.ok(tray, 'Each wrapper contains a scrollbar tray');
      const track = tray.querySelector('.ws-md-code-scroll-track');
      assert.ok(track?.firstElementChild, 'The scroll track contains a spacer');
      return { pre, tray, track, spacer: track.firstElementChild };
    });
    await check({ win, stage, toolbar, viewer, layout, observers, dispatch, selectMode, blocks });
  } finally {
    viewer?.destroy();
    win.close();
  }
}

async function runTests() {
  // 1. Rendered Markdown code scrollbar layout, selection and two-way sync
  await withMarkdownPreview('rendered', ({ win, stage, viewer, layout, observers, dispatch, blocks }) => {
    const [long, short, fits] = blocks();
    assert.ok(short.pre.closest('blockquote'));
    assert.ok(fits.pre.closest('li'));
    assert.equal(stage.querySelectorAll('.ws-md-code-block').length, 3, 'Tables and math stay outside wrappers');
    assert.ok(stage.querySelector('table'));
    assert.ok(stage.querySelector('.ws-md-math-block'));
    assert.equal(long.tray.hidden, false);
    assert.ok(long.tray.classList.contains('is-sticky'), '120px code is sticky');
    assert.equal(short.tray.hidden, false);
    assert.ok(!short.tray.classList.contains('is-sticky'), 'Short overflowing code has a docked tray');
    assert.equal(fits.tray.hidden, true);
    assert.equal(long.spacer.style.width, '800px');
    assert.equal(long.tray.getAttribute('aria-hidden'), 'true');
    assert.equal(long.tray.textContent, '');

    long.pre.scrollLeft = 90;
    dispatch(long.pre, 'scroll');
    assert.equal(long.track.scrollLeft, 90);
    long.track.scrollLeft = 154;
    dispatch(long.track, 'scroll');
    assert.equal(long.pre.scrollLeft, 154);
    dispatch(long.pre, 'scroll');
    assert.equal(long.track.scrollLeft, 154);
    dispatch(long.track, 'dblclick');
    assert.equal(viewer.getState().mdMode, 'rendered');

    long.track.scrollLeft = 195;
    observers.forEach((observer) => observer.notify());
    assert.equal(long.pre.scrollLeft, 195, 'Resize reconciles a thumb movement before its scroll event');
    assert.equal(long.track.scrollLeft, 195);

    const range = win.document.createRange();
    range.selectNodeContents(long.pre.parentElement);
    const selection = win.getSelection();
    selection.addRange(range);
    assert.equal(selection.toString(), long.pre.textContent);
    assert.equal(win.WSMarkdownMath.extractSelectionText(selection, stage), long.pre.textContent.trim());
    selection.removeAllRanges();

    layout.width = 799;
    observers.forEach((observer) => observer.notify());
    assert.equal(long.tray.hidden, true, 'A one-pixel difference leaves the tray hidden');
    assert.equal(long.pre.scrollLeft, 1, 'The code offset clamps to the remaining overflow');
    assert.equal(long.track.scrollLeft, 0, 'A hidden mirror has no scroll range');
    layout.width = 798;
    layout.lineHeight = 19;
    observers.forEach((observer) => observer.notify());
    assert.equal(long.tray.hidden, false);
    assert.ok(!long.tray.classList.contains('is-sticky'));
    assert.equal(long.track.scrollLeft, 1, 'A visible mirror reconciles to the clamped code offset');

    layout.charWidth = 5;
    layout.lineHeight = 20;
    dispatch(win, 'ws-md-font-size-change');
    assert.equal(long.spacer.style.width, '1000px');
    assert.ok(long.tray.classList.contains('is-sticky'));

    viewer.destroy();
    assert.ok(observers.length > 0 && observers.every((observer) => !observer.targets.size));
    layout.charWidth = 6;
    dispatch(win, 'ws-md-font-size-change');
    assert.equal(long.spacer.style.width, '1000px', 'Destroy removes the font change listener');
    long.pre.scrollLeft = 23;
    dispatch(long.pre, 'scroll');
    assert.equal(long.track.scrollLeft, 1, 'Destroy removes the code scroll listener');
    long.track.scrollLeft = 42;
    dispatch(long.track, 'scroll');
    assert.equal(long.pre.scrollLeft, 23, 'Destroy removes the mirror scroll listener');
  });

  // 2. Live scrollbar gestures preserve the active editor; re-render retires old scrollbars
  await withMarkdownPreview('live', ({ stage, viewer, observers, dispatch, blocks }) => {
    const [long] = blocks();
    const clickTray = () => {
      for (const type of ['pointerdown', 'pointermove', 'pointerup', 'click', 'dblclick']) {
        dispatch(long.track, type);
      }
    };
    clickTray();
    assert.equal(stage.querySelector('.ws-md-block-editor'), null);
    stage.querySelector('.ws-md-live-rendered p').click();
    const editor = stage.querySelector('.ws-md-block-editor');
    assert.ok(editor);
    clickTray();
    assert.equal(stage.querySelector('.ws-md-block-editor'), editor, 'Dragging the tray keeps the other block in edit mode');

    editor.closest('.ws-md-live-block').querySelector('.is-primary').click();
    assert.equal(stage.querySelector('.ws-md-block-editor'), null);
    assert.notEqual(blocks()[0].pre, long.pre);
    assert.ok(observers.every((observer) => !observer.targets.has(long.pre)));
    long.pre.scrollLeft = 50;
    dispatch(long.pre, 'scroll');
    assert.equal(long.track.scrollLeft, 0);

    const [current] = blocks();
    current.pre.click();
    assert.ok(stage.querySelector('.ws-md-block-editor'), 'Code content remains editable');
    assert.ok(observers.every((observer) => !observer.targets.has(current.pre)));
    viewer.destroy();
    assert.ok(observers.every((observer) => !observer.targets.size));
  });

  // 3. Split re-render preserves each offset, with a window resize fallback
  await withMarkdownPreview('split', async ({ win, stage, layout, dispatch, selectMode, blocks }) => {
    const [long, short] = blocks();
    assert.ok(long.pre.closest('.ws-editor-pane + .ws-editor-pane'));
    layout.width = 801;
    dispatch(win, 'resize');
    assert.equal(long.tray.hidden, true);
    layout.width = 180;
    dispatch(win, 'resize');
    assert.equal(long.tray.hidden, false);

    long.track.scrollLeft = 75;
    short.pre.scrollLeft = 37;
    const editor = stage.querySelector('.ws-text-editor');
    editor.value = editor.value.replace('x'.repeat(200), 'z'.repeat(200)) + '\n\nEdited';
    dispatch(editor, 'input');
    await new Promise((resolve) => setTimeout(resolve, 80));
    const [nextLong, nextShort] = blocks();
    assert.notEqual(nextLong.pre, long.pre);
    assert.ok(nextLong.pre.textContent.startsWith('z'));
    assert.equal(nextLong.pre.scrollLeft, 75, 'Split keeps a queued thumb movement while editing the same fence');
    assert.equal(nextLong.track.scrollLeft, 75);
    assert.equal(nextShort.pre.scrollLeft, 37);
    assert.equal(nextShort.track.scrollLeft, 37);
    long.track.scrollLeft = 50;
    dispatch(long.track, 'scroll');
    assert.equal(long.pre.scrollLeft, 75, 'Split re-render disposes old mirror listeners');

    editor.value += '\n\nPending edit';
    dispatch(editor, 'input');
    selectMode('text.source');
    assert.ok(stage.querySelector('.ws-code-table'));
    assert.equal(stage.querySelector('.ws-md-code-block'), null);
    layout.width = 801;
    dispatch(win, 'resize');
    assert.equal(nextLong.tray.hidden, false, 'Leaving split detaches its resize fallback');
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(nextLong.pre.parentElement.isConnected, false);
    assert.equal(nextLong.pre.parentElement.parentElement.lastElementChild.textContent, 'Edited',
      'Leaving split cancels the pending preview update');
  }, { resizeObserver: false });

  // 4. Split matches unchanged blocks across edits and restores offsets after layout
  await withMarkdownPreview('split', async ({ stage, layout, observers, dispatch, blocks }) => {
    const editor = stage.querySelector('.ws-text-editor');
    const original = editor.value;
    const inserted = `\`\`\`\n${'y'.repeat(200)}\n\`\`\`\n\n`;
    const replace = async (value) => {
      editor.value = value;
      dispatch(editor, 'input');
      await new Promise((resolve) => setTimeout(resolve, 80));
    };
    const offsets = () => blocks().map(({ pre, track }) => [pre.scrollLeft, track.scrollLeft]);
    const [long, short] = blocks();
    long.pre.scrollLeft = 120;
    short.pre.scrollLeft = 40;
    await replace(inserted + original);
    assert.deepEqual(offsets(), [[0, 0], [120, 120], [40, 40], [0, 0]], 'Insertion leaves offsets on their original blocks');

    blocks()[0].pre.scrollLeft = 55;
    await replace(original);
    assert.deepEqual(offsets(), [[120, 120], [40, 40], [0, 0]], 'Deletion preserves the remaining blocks');

    const duplicate = `\`\`\`\n${long.pre.textContent}\`\`\`\n\n`;
    await replace(duplicate + original);
    assert.deepEqual(offsets(), [[0, 0], [0, 0], [40, 40], [0, 0]], 'Indistinguishable blocks start at zero');

    layout.deferNewPre = true;
    await replace((duplicate + original).replace('x'.repeat(200), 'z'.repeat(200)));
    const [, currentLong, currentShort] = blocks();
    assert.ok(currentShort.tray.hidden);
    assert.equal(currentShort.pre.scrollLeft, 0, 'The rebuilt pre has no overflow before layout');
    dispatch(currentShort.pre, 'scroll');
    layout.deferNewPre = false;
    observers.forEach((observer) => observer.notify());
    assert.equal(currentShort.pre.scrollLeft, 40, 'The saved offset applies once the block overflows');
    assert.equal(currentShort.track.scrollLeft, 40);

    currentLong.pre.scrollLeft = 63;
    layout.deferNewPre = true;
    await replace(editor.value.replace('Intro', 'Edited intro'));
    const [, deferred] = blocks();
    layout.deferNewPre = false;
    deferred.pre.scrollLeft = 99;
    dispatch(deferred.pre, 'scroll');
    observers.forEach((observer) => observer.notify());
    assert.equal(deferred.pre.scrollLeft, 99, 'User scrolling supersedes a deferred offset');
    assert.equal(deferred.track.scrollLeft, 99);

    const aFence = `\`\`\`\n${'a'.repeat(160)}\n\`\`\`\n\n`;
    const bFence = `\`\`\`\n${'b'.repeat(160)}\n\`\`\`\n\n`;
    const cFence = `\`\`\`\n${'c'.repeat(160)}\n\`\`\`\n\n`;
    await replace(aFence + bFence);
    blocks()[0].pre.scrollLeft = 110;
    blocks()[1].pre.scrollLeft = 45;
    await replace(bFence + cFence);
    assert.deepEqual(offsets(), [[45, 45], [0, 0]], 'Equal-count delete+append keeps surviving block offset and resets new block');

    blocks()[0].pre.scrollLeft = 150;
    layout.deferNewPre = 20;
    await replace(bFence + cFence + '\nTail');
    const [clamped] = blocks();
    assert.equal(clamped.pre.scrollLeft, 20, 'Initial narrow overflow clamps restore to available range');
    layout.deferNewPre = false;
    observers.forEach((observer) => observer.notify());
    assert.equal(clamped.pre.scrollLeft, 150, 'Expanding range finishes applying the deferred offset');
    assert.equal(clamped.track.scrollLeft, 150);
  });

  // 5. Narrow raw HTML pre mirrors its viewport and explicit RTL/LTR scroll coordinates
  await withMarkdownPreview('rendered', ({ layout, observers, dispatch, blocks }) => {
    const [narrow] = blocks();
    assert.equal(narrow.pre.dir, 'rtl');
    assert.ok(narrow.pre.clientWidth < narrow.pre.parentElement.clientWidth);
    assert.equal(narrow.track.style.width, '100px');
    assert.equal(narrow.track.style.direction, 'rtl');
    narrow.track.scrollLeft = -95;
    dispatch(narrow.track, 'scroll');
    assert.equal(narrow.pre.scrollLeft, -95);
    narrow.pre.style.width = `${layout.width}px`;
    narrow.pre.dir = 'ltr';
    observers.forEach((observer) => observer.notify());
    assert.equal(narrow.track.style.width, '', 'Full-width code follows the wrapper');
    assert.equal(narrow.track.style.direction, 'ltr', 'Explicit LTR overrides any RTL ancestor');
  }, { source: `<pre dir="rtl" style="width: 100px">${'x'.repeat(200)}</pre>` });

  // 6. A rendered double-click moves to live mode and disposes the outline
  await withMarkdownPreview('rendered', ({ win, stage, toolbar, viewer, dispatch }) => {
    const outline = toolbar.querySelector('.ws-md-outline');
    const panel = win.document.querySelector('.ws-md-outline-popover');
    assert.ok(outline && panel, 'Rendered mode mounts the outline');
    dispatch(stage.querySelector('.ws-md-rendered-block p'), 'dblclick');
    assert.equal(viewer.getState().mdMode, 'live');
    assert.ok(stage.querySelector('.ws-md-block-editor'));
    assert.equal(outline.isConnected, false);
    assert.equal(panel.isConnected, false);
  }, { source: '# One\n\n## Two\n\nEdit this paragraph.' });

  console.log('[test-sticky-code-scrollbar] ALL PASSED (6 groups)');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
