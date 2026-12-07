(function (global) {
  'use strict';

  const doc = global.document;
  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT', 'SELECT', 'BUTTON', 'SVG']);
  const SKIP_SEL = '.ws-docx-fig-bar,.ws-hl-layer,.ws-ann-card,.ws-ln,.ws-md-code-scrollbar,.ws-md-outline,.katex-mathml';
  const BLOCK_TAGS = new Set(['P', 'DIV', 'LI', 'TR', 'TD', 'TH', 'PRE', 'BLOCKQUOTE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER']);
  const CTX_SEL = 'p,li,div,td,th,pre,h1,h2,h3,h4,h5,h6,blockquote,section,article';
  const CONTENT_SEL = '.ws-docx-native-content,.ws-reader-paper,.ws-md-body,.ws-code-table';

  let currentFilePath = '', annotations = [], matchedRanges = [], matchMap = Object.create(null);
  let activeFlashId = '', activeFlashTimer = null, pendingFlashId = '', refreshTimer = null, hoverRaf = 0;

  const normSpace = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const getStage = () => doc.getElementById('previewStage');
  const cssEsc = (s) => (global.CSS?.escape ? global.CSS.escape(s) : String(s).replace(/["\\]/g, '\\$&'));
  const hasCustomHl = () => Boolean(global.CSS?.highlights && typeof global.Highlight === 'function');
  const activeItems = () => annotations.filter((a) => a && a.status !== 'resolved' && normSpace(a.text));
  const notifyMatches = () => global.WSAnnotationsPanel?.onMatchMapUpdated?.({ ...matchMap });

  function extractRangeContext(range, root) {
    try {
      const n = range.commonAncestorContainer;
      const el = n?.nodeType === 1 ? n : n?.parentElement;
      const blk = el?.closest?.(CTX_SEL);
      const scope = blk && root?.contains(blk) ? blk : (root || doc.body);
      const preR = doc.createRange();
      preR.selectNodeContents(scope);
      preR.setEnd(range.startContainer, range.startOffset);
      const sufR = doc.createRange();
      sufR.selectNodeContents(scope);
      sufR.setStart(range.endContainer, range.endOffset);
      return { prefix: preR.toString().slice(-60), suffix: sufR.toString().slice(0, 60) };
    } catch { return { prefix: '', suffix: '' }; }
  }

  function closestBlock(node, rootEl) {
    let cur = node?.nodeType === 1 ? node : node?.parentElement;
    while (cur && cur !== rootEl) {
      if (BLOCK_TAGS.has(cur.tagName)) return cur;
      cur = cur.parentElement;
    }
    return rootEl;
  }

  function isSkipped(textNode, rootEl) {
    let cur = textNode.parentElement;
    if (!cur || !rootEl.contains(cur)) return true;
    while (cur && cur !== rootEl) {
      if (SKIP_TAGS.has(cur.tagName) || cur.matches?.(SKIP_SEL)) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  function buildTextIndex(rootEl) {
    const chars = [], nodes = [], offsets = [], blocks = [];
    let lastBlock = null, prevSpace = true, node;
    const walker = doc.createTreeWalker(rootEl, global.NodeFilter ? global.NodeFilter.SHOW_TEXT : 4);
    while ((node = walker.nextNode())) {
      const val = node.nodeValue || '';
      if (!val || isSkipped(node, rootEl)) continue;
      const blk = closestBlock(node, rootEl);
      if (lastBlock && blk !== lastBlock && !prevSpace && chars.length) {
        chars.push(' '); nodes.push(node); offsets.push(0); blocks.push(blk); prevSpace = true;
      }
      lastBlock = blk;
      for (let i = 0; i < val.length; i++) {
        const ch = val[i];
        if (/\s/.test(ch)) {
          if (prevSpace) continue;
          chars.push(' '); nodes.push(node); offsets.push(i); blocks.push(blk); prevSpace = true;
        } else {
          chars.push(ch); nodes.push(node); offsets.push(i); blocks.push(blk); prevSpace = false;
        }
      }
    }
    while (chars.length && chars[chars.length - 1] === ' ') {
      chars.pop(); nodes.pop(); offsets.pop(); blocks.pop();
    }
    return { norm: chars.join(''), nodes, offsets, blocks };
  }

  function scoreMatch(idx, len, index, item, paras) {
    let score = 0;
    const { norm } = index;
    const pre = normSpace(item?.prefix), suf = normSpace(item?.suffix);
    if (pre) {
      const before = norm.slice(Math.max(0, idx - pre.length - 4), idx).trimEnd();
      if (before.endsWith(pre.slice(-48))) score += 100;
      else if (before.endsWith(pre.slice(-16))) score += 45;
    }
    if (suf) {
      const after = norm.slice(idx + len, idx + len + suf.length + 4).trimStart();
      if (after.startsWith(suf.slice(0, 48))) score += 100;
      else if (after.startsWith(suf.slice(0, 16))) score += 45;
    }
    const anc = item?.anchor;
    if (anc && Number.isInteger(anc.paraIndex) && anc.paraIndex >= 0 && paras.length) {
      const blk = index.blocks[idx];
      const pEl = blk?.tagName === 'P' ? blk : blk?.closest?.('p');
      const pIdx = pEl ? paras.indexOf(pEl) : -1;
      if (pIdx >= 0) score += pIdx === anc.paraIndex ? 60 : Math.max(0, 30 - Math.abs(pIdx - anc.paraIndex) * 5);
    }
    if (anc && Number.isFinite(anc.scrollRatio) && norm.length) {
      score += Math.max(0, 20 - Math.abs(idx / norm.length - anc.scrollRatio) * 20);
    }
    return score;
  }

  function makeRange(index, s, e) {
    if (s < 0 || e <= s || e > index.nodes.length) return null;
    const sn = index.nodes[s], en = index.nodes[e - 1];
    try {
      const r = doc.createRange();
      r.setStart(sn, index.offsets[s]);
      r.setEnd(en, Math.min((en.nodeValue || '').length, index.offsets[e - 1] + 1));
      return r;
    } catch { return null; }
  }

  function findTextRange(rootEl, item, cachedIndex = null, cachedParas = null) {
    if (!rootEl || !item?.text) return null;
    const needle = normSpace(item.text);
    if (!needle) return null;
    const index = cachedIndex || buildTextIndex(rootEl);
    if (!index.norm || index.norm.length < needle.length) return null;
    const hits = [];
    let pos = index.norm.indexOf(needle, 0);
    while (pos !== -1 && hits.length < 500) {
      hits.push(pos);
      pos = index.norm.indexOf(needle, pos + Math.max(1, Math.min(needle.length, 4)));
    }
    if (!hits.length) return null;
    if (hits.length === 1) return makeRange(index, hits[0], hits[0] + needle.length);
    const paras = cachedParas || Array.from(rootEl.querySelectorAll('p'));
    let best = hits[0], bestSc = -1;
    for (const h of hits) {
      const sc = scoreMatch(h, needle.length, index, item, paras);
      if (sc > bestSc) { bestSc = sc; best = h; }
    }
    return makeRange(index, best, best + needle.length);
  }

  function clearCustomHl() {
    if (!global.CSS?.highlights) return;
    try {
      for (const k of ['ws-quote-staged', 'ws-quote-sent', 'ws-quote-active']) global.CSS.highlights.delete(k);
    } catch {}
  }

  function clearLayers(scope = getStage()) {
    scope?.querySelectorAll('.ws-hl-layer').forEach((el) => el.remove());
  }

  function appendRects(layer, hostRect, range, item) {
    const rects = range.getClientRects?.() || [];
    const cls = item.id === activeFlashId ? 'is-active' : item.status === 'sent' ? 'is-sent' : 'is-staged';
    const hint = global.WSI18n?.t?.('ann.clickHint') || 'Click to view or edit note';
    let added = 0;
    for (const r of rects) {
      if (r.width < 1 || r.height < 1) continue;
      const box = doc.createElement('div');
      box.className = `ws-hl-rect ${cls}`;
      box.dataset.annId = item.id;
      box.title = item.comment || hint;
      box.style.cssText = `left:${r.left - hostRect.left}px;top:${r.top - hostRect.top}px;width:${r.width}px;height:${r.height}px`;
      layer.appendChild(box);
      added++;
    }
    return added > 0;
  }

  function renderPdfPage(pageEl, textLayer, pageNum) {
    if (!pageEl || !textLayer) return;
    pageEl.querySelector(':scope > .ws-hl-layer')?.remove();
    const active = activeItems();
    if (!active.length) return;
    const index = buildTextIndex(textLayer);
    if (!index.norm) return;
    const pageRect = pageEl.getBoundingClientRect();
    const layer = doc.createElement('div');
    layer.className = 'ws-hl-layer';
    let count = 0;
    for (const item of active) {
      const tp = item.anchor?.page;
      if (Number.isInteger(tp) && tp > 0 && tp !== pageNum) continue;
      const range = findTextRange(textLayer, item, index, []);
      if (!range) {
        if (Number.isInteger(tp) && tp === pageNum) matchMap[item.id] = false;
        continue;
      }
      matchMap[item.id] = true;
      if (appendRects(layer, pageRect, range, item)) count++;
    }
    if (count > 0) pageEl.appendChild(layer);
    if (pendingFlashId && layer.querySelector(`[data-ann-id="${cssEsc(pendingFlashId)}"]`)) {
      const id = pendingFlashId; pendingFlashId = ''; flashAnnotation(id);
    }
  }

  function applyCustomHl() {
    clearCustomHl();
    if (!hasCustomHl()) return false;
    const groups = { staged: [], sent: [], active: [] };
    for (const { item, range } of matchedRanges) {
      groups[item.id === activeFlashId ? 'active' : item.status === 'sent' ? 'sent' : 'staged'].push(range);
    }
    try {
      for (const k of ['staged', 'sent', 'active']) {
        if (groups[k].length) global.CSS.highlights.set(`ws-quote-${k}`, new global.Highlight(...groups[k]));
      }
      return true;
    } catch { return false; }
  }

  function renderFallback(contentRoot) {
    clearLayers();
    if (!matchedRanges.length || contentRoot.isContentEditable || contentRoot.querySelector('[contenteditable="true"]')) return;
    const stage = getStage();
    if (!stage) return;
    const host = contentRoot.offsetParent === stage ? stage : contentRoot;
    if (global.getComputedStyle?.(host)?.position === 'static') host.style.position = 'relative';
    const hostRect = host.getBoundingClientRect();
    const layer = doc.createElement('div');
    layer.className = 'ws-hl-layer';
    for (const { item, range } of matchedRanges) appendRects(layer, hostRect, range, item);
    if (layer.childElementCount) host.appendChild(layer);
  }

  function refresh() {
    const stage = getStage();
    matchedRanges = [];
    matchMap = Object.create(null);
    const active = activeItems();
    if (!stage || !active.length) { clearCustomHl(); clearLayers(stage); notifyMatches(); return; }

    const pdfPages = stage.querySelectorAll('.page[data-page-number], .ws-pdf-page');
    if (pdfPages.length) {
      clearCustomHl();
      const renderedPages = new Set();
      const targets = [];
      pdfPages.forEach((pEl) => {
        const tl = pEl.querySelector('.textLayer');
        const pNum = Number(pEl.dataset.pageNumber || pEl.dataset.page || 0);
        if (tl && (tl.childNodes.length > 0 || normSpace(tl.textContent))) {
          if (pNum > 0) renderedPages.add(pNum);
          targets.push([pEl, tl, pNum]);
        }
      });
      for (const item of active) {
        const tp = item.anchor?.page;
        if (Number.isInteger(tp) && tp > 0 && !renderedPages.has(tp)) continue;
        matchMap[item.id] = false;
      }
      for (const [pEl, tl, pNum] of targets) renderPdfPage(pEl, tl, pNum);
      notifyMatches();
      return;
    }

    for (const item of active) matchMap[item.id] = false;
    clearLayers(stage);
    const contentRoot = stage.querySelector(CONTENT_SEL) || stage;
    const index = buildTextIndex(contentRoot);
    const paras = Array.from(contentRoot.querySelectorAll('p'));
    for (const item of active) {
      const range = findTextRange(contentRoot, item, index, paras);
      if (range) { matchMap[item.id] = true; matchedRanges.push({ item, range }); }
    }
    if (!applyCustomHl()) renderFallback(contentRoot);
    notifyMatches();
  }

  function scheduleRefresh(delay = 40) {
    if (refreshTimer) global.clearTimeout(refreshTimer);
    refreshTimer = global.setTimeout(() => { refreshTimer = null; refresh(); }, delay);
  }

  function setAnnotations(filePath, items) {
    currentFilePath = String(filePath || '');
    annotations = Array.isArray(items) ? items.slice() : [];
    refresh();
  }

  function clear() {
    currentFilePath = ''; annotations = []; matchedRanges = []; matchMap = Object.create(null);
    activeFlashId = ''; pendingFlashId = '';
    clearCustomHl(); clearLayers(); notifyMatches();
  }

  function hitTest(x, y) {
    for (let i = matchedRanges.length - 1; i >= 0; i--) {
      const entry = matchedRanges[i];
      for (const r of (entry.range.getClientRects?.() || [])) {
        if (r.width >= 1 && r.height >= 1 && x >= r.left - 2 && x <= r.right + 2 && y >= r.top - 2 && y <= r.bottom + 2) {
          return { item: entry.item, rect: r };
        }
      }
    }
    const rects = getStage()?.querySelectorAll('.ws-hl-rect[data-ann-id]') || [];
    for (let i = rects.length - 1; i >= 0; i--) {
      const el = rects[i];
      const r = el.getBoundingClientRect?.();
      if (r && r.width >= 1 && r.height >= 1 && x >= r.left - 2 && x <= r.right + 2 && y >= r.top - 2 && y <= r.bottom + 2) {
        const item = annotations.find((a) => a.id === el.dataset.annId);
        if (item) return { item, rect: r };
      }
    }
    return null;
  }

  function flashAnnotation(id) {
    if (!id) return false;
    const behavior = doc.documentElement?.dataset?.motion === 'reduced' ? 'auto' : 'smooth';
    const stage = getStage();
    const setFlash = (tid) => {
      activeFlashId = tid;
      if (activeFlashTimer) global.clearTimeout(activeFlashTimer);
      if (matchedRanges.length) applyCustomHl();
      stage?.querySelectorAll('.ws-hl-rect').forEach((el) => el.classList.toggle('is-active', el.dataset.annId === tid));
      activeFlashTimer = global.setTimeout(() => {
        activeFlashId = ''; activeFlashTimer = null;
        if (matchedRanges.length) applyCustomHl();
        stage?.querySelectorAll('.ws-hl-rect.is-active').forEach((el) => el.classList.remove('is-active'));
      }, 1600);
    };
    const hitRange = matchedRanges.find((m) => m.item.id === id);
    if (hitRange) {
      const n = hitRange.range.startContainer;
      (n.nodeType === 1 ? n : n.parentElement)?.scrollIntoView?.({ block: 'center', behavior });
      setFlash(id);
      return true;
    }
    const rectEl = stage?.querySelector(`.ws-hl-rect[data-ann-id="${cssEsc(id)}"]`);
    if (rectEl) { rectEl.scrollIntoView?.({ block: 'center', behavior }); setFlash(id); return true; }
    const item = annotations.find((a) => a.id === id);
    if (item?.anchor) {
      pendingFlashId = id;
      if (global.WSStudioBridge?.getActiveController?.()?.jumpToAnchor?.(item.anchor)) {
        scheduleRefresh(180);
        return true;
      }
    }
    return false;
  }

  function bindEvents() {
    doc.addEventListener('ws-doc-rendered', () => scheduleRefresh(40));
    doc.addEventListener('ws-pdf-page-rendered', (e) => {
      const d = e?.detail;
      if (!d?.pageEl || !d?.textLayer) return;
      renderPdfPage(d.pageEl, d.textLayer, Number(d.page || 0));
      notifyMatches();
    });
    const stage = getStage();
    if (!stage) return;
    stage.addEventListener('input', () => { if (annotations.length) scheduleRefresh(220); });
    stage.addEventListener('click', (e) => {
      if (!annotations.length || e.target.closest?.('#wsAnnotationCard,button,a,input,textarea,select,.ws-docx-fig-bar')) return;
      const sel = global.getSelection?.();
      if (sel && !sel.isCollapsed) return;
      const rectEl = e.target.closest?.('.ws-hl-rect[data-ann-id]');
      if (rectEl) {
        const item = annotations.find((a) => a.id === rectEl.dataset.annId);
        if (item) global.WSAnnotationsPanel?.openCard?.(item, rectEl.getBoundingClientRect());
        return;
      }
      const hit = hitTest(e.clientX, e.clientY);
      if (hit) global.WSAnnotationsPanel?.openCard?.(hit.item, hit.rect);
    });
    stage.addEventListener('mousemove', (e) => {
      if (!annotations.length || hoverRaf) return;
      const { clientX, clientY, target } = e;
      hoverRaf = global.requestAnimationFrame?.(() => {
        hoverRaf = 0;
        const editable = Boolean(target?.closest?.('textarea,input,[contenteditable="true"]'));
        stage.classList.toggle('ws-stage-hl-pointer', !editable && Boolean(hitTest(clientX, clientY)));
      }) || 0;
    });
  }

  global.WSInlineHighlights = {
    setAnnotations, refresh, flashAnnotation, clear, hitTest,
    getMatchMap: () => ({ ...matchMap }),
    getFilePath: () => currentFilePath,
    findTextRange, extractRangeContext,
  };
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', bindEvents, { once: true });
  else bindEvents();
})(window);
