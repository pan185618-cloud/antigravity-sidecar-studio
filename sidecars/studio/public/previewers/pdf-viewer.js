(function (global) {
  'use strict';

  const t = (key, params, fallback = key) => global.WSI18n?.t(key, params) ?? fallback;

  const { apiFetch, createHttpError, escapeHtml } = global.WSShared;

  function getPdfJs() {
    const lib = global.pdfjsLib;
    if (!lib) {
      const err = new Error(t('pdf.vendor'));
      err.code = 'VENDOR_MISSING';
      throw err;
    }
    if (lib.GlobalWorkerOptions && !lib.GlobalWorkerOptions.workerSrc) {
      lib.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.js';
    }
    return lib;
  }

  async function mountPdfUrl({
    url,
    stageEl,
    toolbarEl,
    mode = 'document', // 'document' | 'slide'
    prevState = null,
    onSlideChange = null,
    extraToolbarRight = null,
    registerCleanup = null,
    isStale = null,
    file = null,
    conversationId = '',
    getConversationId = null,
    getWorkspaceGen = null,
    onQuoteRequest = null,
    onOpenCropInCanvas = null,
    showToast = null,
  }) {
    const pdfjs = getPdfJs();
    let destroyed = false;
    let pdfDoc = null;
    let loadingTask = null;
    let observer = null;
    let scrollEl = null;
    let slideStageEl = null;
    let keyHandler = null;
    let resizeTimer = null, resizeObserver = null, regionQuoteCtrl = null, restoreTimer = null, restoringScroll = false, consumedInit = false, lastStageW = 0;
    const activeRenderTasks = new Set();
    const activeTextLayers = new Set();

    const checkDead = () => destroyed || Boolean(isStale?.());

    const cancelActiveTasks = () => {
      for (const s of [activeRenderTasks, activeTextLayers]) {
        for (const x of s) try { x.cancel(); } catch {}
        s.clear();
      }
    };

    const destroy = () => {
      if (destroyed) return;
      destroyed = true;
      if (resizeTimer) clearTimeout(resizeTimer);
      if (restoreTimer) clearTimeout(restoreTimer);
      resizeObserver?.disconnect();
      observer?.disconnect();
      if (keyHandler) global.removeEventListener('keydown', keyHandler);
      regionQuoteCtrl?.destroy?.();
      cancelActiveTasks();
      loadingTask?.destroy?.().catch(() => {});
      pdfDoc?.destroy?.().catch(() => {});
      for (const cv of stageEl.querySelectorAll('canvas')) {
        cv.width = 0;
        cv.height = 0;
      }
    };
    registerCleanup?.(destroy);

    const deadCtrl = () => { destroy(); return { getState: () => ({}), destroy }; };
    if (checkDead()) return deadCtrl();

    let zoomMode = prevState?.zoomMode || 'fit'; // 'fit' | 'custom'
    let customScale = prevState?.customScale || 1.0;
    let currentPage = Math.max(1, prevState?.page || 1);
    let showOutline = Boolean(prevState?.showOutline);
    const showFilmstrip = prevState?.showFilmstrip !== false;
    let slideContinuous = Boolean(prevState?.slideContinuous);

    const resp = await apiFetch(url, { method: 'GET' });
    if (checkDead()) return deadCtrl();
    if (!resp.ok) throw await createHttpError(resp, t('pdf.loadFailed'));
    const pdfBuffer = await resp.arrayBuffer();
    if (checkDead()) return deadCtrl();

    loadingTask = pdfjs.getDocument({
      data: new Uint8Array(pdfBuffer),
      cMapUrl: '/vendor/pdfjs/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: '/vendor/pdfjs/standard_fonts/',
      isEvalSupported: false,
    });

    pdfDoc = await loadingTask.promise;
    if (checkDead()) return deadCtrl();

    const numPages = pdfDoc.numPages;
    const initRatio = !prevState?.page && Number.isFinite(prevState?.scrollRatio) && prevState.scrollRatio > 0 ? Math.min(1, prevState.scrollRatio) : null;
    if (initRatio !== null) currentPage = Math.min(numPages, Math.max(1, Math.floor(initRatio * numPages) + 1));
    if (currentPage > numPages) currentPage = numPages;

    const firstPage = await pdfDoc.getPage(1);
    if (checkDead()) return deadCtrl();
    const firstBaseViewport = firstPage.getViewport({ scale: 1 });
    const outline = await pdfDoc.getOutline().catch(() => null);
    if (checkDead()) return deadCtrl();

    // Build toolbar UI
    toolbarEl.classList.remove('is-hidden');
    toolbarEl.innerHTML = '';

    const leftGroup = document.createElement('div');
    leftGroup.className = 'ws-toolbar-group';

    const mkBtn = (text, title) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ws-btn-ghost';
      b.textContent = text;
      b.title = title;
      return b;
    };
    const prevBtn = mkBtn('‹', t('viewer.previousPage'));

    const pageInput = document.createElement('input');
    pageInput.type = 'number';
    pageInput.min = '1';
    pageInput.max = String(numPages);
    pageInput.value = String(currentPage);
    pageInput.style.cssText =
      'width:44px;text-align:center;background:var(--ws-bg);border:1px solid var(--ws-border);border-radius:5px;padding:2px 4px;font-size:11px;';

    const pageTotalSpan = document.createElement('span');
    pageTotalSpan.style.cssText = 'font-size:11px;color:var(--ws-muted);';
    pageTotalSpan.textContent = `/ ${numPages}`;

    const nextBtn = mkBtn('›', t('viewer.nextPage'));
    leftGroup.append(prevBtn, pageInput, pageTotalSpan, nextBtn);

    const zoomOutBtn = mkBtn('−', t('viewer.zoomOut'));
    const zoomLabelBtn = mkBtn(zoomMode === 'fit' ? t('viewer.fit') : `${Math.round(customScale * 100)}%`, t('pdf.toggleFit'));
    const zoomInBtn = mkBtn('+', t('viewer.zoomIn'));
    leftGroup.append(zoomOutBtn, zoomLabelBtn, zoomInBtn);

    let outlineBtn = null;
    if (mode === 'document' && Array.isArray(outline) && outline.length > 0) {
      outlineBtn = document.createElement('button');
      outlineBtn.type = 'button';
      outlineBtn.className = `ws-chip-btn ${showOutline ? 'is-active' : ''}`;
      const listIcon = global.WSIcons?.render ? global.WSIcons.render('ui-list', { size: 12 }) : '';
      outlineBtn.innerHTML = `${listIcon}<span>${escapeHtml(t('pdf.outline'))}</span>`;
      leftGroup.appendChild(outlineBtn);
    }

    let slideModeBtn = null;
    if (mode === 'slide') {
      slideModeBtn = document.createElement('button');
      slideModeBtn.type = 'button';
      slideModeBtn.className = `ws-chip-btn ${slideContinuous ? 'is-active' : ''}`;
      slideModeBtn.textContent = slideContinuous ? t('pdf.singlePage') : t('pdf.continuous');
      leftGroup.appendChild(slideModeBtn);
    }

    regionQuoteCtrl =
      global.WSDocFigureQuote?.createPdfRegionQuoteController({
        stageEl,
        file,
        conversationId,
        getConversationId,
        getWorkspaceGen,
        onQuoteRequest,
        onOpenCropInCanvas,
        showToast,
        isDead: checkDead,
      }) || null;
    if (regionQuoteCtrl?.buttonEl) {
      leftGroup.appendChild(regionQuoteCtrl.buttonEl);
    }

    toolbarEl.appendChild(leftGroup);
    if (extraToolbarRight) {
      toolbarEl.appendChild(extraToolbarRight);
    }

    stageEl.innerHTML = '';

    function computeScaleForBox(pageViewport1x, containerEl) {
      if (zoomMode === 'custom') return customScale;
      const availW = Math.max((containerEl?.clientWidth || 440) - 32, 220);
      if (mode === 'slide' && !slideContinuous) {
        const availH = Math.max((containerEl?.clientHeight || 360) - 32, 180);
        return Math.min(availW / pageViewport1x.width, availH / pageViewport1x.height, 2.2);
      }
      return Math.min(Math.max(availW / pageViewport1x.width, 0.35), 2.2);
    }

    async function renderPageIntoBox(pageNum, pageBox, scale) {
      if (checkDead()) return;
      const page = await pdfDoc.getPage(pageNum);
      if (checkDead()) return;

      const viewport = page.getViewport({ scale });
      const dpr = Math.min(global.devicePixelRatio || 1, 2);
      const cssW = Math.max(1, Math.floor(viewport.width));
      const cssH = Math.max(1, Math.floor(viewport.height));

      pageBox.innerHTML = '';
      pageBox.style.width = `${cssW}px`;
      pageBox.style.height = `${cssH}px`;
      pageBox.style.setProperty('--scale-factor', String(scale));
      pageBox.style.setProperty('--user-unit', '1');
      pageBox.style.setProperty('--total-scale-factor', String(scale));

      const canvasWrap = document.createElement('div');
      canvasWrap.className = 'canvasWrapper';
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
      canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;
      canvasWrap.appendChild(canvas);

      const textLayerDiv = document.createElement('div');
      textLayerDiv.className = 'textLayer';
      textLayerDiv.style.setProperty('--scale-factor', String(scale));

      pageBox.append(canvasWrap, textLayerDiv);

      const ctx = canvas.getContext('2d', { alpha: false });
      const renderTask = page.render({
        canvasContext: ctx,
        viewport,
        transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
      });
      activeRenderTasks.add(renderTask);

      try {
        await renderTask.promise;
      } catch (err) {
        if (err?.name !== 'RenderingCancelledException') {
          console.warn('PDF render error:', err);
        }
        return;
      } finally {
        activeRenderTasks.delete(renderTask);
      }

      if (checkDead()) return;

      try {
        const textContent = await page.getTextContent();
        if (checkDead()) return;
        const tlTask = pdfjs.renderTextLayer({
          textContentSource: textContent,
          container: textLayerDiv,
          viewport,
          textDivs: [],
        });
        activeTextLayers.add(tlTask);
        await tlTask.promise;
        activeTextLayers.delete(tlTask);
        if (!checkDead()) stageEl.dispatchEvent(new CustomEvent('ws-pdf-page-rendered', { bubbles: true, detail: { page: pageNum, pageEl: pageBox, textLayer: textLayerDiv } }));
      } catch (err) {
        if (err?.name !== 'AbortException') {
          console.warn('PDF textLayer error:', err);
        }
      }
    }

    async function resolveDestPage(dest) {
      try {
        const resolved = typeof dest === 'string' ? await pdfDoc.getDestination(dest) : dest;
        if (!Array.isArray(resolved) || !resolved[0]) return null;
        const idx = await pdfDoc.getPageIndex(resolved[0]);
        return idx + 1;
      } catch {
        return null;
      }
    }

    function renderOutlineItems(items, parentEl, depth) {
      for (const item of items) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ws-toc-item';
        btn.style.paddingLeft = `${6 + depth * 12}px`;
        btn.textContent = item.title || t('pdf.untitled');
        btn.title = item.title || '';
        btn.addEventListener('click', async () => {
          const target = await resolveDestPage(item.dest);
          if (target) goToPage(target);
        });
        parentEl.appendChild(btn);
        if (Array.isArray(item.items) && item.items.length) {
          renderOutlineItems(item.items, parentEl, depth + 1);
        }
      }
    }

    function updatePageUi(pageNum) {
      currentPage = Math.min(Math.max(1, pageNum), numPages);
      pageInput.value = String(currentPage);
      prevBtn.disabled = currentPage <= 1;
      nextBtn.disabled = currentPage >= numPages;
      if (onSlideChange) onSlideChange(currentPage - 1);
    }

    const getScrollRatio = () => {
      if (!scrollEl) return numPages > 1 ? (currentPage - 1) / (numPages - 1) : 0;
      const m = scrollEl.scrollHeight - scrollEl.clientHeight;
      return m > 0 ? Math.min(1, Math.max(0, scrollEl.scrollTop / m)) : 0;
    };

    const getVisiblePos = (boxes, pad = 4) => {
      const sr = scrollEl?.getBoundingClientRect();
      let page = currentPage, ratio = 0;
      if (sr?.height > 0) {
        for (const b of boxes || scrollEl.querySelectorAll('.page[data-page-number]')) {
          const br = b.getBoundingClientRect();
          if (br.bottom > sr.top + pad) {
            page = +b.dataset.pageNumber || currentPage;
            ratio = Math.min(1, Math.max(0, (sr.top - br.top) / Math.max(1, br.height)));
            break;
          }
        }
      }
      return { page, pageOffsetRatio: ratio, scrollRatio: getScrollRatio() };
    };

    const getVisibleTextSnippets = () => {
      const p = scrollEl ? getVisiblePos().page : currentPage;
      const tl = stageEl.querySelector(`.page[data-page-number="${p}"] .textLayer`);
      if (!tl) return [];
      const vr = (scrollEl || slideStageEl || stageEl).getBoundingClientRect(), out = [];
      let cur = '', top = -9e9;
      const push = () => { const s = cur.replace(/\s+/g, ' ').trim(); if (s.length >= 6 && !out.includes(s)) out.push(s); cur = ''; };
      for (const sp of tl.querySelectorAll('span')) {
        if (sp.childElementCount) continue;
        const txt = (sp.textContent || '').replace(/\s+/g, ' ').trim();
        const r = txt && sp.getBoundingClientRect();
        if (!r || (vr.height > 0 && (r.height <= 0 || r.bottom < vr.top - 2 || r.top > vr.bottom + 2))) continue;
        if (!cur || Math.abs(r.top - top) <= 8) {
          cur = cur ? `${cur}${/\w$/.test(cur) && /^\w/.test(txt) ? ' ' : ''}${txt}` : txt;
          if (top < -1e9) top = r.top;
        } else { push(); if (out.length >= 3) break; cur = txt; top = r.top; }
      }
      if (out.length < 3 && cur) push();
      return out.slice(0, 3);
    };

    const pagePh = (p) => `<div style="display:flex;align-items:center;justify-content:center;height:100%;color:#64748b;font-size:12px;">${escapeHtml(t('pdf.page', { page: p }))}</div>`;

    async function renderDocumentOrContinuous(pos = null) {
      cancelActiveTasks();
      observer?.disconnect();
      observer = null;
      stageEl.innerHTML = '';

      const layout = document.createElement('div');
      layout.className = 'ws-pdf-layout';

      if (outlineBtn && showOutline) {
        const outlineEl = document.createElement('aside');
        outlineEl.className = 'ws-pdf-outline';
        const title = document.createElement('div');
        title.className = 'ws-reader-toc-title';
        title.textContent = t('pdf.outlineTitle');
        outlineEl.appendChild(title);
        renderOutlineItems(outline, outlineEl, 0);
        layout.appendChild(outlineEl);
      }

      scrollEl = document.createElement('div');
      scrollEl.className = 'ws-pdf-scroll';
      const viewerDiv = document.createElement('div');
      viewerDiv.className = 'pdfViewer';
      viewerDiv.style.cssText = 'display:flex;flex-direction:column;gap:12px;';
      scrollEl.appendChild(viewerDiv);
      layout.appendChild(scrollEl);
      stageEl.appendChild(layout);

      const scale = computeScaleForBox(firstBaseViewport, scrollEl);
      zoomLabelBtn.textContent =
        zoomMode === 'fit' ? t('viewer.fitPercent', { percent: Math.round(scale * 100) }) : `${Math.round(scale * 100)}%`;

      const pageBoxes = [];
      for (let p = 1; p <= numPages; p++) {
        const box = document.createElement('div');
        box.className = 'page';
        box.dataset.pageNumber = String(p);
        box.dataset.rendered = '0';
        box.style.width = `${Math.floor(firstBaseViewport.width * scale)}px`;
        box.style.height = `${Math.floor(firstBaseViewport.height * scale)}px`;
        box.innerHTML = pagePh(p);
        viewerDiv.appendChild(box);
        pageBoxes.push(box);
      }

      restoringScroll = true;
      if (restoreTimer) clearTimeout(restoreTimer);
      const maxS = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
      const visPad = Math.min(80, (scrollEl.clientHeight || 320) * 0.25);
      const tgt = pos?.page >= 1 ? pageBoxes[pos.page - 1] : null;
      if (pos?.scrollTop > 0) {
        scrollEl.scrollTop = Math.min(maxS || pos.scrollTop, pos.scrollTop);
        updatePageUi(getVisiblePos(pageBoxes, visPad).page);
      } else if (tgt) {
        const sr = scrollEl.getBoundingClientRect(), br = tgt.getBoundingClientRect();
        if (br.height > 0) scrollEl.scrollTop = Math.max(0, scrollEl.scrollTop + br.top - sr.top + Math.round((pos.pageOffsetRatio || 0) * br.height));
        else if (pos.page > 1) tgt.scrollIntoView?.({ block: 'start' });
        updatePageUi(pos.page);
      } else if (pos?.scrollRatio > 0) {
        scrollEl.scrollTop = Math.round(Math.min(1, pos.scrollRatio) * maxS);
        updatePageUi(getVisiblePos(pageBoxes, visPad).page);
      } else if (currentPage > 1) pageBoxes[currentPage - 1]?.scrollIntoView?.({ block: 'start' });
      restoreTimer = setTimeout(() => { restoreTimer = null; restoringScroll = false; }, 180);

      observer = new IntersectionObserver(
        (entries) => {
          let hit = false;
          for (const e of entries) {
            if (!e.isIntersecting) continue;
            hit = true;
            const box = e.target, p = +box.dataset.pageNumber;
            if (box.dataset.rendered === '0') { box.dataset.rendered = '1'; renderPageIntoBox(p, box, scale); }
            if (numPages > 12) {
              for (const b of pageBoxes) {
                const bp = +b.dataset.pageNumber;
                if (b.dataset.rendered === '1' && Math.abs(bp - p) > 6) {
                  for (const cv of b.querySelectorAll('canvas')) cv.width = cv.height = 0;
                  b.dataset.rendered = '0';
                  b.innerHTML = pagePh(bp);
                }
              }
            }
          }
          if (hit && !restoringScroll) updatePageUi(getVisiblePos(pageBoxes, visPad).page);
        },
        { root: scrollEl, rootMargin: '260px 0px', threshold: 0.15 }
      );
      for (const box of pageBoxes) observer.observe(box);
    }

    const thumbCanvases = [];

    async function renderSlideStage() {
      cancelActiveTasks();
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      scrollEl = null;
      stageEl.innerHTML = '';

      const shell = document.createElement('div');
      shell.className = 'ws-slide-shell';

      slideStageEl = document.createElement('div');
      slideStageEl.className = 'ws-slide-stage';
      const viewerWrap = document.createElement('div');
      viewerWrap.className = 'pdfViewer';
      const slideBox = document.createElement('div');
      slideBox.className = 'page';
      viewerWrap.appendChild(slideBox);
      slideStageEl.appendChild(viewerWrap);
      shell.appendChild(slideStageEl);

      const filmstrip = document.createElement('div');
      filmstrip.className = 'ws-slide-filmstrip';
      thumbCanvases.length = 0;

      for (let p = 1; p <= numPages; p++) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `ws-slide-thumb ${p === currentPage ? 'is-active' : ''}`;
        btn.dataset.page = String(p);
        const c = document.createElement('canvas');
        c.width = 96;
        c.height = 54;
        c.style.width = '96px';
        c.style.height = '54px';
        c.style.display = 'block';
        const lbl = document.createElement('div');
        lbl.className = 'ws-slide-thumb-label';
        lbl.textContent = String(p);
        btn.append(c, lbl);
        btn.addEventListener('click', () => goToPage(p));
        filmstrip.appendChild(btn);
        thumbCanvases.push({ pageNum: p, canvas: c, btn, rendered: false });
      }
      if (showFilmstrip) shell.appendChild(filmstrip);

      stageEl.appendChild(shell);

      const renderCurrentSlide = async () => {
        if (checkDead()) return;
        const page = await pdfDoc.getPage(currentPage);
        if (checkDead()) return;
        const vp1 = page.getViewport({ scale: 1 });
        const scale = computeScaleForBox(vp1, slideStageEl);
        zoomLabelBtn.textContent =
          zoomMode === 'fit' ? t('viewer.fitPercent', { percent: Math.round(scale * 100) }) : `${Math.round(scale * 100)}%`;
        slideBox.dataset.pageNumber = String(currentPage);
        await renderPageIntoBox(currentPage, slideBox, scale);
        if (checkDead()) return;
        for (const tc of thumbCanvases) {
          tc.btn.classList.toggle('is-active', tc.pageNum === currentPage);
        }
        const activeBtn = filmstrip.querySelector('.ws-slide-thumb.is-active');
        activeBtn?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
      };

      await renderCurrentSlide();
      if (checkDead()) return;

      (async () => {
        for (const tc of thumbCanvases) {
          if (checkDead()) break;
          if (tc.rendered) continue;
          tc.rendered = true;
          try {
            const p = await pdfDoc.getPage(tc.pageNum);
            if (checkDead()) break;
            const vp1 = p.getViewport({ scale: 1 });
            const tScale = Math.min(96 / vp1.width, 64 / vp1.height);
            const vp = p.getViewport({ scale: tScale });
            const thumbDpr = Math.min(global.devicePixelRatio || 1, 2);
            const tCssW = Math.max(1, Math.floor(vp.width));
            const tCssH = Math.max(1, Math.floor(vp.height));
            tc.canvas.width = Math.max(1, Math.floor(vp.width * thumbDpr));
            tc.canvas.height = Math.max(1, Math.floor(vp.height * thumbDpr));
            tc.canvas.style.width = `${tCssW}px`;
            tc.canvas.style.height = `${tCssH}px`;
            await p.render({
              canvasContext: tc.canvas.getContext('2d'),
              viewport: vp,
              transform: thumbDpr !== 1 ? [thumbDpr, 0, 0, thumbDpr, 0, 0] : undefined,
            }).promise;
          } catch {}
        }
      })();

      slideStageEl._renderCurrentSlide = renderCurrentSlide;
    }

    function goToPage(p) {
      const target = Math.min(Math.max(1, p), numPages);
      updatePageUi(target);
      if (mode === 'slide' && !slideContinuous) {
        slideStageEl?._renderCurrentSlide?.();
      } else if (scrollEl) {
        const box = scrollEl.querySelector(`.page[data-page-number="${target}"]`);
        box?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }

    async function rebuildView() {
      if (checkDead()) return;
      let pos = null;
      if (!consumedInit) {
        consumedInit = true;
        if (prevState?.scrollTop > 0) pos = { scrollTop: prevState.scrollTop };
        else if (prevState?.page >= 1) pos = { page: currentPage, pageOffsetRatio: 0 };
        else if (initRatio !== null) pos = { scrollRatio: initRatio };
      } else {
        pos = getVisiblePos();
        currentPage = pos.page;
      }
      if (mode === 'slide' && !slideContinuous) await renderSlideStage();
      else await renderDocumentOrContinuous(pos);
      regionQuoteCtrl?.syncView?.();
    }

    prevBtn.addEventListener('click', () => goToPage(currentPage - 1));
    nextBtn.addEventListener('click', () => goToPage(currentPage + 1));
    pageInput.addEventListener('change', () => {
      const v = Number(pageInput.value);
      if (Number.isFinite(v)) goToPage(v);
    });

    zoomOutBtn.addEventListener('click', () => {
      const cur =
        zoomMode === 'fit'
          ? computeScaleForBox(firstBaseViewport, scrollEl || slideStageEl)
          : customScale;
      zoomMode = 'custom';
      customScale = Math.max(0.35, Number((cur - 0.15).toFixed(2)));
      rebuildView();
    });

    zoomInBtn.addEventListener('click', () => {
      const cur =
        zoomMode === 'fit'
          ? computeScaleForBox(firstBaseViewport, scrollEl || slideStageEl)
          : customScale;
      zoomMode = 'custom';
      customScale = Math.min(2.5, Number((cur + 0.15).toFixed(2)));
      rebuildView();
    });

    zoomLabelBtn.addEventListener('click', () => {
      if (zoomMode === 'fit') {
        zoomMode = 'custom';
        customScale = 1.0;
      } else {
        zoomMode = 'fit';
      }
      rebuildView();
    });

    outlineBtn?.addEventListener('click', () => {
      showOutline = !showOutline;
      outlineBtn.classList.toggle('is-active', showOutline);
      rebuildView();
    });

    slideModeBtn?.addEventListener('click', () => {
      slideContinuous = !slideContinuous;
      slideModeBtn.classList.toggle('is-active', slideContinuous);
      slideModeBtn.textContent = slideContinuous ? t('pdf.singlePage') : t('pdf.continuous');
      rebuildView();
    });

    if (mode === 'slide') {
      keyHandler = (e) => {
        if (document.querySelector('dialog[open]')) return;
        if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
        if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
          e.preventDefault();
          goToPage(currentPage - 1);
        } else if (e.key === 'ArrowRight' || e.key === 'PageDown') {
          e.preventDefault();
          goToPage(currentPage + 1);
        }
      };
      global.addEventListener('keydown', keyHandler);
    }

    resizeObserver = new ResizeObserver(() => {
      if (zoomMode !== 'fit' || checkDead()) return;
      const w = stageEl.clientWidth || 0;
      if (Math.abs(w - lastStageW) < 2) return;
      lastStageW = w;
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (!checkDead() && zoomMode === 'fit') {
          if (mode === 'slide' && !slideContinuous) slideStageEl?._renderCurrentSlide?.();
          else rebuildView();
        }
      }, 180);
    });
    lastStageW = stageEl.clientWidth || 0;
    resizeObserver.observe(stageEl);

    await rebuildView();
    if (checkDead()) return deadCtrl();

    return {
      goToPage,
      getVisibleTextSnippets,
      jumpToAnchor({ page }) { if (Number.isInteger(page)) goToPage(page); },
      getAnchorInfo: () => ({ kind: 'pdf', page: currentPage }),
      getState: () => ({
        zoomMode,
        customScale,
        page: currentPage,
        numPages: pdfDoc?.numPages || 0,
        scrollTop: scrollEl?.scrollTop || 0,
        scrollRatio: getScrollRatio(),
        showOutline,
        slideContinuous,
      }),
      destroy,
    };
  }

  async function renderPdfPreview(ctx) {
    const {
      file,
      stageEl,
      toolbarEl,
      conversationId,
      prevState,
      onStatusBadge,
      registerCleanup,
      isStale,
    } = ctx;
    onStatusBadge?.(t('pdf.badge'));
    const rawUrl = `/api/file/raw?path=${encodeURIComponent(file.path)}&conversationId=${encodeURIComponent(
      conversationId || ''
    )}&t=${Math.floor(file.mtimeMs || Date.now())}`;

    return mountPdfUrl({
      url: rawUrl,
      stageEl,
      toolbarEl,
      mode: 'document',
      prevState,
      registerCleanup,
      isStale,
      file,
      conversationId,
      getConversationId: ctx.getConversationId,
      getWorkspaceGen: ctx.getWorkspaceGen,
      onQuoteRequest: ctx.onQuoteRequest,
      onOpenCropInCanvas: ctx.onOpenCropInCanvas,
      showToast: ctx.showToast,
    });
  }

  global.WSModules = global.WSModules || {};
  global.WSModules.mountPdfUrl = mountPdfUrl;
  global.WSModules.renderPdfPreview = renderPdfPreview;
})(window);
