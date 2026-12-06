import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { runInContext } from 'node:vm';
import { JSDOM } from 'jsdom';

const publicDir = new URL('../public/', import.meta.url);
const readPublic = (name) => readFileSync(new URL(name, publicDir), 'utf8');
const appearanceKey = 'ws-studio-appearance';
const root = { path: '/workspace', name: 'workspace' };
const file = { path: '/workspace/notes.md', name: 'notes.md', category: 'code', mtimeMs: 1, version: '1', accessScope: 'workspace' };

async function withStudio({ width = 520, stored = {}, deepLink = false, media = 'modern' }, verify) {
  const dom = new JSDOM(readPublic('index.html'), {
    url: `http://127.0.0.1/${deepLink ? `?file=${encodeURIComponent(file.path)}` : ''}`,
    runScripts: 'outside-only',
  });
  const { window } = dom;
  try {
    const context = dom.getInternalVMContext();
    const { document, localStorage } = window;
    const get = (id) => document.getElementById(id);
    const evaluate = (source, filename) => runInContext(source, context, { filename, timeout: 5000 });
    const posts = [];
    const snapStates = [];
    const unexpectedRequests = [];
    const mediaListeners = new Set();
    const subscribe = (listener) => mediaListeners.add(listener);
    const unsubscribe = (listener) => mediaListeners.delete(listener);
    const query = {
      get matches() { return window.innerWidth <= 519; },
      ...(media === 'legacy' ? { addListener: subscribe, removeListener: unsubscribe } : {
        addEventListener: (type, listener) => { assert.equal(type, 'change'); subscribe(listener); },
        removeEventListener: (type, listener) => { assert.equal(type, 'change'); unsubscribe(listener); },
      }),
    };
    window.innerWidth = width;
    if (media !== 'unavailable') {
      window.matchMedia = (condition) => {
        assert.equal(condition, '(max-width: 519px)');
        return query;
      };
    }
    localStorage.setItem(appearanceKey, JSON.stringify(stored));
    const headAppearance = Array.from(document.head.querySelectorAll('script:not([src])'))
      .find((script) => script.textContent.includes(appearanceKey));
    evaluate(headAppearance.textContent, 'head appearance script');
    assert.equal(document.documentElement.dataset.treeInitCollapsed,
      width < 520 || stored.treeCollapsed === true ? 'true' : undefined, 'head state before app.js');

    const workbench = get('workbenchPane');
    const collapsed = () => workbench.classList.contains('is-tree-collapsed');
    Object.defineProperty(workbench, 'offsetWidth', {
      get() {
        assert.ok(workbench.classList.contains('is-tree-snapping'), 'layout flush happens with transitions disabled');
        snapStates.push(collapsed());
        return 0;
      },
    });
    const reply = (body) => ({ ok: true, json: async () => body });
    let resolvePrefs;
    const prefs = new Promise((resolve) => { resolvePrefs = resolve; });
    const responses = {
      '/api/health': { vendorReady: false },
      '/api/update/status': { success: true, autoCheck: false },
      '/api/workspace/register': { roots: [root] },
      '/api/workspace/tree': { items: [file] },
      '/api/doc/produced': { success: true, docs: [] },
      '/api/file/stat': { success: true, exists: true, ...file },
    };
    window.fetch = async (url, options) => {
      if (url === '/api/ui/prefs') {
        if (options.method === 'GET') return prefs;
        posts.push(JSON.parse(options.body));
        return reply({ success: true });
      }
      const path = url.split('?')[0];
      if (!Object.hasOwn(responses, path)) unexpectedRequests.push(url);
      return reply(responses[path]);
    };
    window.sidecar = { getWorkspaceUris: async () => ['file:///workspace'], onWorkspaceChange() {} };
    window.ResizeObserver = class { observe() {} };
    window.HTMLElement.prototype.scrollIntoView = () => {};
    window.WSModules = {
      createTrajectoryController: () => ({ setVisible() {}, destroy() {} }),
      renderTextOrImagePreview: async () => null,
    };
    for (const name of ['i18n.js', 'shared.js', 'icons.js', 'compact-chrome.js', 'app.js']) evaluate(readPublic(name), name);
    assert.deepEqual(snapStates, [width < 520 || stored.treeCollapsed === true], 'boot snaps to the initial state');
    assert.equal(document.documentElement.dataset.treeInitCollapsed, undefined);
    await setImmediate();

    await verify({
      get, posts, snapStates, mediaListeners,
      assertTree(expected) {
        assert.equal(collapsed(), expected);
        assert.equal(get('toggleTreeBtn').getAttribute('aria-expanded'), String(!expected));
        assert.equal(get('treePane').inert, expected);
        assert.equal(get('treePane').getAttribute('aria-hidden'), String(expected));
        assert.equal(get('paneSplitter').getAttribute('aria-hidden'), String(expected));
        assert.equal(workbench.classList.contains('is-tree-snapping'), false);
      },
      stored: () => JSON.parse(localStorage.getItem(appearanceKey)),
      toggle: () => get('toggleTreeBtn').click(),
      shortcut: (modifier) => window.dispatchEvent(new window.KeyboardEvent('keydown', { key: '\\', [modifier]: true })),
      setWidth(nextWidth) {
        const wasNarrow = query.matches;
        window.innerWidth = nextWidth;
        if (wasNarrow !== query.matches) for (const listener of mediaListeners) listener({ matches: query.matches });
      },
      changeFontSize: () => window.WSMdFontSize.set(16),
      async hydrate(treeCollapsed) {
        resolvePrefs(reply({ success: true, prefs: { treeCollapsed, motion: 'reduced' } }));
        await setImmediate();
      },
      pagehide: () => window.dispatchEvent(new window.Event('pagehide')),
    });
    assert.deepEqual(unexpectedRequests, []);
  } finally {
    window.close();
  }
}

export async function testTreeCollapse() {
  await withStudio({ stored: { treeCollapsed: 'true' } }, async (app) => {
    app.assertTree(false);
    await app.hydrate(true);
    app.assertTree(true);
    assert.deepEqual(app.snapStates, [false, true]);
    assert.equal(app.stored().treeCollapsed, true);
    app.toggle();
    app.assertTree(false);
    app.shortcut('ctrlKey');
    app.assertTree(true);
    await setImmediate();
    assert.deepEqual(app.posts, [{ treeCollapsed: false }, { treeCollapsed: true }]);
    assert.equal(app.stored().treeCollapsed, true);
  });

  await withStudio({ width: 519 }, async (app) => {
    app.assertTree(true);
    app.shortcut('metaKey');
    app.assertTree(false);
    await app.hydrate(true);
    app.assertTree(false);
    app.get('treeContainer').querySelector('.ws-tree-row').click();
    await setImmediate();
    app.assertTree(true);
    app.toggle();
    app.get('drawerBackdrop').click();
    app.assertTree(true);
    app.setWidth(520);
    app.assertTree(true);
    app.toggle();
    app.setWidth(519);
    app.assertTree(true);
    app.setWidth(520);
    app.assertTree(false);
    assert.deepEqual(app.snapStates, [true, true, true, false]);
    await setImmediate();
    assert.deepEqual(app.posts, [{ treeCollapsed: false }]);
    app.pagehide();
    assert.equal(app.mediaListeners.size, 0);
  });

  await withStudio({ stored: { treeCollapsed: true }, deepLink: true, media: 'legacy' }, async (app) => {
    app.assertTree(true);
    app.get('previewLocateTreeBtn').click();
    await app.hydrate(true);
    app.assertTree(false);
    assert.deepEqual(app.snapStates, [true], 'hydration does not snap after a local reveal');
    assert.deepEqual(app.posts, []);
    assert.equal(app.stored().treeCollapsed, true);
    app.changeFontSize();
    await setImmediate();
    app.assertTree(false);
    assert.deepEqual(app.posts, [{ mdFontSize: 16 }]);
    assert.equal(app.stored().treeCollapsed, true);
    app.setWidth(519);
    app.assertTree(true);
    app.setWidth(520);
    app.assertTree(true);
    app.pagehide();
    assert.equal(app.mediaListeners.size, 0);
  });

  await withStudio({}, async (app) => {
    app.toggle();
    await app.hydrate(false);
    app.assertTree(true);
    assert.deepEqual(app.snapStates, [false], 'hydration does not snap after a wide toggle');
    assert.equal(app.stored().treeCollapsed, true);
    assert.equal(app.stored().motion, 'reduced');
    assert.deepEqual(app.posts, [{ treeCollapsed: true }]);
  });

  await withStudio({ width: 519, media: 'unavailable' }, async (app) => {
    app.toggle();
    app.setWidth(520);
    await app.hydrate(true);
    app.assertTree(false);
    assert.deepEqual(app.snapStates, [true], 'a narrow toggle also protects against later wide hydration');
    assert.deepEqual(app.posts, []);
  });
}
