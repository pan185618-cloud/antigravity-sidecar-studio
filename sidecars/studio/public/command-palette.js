(function (global) {
  'use strict';

  const t = (key, params, fallback = key) => global.WSI18n?.t ? global.WSI18n.t(key, params, fallback) : fallback;
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || '');
  const MOD = isMac ? '⌘' : 'Ctrl+';

  let paletteModal = null;
  let activeTab = 'quick';
  let activeScope = 'workspace';
  let selectedIndex = 0;
  let currentItems = [];
  let grepAbort = null;
  let grepDebounce = null;
  let searchGen = 0;
  let returnFocusEl = null;

  const $ = (id) => document.getElementById(id);
  const bridge = () => global.WSStudioBridge;
  const icon = (name, size = 14) => global.WSIcons?.render ? global.WSIcons.render(name, { size }) : '';

  function hasBlockingModal() {
    if (document.querySelector('dialog[open]')) return true;
    for (const el of document.querySelectorAll('[aria-modal="true"]:not(.is-hidden):not(dialog)')) {
      if (el !== paletteModal) return true;
    }
    return false;
  }

  function fuzzyScore(text, query) {
    if (!query) return 1;
    const tl = String(text || '').toLowerCase();
    const ql = query.toLowerCase();
    const idx = tl.indexOf(ql);
    if (idx !== -1) return 1000 - idx * 2 - tl.length * 0.05;
    let qi = 0;
    let score = 0;
    for (let i = 0; i < tl.length && qi < ql.length; i++) {
      if (tl[i] === ql[qi]) {
        score += 12;
        qi++;
      }
    }
    return qi === ql.length ? score : 0;
  }

  function buildCommands() {
    return global.WSShortcutsModal?.buildCommands?.(openPalette) || [];
  }

  function ensurePaletteDom() {
    if (paletteModal) return;
    paletteModal = document.createElement('div');
    paletteModal.id = 'v2CommandPalette';
    paletteModal.className = 'ws-modal-backdrop v2-palette-backdrop is-hidden';
    paletteModal.setAttribute('role', 'dialog');
    paletteModal.setAttribute('aria-modal', 'true');
    paletteModal.setAttribute('aria-label', t('palette.buttonTitle'));

    const box = document.createElement('div');
    box.className = 'v2-palette-modal';

    const head = document.createElement('div');
    head.className = 'v2-palette-head';

    const tabs = document.createElement('div');
    tabs.className = 'v2-palette-tabs';
    tabs.setAttribute('role', 'tablist');

    const tabQuick = document.createElement('button');
    tabQuick.type = 'button';
    tabQuick.className = 'v2-palette-tab is-active';
    tabQuick.dataset.tab = 'quick';
    tabQuick.textContent = t('palette.tabQuick');

    const tabSearch = document.createElement('button');
    tabSearch.type = 'button';
    tabSearch.className = 'v2-palette-tab';
    tabSearch.dataset.tab = 'search';
    tabSearch.textContent = t('palette.tabSearch');

    tabs.append(tabQuick, tabSearch);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'ws-icon-btn ws-btn-sm';
    closeBtn.setAttribute('aria-label', t('shortcuts.close'));
    closeBtn.innerHTML = icon('ui-close') || '&times;';
    closeBtn.addEventListener('click', () => closePalette());
    head.append(tabs, closeBtn);

    const inputRow = document.createElement('div');
    inputRow.className = 'v2-palette-input-row';
    const searchIcon = document.createElement('span');
    searchIcon.className = 'v2-palette-search-icon';
    searchIcon.innerHTML = icon('ui-search', 14);
    const input = document.createElement('input');
    input.id = 'v2PaletteInput';
    input.type = 'search';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.placeholder = t('palette.placeholder');
    inputRow.append(searchIcon, input);

    const scopeBar = document.createElement('div');
    scopeBar.id = 'v2GrepScopeBar';
    scopeBar.className = 'v2-grep-scope-bar is-hidden';
    for (const [id, key] of [['workspace', 'grep.scopeWorkspace'], ['open', 'grep.scopeOpen'], ['produced', 'grep.scopeProduced']]) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ws-chip-btn' + (id === activeScope ? ' is-active' : '');
      btn.dataset.scope = id;
      btn.textContent = t(key);
      btn.addEventListener('click', () => {
        activeScope = id;
        scopeBar.querySelectorAll('[data-scope]').forEach((b) => b.classList.toggle('is-active', b.dataset.scope === id));
        triggerGrepSearch(input.value);
      });
      scopeBar.appendChild(btn);
    }
    const statusEl = document.createElement('span');
    statusEl.id = 'v2GrepStatus';
    statusEl.className = 'v2-grep-status';
    scopeBar.appendChild(statusEl);

    const list = document.createElement('div');
    list.id = 'v2PaletteList';
    list.className = 'v2-palette-list';
    list.setAttribute('role', 'listbox');

    const foot = document.createElement('div');
    foot.className = 'v2-palette-foot';
    foot.textContent = t('palette.shortcutHint');

    box.append(head, inputRow, scopeBar, list, foot);
    paletteModal.appendChild(box);
    document.body.appendChild(paletteModal);

    tabs.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-tab]');
      if (!btn) return;
      switchPaletteTab(btn.dataset.tab);
    });

    paletteModal.addEventListener('click', (e) => {
      if (e.target === paletteModal) closePalette();
    });

    input.addEventListener('input', () => {
      selectedIndex = 0;
      if (activeTab === 'quick') {
        void renderQuickResults(input.value);
      } else {
        clearTimeout(grepDebounce);
        grepDebounce = setTimeout(() => triggerGrepSearch(input.value), 180);
      }
    });

    box.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closePalette();
        return;
      }
      if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
        if (document.activeElement === input) {
          e.preventDefault();
          switchPaletteTab(activeTab === 'quick' ? 'search' : 'quick');
          return;
        }
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (currentItems.length) {
          selectedIndex = (selectedIndex + 1) % currentItems.length;
          syncSelection();
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (currentItems.length) {
          selectedIndex = (selectedIndex - 1 + currentItems.length) % currentItems.length;
          syncSelection();
        }
      } else if (e.key === 'Enter' && currentItems[selectedIndex]) {
        e.preventDefault();
        activateItem(currentItems[selectedIndex]);
      }
    });
  }

  function switchPaletteTab(tab) {
    activeTab = tab === 'search' ? 'search' : 'quick';
    selectedIndex = 0;
    paletteModal.querySelectorAll('.v2-palette-tab').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.tab === activeTab);
    });
    const input = $('v2PaletteInput');
    const scopeBar = $('v2GrepScopeBar');
    scopeBar.classList.toggle('is-hidden', activeTab !== 'search');
    input.placeholder = t(activeTab === 'search' ? 'grep.placeholder' : 'palette.placeholder');
    if (activeTab === 'quick') {
      grepAbort?.abort();
      void renderQuickResults(input.value);
    } else {
      triggerGrepSearch(input.value);
    }
    input.focus();
  }

  function syncSelection() {
    const list = $('v2PaletteList');
    if (!list) return;
    const rows = list.querySelectorAll('.v2-palette-item');
    rows.forEach((row, idx) => {
      const sel = idx === selectedIndex;
      row.classList.toggle('is-selected', sel);
      row.setAttribute('aria-selected', String(sel));
      if (sel) row.scrollIntoView?.({ block: 'nearest' });
    });
  }

  function appendHighlightedText(parent, text, matchStart, matchLen) {
    const str = String(text || '');
    if (!Number.isInteger(matchStart) || matchStart < 0 || matchLen <= 0) {
      parent.appendChild(document.createTextNode(str));
      return;
    }
    const before = str.slice(0, matchStart);
    const hit = str.slice(matchStart, matchStart + matchLen);
    const after = str.slice(matchStart + matchLen);
    if (before) parent.appendChild(document.createTextNode(before));
    const mark = document.createElement('mark');
    mark.className = 'v2-grep-mark';
    mark.textContent = hit;
    parent.appendChild(mark);
    if (after) parent.appendChild(document.createTextNode(after));
  }

  function renderPaletteRows(items, emptyText) {
    const list = $('v2PaletteList');
    if (!list) return;
    list.replaceChildren();
    currentItems = items;
    if (selectedIndex >= items.length) selectedIndex = Math.max(0, items.length - 1);

    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'v2-palette-empty';
      empty.textContent = emptyText;
      list.appendChild(empty);
      return;
    }

    let lastGroup = null;
    items.forEach((item, idx) => {
      if (item.group && item.group !== lastGroup) {
        lastGroup = item.group;
        const hdr = document.createElement('div');
        hdr.className = 'v2-palette-group';
        hdr.textContent = item.group;
        list.appendChild(hdr);
      }
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'v2-palette-item' + (idx === selectedIndex ? ' is-selected' : '');
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(idx === selectedIndex));

      const left = document.createElement('span');
      left.className = 'v2-palette-item-main';
      if (item.icon) {
        const ic = document.createElement('span');
        ic.className = 'v2-palette-item-icon';
        ic.innerHTML = icon(item.icon, 14);
        left.appendChild(ic);
      }
      const texts = document.createElement('span');
      texts.className = 'v2-palette-item-texts';
      const title = document.createElement('span');
      title.className = 'v2-palette-item-title';
      title.textContent = item.title;
      texts.appendChild(title);

      if (item.snippet != null) {
        const sub = document.createElement('span');
        sub.className = 'v2-palette-item-snippet';
        appendHighlightedText(sub, item.snippet, item.matchStart, item.matchLen);
        texts.appendChild(sub);
      } else if (item.subtitle) {
        const sub = document.createElement('span');
        sub.className = 'v2-palette-item-sub';
        sub.textContent = item.subtitle;
        texts.appendChild(sub);
      }
      left.appendChild(texts);
      row.appendChild(left);

      if (item.hint) {
        const kbd = document.createElement('kbd');
        kbd.className = 'v2-kbd';
        kbd.textContent = item.hint;
        row.appendChild(kbd);
      }

      row.addEventListener('mouseenter', () => {
        selectedIndex = idx;
        syncSelection();
      });
      row.addEventListener('click', () => activateItem(item));
      list.appendChild(row);
    });
  }

  async function renderQuickResults(rawQuery) {
    const gen = ++searchGen;
    const q = String(rawQuery || '').trim();
    const b = bridge();
    const items = [];
    const seenPaths = new Set();

    const openTabs = b?.getOpenTabs?.() || [];
    for (const f of openTabs) {
      const score = fuzzyScore(`${f.name} ${f.relPath || f.path}`, q);
      if (score > 0) {
        seenPaths.add(f.path);
        items.push({
          group: t('palette.openTabs'),
          title: f.name || f.relPath,
          subtitle: f.relPath || f.path,
          icon: global.WSIcons?.fileIconName?.(f) || 'other',
          score: score + 200,
          file: f,
        });
      }
    }

    const produced = b?.getProducedDocs?.() || [];
    for (const f of produced) {
      if (seenPaths.has(f.path)) continue;
      const score = fuzzyScore(`${f.name} ${f.relPath || f.path}`, q);
      if (score > 0) {
        seenPaths.add(f.path);
        items.push({
          group: t('palette.producedDocs'),
          title: f.name || f.relPath,
          subtitle: f.relPath || f.path,
          icon: global.WSIcons?.fileIconName?.(f) || 'other',
          score: score + 100,
          file: f,
        });
      }
    }

    const cmds = buildCommands();
    for (const cmd of cmds) {
      const score = fuzzyScore(cmd.label, q);
      if (score > 0) {
        items.push({
          group: t('palette.commands'),
          title: cmd.label,
          hint: cmd.hint,
          icon: cmd.icon,
          score,
          run: cmd.run,
        });
      }
    }

    renderPaletteRows(items.slice(0, 40), t('palette.noResults'));

    const root = b?.getActiveRoot?.();
    if (q.length >= 2 && root && global.WSShared?.apiFetch) {
      try {
        const url = `/api/workspace/search?root=${encodeURIComponent(root)}&q=${encodeURIComponent(q)}&limit=20&workspaceGen=${encodeURIComponent(b.getWorkspaceGen?.() ?? '')}`;
        const res = await global.WSShared.apiFetch(url);
        const data = await res.json();
        if (gen !== searchGen || activeTab !== 'quick') return;
        if (data?.success && Array.isArray(data.results)) {
          const extra = [];
          for (const f of data.results) {
            if (seenPaths.has(f.path)) continue;
            seenPaths.add(f.path);
            extra.push({
              group: t('palette.workspaceFiles'),
              title: f.name || f.relPath,
              subtitle: f.relPath || f.path,
              icon: global.WSIcons?.fileIconName?.(f) || 'other',
              file: f,
            });
          }
          if (extra.length) {
            renderPaletteRows([...items, ...extra].slice(0, 50), t('palette.noResults'));
          }
        }
      } catch {}
    }
  }

  async function triggerGrepSearch(rawQuery) {
    const gen = ++searchGen;
    grepAbort?.abort();
    const q = String(rawQuery || '').trim();
    const statusEl = $('v2GrepStatus');
    if (!q) {
      if (statusEl) statusEl.textContent = '';
      renderPaletteRows([], t('grep.placeholder'));
      return;
    }
    const b = bridge();
    if (!b || !global.WSShared?.apiFetch) return;
    if (statusEl) statusEl.textContent = t('grep.searching');

    const ctrl = new AbortController();
    grepAbort = ctrl;
    const params = new URLSearchParams({
      q,
      scope: activeScope,
      workspaceGen: String(b.getWorkspaceGen?.() ?? ''),
      conversationId: String(b.getConversationId?.() ?? ''),
      limit: '80',
    });
    if (activeScope === 'workspace') {
      const root = b.getActiveRoot?.();
      if (!root) {
        if (statusEl) statusEl.textContent = '';
        renderPaletteRows([], t('grep.noMatches'));
        return;
      }
      params.set('root', root);
    } else {
      const src = activeScope === 'open' ? (b.getOpenTabs?.() || []) : (b.getProducedDocs?.() || []);
      const paths = src.map((f) => f?.path).filter(Boolean).slice(0, 100);
      if (!paths.length) {
        if (statusEl) statusEl.textContent = '';
        renderPaletteRows([], t('grep.noMatches'));
        return;
      }
      params.set('files', JSON.stringify(paths));
    }

    try {
      const res = await global.WSShared.apiFetch(`/api/workspace/grep?${params.toString()}`, { signal: ctrl.signal });
      const data = await res.json();
      if (gen !== searchGen || activeTab !== 'search') return;
      if (!res.ok || !data?.success) {
        if (statusEl) statusEl.textContent = '';
        renderPaletteRows([], data?.error || t('grep.noMatches'));
        return;
      }
      const matches = Array.isArray(data.matches) ? data.matches : [];
      if (statusEl) {
        statusEl.textContent = data.truncated
          ? `${t('grep.matchCount', { count: matches.length })} · ${t('grep.truncated')}`
          : t('grep.matchCount', { count: matches.length });
      }
      const rows = matches.map((m) => ({
        group: m.relPath || m.name,
        title: `${m.name}:${m.line}`,
        snippet: m.lineText,
        matchStart: m.matchStart,
        matchLen: m.matchLen,
        hint: `L${m.line}`,
        icon: global.WSIcons?.fileIconName?.({ name: m.name, category: m.category, ext: m.ext }) || 'code',
        file: { path: m.path, relPath: m.relPath, name: m.name, ext: m.ext, category: m.category },
        line: m.line,
      }));
      renderPaletteRows(rows, t('grep.noMatches'));
    } catch (err) {
      if (err?.name === 'AbortError') return;
      if (statusEl) statusEl.textContent = '';
      renderPaletteRows([], t('grep.noMatches'));
    }
  }

  async function activateItem(item) {
    closePalette({ restoreFocus: false });
    if (typeof item.run === 'function') {
      item.run();
      return;
    }
    if (item.file && bridge()?.openFile) {
      await bridge().openFile(item.file);
      if (Number.isInteger(item.line)) {
        setTimeout(() => {
          bridge()?.getActiveController?.()?.jumpToAnchor?.({ kind: 'text', startLine: item.line, endLine: item.line });
        }, 60);
      }
    }
  }

  function openPalette(tab = 'quick') {
    if (hasBlockingModal()) return;
    ensurePaletteDom();
    returnFocusEl = document.activeElement;
    paletteModal.classList.remove('is-hidden');
    switchPaletteTab(tab);
  }

  function closePalette({ restoreFocus = true } = {}) {
    if (!paletteModal || paletteModal.classList.contains('is-hidden')) return;
    grepAbort?.abort();
    paletteModal.classList.add('is-hidden');
    if (restoreFocus && returnFocusEl?.focus) returnFocusEl.focus();
  }

  function mountTopbarTrigger() {
    const topRight = document.querySelector('.ws-topbar-right');
    if (topRight && !$('v2CommandTriggerBtn')) {
      const btn = document.createElement('button');
      btn.id = 'v2CommandTriggerBtn';
      btn.type = 'button';
      btn.className = 'ws-chip-btn v2-cmd-trigger';
      btn.title = `${t('palette.buttonTitle')} (${MOD}K)`;
      btn.setAttribute('aria-label', btn.title);
      btn.innerHTML = `${icon('ui-search', 13)}<kbd class="v2-kbd-inline">${MOD}K</kbd>`;
      btn.addEventListener('click', () => openPalette('quick'));
      topRight.insertBefore(btn, $('appearanceBtn') || topRight.firstChild);
    }
  }

  function init() {
    mountTopbarTrigger();
    global.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      const mod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
      if (mod && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        openPalette(e.shiftKey ? 'search' : 'quick');
        return;
      }
      if (mod && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        openPalette('search');
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }

  global.WSCommandPalette = { open: openPalette, close: closePalette, fuzzyScore };
})(window);
