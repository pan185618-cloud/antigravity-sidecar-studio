(function (global) {
  'use strict';

  const t = (key, params, fallback = key) => global.WSI18n?.t(key, params) ?? fallback;

  const { apiFetch, createHttpError, escapeHtml, readEditableDomText } = global.WSShared;

  function makeVendorMissingError(message) {
    const err = new Error(message);
    err.code = 'VENDOR_MISSING';
    return err;
  }

  const WORD_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const XML_NS = 'http://www.w3.org/XML/1998/namespace';
  const DOC_PARA_SEL = 'article > p, article > table > tr > td > p, article > table > tbody > tr > td > p';
  const READER_SEL = 'p,h1,h2,h3,h4,h5,h6,li';
  const normTxt = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const cmpTxt = (s) => normTxt(s).replace(/\s+/g, '').toLowerCase();

  function hasDescendantLocal(node, namesSet) {
    if (!node) return false;
    for (const el of node.getElementsByTagName('*')) {
      if (namesSet.has(el.localName)) return true;
    }
    return false;
  }

  function collectBodyParagraphs(bodyEl) {
    const out = [];
    if (!bodyEl) return out;
    for (const child of bodyEl.children) {
      const ln = child.localName;
      if (ln === 'p') {
        out.push(child);
      } else if (ln === 'tbl') {
        for (const tr of child.children) {
          if (tr.localName !== 'tr') continue;
          for (const tc of tr.children) {
            if (tc.localName !== 'tc') continue;
            for (const cellChild of tc.children) {
              if (cellChild.localName === 'p') out.push(cellChild);
            }
          }
        }
      }
    }
    return out;
  }

  function sanitizeDocxDom(root) {
    if (!root) return;
    for (const bad of root.querySelectorAll(
      'video, audio, source, picture, iframe, script, object, embed, form, base, meta, style, link'
    )) {
      bad.remove();
    }
    for (const el of root.querySelectorAll('*')) {
      if (el.attributes) {
        for (const attr of Array.from(el.attributes)) {
          const name = attr.name.toLowerCase();
          if (
            name.startsWith('on') ||
            name === 'srcset' ||
            name === 'ping' ||
            name === 'poster' ||
            name === 'background'
          ) {
            el.removeAttribute(attr.name);
          } else if (name === 'style' && /url\s*\(/i.test(attr.value || '')) {
            el.removeAttribute(attr.name);
          }
        }
      }
    }
    for (const img of root.querySelectorAll('img')) {
      const src = (img.getAttribute('src') || '').trim();
      if (!src.startsWith('blob:') && !src.startsWith('data:image/')) {
        const placeholder = document.createElement('span');
        placeholder.style.cssText = 'color:var(--ws-muted);font-size:11px;border:1px dashed var(--ws-border);padding:1px 5px;border-radius:4px;';
        placeholder.textContent = t('viewer.externalImage', { source: img.getAttribute('alt') || src });
        img.replaceWith(placeholder);
      }
    }
    for (const a of root.querySelectorAll('a')) {
      const href = (a.getAttribute('href') || '').trim();
      if (!/^(https?:|mailto:|#)/i.test(href)) {
        a.removeAttribute('href');
      } else {
        a.setAttribute('target', '_blank');
        a.setAttribute('rel', 'noopener noreferrer');
      }
    }
  }

  function inspectWpRuns(wpNode) {
    const directChildren = Array.from(wpNode.children);
    const disallowedChildren = new Set(['AlternateContent', 'ins', 'del', 'smartTag', 'fldSimple', 'sdt']);
    const disallowedDesc = new Set(['instrText', 'fldChar', 'fldSimple', 'txbxContent', 'AlternateContent', 'drawing', 'pict', 'object']);
    if (hasDescendantLocal(wpNode, disallowedDesc)) {
      return { editable: false };
    }
    const hasRangeMarkers = hasDescendantLocal(
      wpNode,
      new Set([
        'bookmarkStart',
        'bookmarkEnd',
        'commentRangeStart',
        'commentRangeEnd',
        'moveFromRangeStart',
        'moveFromRangeEnd',
        'moveToRangeStart',
        'moveToRangeEnd',
      ])
    );
    let hasHyperlink = false;
    let hasNonTextRun = false;
    const runs = [];
    const rPrSignatures = new Set();
    const serializer = new XMLSerializer();

    const inspectRunEl = (rEl) => {
      let rPrSig = '';
      const tNodes = [];
      for (const rc of rEl.children) {
        if (rc.localName === 'rPr') {
          rPrSig = serializer.serializeToString(rc);
        } else if (rc.localName === 't') {
          tNodes.push(rc);
        } else if (['br', 'cr', 'tab', 'sym', 'footnoteReference', 'endnoteReference'].includes(rc.localName)) {
          hasNonTextRun = true;
        }
      }
      if (tNodes.length === 1) {
        rPrSignatures.add(rPrSig);
        runs.push({ rNode: rEl, wtNode: tNodes[0], text: tNodes[0].textContent || '' });
      } else if (tNodes.length > 1) {
        hasNonTextRun = true;
      }
    };

    for (const child of directChildren) {
      const ln = child.localName;
      if (ln === 'pPr' || ln === 'bookmarkStart' || ln === 'bookmarkEnd' || ln === 'proofErr' || ln === 'commentRangeStart' || ln === 'commentRangeEnd') continue;
      if (disallowedChildren.has(ln)) return { editable: false };
      if (ln === 'r') {
        inspectRunEl(child);
      } else if (ln === 'hyperlink') {
        hasHyperlink = true;
        for (const hc of child.children) {
          if (hc.localName === 'r') inspectRunEl(hc);
        }
      } else {
        return { editable: false };
      }
    }

    if (hasRangeMarkers && (runs.length === 0 || hasNonTextRun)) {
      return { editable: false };
    }

    const mixedOrWrapped = hasRangeMarkers || hasHyperlink || hasNonTextRun || rPrSignatures.size > 1;
    return {
      editable: true,
      hasRangeMarkers,
      mixedOrWrapped,
      hasNonTextRun,
      runs,
    };
  }

  function appendRunLines(xmlDoc, rEl, newText) {
    const lines = String(newText ?? '').split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (i > 0) rEl.appendChild(xmlDoc.createElementNS(WORD_NS, 'w:br'));
      const tEl = xmlDoc.createElementNS(WORD_NS, 'w:t');
      tEl.setAttributeNS(XML_NS, 'xml:space', 'preserve');
      tEl.textContent = lines[i];
      rEl.appendChild(tEl);
    }
  }

  function updateSingleWordRunInPlace(xmlDoc, rNode, newText) {
    if (!xmlDoc || !rNode) return;
    for (const rc of Array.from(rNode.children)) if (rc.localName !== 'rPr') rNode.removeChild(rc);
    appendRunLines(xmlDoc, rNode, newText);
  }

  function updateWordParagraphNode(xmlDoc, wpNode, newText) {
    if (!xmlDoc || !wpNode) return;
    const findRPr = (parentName) => {
      for (const c of wpNode.children) {
        if (c.localName !== parentName) continue;
        for (const sub of c.children) if (sub.localName === 'rPr') return sub.cloneNode(true);
        if (parentName === 'pPr') break;
      }
      return null;
    };
    const templateRPr = findRPr('r') || findRPr('pPr');
    const objSet = new Set(['drawing', 'pict', 'object']);
    const toRemove = [];
    for (const child of wpNode.children) {
      const ln = child.localName;
      if ((ln === 'r' && !hasDescendantLocal(child, objSet)) || ln === 'hyperlink' || ln === 'smartTag' || ln === 'ins') {
        toRemove.push(child);
      }
    }
    let refNode = null;
    if (toRemove.length > 0) {
      let cur = toRemove[0].nextSibling;
      while (cur && toRemove.includes(cur)) cur = cur.nextSibling;
      refNode = cur;
    }
    for (const n of toRemove) wpNode.removeChild(n);

    const rEl = xmlDoc.createElementNS(WORD_NS, 'w:r');
    if (templateRPr) rEl.appendChild(templateRPr);
    appendRunLines(xmlDoc, rEl, newText);
    if (refNode && refNode.parentNode === wpNode) wpNode.insertBefore(rEl, refNode);
    else wpNode.appendChild(rEl);
  }

  async function renderDocxPreview(ctx) {
    const {
      file,
      stageEl,
      toolbarEl,
      capabilities,
      conversationId,
      prevState,
      onStatusBadge,
      onSaveFile,
      onRenderError,
      showToast,
      registerCleanup,
    } = ctx;
    const mountPdfUrl = global.WSModules?.mountPdfUrl;
    let destroyed = false;
    let modeSeq = 0;
    let viewMode = prevState?.viewMode || 'native'; // 'native' | 'reader' | 'pdf'
    let zoomMode = prevState?.zoomMode || 'fit'; // 'fit' | 'custom'
    let customZoom = prevState?.customZoom || 1.0;
    let showToc = prevState?.showToc !== false;
    let editMode = Boolean(prevState?.editMode);
    let autoSave = prevState?.autoSave !== false;
    let dirty = false;
    let saving = false;
    let editSeq = 0;
    let autoSaveTimer = null;
    let justSavedTimer = null;
    let keyHandler = null;
    let pdfCtrl = null;
    let figQuoteCleanup = null;
    let resizeObserver = null;
    let resizeRafId = 0;
    let lastObservedWidth = 0;
    let consumedInitScroll = false;

    let docxZip = null;
    let docxXmlDoc = null;
    let xmlParagraphs = [];
    const canEdit = Boolean(onSaveFile && global.JSZip);

    const clearFigQuotes = () => {
      if (!figQuoteCleanup) return;
      const fn = figQuoteCleanup;
      figQuoteCleanup = null;
      try {
        fn();
      } catch {}
    };

    const destroy = () => {
      if (destroyed) return;
      destroyed = true;
      if (autoSaveTimer) clearTimeout(autoSaveTimer);
      if (justSavedTimer) clearTimeout(justSavedTimer);
      if (keyHandler) global.removeEventListener('keydown', keyHandler);
      if (resizeRafId) {
        global.cancelAnimationFrame(resizeRafId);
        resizeRafId = 0;
      }
      resizeObserver?.disconnect();
      clearFigQuotes();
      pdfCtrl?.destroy();
    };
    registerCleanup?.(destroy);

    const hasPdfEngine = Boolean((capabilities?.word || capabilities?.libreoffice) && mountPdfUrl);

    const rawUrl = `/api/file/raw?path=${encodeURIComponent(file.path)}&conversationId=${encodeURIComponent(
      conversationId || ''
    )}&t=${Math.floor(file.mtimeMs || Date.now())}`;
    const resp = await apiFetch(rawUrl, { method: 'GET' });
    if (!resp.ok) throw await createHttpError(resp, t('docx.readFailed'));
    const buffer = await resp.arrayBuffer();
    if (destroyed) return { getState: () => ({}), destroy };
    let currentBuffer = buffer.slice(0);

    let saveBtn = null;
    let autoSaveBtn = null;
    let editBtn = null;

    function updateEditUi() {
      if (editBtn) {
        editBtn.classList.toggle('is-active', editMode && viewMode === 'native');
      }
      if (saveBtn) {
        saveBtn.classList.toggle('is-hidden', !editMode && !dirty);
        saveBtn.classList.toggle('is-dirty', dirty && !saving);
        saveBtn.disabled = saving;
        const saveIcon = global.WSIcons?.render ? global.WSIcons.render('ui-save', { size: 12 }) : '';
        const lbl = saving ? t('viewer.saving') : dirty ? t('docx.saveDirty') : t('docx.save');
        saveBtn.innerHTML = `${saveIcon}<span>${escapeHtml(lbl)}</span>`;
      }
      if (autoSaveBtn) {
        autoSaveBtn.classList.toggle('is-hidden', !editMode && !dirty);
        autoSaveBtn.classList.toggle('is-active', autoSave);
      }
      if (viewMode === 'native') {
        if (dirty) {
          onStatusBadge?.(t('viewer.editDirty'));
        } else if (editMode) {
          onStatusBadge?.(t('docx.editBadge'));
        } else {
          onStatusBadge?.(t('docx.nativeBadge'));
        }
      }
    }

    async function buildModifiedDocxUint8() {
      if (!docxZip || !docxXmlDoc) return null;
      const xmlStr = new XMLSerializer().serializeToString(docxXmlDoc);
      docxZip.file('word/document.xml', xmlStr);
      const out = await docxZip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
      currentBuffer = out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
      return out;
    }

    async function saveDocxChanges({ silent = false } = {}) {
      if (!canEdit || saving) return;
      if (!dirty) {
        if (!silent) showToast?.(t('docx.unchanged'), 1200);
        return;
      }
      if (autoSaveTimer) {
        clearTimeout(autoSaveTimer);
        autoSaveTimer = null;
      }
      saving = true;
      updateEditUi();
      const seqAtStart = editSeq;
      try {
        const out = await buildModifiedDocxUint8();
        if (!out) throw new Error(t('docx.uninitialized'));
        const encoder = global.WSModules?.uint8ToBase64;
        if (!encoder) throw new Error(t('viewer.noEncoder'));
        const res = await onSaveFile({
          content: encoder(out),
          encoding: 'base64',
          silent,
        });
        if (res?.success && !destroyed) {
          if (editSeq === seqAtStart) {
            dirty = false;
            onStatusBadge?.(t('docx.savedBadge'));
            updateEditUi();
            if (saveBtn) {
              const saveIcon = global.WSIcons?.render ? global.WSIcons.render('ui-save', { size: 12 }) : '';
              saveBtn.innerHTML = `${saveIcon}<span>${escapeHtml(t('viewer.saved'))}</span>`;
              if (justSavedTimer) clearTimeout(justSavedTimer);
              justSavedTimer = setTimeout(() => {
                if (!destroyed) updateEditUi();
              }, 1300);
            }
          } else {
            dirty = true;
            updateEditUi();
            scheduleAutoSave();
          }
        }
      } catch (err) {
        showToast?.(t('docx.saveFailed', { error: err?.message || err }), 2800);
      } finally {
        saving = false;
        if (!destroyed) updateEditUi();
      }
    }

    function scheduleAutoSave() {
      if (!autoSave || !canEdit) return;
      if (autoSaveTimer) clearTimeout(autoSaveTimer);
      autoSaveTimer = setTimeout(() => {
        autoSaveTimer = null;
        if (!destroyed && dirty) saveDocxChanges({ silent: true });
      }, 1000);
    }

    async function ensureDocxXmlLoaded() {
      if (docxZip && docxXmlDoc) return;
      docxZip = await global.JSZip.loadAsync(currentBuffer);
      const xmlEntry = docxZip.file('word/document.xml');
      if (!xmlEntry) throw new Error(t('docx.missingXML'));
      const xmlStr = await xmlEntry.async('string');
      docxXmlDoc = new DOMParser().parseFromString(xmlStr, 'application/xml');
      const bodyEl = Array.from(docxXmlDoc.documentElement?.children || []).find(
        (n) => n.localName === 'body'
      );
      xmlParagraphs = collectBodyParagraphs(bodyEl);
    }

    function bindInPlaceEditing(zoomBox) {
      if (!editMode || !docxXmlDoc || !xmlParagraphs.length) return;
      const domParagraphs = Array.from(zoomBox.querySelectorAll(DOC_PARA_SEL));
      if (domParagraphs.length !== xmlParagraphs.length) {
        showToast?.(t('docx.readOnlyLayout'), 2800);
        return;
      }

      const wireEdit = (el, titleKey, onEdit) => {
        el.contentEditable = 'true';
        el.spellcheck = false;
        el.classList.add('ws-docx-editable');
        el.title = t(titleKey);
        el.addEventListener('input', () => {
          onEdit(readEditableDomText(el));
          dirty = true;
          editSeq += 1;
          updateEditUi();
          scheduleAutoSave();
        });
        el.addEventListener('keydown', (e) => {
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
            e.preventDefault();
            saveDocxChanges({ silent: false });
          }
        });
      };

      domParagraphs.forEach((domP, idx) => {
        const wpNode = xmlParagraphs[idx];
        if (!wpNode) return;
        const info = inspectWpRuns(wpNode);
        if (!info.editable) return;

        if (!info.mixedOrWrapped && !info.hasRangeMarkers) {
          wireEdit(domP, 'docx.editParagraph', (txt) => updateWordParagraphNode(docxXmlDoc, wpNode, txt));
          return;
        }
        if (info.hasRangeMarkers && info.runs.length === 1 && !info.hasNonTextRun) {
          wireEdit(domP, 'docx.editBookmark', (txt) => updateSingleWordRunInPlace(docxXmlDoc, info.runs[0].rNode, txt));
          return;
        }
        if (info.hasNonTextRun || info.runs.length === 0) return;

        const domSpans = [];
        for (const ch of domP.children) {
          if (ch.tagName === 'SPAN') domSpans.push(ch);
          else if (ch.tagName === 'A') for (const ac of ch.children) if (ac.tagName === 'SPAN') domSpans.push(ac);
        }
        if (domSpans.length !== info.runs.length || domSpans.some((s, i) => s.textContent !== info.runs[i].text)) return;

        domSpans.forEach((spanEl, i) => {
          const runMeta = info.runs[i];
          wireEdit(spanEl, 'docx.editRun', (txt) => {
            if (txt.includes('\n')) updateSingleWordRunInPlace(docxXmlDoc, runMeta.rNode, txt);
            else {
              runMeta.wtNode.setAttributeNS(XML_NS, 'xml:space', 'preserve');
              runMeta.wtNode.textContent = txt;
            }
          });
        });
      });
    }

    function buildToolbar() {
      toolbarEl.classList.remove('is-hidden');
      toolbarEl.innerHTML = '';
      const mkBtn = (label, cls, onClick, { html = false, title = '' } = {}) => {
        const b = document.createElement('button');
        b.type = 'button';
        if (cls) b.className = cls;
        if (html) b.innerHTML = label;
        else b.textContent = label;
        if (title) b.title = title;
        b.addEventListener('click', onClick);
        return b;
      };
      const runModeSwitch = () => renderCurrentMode().catch((err) => { if (!destroyed && !ctx.isStale?.()) onRenderError?.(err); });
      const seg = document.createElement('div');
      seg.className = 'ws-seg';
      seg.append(
        mkBtn(t('docx.layout'), viewMode === 'native' ? 'is-active' : '', () => { if (viewMode !== 'native') { viewMode = 'native'; runModeSwitch(); } }),
        mkBtn(t('docx.reader'), viewMode === 'reader' ? 'is-active' : '', async () => { if (viewMode !== 'reader') { if (dirty) await buildModifiedDocxUint8(); viewMode = 'reader'; runModeSwitch(); } })
      );
      if (hasPdfEngine) {
        seg.appendChild(mkBtn(t('viewer.highFidelityPdf'), viewMode === 'pdf' ? 'is-active' : '', async () => { if (viewMode !== 'pdf') { if (dirty) await saveDocxChanges({ silent: true }); viewMode = 'pdf'; runModeSwitch(); } }));
      }
      const left = document.createElement('div');
      left.className = 'ws-toolbar-group';
      left.appendChild(seg);

      editBtn = autoSaveBtn = saveBtn = null;
      if (canEdit) {
        const editIcon = global.WSIcons?.render ? global.WSIcons.render('ui-edit', { size: 12 }) : '';
        editBtn = mkBtn(`${editIcon}<span>${escapeHtml(t('viewer.edit'))}</span>`, `ws-chip-btn ${editMode && viewMode === 'native' ? 'is-active' : ''}`, async () => {
          if (viewMode !== 'native') { viewMode = 'native'; editMode = true; }
          else { if (editMode && dirty) await saveDocxChanges({ silent: true }); editMode = !editMode; }
          runModeSwitch();
        }, { html: true, title: t('docx.editTitle') });
        autoSaveBtn = mkBtn(t('viewer.autoSave'), `ws-chip-btn ${autoSave ? 'is-active' : ''}`, () => {
          autoSave = !autoSave;
          updateEditUi();
          if (autoSave && dirty) scheduleAutoSave();
        });
        saveBtn = mkBtn('', 'ws-chip-btn', () => saveDocxChanges({ silent: false }), { title: t('docx.saveTitle') });
        left.append(editBtn, autoSaveBtn, saveBtn);
      }
      toolbarEl.appendChild(left);

      if (viewMode === 'native') {
        const right = document.createElement('div');
        right.className = 'ws-toolbar-group';
        const fitBtn = mkBtn(zoomMode === 'fit' ? t('viewer.fitWidth') : `${Math.round(customZoom * 100)}%`, 'ws-btn-ghost', () => {
          zoomMode = zoomMode === 'fit' ? 'custom' : 'fit';
          if (zoomMode === 'custom') customZoom = 1.0;
          applyNativeZoom(fitBtn);
        });
        right.append(
          mkBtn('−', 'ws-btn-ghost', () => { zoomMode = 'custom'; customZoom = Math.max(0.35, Number((customZoom - 0.1).toFixed(2))); applyNativeZoom(fitBtn); }),
          fitBtn,
          mkBtn('+', 'ws-btn-ghost', () => { zoomMode = 'custom'; customZoom = Math.min(1.8, Number((customZoom + 0.1).toFixed(2))); applyNativeZoom(fitBtn); })
        );
        toolbarEl.appendChild(right);
        stageEl._fitBtn = fitBtn;
      } else if (viewMode === 'reader') {
        const right = document.createElement('div');
        right.className = 'ws-toolbar-group';
        const tocIcon = global.WSIcons?.render ? global.WSIcons.render('ui-list', { size: 12 }) : '';
        right.appendChild(mkBtn(`${tocIcon}<span>${escapeHtml(t('docx.outline'))}</span>`, `ws-chip-btn ${showToc ? 'is-active' : ''}`, () => { showToc = !showToc; runModeSwitch(); }, { html: true }));
        toolbarEl.appendChild(right);
      }
    }

    let nativeZoomBox = null;
    const getEls = (m = viewMode) => Array.from((m === 'native' ? nativeZoomBox?.querySelectorAll(DOC_PARA_SEL) : stageEl.querySelector('.ws-reader-paper')?.querySelectorAll(READER_SEL)) || []);
    const getRatio = () => { const m = stageEl.scrollHeight - stageEl.clientHeight; return m > 0 ? Math.min(1, Math.max(0, stageEl.scrollTop / m)) : 0; };
    const setRatio = (r, el = stageEl) => { if (el && r > 0) el.scrollTop = Math.round(Math.min(1, r) * Math.max(0, el.scrollHeight - el.clientHeight)); };
    const scrollToEl = (el, off = 24) => {
      const sr = stageEl.getBoundingClientRect(), er = el.getBoundingClientRect();
      if (er.height > 0 || sr.height > 0) stageEl.scrollTop = Math.max(0, stageEl.scrollTop + er.top - sr.top - off);
      else el.scrollIntoView?.({ block: 'start' });
    };
    const flashEl = (el) => {
      if (!el) return;
      el.classList.remove('is-v2-flash');
      void el.offsetWidth;
      el.classList.add('is-v2-flash');
      setTimeout(() => el.classList.remove('is-v2-flash'), 1400);
    };
    const attachFigs = (containerEl, isDead) => {
      clearFigQuotes();
      figQuoteCleanup = global.WSDocFigureQuote?.attachDocxFigureQuotes({
        containerEl, mountEl: stageEl, file, conversationId, getConversationId: ctx.getConversationId,
        getWorkspaceGen: ctx.getWorkspaceGen, onQuoteRequest: ctx.onQuoteRequest, onOpenCropInCanvas: ctx.onOpenCropInCanvas, showToast, isDead,
      }) || null;
    };
    const emitRendered = () => stageEl.dispatchEvent(new CustomEvent('ws-doc-rendered', { bubbles: true, detail: { category: 'docx', mode: viewMode, editMode } }));

    function findBest(els, snips, ratio = 0) {
      const cs = (snips || []).map(cmpTxt).filter((c) => c.length >= 4);
      if (!els.length || !cs.length) return null;
      const texts = els.map((e) => cmpTxt(e.textContent)), denom = Math.max(1, els.length - 1);
      for (const pr of [...cs.map((c) => c.slice(0, 48)), ...cs.filter((c) => c.length >= 18).map((c) => c.slice(0, 24))]) {
        let best = null, bd = 9;
        for (let i = 0; i < texts.length; i++) {
          const t0 = texts[i];
          if (t0 && (t0.includes(pr) || (t0.length >= 8 && pr.includes(t0)))) {
            const d = Math.abs(i / denom - (ratio || 0));
            if (d < bd) { bd = d; best = els[i]; }
          }
        }
        if (best) return best;
      }
      return null;
    }

    function capturePosition(targetEl = null) {
      if (pdfCtrl) {
        const st = pdfCtrl.getState?.() || {}, snippets = pdfCtrl.getVisibleTextSnippets?.() || [];
        return { from: 'pdf', page: st.page || 1, numPages: st.numPages || 0, scrollRatio: +st.scrollRatio || 0, snippets, snippet: snippets[0] || '' };
      }
      const sr = stageEl.getBoundingClientRect(), scrollRatio = getRatio(), from = nativeZoomBox ? 'native' : 'reader', els = getEls(from);
      if (from === 'native' && targetEl) {
        const p = els.includes(targetEl) ? targetEl : targetEl.closest?.('p'), idx = p ? els.indexOf(p) : -1;
        if (idx >= 0) {
          const sn = normTxt(p.textContent).slice(0, 60);
          return { from, paraIndex: idx, totalParas: els.length, snippet: sn, snippets: sn ? [sn] : [], offsetTop: p.getBoundingClientRect().top - sr.top, scrollRatio, focusTarget: true };
        }
      }
      let idx = -1, offsetTop = 0, snippet = '';
      const snippets = [];
      for (let i = 0; i < els.length; i++) {
        const r = els[i].getBoundingClientRect();
        if (sr.height > 0 && r.bottom <= sr.top + 4) continue;
        const sn = normTxt(els[i].textContent).slice(0, 60);
        if (idx < 0) { idx = i; offsetTop = r.top - sr.top; snippet = sn; }
        if (sn.length >= 6 && !snippets.includes(sn)) snippets.push(sn);
        if (snippets.length >= 3) break;
      }
      if (!snippets.length && snippet) snippets.push(snippet);
      return { from, paraIndex: from === 'native' ? idx : -1, totalParas: els.length, snippet: snippet || snippets[0] || '', snippets, offsetTop, scrollRatio };
    }

    function restorePosition(pos, isDead) {
      const apply = () => {
        const els = getEls(), snips = pos?.snippets?.length ? pos.snippets : pos?.snippet ? [pos.snippet] : null;
        let target = null, off = 24;
        if (viewMode === 'native' && pos?.paraIndex >= 0 && els[pos.paraIndex]) {
          const p = els[pos.paraIndex], sc = cmpTxt(pos.snippet).slice(0, 20);
          if (pos.totalParas == null || pos.totalParas === els.length || !sc || cmpTxt(p.textContent).includes(sc)) {
            target = p;
            if (Number.isFinite(pos.offsetTop)) off = pos.offsetTop;
          }
        }
        if (!target && snips) target = findBest(els, snips, pos.scrollRatio);
        if (target) { scrollToEl(target, off); return target; }
        if (pos?.scrollRatio > 0) setRatio(pos.scrollRatio);
        else if (!consumedInitScroll && prevState?.scrollTop) stageEl.scrollTop = prevState.scrollTop;
        return null;
      };
      const el = apply();
      consumedInitScroll = true;
      if (pos?.focusTarget && editMode && el) (el.isContentEditable ? el : el.querySelector('[contenteditable="true"]'))?.focus?.({ preventScroll: true });
      if (pos?.flash && el) flashEl(el);
      if (viewMode === 'native' && pos) global.requestAnimationFrame?.(() => { if (!isDead()) apply(); });
    }

    function applyNativeZoom(fitBtn = stageEl._fitBtn) {
      if (!nativeZoomBox) return;
      const section = nativeZoomBox.querySelector('section');
      const naturalW = section ? section.offsetWidth || 794 : 794;
      let z = customZoom;
      if (zoomMode === 'fit') {
        const avail = Math.max((stageEl.clientWidth || 440) - 32, 220);
        z = Math.min(Math.max(avail / naturalW, 0.35), 1.15);
        customZoom = z;
        if (fitBtn) fitBtn.textContent = t('viewer.fitPercent', { percent: Math.round(z * 100) });
      } else if (fitBtn) {
        fitBtn.textContent = `${Math.round(z * 100)}%`;
      }
      nativeZoomBox.style.zoom = String(z);
    }

    async function renderNativeDocx(myModeSeq = modeSeq, pendingPos = null) {
      const isModeStale = () => destroyed || Boolean(ctx.isStale?.()) || myModeSeq !== modeSeq;
      updateEditUi();
      stageEl.innerHTML = '';
      const wrapper = document.createElement('div');
      wrapper.className = 'ws-docx-stage';

      const styleBox = document.createElement('div');
      const zoomBox = document.createElement('div');
      zoomBox.className = 'ws-docx-zoom-box';
      nativeZoomBox = zoomBox;
      wrapper.append(styleBox, zoomBox);
      stageEl.appendChild(wrapper);

      if (typeof global.docx?.renderAsync !== 'function' || !global.JSZip) {
        throw makeVendorMissingError(t('docx.vendor', undefined, 'The offline Word layout engine (docx-preview / JSZip) is unavailable.'));
      }

      if (editMode && canEdit) {
        await ensureDocxXmlLoaded();
      }

      await global.docx.renderAsync(currentBuffer.slice(0), zoomBox, styleBox, {
        className: 'ws-docx',
        inWrapper: true,
        ignoreWidth: false,
        ignoreHeight: false,
        ignoreFonts: false,
        breakPages: !editMode,
        useBase64URL: true,
        renderHeaders: true,
        renderFooters: true,
        renderFootnotes: true,
        renderEndnotes: true,
        renderAltChunks: false,
      });

      if (isModeStale()) return;
      sanitizeDocxDom(zoomBox);
      if (editMode && canEdit) {
        bindInPlaceEditing(zoomBox);
      } else if (canEdit) {
        zoomBox.addEventListener('dblclick', (e) => {
          const pos = capturePosition(e.target?.closest?.('p') || null);
          editMode = true;
          renderCurrentMode(pos).catch((err) => {
            if (!destroyed && !ctx.isStale?.()) onRenderError?.(err);
          });
          showToast?.(t('docx.editEnabled'), 1800);
        });
      }
      attachFigs(zoomBox, isModeStale);
      applyNativeZoom();
      restorePosition(pendingPos, isModeStale);
      emitRendered();
    }

    async function renderReaderDocx(myModeSeq = modeSeq, pendingPos = null) {
      const isModeStale = () => destroyed || Boolean(ctx.isStale?.()) || myModeSeq !== modeSeq;
      onStatusBadge?.(t('docx.readerBadge'));
      stageEl.innerHTML = '';
      if (typeof global.mammoth?.convertToHtml !== 'function' || typeof global.DOMPurify?.sanitize !== 'function') {
        throw makeVendorMissingError(t('docx.readerVendor', undefined, 'The offline Word reader (mammoth / DOMPurify) is unavailable.'));
      }
      const res = await global.mammoth.convertToHtml({ arrayBuffer: currentBuffer.slice(0) });
      if (isModeStale()) return;
      const safeHtml = global.DOMPurify.sanitize(res.value || `<p>${escapeHtml(t('docx.empty'))}</p>`, {
        FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'style', 'link', 'base', 'meta', 'form', 'video', 'audio', 'source', 'picture'],
        FORBID_ATTR: ['onerror', 'onload', 'onclick', 'srcset', 'ping', 'poster', 'background'],
      });

      const tpl = document.createElement('template');
      tpl.innerHTML = safeHtml;
      sanitizeDocxDom(tpl.content);

      const wrap = document.createElement('div');
      wrap.className = 'ws-reader-wrap';

      const paper = document.createElement('article');
      paper.className = 'ws-reader-paper';
      paper.appendChild(tpl.content);

      const headings = Array.from(paper.querySelectorAll('h1, h2, h3, h4'));
      if (showToc && headings.length > 0) {
        const toc = document.createElement('aside');
        toc.className = 'ws-reader-toc';
        const title = document.createElement('div');
        title.className = 'ws-reader-toc-title';
        title.textContent = t('docx.outlineTitle');
        toc.appendChild(title);

        headings.forEach((h, idx) => {
          const level = Number(h.tagName.slice(1)) || 1;
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'ws-toc-item';
          btn.style.paddingLeft = `${6 + (level - 1) * 10}px`;
          btn.textContent = h.textContent?.trim() || t('docx.section', { number: idx + 1 });
          btn.addEventListener('click', () => {
            h.scrollIntoView({ behavior: 'smooth', block: 'start' });
          });
          toc.appendChild(btn);
        });
        wrap.appendChild(toc);
      }

      wrap.appendChild(paper);
      stageEl.appendChild(wrap);
      attachFigs(paper, isModeStale);
      restorePosition(pendingPos, isModeStale);
      emitRendered();
    }

    async function renderPdfMode(myModeSeq = modeSeq, pendingPos = null) {
      const isPdfStale = () => destroyed || Boolean(ctx.isStale?.()) || myModeSeq !== modeSeq;
      onStatusBadge?.(t('docx.converting'));
      stageEl.innerHTML =
        `<div class="ws-empty-welcome"><p>${escapeHtml(t('docx.convertingHelp'))}</p></div>`;
      const r = await apiFetch('/api/doc/convert', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          path: file.path,
          conversationId: conversationId || '',
          workspaceGen: ctx.getWorkspaceGen?.(),
        }),
      });
      const data = await r.json();
      if (isPdfStale()) return;

      if (data?.mode === 'pdf' && data.pdfUrl && mountPdfUrl) {
        onStatusBadge?.(t('docx.pdfBadge', { engine: data.engine === 'cache' ? t('viewer.pdfCache') : data.engine }));
        buildToolbar();
        updateEditUi();
        const extraRight = document.createElement('div');
        extraRight.className = 'ws-toolbar-group';
        extraRight.append(...Array.from(toolbarEl.childNodes));
        toolbarEl.innerHTML = '';

        const pdfPrev = pendingPos
          ? pendingPos.from === 'pdf'
            ? { page: pendingPos.page, scrollRatio: pendingPos.scrollRatio }
            : { scrollRatio: pendingPos.scrollRatio }
          : !consumedInitScroll
            ? prevState?.pdfState
            : null;
        consumedInitScroll = true;
        const nextCtrl = await mountPdfUrl({
          url: data.pdfUrl,
          stageEl,
          toolbarEl,
          mode: 'document',
          prevState: pdfPrev,
          extraToolbarRight: extraRight,
          registerCleanup,
          isStale: isPdfStale,
          file,
          conversationId,
          getConversationId: ctx.getConversationId,
          getWorkspaceGen: ctx.getWorkspaceGen,
          onQuoteRequest: ctx.onQuoteRequest,
          onOpenCropInCanvas: ctx.onOpenCropInCanvas,
          showToast,
        });
        if (isPdfStale()) {
          nextCtrl?.destroy?.();
          return;
        }
        pdfCtrl = nextCtrl;
      } else {
        onStatusBadge?.(t('docx.pdfFallback'));
        viewMode = 'native';
        await renderCurrentMode(pendingPos);
      }
    }

    async function renderCurrentMode(explicitPos = null) {
      if (destroyed || ctx.isStale?.()) return;
      const pos = explicitPos || (modeSeq > 0 ? capturePosition() : null);
      const myModeSeq = ++modeSeq;
      clearFigQuotes();
      if (pdfCtrl) {
        pdfCtrl.destroy();
        pdfCtrl = null;
      }
      nativeZoomBox = null;
      buildToolbar();
      updateEditUi();
      if (viewMode === 'native') {
        await renderNativeDocx(myModeSeq, pos);
      } else if (viewMode === 'reader') {
        await renderReaderDocx(myModeSeq, pos);
      } else {
        await renderPdfMode(myModeSeq, pos);
      }
    }

    keyHandler = (e) => {
      if (document.querySelector('dialog[open]')) return;
      if (destroyed || !canEdit) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        if (editMode || dirty) {
          e.preventDefault();
          saveDocxChanges({ silent: false });
        }
      }
    };
    global.addEventListener('keydown', keyHandler);

    resizeObserver = new ResizeObserver(() => {
      if (destroyed || viewMode !== 'native' || zoomMode !== 'fit') return;
      const w = stageEl.clientWidth || 0;
      if (Math.abs(w - lastObservedWidth) < 2) return;
      lastObservedWidth = w;
      if (resizeRafId) global.cancelAnimationFrame(resizeRafId);
      resizeRafId = global.requestAnimationFrame(() => {
        resizeRafId = 0;
        if (!destroyed && viewMode === 'native' && zoomMode === 'fit') {
          applyNativeZoom();
        }
      });
    });
    resizeObserver.observe(stageEl);

    await renderCurrentMode();

    return {
      isDirty: () => dirty,
      isAutoSave: () => autoSave,
      flushSave: (opts) => saveDocxChanges(opts),
      selectionAnchor(range) {
        const n = range?.startContainer, el = n?.nodeType === 1 ? n : n?.parentElement;
        const paras = getEls('native'), p = el?.closest?.('p'), idx = p ? paras.indexOf(p) : -1;
        return { kind: 'docx', paraIndex: idx, snippet: normTxt(((idx >= 0 ? p : el?.closest?.(READER_SEL)) || el)?.textContent || range?.toString?.() || '').slice(0, 60), scrollRatio: getRatio() };
      },
      getAnchorInfo() {
        const p = capturePosition();
        return { kind: 'docx', paraIndex: p.paraIndex ?? -1, snippet: p.snippet || '', scrollRatio: p.scrollRatio || 0, ...(p.page ? { page: p.page } : {}) };
      },
      jumpToAnchor(a = {}) {
        if (viewMode === 'pdf' && pdfCtrl) {
          if (Number.isInteger(a.page) && a.page >= 1) return pdfCtrl.goToPage(a.page), true;
          if (a.paraIndex >= 0 || a.snippet) { viewMode = 'native'; renderCurrentMode({ paraIndex: a.paraIndex, snippet: a.snippet, scrollRatio: a.scrollRatio, flash: true }); return true; }
          const sc = stageEl.querySelector('.ws-pdf-scroll');
          return !!(sc && a.scrollRatio > 0 && (setRatio(a.scrollRatio, sc), true));
        }
        const els = getEls(), hit = (viewMode === 'native' && a.paraIndex >= 0 ? els[a.paraIndex] : null) || (a.snippet ? findBest(els, [a.snippet], a.scrollRatio) : null);
        if (hit) return scrollToEl(hit, 48), flashEl(hit), true;
        return !!(a.scrollRatio > 0 && (setRatio(a.scrollRatio), true));
      },
      getState: () => ({
        viewMode,
        zoomMode,
        customZoom,
        showToc,
        editMode,
        autoSave,
        scrollTop: stageEl.scrollTop,
        pdfState: pdfCtrl?.getState?.() || null,
      }),
      destroy,
    };
  }

  global.WSModules = global.WSModules || {};
  global.WSModules.renderDocxPreview = renderDocxPreview;
})(window);
