import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const studio = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, studio), 'utf8');
const manifest = JSON.parse(read('scripts/icons-manifest.json'));
const uiIcons = { ...manifest.controls, ...manifest.actions };
const html = read('public/index.html');
const upstream = 'node_modules/@material-symbols/svg-400/';

function withIcons(verify) {
  const dom = new JSDOM(html, { runScripts: 'outside-only' });
  const { window } = dom;
  const { document } = window;
  try {
    const scripts = document.head.querySelectorAll('script[src^="/icons"]');
    for (const script of scripts) {
      window.eval(read(`public${script.getAttribute('src')}`));
    }
    assert.ok(window.WSIcons);
    window.WSIcons.hydrate();
    verify(document, window.WSIcons);
  } finally {
    window.close();
  }
}

test('icon extraction is current, attributed, and within the file size budget', () => {
  const sync = fileURLToPath(new URL('scripts/sync-icons.mjs', studio));
  assert.match(execFileSync(process.execPath, [sync, '--check'], { encoding: 'utf8' }), /are current/);
  const pkg = JSON.parse(read('package.json'));
  assert.ok(pkg.devDependencies['@material-symbols/svg-400']);
  assert.equal(pkg.dependencies['@material-symbols/svg-400'], undefined);
  const notice = read('THIRD_PARTY_NOTICES.md').replace(/\r\n/g, '\n');
  assert.match(notice, /Google Material Symbols[\s\S]*Apache-2\.0/);
  assert.ok(notice.includes(read(`${upstream}LICENSE`).replace(/\r\n/g, '\n').trim()));
  withIcons((document) => {
    const scripts = Array.from(document.head.querySelectorAll('script[src^="/icons"]'),
      (script) => `public${script.getAttribute('src')}`);
    for (const path of scripts.filter((path) => path.includes('/icons-material-'))) {
      assert.match(read(path), /Google Material Symbols, Apache-2\.0/);
    }
    for (const path of [
      ...scripts, 'public/icons.css', 'scripts/sync-icons.mjs', 'scripts/icons-manifest.json',
      'THIRD_PARTY_NOTICES.md', 'tests/test-icons.mjs',
    ]) {
      assert.ok(statSync(new URL(path, studio)).size <= 20_000, `${path} exceeds 20,000 bytes`);
    }
  });
});

test('sprite contains the listed Rounded 400 icons with solid folders and outline files and controls', () => {
  assert.equal(Object.keys(uiIcons).length, 39);
  assert.equal(uiIcons['ui-command'], 'keyboard_command_key.svg');
  assert.equal(uiIcons['ui-chevron-right'], 'chevron_right.svg');
  assert.equal(Object.keys(manifest.files).length, 15);
  withIcons((document) => {
    const entries = Object.entries({ ...uiIcons, ...manifest.files });
    const actual = Array.from(document.querySelectorAll('#ws-icon-sprite symbol:not([id^="wsi-classic-"])'),
      (symbol) => symbol.id);
    assert.deepEqual(actual.sort(), entries.map(([id]) => `wsi-${id}`).sort());
    for (const [id, filename] of entries) {
      const folder = id === 'dir' || id === 'dir-open';
      assert.equal(filename.endsWith('-fill.svg'), folder, id);
      const source = read(`${upstream}rounded/${filename}`);
      const paths = Array.from(source.matchAll(/<path d="([^"]+)"\/>/g), ([, d]) => d);
      const symbol = document.getElementById(`wsi-${id}`);
      assert.equal(symbol.getAttribute('viewBox'), '0 -960 960 960', id);
      assert.equal(symbol.getAttribute('fill'), 'currentColor');
      assert.deepEqual(Array.from(symbol.children, (path) => path.getAttribute('d')), paths, id);
    }
    const classic = Array.from(document.querySelectorAll('#ws-icon-sprite symbol[id^="wsi-classic-"]'),
      (symbol) => symbol.id.slice('wsi-classic-'.length));
    assert.deepEqual(classic.sort(), Object.keys(manifest.files).sort());
  });
});

test('file style switches existing nodes in place while all UI symbols stay Material', () => {
  withIcons((document, icons) => {
    const surface = document.createElement('div');
    document.body.append(surface);
    const names = Object.keys({ ...manifest.files, ...uiIcons });
    surface.innerHTML = names.map((id) => icons.render(id, { size: 17, className: 'retained' })).join('');
    const nodes = Array.from(surface.children);
    const originalHero = document.querySelector('.ws-empty-hero svg');
    const originalNav = document.querySelector('#tabWorkbench svg');
    const navMarkup = originalNav.outerHTML;
    const uiMarkup = nodes.slice(15).map((node) => node.outerHTML);
    assert.equal(icons.getFileIconStyle(), 'material');
    for (const style of ['classic', 'material', 'classic']) {
      icons.setFileIconStyle(style);
      assert.equal(icons.getFileIconStyle(), style);
      assert.equal(document.documentElement.dataset.fileIconStyle, style);
      assert.deepEqual(Array.from(surface.children), nodes);
      const isClassic = style === 'classic';
      const prefix = isClassic ? '#wsi-classic-' : '#wsi-';
      for (const [index, id] of Object.keys(manifest.files).entries()) {
        const svg = nodes[index];
        assert.equal(svg.classList.contains('ws-ios-squircle'), isClassic);
        assert.equal(svg.classList.contains('ws-material-file-icon'), !isClassic);
        assert.ok(svg.classList.contains('retained'));
        assert.equal(svg.getAttribute('width'), '17');
        assert.equal(svg.querySelector('use').getAttribute('href'), prefix + id);
      }
      assert.deepEqual(nodes.slice(15).map((node) => node.outerHTML), uiMarkup);
      assert.equal(document.querySelector('#tabWorkbench svg'), originalNav);
      assert.equal(originalNav.outerHTML, navMarkup);
      assert.equal(document.querySelector('.ws-empty-hero svg'), originalHero);
      assert.equal(originalHero.querySelector('use').getAttribute('href'), prefix + 'hero-workspace');
      assert.match(icons.renderFile({ isDir: true }, { expanded: true }),
        new RegExp(`href="${prefix}dir-open"`));
    }
  });
});

test('index toolbar SVGs are hydrated centrally, including the animated hold stroke', () => {
  assert.doesNotMatch(html, /<svg\b/i);
  withIcons((document, icons) => {
    for (const slot of document.querySelectorAll('[data-ws-icon]:not([data-ws-icon="hold-check"])')) {
      const id = `#wsi-${slot.dataset.wsIcon}`;
      assert.equal(slot.querySelector('use')?.getAttribute('href'), id);
      assert.ok(document.getElementById(id.slice(1)), id);
    }
    const mappings = {
      toggleTreeBtn: 'ui-sidebar', globalRefreshBtn: 'ui-refresh', refreshTreeBtn: 'ui-refresh',
      previewRefreshBtn: 'ui-refresh', toggleIgnoredBtn: 'ui-eye',
    };
    for (const [id, icon] of Object.entries(mappings)) {
      assert.equal(document.querySelector(`#${id} use`)?.getAttribute('href'), `#wsi-${icon}`);
    }
    for (const id of ['treeSearchClearBtn', 'quoteModalClose', 'stagedCommentsCloseBtn', 'updateModalClose']) {
      assert.equal(document.querySelector(`#${id} use`)?.getAttribute('href'), '#wsi-ui-close');
      assert.ok(document.getElementById(id).hasAttribute('aria-label'));
    }
    const check = document.querySelector('#closeAllTabsBtn .ws-hold-check');
    assert.equal(check.getAttribute('viewBox'), '0 0 24 24');
    assert.equal(check.querySelector('path').getAttribute('d'), 'M5 12.5l4.5 4.5L19 7.5');
    assert.match(read('public/styles.css'), /\.ws-hold-check\s*\{[^}]*stroke-dashoffset: 24;[^}]*transition: stroke-dashoffset 360ms/);
    assert.match(read('public/styles.css'), /\.ws-hold-btn\[data-done\] \.ws-hold-check\s*\{\s*stroke-dashoffset: 0;/);
    icons.setFileIconStyle('classic');
    assert.equal(document.querySelector('#closeAllTabsBtn .ws-hold-check'), check);
  });
});

test('style changes ignore preview SVGs and skip malformed workbench icons', () => {
  withIcons((document, icons) => {
    const preview = document.createElement('article');
    preview.className = 'ws-md-body';
    preview.innerHTML = '<svg data-ws-file-icon="pdf"></svg>' +
      icons.render('pdf') + '<span data-ws-icon="ui-close">Document text</span>';
    document.getElementById('previewStage').append(preview);
    const foreignMarkup = preview.innerHTML;
    const chrome = document.createElement('div');
    chrome.innerHTML = '<svg class="ws-svg-icon" data-ws-file-icon="pdf"></svg>' +
      '<svg class="ws-svg-icon" data-ws-file-icon="unknown"><use href="#foreign"></use></svg>';
    document.body.append(chrome);
    const malformedMarkup = chrome.innerHTML;

    assert.doesNotThrow(() => icons.setFileIconStyle('classic'));
    icons.hydrate(preview);
    assert.equal(preview.innerHTML, foreignMarkup);
    assert.equal(chrome.innerHTML, malformedMarkup);
    assert.equal(document.querySelector('.ws-empty-hero use').getAttribute('href'), '#wsi-classic-hero-workspace');
    assert.equal(document.querySelector('#previewFileIcon use').getAttribute('href'), '#wsi-classic-other');
  });
});

test('icon rendering accepts only registered names, safe class tokens and bounded sizes', () => {
  withIcons((document, icons) => {
    const injection = 'ui-close" data-injected="yes';
    assert.equal(icons.render(injection), '');
    assert.equal(icons.render('ui-unknown'), '');

    const slot = document.createElement('span');
    slot.setAttribute('data-ws-icon', injection);
    slot.textContent = 'Original text';
    document.body.append(slot);
    icons.hydrate();
    assert.equal(slot.textContent, 'Original text');
    assert.equal(slot.children.length, 0);

    slot.setAttribute('data-ws-icon', 'ui-close');
    slot.setAttribute('data-size', '16" data-injected="yes');
    icons.hydrate();
    assert.equal(slot.querySelector('svg').getAttribute('width'), '16');
    assert.equal(slot.querySelector('[data-injected]'), null);

    const fragment = document.createElement('div');
    fragment.innerHTML = icons.render('ui-close', {
      size: '20" data-injected="yes',
      className: 'valid-class valid_2 x" data-injected="yes <path>',
    });
    const svg = fragment.firstElementChild;
    assert.equal(svg.getAttribute('class'), 'ws-svg-icon valid-class valid_2');
    assert.equal(svg.getAttribute('width'), '16');
    assert.equal(svg.getAttribute('height'), '16');
    assert.equal(fragment.querySelector('[data-injected], path'), null);
    for (const [size, width] of [[3, 8], [16.4, 16], [512, 128], [-5, 16], [Infinity, 16]]) {
      assert.match(icons.render('ui-close', { size }), new RegExp(`width="${width}" height="${width}"`));
    }
  });
});

test('repeated hydration preserves the preview header and refreshes cloned welcome slots', () => {
  withIcons((document, icons) => {
    const header = document.getElementById('previewFileIcon');
    header.innerHTML = icons.renderFile({ category: 'pdf' });
    const fileIcon = header.firstElementChild;
    const welcome = document.getElementById('previewEmptyState').cloneNode(true);
    icons.setFileIconStyle('classic');
    icons.hydrate();
    assert.equal(header.firstElementChild, fileIcon);
    assert.equal(fileIcon.querySelector('use').getAttribute('href'), '#wsi-classic-pdf');

    document.getElementById('previewStage').replaceChildren(welcome);
    icons.hydrate(welcome);
    assert.equal(welcome.querySelector('use').getAttribute('href'), '#wsi-classic-hero-workspace');
  });
});
