(function (global) {
  'use strict';

  const doc = global.document;
  const $ = (id) => doc.getElementById(id);
  const VALID_CATS = new Set(['docx', 'pdf', 'markdown', 'code', 'text', 'pptx', 'xlsx', 'image', 'other']);
  const STATUS_KEY = { staged: 'ann.statusStaged', sent: 'ann.statusSent', resolved: 'ann.statusResolved' };

  let currentFile = null, fileAnnotations = [], matchMap = Object.create(null);
  let activeTab = 'pending', activeFilter = 'all', loadSeq = 0, activeCardId = '';
  const syncTimers = new Map();

  const t = (key, params, fallback) => {
    const val = global.WSI18n?.t?.(key, params);
    return val && val !== key ? val : (fallback || key);
  };
  const icon = (name, size = 12) => global.WSIcons?.render?.(name, { size }) || '';
  const bridge = () => global.WSStudioBridge;
  const hl = () => global.WSInlineHighlights;
  const samePath = (a, b) => Boolean(a && b) && String(a).replace(/\\/g, '/') === String(b).replace(/\\/g, '/');

  async function apiJson(url, body) {
    const fetchFn = global.WSShared?.apiFetch || global.fetch.bind(global);
    const opts = body !== undefined
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : { method: 'GET' };
    const resp = await fetchFn(url, opts);
    let data = null;
    try { data = await resp.json(); } catch {}
    if (!resp.ok || data?.success === false) throw new Error(data?.error || `HTTP ${resp.status}`);
    return data;
  }

  const showErr = (err) => bridge()?.showToast?.(t('ann.saveFailed', { error: err?.message || String(err) }, 'Sync failed'), 2600);

  function buildPayload(input, status) {
    const f = input?.file || currentFile || bridge()?.getState?.()?.activeFile;
    if (!f?.path || !String(input?.text || '').trim()) return null;
    const p = {
      filePath: f.path,
      fileName: String(f.name || '').slice(0, 512),
      relPath: String(f.relPath || '').slice(0, 2048),
      category: VALID_CATS.has(f.category) ? f.category : 'other',
      text: String(input.text).slice(0, 4000),
      prefix: String(input.prefix || '').slice(0, 120),
      suffix: String(input.suffix || '').slice(0, 120),
      comment: String(input.comment || '').slice(0, 4000),
      locationLabel: String(input.locationLabel || '').slice(0, 200),
      anchor: input.anchor && typeof input.anchor === 'object' ? input.anchor : null,
      status,
    };
    if (input.id) p.id = String(input.id).slice(0, 128);
    return p;
  }

  function upsertLocal(item) {
    if (!item?.id || !currentFile?.path || !samePath(item.filePath, currentFile.path)) return;
    const idx = fileAnnotations.findIndex((x) => x.id === item.id);
    if (idx >= 0) fileAnnotations[idx] = item; else fileAnnotations.push(item);
    syncAllUi();
  }

  function removeLocal(id) {
    const prev = fileAnnotations.length;
    fileAnnotations = fileAnnotations.filter((x) => x.id !== id);
    if (activeCardId === id) closeCard();
    if (fileAnnotations.length !== prev) syncAllUi();
  }

  function syncTriggerUi() {
    const stagedN = bridge()?.getState?.()?.stagedComments?.length || 0;
    const fileN = fileAnnotations.length;
    const total = stagedN || fileN;
    if ($('stagedTabPendingCount')) $('stagedTabPendingCount').textContent = String(stagedN);
    if ($('stagedTabFileCount')) $('stagedTabFileCount').textContent = String(fileN);
    $('stagedCommentsBtn')?.classList.toggle('is-hidden', total === 0);
    if ($('stagedCommentsCount')) $('stagedCommentsCount').textContent = String(total);
    const col = $('collapsedStagedBtn'), app = $('ws-app');
    if (col && app) {
      col.classList.toggle('is-hidden', !app.classList.contains('is-chrome-collapsed') || total === 0);
      const b = col.querySelector('.ws-badge');
      if (b) b.textContent = String(total);
    }
  }

  function syncAllUi() {
    hl()?.setAnnotations?.(currentFile?.path || '', fileAnnotations);
    renderFilePane();
    syncTriggerUi();
    if (activeCardId && !fileAnnotations.some((x) => x.id === activeCardId)) closeCard();
  }

  function setActiveTab(tab) {
    activeTab = tab === 'file' ? 'file' : 'pending';
    const isFile = activeTab === 'file';
    $('stagedTabPendingBtn')?.classList.toggle('is-active', !isFile);
    $('stagedTabPendingBtn')?.setAttribute('aria-selected', String(!isFile));
    $('stagedTabFileBtn')?.classList.toggle('is-active', isFile);
    $('stagedTabFileBtn')?.setAttribute('aria-selected', String(isFile));
    $('stagedCommentsList')?.classList.toggle('is-hidden', isFile);
    doc.querySelector('#stagedCommentsPopover .ws-staged-footer')?.classList.toggle('is-hidden', isFile);
    $('stagedCommentsClearBtn')?.classList.toggle('is-hidden', isFile);
    $('fileAnnotationsPane')?.classList.toggle('is-hidden', !isFile);
    if (isFile) renderFilePane();
  }

  async function saveItemComment(item, newComment) {
    const val = String(newComment ?? '').slice(0, 4000);
    try {
      const res = await apiJson('/api/annotations/update', { id: item.id, patch: { comment: val } });
      if (res.item) upsertLocal(res.item);
      if (item.status === 'staged') bridge()?.updateStagedCommentById?.(item.id, val);
      bridge()?.showToast?.(t('ann.saved', null, 'Note saved'), 1500);
      return res.item || null;
    } catch (err) { showErr(err); return null; }
  }

  async function sendItemToAi(item, commentOverride) {
    const comment = commentOverride !== undefined ? String(commentOverride).trim() : String(item.comment || '').trim();
    const ok = await bridge()?.sendQuoteMessage?.({
      file: currentFile || { path: item.filePath, name: item.fileName, relPath: item.relPath, category: item.category },
      text: item.text, locationLabel: item.locationLabel, comment,
    });
    if (!ok) return false;
    try {
      const res = await apiJson('/api/annotations/update', { id: item.id, patch: { comment, status: 'sent' } });
      if (item.status === 'staged') bridge()?.removeStagedCommentById?.(item.id);
      if (res.item) upsertLocal(res.item);
      return true;
    } catch (err) { showErr(err); return false; }
  }

  async function toggleResolveItem(item) {
    const next = item.status === 'resolved' ? (item.sentAt ? 'sent' : 'staged') : 'resolved';
    try {
      const res = await apiJson('/api/annotations/update', { id: item.id, patch: { status: next } });
      if (item.status === 'staged' && next === 'resolved') bridge()?.removeStagedCommentById?.(item.id);
      if (res.item) upsertLocal(res.item);
      bridge()?.showToast?.(t(next === 'resolved' ? 'ann.resolvedToast' : 'ann.reopenedToast'), 1600);
    } catch (err) { showErr(err); }
  }

  async function deleteItem(item) {
    try {
      await apiJson('/api/annotations/delete', { id: item.id });
      if (item.status === 'staged') bridge()?.removeStagedCommentById?.(item.id);
      removeLocal(item.id);
      bridge()?.showToast?.(t('ann.deleted', null, 'Deleted'), 1500);
    } catch (err) { showErr(err); }
  }

  function makeBtn(label, iconName, cls, onClick) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = `ws-ann-btn${cls ? ` ${cls}` : ''}`;
    if (iconName) { const sp = doc.createElement('span'); sp.innerHTML = icon(iconName, 12); btn.appendChild(sp); }
    const tx = doc.createElement('span'); tx.textContent = label; btn.appendChild(tx);
    btn.addEventListener('click', onClick);
    return btn;
  }

  function buildActionRow(item, ta, { isCard = false } = {}) {
    const actions = doc.createElement('div');
    actions.className = 'ws-ann-actions';
    const saveBtn = makeBtn(t('ann.saveComment'), 'ui-check', 'is-primary', async () => {
      saveBtn.disabled = true;
      const saved = await saveItemComment(item, ta.value);
      if (isCard && saved) closeCard();
      else if (!saved) saveBtn.disabled = false;
    });
    if (!isCard) {
      saveBtn.disabled = true;
      ta.addEventListener('input', () => { saveBtn.disabled = ta.value === (item.comment || ''); });
    }
    ta.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !saveBtn.disabled) { e.preventDefault(); saveBtn.click(); }
    });
    actions.appendChild(saveBtn);
    if (!isCard) {
      actions.appendChild(makeBtn(t('ann.jump'), 'ui-pin-jump', '', () => {
        bridge()?.closeStagedPopover?.();
        if (!hl()?.flashAnnotation?.(item.id) && item.anchor) bridge()?.getActiveController?.()?.jumpToAnchor?.(item.anchor);
      }));
    }
    const sendBtn = makeBtn(t(item.status === 'sent' ? 'ann.resendAi' : 'ann.sendAi'), 'ui-send', '', async () => {
      sendBtn.disabled = true;
      const ok = await sendItemToAi(item, ta.value);
      if (isCard && ok) closeCard(); else sendBtn.disabled = false;
    });
    const resBtn = makeBtn(
      t(item.status === 'resolved' ? 'ann.reopen' : 'ann.resolve'),
      item.status === 'resolved' ? 'ui-history' : 'ui-check',
      '',
      async () => { await toggleResolveItem(item); if (isCard) closeCard(); }
    );
    const delBtn = makeBtn(t('ann.delete'), 'ui-close', 'is-danger ws-ann-act-end', async () => {
      await deleteItem(item); if (isCard) closeCard();
    });
    actions.append(sendBtn, resBtn, delBtn);
    return actions;
  }

  function renderFilePane() {
    const pane = $('fileAnnotationsPane');
    if (!pane) return;
    pane.replaceChildren();
    if (!currentFile?.path) {
      const p = doc.createElement('p'); p.className = 'ws-ann-empty'; p.textContent = t('ann.noFile'); pane.appendChild(p); return;
    }
    const counts = { all: fileAnnotations.length, staged: 0, sent: 0, resolved: 0 };
    for (const a of fileAnnotations) if (counts[a.status] != null) counts[a.status]++;
    const filters = doc.createElement('div');
    filters.className = 'ws-ann-filters';
    for (const [k, ik] of [['all', 'ann.filterAll'], ['staged', 'ann.filterStaged'], ['sent', 'ann.filterSent'], ['resolved', 'ann.filterResolved']]) {
      const chip = doc.createElement('button');
      chip.type = 'button';
      chip.className = `ws-ann-filter${activeFilter === k ? ' is-active' : ''}`;
      chip.textContent = `${t(ik)} (${counts[k]})`;
      chip.addEventListener('click', () => { activeFilter = k; renderFilePane(); });
      filters.appendChild(chip);
    }
    pane.appendChild(filters);

    const list = doc.createElement('div');
    list.className = 'ws-ann-list';
    const visible = activeFilter === 'all' ? fileAnnotations : fileAnnotations.filter((x) => x.status === activeFilter);
    if (!visible.length) {
      const p = doc.createElement('p'); p.className = 'ws-ann-empty';
      p.textContent = t(fileAnnotations.length ? 'ann.emptyFilter' : 'ann.emptyFile');
      list.appendChild(p); pane.appendChild(list); return;
    }
    for (const item of visible) {
      const card = doc.createElement('div');
      card.className = `ws-ann-item${item.status === 'resolved' ? ' is-resolved' : ''}`;
      card.dataset.annId = item.id;
      const head = doc.createElement('div');
      head.className = 'ws-ann-item-head';
      const badge = doc.createElement('span');
      badge.className = `ws-ann-status-badge is-${item.status}`;
      badge.textContent = t(STATUS_KEY[item.status] || 'ann.statusStaged');
      head.appendChild(badge);
      if (item.status !== 'resolved' && matchMap[item.id] === false) {
        const un = doc.createElement('span'); un.className = 'ws-ann-unmatched'; un.textContent = t('ann.unmatched'); head.appendChild(un);
      }
      if (item.locationLabel) {
        const loc = doc.createElement('span'); loc.className = 'ws-ann-loc'; loc.textContent = item.locationLabel; loc.title = item.locationLabel; head.appendChild(loc);
      }
      const ex = doc.createElement('p'); ex.className = 'ws-ann-excerpt'; ex.textContent = item.text;
      const ta = doc.createElement('textarea'); ta.className = 'ws-ann-comment'; ta.rows = 2; ta.value = item.comment || ''; ta.placeholder = t('ann.commentPlaceholder');
      card.append(head, ex, ta, buildActionRow(item, ta));
      list.appendChild(card);
    }
    pane.appendChild(list);
  }

  function closeCard() {
    const card = $('wsAnnotationCard');
    activeCardId = '';
    if (!card) return;
    card.classList.add('is-hidden');
    card.setAttribute('aria-hidden', 'true');
    card.replaceChildren();
  }

  function openCard(item, anchorRect) {
    const card = $('wsAnnotationCard');
    if (!card || !item) return;
    const fresh = fileAnnotations.find((x) => x.id === item.id) || item;
    activeCardId = fresh.id;
    card.replaceChildren();
    const head = doc.createElement('div'); head.className = 'ws-ann-card-head';
    const title = doc.createElement('span'); title.className = 'ws-ann-card-title'; title.textContent = t('ann.cardTitle');
    const badge = doc.createElement('span'); badge.className = `ws-ann-status-badge is-${fresh.status}`; badge.textContent = t(STATUS_KEY[fresh.status] || 'ann.statusStaged');
    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button'; closeBtn.className = 'ws-icon-btn ws-btn-sm ws-ann-card-close';
    closeBtn.innerHTML = icon('ui-close', 13) || '&times;';
    closeBtn.setAttribute('aria-label', t('common.close', null, 'Close'));
    closeBtn.addEventListener('click', closeCard);
    head.append(title, badge, closeBtn);
    const ex = doc.createElement('p'); ex.className = 'ws-ann-excerpt'; ex.textContent = fresh.text;
    const ta = doc.createElement('textarea'); ta.className = 'ws-ann-comment'; ta.rows = 3; ta.value = fresh.comment || ''; ta.placeholder = t('ann.commentPlaceholder');
    const hint = doc.createElement('div'); hint.className = 'ws-ann-card-hint'; hint.textContent = t('ann.hotkeyHint');
    card.append(head, ex, ta, hint, buildActionRow(fresh, ta, { isCard: true }));
    card.classList.remove('is-hidden');
    card.setAttribute('aria-hidden', 'false');
    const r = anchorRect || { left: 24, top: 80, bottom: 80 };
    const vw = global.innerWidth || 800, vh = global.innerHeight || 600, cw = card.offsetWidth || 320, ch = card.offsetHeight || 220;
    const left = Math.min(Math.max(r.left, 12), Math.max(12, vw - cw - 12));
    const top = r.bottom + 8 + ch <= vh - 12 ? r.bottom + 8 : Math.max(12, r.top - ch - 8);
    card.style.left = `${Math.round(left)}px`;
    card.style.top = `${Math.round(top)}px`;
    ta.focus();
  }

  async function onFileOpened(file) {
    closeCard();
    const seq = ++loadSeq;
    currentFile = file?.path ? { ...file } : null;
    matchMap = Object.create(null);
    if (!currentFile) { fileAnnotations = []; hl()?.clear?.(); renderFilePane(); syncTriggerUi(); return; }
    try {
      const data = await apiJson(`/api/annotations?path=${encodeURIComponent(currentFile.path)}`);
      if (seq !== loadSeq) return;
      fileAnnotations = Array.isArray(data?.items) ? data.items : [];
      syncAllUi();
    } catch {
      if (seq !== loadSeq) return;
      fileAnnotations = []; syncAllUi();
    }
  }

  async function recordQuote(input, status) {
    const body = buildPayload(input, status);
    if (!body) return null;
    try {
      const res = await apiJson('/api/annotations', body);
      if (res.item) upsertLocal(res.item);
      return res.item || null;
    } catch (err) { showErr(err); return null; }
  }

  function syncStagedComment(id, comment) {
    if (!id) return;
    const hit = fileAnnotations.find((x) => x.id === id);
    if (hit) hit.comment = String(comment || '');
    if (syncTimers.has(id)) global.clearTimeout(syncTimers.get(id));
    syncTimers.set(id, global.setTimeout(async () => {
      syncTimers.delete(id);
      try {
        const res = await apiJson('/api/annotations/update', { id, patch: { comment: String(comment || '').slice(0, 4000) } });
        if (res.item) upsertLocal(res.item);
      } catch {}
    }, 350));
  }

  async function removeStagedById(id) {
    if (!id) return;
    if (syncTimers.has(id)) { global.clearTimeout(syncTimers.get(id)); syncTimers.delete(id); }
    removeLocal(id);
    try { await apiJson('/api/annotations/delete', { id }); } catch {}
  }

  async function markSentByIds(ids) {
    if (!Array.isArray(ids) || !ids.length) return;
    try {
      const res = await apiJson('/api/annotations/mark-sent', { ids });
      for (const item of (res?.items || [])) upsertLocal(item);
    } catch {}
  }

  function mount() {
    $('stagedTabPendingBtn')?.addEventListener('click', () => setActiveTab('pending'));
    $('stagedTabFileBtn')?.addEventListener('click', () => setActiveTab('file'));
    doc.addEventListener('mousedown', (e) => {
      if (!activeCardId) return;
      const card = $('wsAnnotationCard');
      if (card && !card.contains(e.target) && !e.target.closest?.('.ws-hl-rect')) closeCard();
    });
    doc.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && activeCardId) { e.stopPropagation(); closeCard(); }
    });
    global.addEventListener('resize', () => { if (activeCardId) closeCard(); });
    syncTriggerUi();
  }

  global.WSAnnotationsPanel = {
    onFileOpened,
    recordSentQuote: (p) => recordQuote(p, 'sent'),
    recordStagedQuote: (item) => recordQuote(item, 'staged'),
    syncStagedComment, removeStagedById, markSentByIds,
    onMatchMapUpdated: (m) => { matchMap = m || Object.create(null); if (activeTab === 'file') renderFilePane(); },
    onPopoverOpened: () => {
      const sn = bridge()?.getState?.()?.stagedComments?.length || 0;
      setActiveTab(sn === 0 && fileAnnotations.length > 0 ? 'file' : activeTab);
      syncTriggerUi();
    },
    onStagedUiRendered: syncTriggerUi,
    getFileCount: () => fileAnnotations.length,
    getFileAnnotations: () => fileAnnotations.slice(),
    openCard, closeCard, setActiveTab,
  };
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', mount, { once: true });
  else mount();
})(window);
