import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { AnnotationsStore } from '../lib/annotations-store.mjs';

const { equal: eq, deepEqual: deq, ok, match, doesNotMatch } = assert;
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const R = (l, t, w, h) => ({ left: l, top: t, width: w, height: h, right: l + w, bottom: t + h });
const setR = (e, ...a) => { e.getBoundingClientRect = () => R(...a); };
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const prop = (o, k, v) => Object.defineProperty(o, k, { value: v, configurable: true });
const box = (e, s, c) => { prop(e, 'scrollHeight', s); prop(e, 'clientHeight', c); };
const okJ = (d) => ({ ok: true, json: async () => d }), okB = (a = [1, 2]) => ({ ok: true, arrayBuffer: async () => new Uint8Array(a).buffer });
const sh = (apiFetch) => ({ apiFetch, createHttpError: async () => new Error('e'), escapeHtml: String, readEditableDomText: (e) => e.textContent || '' });
const mkF = (n, category) => ({ path: `/tmp/${n}`, name: n, ext: `.${n.split('.')[1]}`, category });
const by = (a, id) => a.find((x) => x.id === id), noop = async () => {}, A = '/api/annotations';
const btn = (r, t, ex) => { const b = [...r.querySelectorAll('button')].find((x) => (ex ? x.textContent.trim() === t : x.textContent.includes(t))); ok(b, t); b.click(); };
const mkR = (d, n, s, e) => { const r = d.createRange(); r.setStart(n, s); r.setEnd(n, e); return r; };
async function withDom(body, fn) {
  const { window: w } = new JSDOM(`<!doctype html><body>${body || '<div id="previewToolbar"></div><div id="previewStage"></div>'}</body>`, { url: 'http://127.0.0.1/', runScripts: 'outside-only' });
  Object.assign(w, { requestAnimationFrame: (f) => setTimeout(f, 0), cancelAnimationFrame: clearTimeout, ResizeObserver: class { observe() {} disconnect() {} }, WSI18n: { t: (k) => k }, WSIcons: { render: () => '<svg></svg>' } });
  const d = w.document, $ = (id) => d.getElementById(id), q = (s, r = d) => r.querySelector(s), el = (t, tx) => Object.assign(d.createElement(t), tx ? { textContent: tx } : {});
  try { await fn(w, d, $, q, $('previewStage'), $('previewToolbar'), el, (p) => w.eval(read(`public/${p}`))); } finally { w.close(); }
}

test('Backend API & Store', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ws-a-')), dir = join(tmp, 'd'), docA = join(tmp, 'a.docx'), tok = 't1', prev = {};
  for (const [k, v] of [['LS_ADDRESS', '127.0.0.1:59999'], ['CSRF_TOKEN', 'c'], ['SIDECAR_WEB_PORT', '0'], ['SIDECAR_UI_TOKEN', tok]]) {
    const fk = `ANTIGRAVITY_${k}`; prev[fk] = process.env[fk]; process.env[fk] = v;
  }
  const { createStudioServer, loadSdk } = await import('../server.mjs'), { SidecarApp, Response } = await loadSdk();
  const srv = createStudioServer({ SidecarApp, Response, appDataDir: tmp, dataDir: dir, cacheDir: join(tmp, 'c') });
  try {
    const base = `http://127.0.0.1:${(await srv.app.run()).address().port}`, sf = srv.annotationsStore.getFilePath(), fin = Number.isFinite;
    const pR = (u, b, a = 1) => fetch(base + u, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(a ? { 'X-Sidecar-Token': tok } : {}) }, body: b });
    const p = (u, o, a = 1) => pR(u, JSON.stringify(o), a), pJ = async (u, o) => (await p(u, o)).json();
    const getItems = async () => (await (await fetch(`${base}${A}?path=${encodeURIComponent(docA)}`)).json()).items;
    const it = (o) => ({ filePath: docA, category: 'docx', ...o });

    deq([await getItems(), existsSync(sf)], [[], false]);
    for (const ep of [A, `${A}/update`, `${A}/mark-sent`, `${A}/delete`]) eq((await p(ep, {}, 0)).status, 401, ep);
    eq(existsSync(sf), false);

    const { item: i1 } = await pJ(A, it({ id: 'a1', text: 'C1', comment: 'I', status: 'staged', anchor: { kind: 'docx', paraIndex: 1 } }));
    const { item: i2 } = await pJ(A, it({ id: 'a2', text: 'C2', comment: 'S', status: 'sent' }));
    const { item: i1b } = await pJ(A, it({ id: 'a1', text: 'C1', comment: 'U', status: 'staged' }));
    deq([i1.status, i1.sentAt, i2.status, fin(i2.sentAt), i1b.createdAt, i1b.comment], ['staged', null, 'sent', true, i1.createdAt, 'U']);
    eq((await pJ(`${A}/update`, { id: 'a1', patch: { comment: 'E' } })).item.comment, 'E');
    const ms = await pJ(`${A}/mark-sent`, { ids: ['a1'] });
    deq([ms.items[0].status, fin(ms.items[0].sentAt), (await pJ(`${A}/update`, { id: 'a2', patch: { status: 'resolved' } })).item.status], ['sent', true, 'resolved']);
    const s2 = new AnnotationsStore({ dataDir: dir }), list = s2.listByFile(docA);
    deq([list.length, by(list, 'a1').comment, by(list, 'a1').status, by(list, 'a2').status], [2, 'E', 'sent', 'resolved']);
    eq((await p(`${A}/delete`, { id: 'a2' })).status, 200); eq(s2.listByFile(docA).length, 1);
    eq((await pJ(`${A}/delete`, { filePath: docA })).removedCount, 1); eq(s2.listByFile(docA).length, 0);
    const fJ = JSON.stringify(docA);
    for (const r of [`{"filePath":${fJ},"text":"x","__proto__":{"p":1}}`, `{"filePath":${fJ},"text":"x","anchor":{"__proto__":{"p":1}}}`]) eq((await pR(A, r)).status, 400);
    eq(({}).p, undefined); writeFileSync(sf, '{bad', 'utf8');
    deq([new AnnotationsStore({ dataDir: dir }).listByFile(docA), await getItems()], [[], []]);
  } finally {
    await srv.close();
    for (const [k, v] of Object.entries(prev)) v === undefined ? delete process.env[k] : (process.env[k] = v);
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('Req 1 (PDF)', () => withDom('', async (w, d, $, q, st, tb, el, load) => {
  const ev = [], okP = () => ({ promise: Promise.resolve(), cancel() {} });
  d.addEventListener('ws-pdf-page-rendered', (e) => ev.push(e.detail));
  w.WSShared = sh(async () => okB()); w.HTMLCanvasElement.prototype.getContext = () => ({});
  w.IntersectionObserver = class { constructor(cb) { this.cb = cb; } observe(e) { if (+e.dataset.pageNumber === 3) this.cb([{ isIntersecting: true, target: e }]); } disconnect() {} };
  w.pdfjsLib = {
    GlobalWorkerOptions: {},
    getDocument: () => ({ destroy: noop, promise: Promise.resolve({ numPages: 5, destroy: noop, getOutline: noop, getPage: async (n) => ({ getViewport: ({ scale: s }) => ({ width: 600 * s, height: 800 * s }), render: okP, getTextContent: async () => ({ items: [{ str: `P${n} text` }] }) }) }) }),
    renderTextLayer: ({ textContentSource: t, container: c }) => { const s = el('span', t.items[0].str); setR(s, 10, 40, 220, 18); c.appendChild(s); return okP(); },
  };
  load('previewers/pdf-viewer.js');
  const ctrl = await w.WSModules.mountPdfUrl({ url: '/s?p=d.pdf', stageEl: st, toolbarEl: tb, prevState: { scrollRatio: 0.45 } });
  await tick(); eq(ctrl.getState().page, 3); ok(ev.some((x) => x.page === 3 && x.textLayer));
  setR(q('.ws-pdf-scroll', st), 0, 0, 620, 700);
  st.querySelectorAll('.page[data-page-number]').forEach((b) => setR(b, 0, (+b.dataset.pageNumber - 3) * 812, 600, 800));
  deq([...ctrl.getVisibleTextSnippets()], ['P3 text']);
  btn(tb, '+', 1); await tick(); eq(ctrl.getState().page, 3); ctrl.destroy();
}));

test('Req 1 (Word)', () => withDom('', async (w, d, $, _q, st, tb, el, load) => {
  const ev = [], paras = ['P0', 'P1', 'Gamma target', 'P3']; let fig = 0;
  d.addEventListener('ws-doc-rendered', (e) => ev.push(e.detail));
  const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paras.map((s) => `<w:p><w:r><w:t>${s}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`;
  w.WSShared = sh(async (u) => (u.includes('/doc/convert') ? okJ({ mode: 'pdf', pdfUrl: '/f.pdf', engine: 'cache' }) : okB([80, 75])));
  w.JSZip = { loadAsync: async () => ({ file: (p) => (p === 'word/document.xml' ? { async: async () => xml } : null), generateAsync: async () => new Uint8Array([80, 75]) }) };
  w.docx = { renderAsync: async (_b, b) => { const a = el('article'); paras.forEach((t, i) => { const p = el('p', t); p.getBoundingClientRect = () => R(0, i * 200 - st.scrollTop, 500, 180); a.appendChild(p); }); a.appendChild(Object.assign(el('img'), { src: 'data:image/png;base64,AA==' })); b.appendChild(a); } };
  w.WSDocFigureQuote = { attachDocxFigureQuotes: () => (fig++, noop) };
  w.WSModules = { mountPdfUrl: async ({ toolbarEl: t, extraToolbarRight: ex }) => { if (ex) t.appendChild(ex); return { getState: () => ({ page: 2, numPages: 3, scrollRatio: 0.6 }), getVisibleTextSnippets: () => ['Gamma target'], goToPage: noop, destroy: noop }; } };
  load('previewers/docx-viewer.js'); box(st, 1200, 400); setR(st, 0, 0, 600, 400);
  const ctrl = await w.WSModules.renderDocxPreview({ file: mkF('a.docx', 'docx'), stageEl: st, toolbarEl: tb, capabilities: { libreoffice: true }, onSaveFile: noop });
  ok(ev.some((x) => x.category === 'docx' && x.mode === 'native' && !x.editMode));
  st.scrollTop = 400; eq(ctrl.getAnchorInfo().paraIndex, 2); btn(tb, 'viewer.edit'); await tick();
  deq([ctrl.getState().editMode, Math.abs(st.scrollTop - 400) <= 5, fig >= 2], [true, true, true]);
  const p2 = st.querySelectorAll('article > p')[2]; eq(p2.contentEditable, 'true');
  deq([ctrl.selectionAnchor(mkR(d, p2.firstChild, 0, 5)).paraIndex, ctrl.jumpToAnchor({ paraIndex: 3 }), st.scrollTop > 400], [2, true, true]);
  btn(tb, 'viewer.highFidelityPdf', 1); await tick(); eq(ctrl.getState().viewMode, 'pdf');
  st.scrollTop = 0; btn(tb, 'docx.layout', 1); await tick();
  deq([ctrl.getState().viewMode, st.scrollTop >= 350 && st.scrollTop <= 420], ['native', true]); ctrl.destroy();
}));

test('Req 1 (Text)', () => withDom('', async (w, d, $, q, st, tb, _e, load) => {
  const ev = []; d.addEventListener('ws-doc-rendered', (e) => ev.push(e.detail));
  w.WSShared = sh(async () => ({ ok: true, headers: new Headers(), text: async () => 'L\n'.repeat(80) }));
  load('previewers/text-viewer.js'); box(st, 1200, 200);
  const ctrl = await w.WSModules.renderTextOrImagePreview({ file: mkF('n.txt', 'text'), stageEl: st, toolbarEl: tb, onSaveFile: noop });
  ok(ev.some((e) => e.category === 'text')); st.scrollTop = 500; btn(tb, 'text.liveEdit');
  const ta = q('.ws-text-editor', st); box(ta, 2200, 200); await tick(); eq(ta.scrollTop, 1000); ctrl.destroy();
}));

test('Req 2', () => withDom('<input id="out" value="out"><div id="previewStage"><div id="ce" contenteditable="true">Edit Word</div><textarea class="ws-md-block-editor" id="ed">A target B</textarea></div><div id="quoteFab"><button id="quoteFabBtn"></button></div>', (w, d, $) => {
  const src = read('public/app.js');
  match(src, /\$\('quoteFabBtn'\)\.addEventListener\('mousedown',\s*\(e\)\s*=>\s*e\.preventDefault\(\)\)/);
  const m = src.match(/function checkPreviewSelection\(\)\s*\{[\s\S]*?\n  \}/); ok(m);
  let open = false; const setO = (v) => () => (open = v);
  const run = new Function('c', `with(c){let selectedQuoteText='',selectedPrefix='',selectedSuffix='',selectedAnchor=null;${m[0]};checkPreviewSelection();return [selectedQuoteText,selectedPrefix,selectedSuffix];}`);
  const go = () => run({ global: w, document: d, $, state: { activeFile: mkF('a.md', 'markdown'), activeController: { getAnchorInfo: () => ({ kind: 'text' }) } }, quoteFab: $('quoteFab'), isMotionOverlayOpen: () => open, motionOpen: setO(true), motionClose: setO(false), hideQuoteFab: setO(false), lastPointerPos: { x: 90, y: 90 } });
  const ed = $('ed'); ed.focus(); ed.setSelectionRange(2, 8); deq([go(), open], [['target', 'A ', ' B'], true]);
  open = false; const ce = $('ce'); prop(ce, 'isContentEditable', true); prop(d, 'activeElement', ce);
  const rg = mkR(d, ce.firstChild, 5, 9); setR(rg, 20, 80, 100, 18);
  w.getSelection = () => ({ isCollapsed: false, rangeCount: 1, anchorNode: ce.firstChild, getRangeAt: () => rg, toString: () => 'Word' });
  deq([go()[0], open], ['Word', true]);
  const out = $('out'); prop(d, 'activeElement', out); out.setSelectionRange(0, 3); go(); eq(open, false);
}));

test('Req 3', () => withDom('<div id="fileAnnotationsPane" class="is-hidden"></div><div id="wsAnnotationCard" class="is-hidden"></div><div id="previewStage"></div>', async (w, d, $, q, st, _t, _e, load) => {
  const css = read('public/annotations.css');
  match(css, /\.ws-hl-layer\s*\{[^}]*z-index:\s*1;/); match(css, /\.ws-hl-rect\s*\{[^}]*pointer-events:\s*none;/); doesNotMatch(css, /\.ws-hl-rect[^}]*:hover/);
  const hlReg = new Map(), s1 = '[data-ann-id="p1"]', s2 = '[data-ann-id="p2"]';
  w.CSS = { highlights: hlReg, escape: String }; w.Highlight = class { constructor(...r) { this.ranges = r; } };
  load('inline-highlights.js'); load('annotations-panel.js');
  const hl = w.WSInlineHighlights, P = w.WSAnnotationsPanel;
  st.innerHTML = '<article class="ws-docx-native-content"><p>L1. AB. T1.</p><p>L2. <span>A</span><span>B</span>. T2.</p></article>';
  const before = st.innerHTML, rg = hl.findTextRange(st.firstElementChild, { text: 'AB', prefix: 'L2.', suffix: '. T2.' });
  deq([rg.toString(), rg.startContainer.parentElement.tagName], ['AB', 'SPAN']);
  hl.setAnnotations('/tmp/d.docx', [{ id: 'd1', text: 'AB', prefix: 'L2.', suffix: '. T2.', status: 'staged', comment: 'N1' }, { id: 'd2', text: 'L1.', status: 'sent', comment: 'N2' }]);
  deq([st.innerHTML, hlReg.get('ws-quote-staged').ranges.length, hlReg.get('ws-quote-sent').ranges.length], [before, 1, 1]);

  st.innerHTML = '<div class="page" data-page-number="1"><div class="textLayer"><span>PDF hit</span></div></div><div class="page" data-page-number="2"><div>Stub</div></div>';
  setR(q('[data-page-number="1"]', st), 0, 0, 600, 800); w.Range.prototype.getClientRects = () => [R(40, 60, 160, 18)];
  const pdf = mkF('a.pdf', 'pdf'), db = [
    { id: 'p1', filePath: pdf.path, text: 'PDF hit', comment: 'O1', status: 'staged', anchor: { kind: 'pdf', page: 1 } },
    { id: 'p2', filePath: pdf.path, text: 'Miss p2', comment: 'O2', status: 'staged', anchor: { kind: 'pdf', page: 2 } },
  ], calls = { u: [], r: [] }, clone = () => db.map((x) => ({ ...x })), okR = (o) => okJ({ success: true, ...o });
  w.WSStudioBridge = { getState: () => ({ activeFile: pdf, stagedComments: clone() }), updateStagedCommentById: (i, c) => calls.u.push([i, c]), removeStagedCommentById: (i) => calls.r.push(i), showToast: noop };
  w.WSShared = sh(async (u, o) => {
    if (u.startsWith(`${A}?`)) return okR({ items: clone() });
    const b = JSON.parse(o.body), h = u === `${A}/update` && by(db, b.id);
    return h ? (Object.assign(h, b.patch), okR({ item: { ...h } })) : okR();
  });
  await P.onFileOpened(pdf); P.setActiveTab('file');
  deq([hl.getMatchMap().p1, hl.getMatchMap().p2, q(`${s2} .ws-ann-unmatched`)], [true, undefined, null]);

  setR(q(`.ws-hl-rect${s1}`, st), 40, 60, 160, 18); eq(hl.hitTest(39, 65)?.item.id, 'p1');
  w.getSelection = () => ({ isCollapsed: true });
  const mEv = (t) => st.dispatchEvent(new w.MouseEvent(t, { bubbles: true, clientX: 50, clientY: 65 }));
  mEv('click'); eq($('wsAnnotationCard').classList.contains('is-hidden'), false);
  mEv('mousemove'); await tick(); eq(st.classList.contains('ws-stage-hl-pointer'), true);

  const p2 = q('[data-page-number="2"]', st); p2.innerHTML = '<div class="textLayer"><span>New</span></div>'; setR(p2, 0, 820, 600, 800);
  d.dispatchEvent(new w.CustomEvent('ws-pdf-page-rendered', { detail: { page: 2, pageEl: p2, textLayer: q('.textLayer', p2) } }));
  deq([hl.getMatchMap().p2, Boolean(q(`${s2} .ws-ann-unmatched`))], [false, true]);

  const card = q(`.ws-ann-item${s1}`), ta = q('.ws-ann-comment', card);
  ta.value = 'New'; ta.dispatchEvent(new w.Event('input', { bubbles: true })); btn(card, 'ann.saveComment'); await tick();
  deq([by(db, 'p1').comment, calls.u], ['New', [['p1', 'New']]]);
  btn(q(`.ws-ann-item${s1}`), 'ann.resolve'); await tick();
  deq([by(db, 'p1').status, q(`.ws-hl-rect${s1}`, st), calls.r.includes('p1')], ['resolved', null, true]);
}));
