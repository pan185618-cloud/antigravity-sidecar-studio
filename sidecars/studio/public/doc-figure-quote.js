(function (global) {
  'use strict';

  const MAX_EDGE = 1024;
  const CAPTION_RE = /^(figure|fig\.?|table|图|表)\s*[0-9a-zA-Z一二三四五六七八九十]/i;
  const t = (key, params, fallback = key) => global.WSI18n?.t(key, params) ?? fallback;
  const { apiFetch, escapeHtml } = global.WSShared;
  const icon = (name) => global.WSIcons?.render?.(name, { size: 12 }) || '';
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const makeBinder = () => {
    const offs = [];
    return {
      bind: (el, ev, fn, opt) => { el.addEventListener(ev, fn, opt); offs.push(() => el.removeEventListener(ev, fn, opt)); },
      clear: () => { while (offs.length) offs.pop()(); },
    };
  };

  function normText(raw, maxLen = 360) {
    const s = String(raw || '').replace(/\s+/g, ' ').trim();
    return !s ? '' : s.length > maxLen ? `${s.slice(0, maxLen - 1).trimEnd()}…` : s;
  }

  function buildQuoteText(cropFile, width, height, caption) {
    const head = t('figQuote.imageRef', { path: cropFile.path, width, height });
    const cap = normText(caption, 360);
    return cap ? `${head}\n${t('figQuote.captionLine', { caption: cap })}` : head;
  }

  async function exportCropAndUpload(sourceEl, sx, sy, sw, sh, opts = {}) {
    const { file, conversationId, getConversationId, getWorkspaceGen, page, showToast } = opts;
    try {
      const srcW = sourceEl.naturalWidth || sourceEl.width || 0, srcH = sourceEl.naturalHeight || sourceEl.height || 0;
      if (srcW <= 0 || srcH <= 0 || sw <= 0 || sh <= 0) throw new Error('Invalid image bounds');
      const cx = clamp(sx, 0, srcW - 1), cy = clamp(sy, 0, srcH - 1);
      const cw = clamp(sw, 1, srcW - cx), ch = clamp(sh, 1, srcH - cy);
      const ratio = Math.max(cw, ch) > MAX_EDGE ? MAX_EDGE / Math.max(cw, ch) : 1;
      const outCanvas = document.createElement('canvas');
      outCanvas.width = Math.max(1, Math.round(cw * ratio));
      outCanvas.height = Math.max(1, Math.round(ch * ratio));
      const ctx = outCanvas.getContext('2d');
      if (!ctx) throw new Error('Canvas 2D unavailable');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(sourceEl, cx, cy, cw, ch, 0, 0, outCanvas.width, outCanvas.height);
      const previewDataUrl = outCanvas.toDataURL('image/png');
      const comma = previewDataUrl.indexOf(',');
      const content = comma >= 0 ? previewDataUrl.slice(comma + 1) : previewDataUrl;
      const res = await apiFetch('/api/quote/crop', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourcePath: file.path, conversationId: getConversationId?.() || conversationId || '', workspaceGen: getWorkspaceGen?.(), page, content, encoding: 'base64' }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success || !data?.file?.path) {
        showToast?.(data?.error || t('figQuote.uploadHttpError', { status: res.status }), 2800);
        return null;
      }
      return { previewDataUrl, cropFile: data.file, resolvedConversationId: data.conversationId || '', width: outCanvas.width, height: outCanvas.height };
    } catch (err) {
      showToast?.(t('figQuote.captureFailed', { error: err?.message || String(err) }), 2800);
      return null;
    }
  }

  function attachDocxFigureQuotes(opts = {}) {
    const { containerEl, mountEl, file, conversationId, getConversationId, getWorkspaceGen, onQuoteRequest, onOpenCropInCanvas, showToast, isDead } = opts;
    if (!containerEl || !mountEl || !file?.path || typeof onQuoteRequest !== 'function') return () => {};

    const canCanvas = typeof onOpenCropInCanvas === 'function';
    const mkBtn = (act, ic, lbl, ttl) => `<button type="button" class="ws-docx-fig-btn" data-action="${act}" title="${escapeHtml(t(ttl))}">${icon(ic)}<span>${escapeHtml(t(lbl))}</span></button>`;
    const barEl = document.createElement('div');
    barEl.className = 'ws-docx-fig-bar is-hidden';
    barEl.style.position = 'fixed';
    barEl.innerHTML = mkBtn('quote', 'ui-quote', 'figQuote.annotateImg', 'figQuote.annotateImgTitle') + (canCanvas ? mkBtn('canvas', 'ui-edit', 'figQuote.openCanvas', 'figQuote.openCanvasTitle') : '');
    mountEl.appendChild(barEl);

    let activeImg = null, hideTimer = null, busy = false, dead = false;
    const { bind, clear: unbindAll } = makeBinder();
    const clearTimer = () => { if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; } };
    const isValidImg = (el) => {
      if (!el || el.tagName !== 'IMG' || !containerEl.contains(el) || el.naturalWidth < 32 || el.naturalHeight < 32) return false;
      const src = String(el.currentSrc || el.src || el.getAttribute('src') || '');
      if (!src.startsWith('blob:') && !src.startsWith('data:image/')) return false;
      const r = el.getBoundingClientRect();
      return r.width >= 36 && r.height >= 36;
    };
    const hideBar = () => {
      clearTimer();
      barEl.classList.add('is-hidden');
      if (activeImg) { activeImg.classList.remove('is-ws-fig-hovered'); activeImg = null; }
    };
    const scheduleHide = () => { clearTimer(); hideTimer = setTimeout(() => { if (!busy) hideBar(); }, 120); };

    const positionBar = () => {
      if (!activeImg || !containerEl.contains(activeImg)) return hideBar();
      const ir = activeImg.getBoundingClientRect(), mr = mountEl.getBoundingClientRect();
      if (ir.width < 36 || ir.height < 36 || ir.bottom <= mr.top + 8 || ir.top >= mr.bottom - 8 || ir.right <= mr.left + 8 || ir.left >= mr.right - 8) return hideBar();
      barEl.classList.remove('is-hidden');
      const br = barEl.getBoundingClientRect(), bw = br.width || 156, bh = br.height || 28;
      const minX = Math.max(6, mr.left + 6), maxX = Math.min(global.innerWidth - 6, mr.right - 6);
      const minY = Math.max(6, mr.top + 6), maxY = Math.min(global.innerHeight - 6, mr.bottom - 6);
      barEl.style.left = `${Math.round(clamp(Math.max(ir.left + 4, ir.right - bw - 8), minX, Math.max(minX, maxX - bw)))}px`;
      barEl.style.top = `${Math.round(clamp(ir.top + 8, minY, Math.max(minY, maxY - bh)))}px`;
    };

    const extractCaption = (img) => {
      const block = img.closest('figure, p');
      if (!block || !containerEl.contains(block)) return '';
      const own = block.querySelectorAll('img').length <= 1 ? normText(block.textContent, 400) : '';
      const step = (dir) => {
        const list = [];
        for (let i = 0, cur = block; i < 2; i += 1) {
          cur = dir > 0 ? cur.nextElementSibling : cur.previousElementSibling;
          if (!cur || cur.tagName === 'IMG' || cur.querySelector('img')) break;
          if (cur.tagName === 'P' || cur.tagName === 'FIGCAPTION') {
            const s = normText(cur.textContent, 400);
            if (s) list.push(s);
          }
        }
        return list;
      };
      const next = step(1), prev = step(-1);
      const hit = [own, ...next, ...prev].filter(Boolean).find((s) => CAPTION_RE.test(s));
      if (hit) return hit;
      return own && own.length <= 240 ? own : next[0] && next[0].length <= 240 ? next[0] : '';
    };

    const getFigIndex = (img) => {
      const all = Array.from(containerEl.querySelectorAll('img'));
      const i = all.filter(isValidImg).indexOf(img);
      return i >= 0 ? i + 1 : Math.max(1, all.indexOf(img) + 1);
    };

    bind(containerEl, 'mouseover', (e) => {
      const img = e.target?.closest?.('img');
      if (!isValidImg(img)) return;
      clearTimer();
      if (activeImg !== img) {
        if (activeImg) activeImg.classList.remove('is-ws-fig-hovered');
        activeImg = img;
        activeImg.classList.add('is-ws-fig-hovered');
      }
      positionBar();
    });
    bind(containerEl, 'mouseout', (e) => {
      if (!activeImg) return;
      const rel = e.relatedTarget;
      if (!rel || (rel !== activeImg && !barEl.contains(rel))) scheduleHide();
    });
    bind(barEl, 'mouseenter', clearTimer);
    bind(barEl, 'mouseleave', (e) => (e.relatedTarget === activeImg ? clearTimer() : scheduleHide()));
    bind(mountEl, 'scroll', () => { if (activeImg && !barEl.classList.contains('is-hidden')) positionBar(); }, { passive: true, capture: true });
    bind(global, 'resize', () => { if (activeImg && !barEl.classList.contains('is-hidden')) positionBar(); });
    bind(barEl, 'click', async (e) => {
      const btn = e.target?.closest?.('[data-action]');
      if (!btn || busy || !activeImg || dead || isDead?.()) return;
      e.preventDefault();
      e.stopPropagation();
      const target = activeImg, action = btn.dataset.action;
      busy = true;
      barEl.classList.add('is-busy');
      try {
        const res = await exportCropAndUpload(target, 0, 0, target.naturalWidth, target.naturalHeight, { file, conversationId, getConversationId, getWorkspaceGen, showToast });
        if (!res || dead || isDead?.()) return;
        if (action === 'canvas' && canCanvas) { hideBar(); onOpenCropInCanvas(res.cropFile); }
        else {
          const idx = getFigIndex(target), cap = extractCaption(target);
          hideBar();
          onQuoteRequest({ text: buildQuoteText(res.cropFile, res.width, res.height, cap), locationLabel: t('figQuote.docxLocation', { index: idx }), previewDataUrl: res.previewDataUrl, cropFile: res.cropFile, resolvedConversationId: res.resolvedConversationId });
        }
      } finally { busy = false; barEl.classList.remove('is-busy'); }
    });

    return () => { dead = true; hideBar(); unbindAll(); barEl.remove(); };
  }

  function createPdfRegionQuoteController(opts = {}) {
    const { stageEl, file, conversationId, getConversationId, getWorkspaceGen, onQuoteRequest, showToast, isDead } = opts;
    if (!stageEl || !file?.path || typeof onQuoteRequest !== 'function') return null;

    const buttonEl = document.createElement('button');
    buttonEl.type = 'button';
    buttonEl.className = 'ws-chip-btn';
    buttonEl.title = t('figQuote.pdfBoxTitle');
    buttonEl.innerHTML = `${icon('ui-quote')}<span>${escapeHtml(t('figQuote.pdfBoxBtn'))}</span>`;

    let active = false, busy = false, dead = false, drag = null;
    const { bind, clear: unbindAll } = makeBinder();

    const clearDrag = () => {
      if (!drag) return;
      global.removeEventListener('mousemove', drag.onMove, true);
      global.removeEventListener('mouseup', drag.onUp, true);
      drag.rectEl.remove();
      drag = null;
    };
    const setActive = (next, notify = false) => {
      active = Boolean(next);
      if (!active) clearDrag();
      buttonEl.classList.toggle('is-active', active);
      buttonEl.setAttribute('aria-pressed', active ? 'true' : 'false');
      stageEl.classList.toggle('is-pdf-crop-mode', active);
      if (active && notify) showToast?.(t('figQuote.pdfCropHint'), 2200);
    };

    const readBoxText = (pageEl, box) => {
      const parts = [], spans = pageEl.querySelectorAll('.textLayer span');
      for (let i = 0; i < spans.length; i += 1) {
        const sp = spans[i];
        if (sp.querySelector('span')) continue;
        const r = sp.getBoundingClientRect();
        if (r.width > 0 && r.height > 0 && r.right > box.left && r.left < box.right && r.bottom > box.top && r.top < box.bottom) {
          const s = (sp.textContent || '').trim();
          if (s) parts.push(s);
        }
      }
      return parts.join(' ');
    };

    bind(buttonEl, 'click', (e) => { e.preventDefault(); if (!dead && !isDead?.()) setActive(!active, true); });
    bind(global, 'keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (drag) { e.preventDefault(); e.stopPropagation(); clearDrag(); return; }
      if (active && !e.defaultPrevented && !global.document?.querySelector?.('.ws-modal-backdrop:not(.is-hidden)') && e.target?.tagName !== 'INPUT' && e.target?.tagName !== 'TEXTAREA' && !e.target?.isContentEditable) setActive(false);
    });
    bind(stageEl, 'mousedown', (e) => {
      if (!active || busy || e.button !== 0 || dead || isDead?.()) return;
      const pageEl = e.target?.closest?.('.page[data-page-number]');
      if (!pageEl || !stageEl.contains(pageEl)) return;
      const canvas = pageEl.querySelector('.canvasWrapper canvas') || pageEl.querySelector('canvas');
      const pr0 = pageEl.getBoundingClientRect();
      if (!canvas || !canvas.width || !canvas.height || pr0.width <= 0 || pr0.height <= 0) return;

      e.preventDefault();
      e.stopPropagation();
      global.getSelection?.()?.removeAllRanges?.();
      clearDrag();

      const sx0 = clamp(e.clientX - pr0.left, 0, pr0.width), sy0 = clamp(e.clientY - pr0.top, 0, pr0.height);
      const rectEl = document.createElement('div');
      rectEl.className = 'ws-pdf-crop-rect';
      rectEl.style.position = 'absolute';
      rectEl.style.pointerEvents = 'none';
      pageEl.appendChild(rectEl);

      const syncBox = (cx, cy) => {
        const pr = pageEl.getBoundingClientRect();
        const x1 = clamp(cx - pr.left, 0, pr.width), y1 = clamp(cy - pr.top, 0, pr.height);
        const rx = Math.min(sx0, x1), ry = Math.min(sy0, y1), rw = Math.abs(x1 - sx0), rh = Math.abs(y1 - sy0);
        rectEl.style.left = `${rx - (pageEl.clientLeft || 0)}px`;
        rectEl.style.top = `${ry - (pageEl.clientTop || 0)}px`;
        rectEl.style.width = `${rw}px`;
        rectEl.style.height = `${rh}px`;
        return { pr, rx, ry, rw, rh };
      };
      syncBox(e.clientX, e.clientY);

      const onMove = (ev) => { ev.preventDefault(); syncBox(ev.clientX, ev.clientY); };
      const onUp = async (ev) => {
        const { pr, rx, ry, rw, rh } = syncBox(ev.clientX, ev.clientY);
        clearDrag();
        if (rw < 12 || rh < 12 || pr.width <= 0 || pr.height <= 0 || busy || dead || isDead?.()) return;
        const scaleX = canvas.width / pr.width, scaleY = canvas.height / pr.height;
        const caption = readBoxText(pageEl, { left: pr.left + rx, top: pr.top + ry, right: pr.left + rx + rw, bottom: pr.top + ry + rh });
        const rawPage = Number(pageEl.dataset.pageNumber), page = rawPage > 0 ? rawPage : undefined;
        busy = true;
        try {
          const res = await exportCropAndUpload(
            canvas, Math.round(rx * scaleX), Math.round(ry * scaleY), Math.round(rw * scaleX), Math.round(rh * scaleY),
            { file, conversationId, getConversationId, getWorkspaceGen, page, showToast }
          );
          if (!res || dead || isDead?.()) return;
          onQuoteRequest({ text: buildQuoteText(res.cropFile, res.width, res.height, caption), locationLabel: t('figQuote.pdfPageRegion', { page: page || 1, x: Math.round(rx), y: Math.round(ry), w: Math.round(rw), h: Math.round(rh) }), previewDataUrl: res.previewDataUrl, cropFile: res.cropFile, resolvedConversationId: res.resolvedConversationId });
        } finally { busy = false; }
      };
      drag = { rectEl, onMove, onUp };
      global.addEventListener('mousemove', onMove, true);
      global.addEventListener('mouseup', onUp, true);
    });

    return {
      buttonEl,
      syncView: () => stageEl.classList.toggle('is-pdf-crop-mode', active),
      destroy: () => { dead = true; setActive(false); unbindAll(); buttonEl.remove(); },
    };
  }

  global.WSDocFigureQuote = { attachDocxFigureQuotes, createPdfRegionQuoteController };
})(window);
