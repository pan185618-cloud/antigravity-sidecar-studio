(function (global) {
  'use strict';

  const t = (key, params, fallback = key) => global.WSI18n?.t ? global.WSI18n.t(key, params, fallback) : fallback;
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || '');
  const MOD = isMac ? '⌘' : 'Ctrl+';
  const $ = (id) => document.getElementById(id);
  const icon = (name, size = 14) => global.WSIcons?.render ? global.WSIcons.render(name, { size }) : '';

  let modalEl = null;
  let returnFocusEl = null;

  function isEditableTarget(el) {
    return Boolean(el?.closest?.('input, textarea, select, [contenteditable="true"], [contenteditable=""]'));
  }

  function hasBlockingModal() {
    if (document.querySelector('dialog[open]')) return true;
    for (const el of document.querySelectorAll('[aria-modal="true"]:not(.is-hidden):not(dialog)')) {
      if (el !== modalEl) return true;
    }
    return false;
  }

  function ensureDom() {
    if (modalEl) return;
    modalEl = document.createElement('div');
    modalEl.id = 'v2ShortcutsModal';
    modalEl.className = 'ws-modal-backdrop is-hidden';
    modalEl.setAttribute('role', 'dialog');
    modalEl.setAttribute('aria-modal', 'true');
    modalEl.setAttribute('aria-labelledby', 'v2ShortcutsTitle');

    const modal = document.createElement('div');
    modal.className = 'ws-modal v2-shortcuts-modal';
    const header = document.createElement('div');
    header.className = 'ws-modal-header';
    const title = document.createElement('h4');
    title.id = 'v2ShortcutsTitle';
    title.innerHTML = `${icon('ui-keyboard', 15)}<span>${t('shortcuts.title')}</span>`;
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'ws-icon-btn ws-btn-sm';
    closeBtn.setAttribute('aria-label', t('shortcuts.close'));
    closeBtn.innerHTML = global.WSIcons?.render('ui-close', { size: 14 }) || '&times;';
    closeBtn.addEventListener('click', close);
    header.append(title, closeBtn);

    const body = document.createElement('div');
    body.className = 'ws-modal-body v2-shortcuts-grid';
    const groups = [
      {
        label: t('shortcuts.groupSearch'),
        items: [
          [`${MOD}K`, t('palette.tabQuick')],
          [`${MOD}Shift+F`, t('palette.tabSearch')],
          ['?', t('shortcuts.title')],
        ],
      },
      {
        label: t('shortcuts.groupNav'),
        items: [
          [`${MOD}\\`, t('tree.toggle', null, 'Toggle tree')],
          ['Alt+Z', t('shortcuts.toggleChrome')],
          ['Esc', t('shortcuts.close')],
        ],
      },
      {
        label: t('shortcuts.groupEdit'),
        items: [
          [`${MOD}S`, t('viewer.save', null, 'Save')],
          [`${MOD}B / I / E`, t('shortcuts.mdFormat')],
          [`${MOD}Enter`, t('shortcuts.commitBlock')],
        ],
      },
      {
        label: t('shortcuts.groupPreview'),
        items: [
          ['← / →', t('shortcuts.navMedia')],
          ['Space / M', t('shortcuts.videoPlayMute')],
          [`${MOD}Z / Y`, t('shortcuts.imageUndoRedo')],
        ],
      },
    ];

    for (const g of groups) {
      const card = document.createElement('section');
      card.className = 'v2-shortcut-group';
      const h = document.createElement('h5');
      h.textContent = g.label;
      card.appendChild(h);
      for (const [keys, desc] of g.items) {
        const row = document.createElement('div');
        row.className = 'v2-shortcut-row';
        const d = document.createElement('span');
        d.textContent = desc;
        const k = document.createElement('kbd');
        k.className = 'v2-kbd';
        k.textContent = keys;
        row.append(d, k);
        card.appendChild(row);
      }
      body.appendChild(card);
    }

    modal.append(header, body);
    modalEl.appendChild(modal);
    document.body.appendChild(modalEl);
    modalEl.addEventListener('click', (e) => { if (e.target === modalEl) close(); });
    modalEl.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    });
  }

  function open() {
    if (hasBlockingModal()) return;
    ensureDom();
    returnFocusEl = document.activeElement;
    modalEl.classList.remove('is-hidden');
    modalEl.querySelector('.ws-icon-btn')?.focus();
  }

  function close() {
    if (!modalEl || modalEl.classList.contains('is-hidden')) return;
    modalEl.classList.add('is-hidden');
    returnFocusEl?.focus?.();
  }

  function mountLaunchpad() {
    const emptyState = $('previewEmptyState');
    if (!emptyState || emptyState.querySelector('.v2-launchpad-actions')) return;
    const bar = document.createElement('div');
    bar.className = 'v2-launchpad-actions';
    const mkBtn = (id, iconName, label, hint, fn) => {
      const b = document.createElement('button');
      b.id = id;
      b.type = 'button';
      b.className = 'ws-btn-ghost v2-launchpad-btn';
      b.innerHTML = `${icon(iconName, 14)}<span>${label}</span><kbd class="v2-kbd">${hint}</kbd>`;
      b.addEventListener('click', fn);
      return b;
    };
    bar.append(
      mkBtn('v2LaunchQuickBtn', 'ui-command', t('launchpad.quickOpen'), `${MOD}K`, () => global.WSCommandPalette?.open('quick')),
      mkBtn('v2LaunchGrepBtn', 'ui-search', t('launchpad.searchContent'), `${MOD}Shift+F`, () => global.WSCommandPalette?.open('search')),
      mkBtn('v2LaunchKeysBtn', 'ui-keyboard', t('launchpad.shortcuts'), '?', () => open())
    );
    emptyState.insertBefore(bar, $('welcomeRecentDocs') || null);
  }

  function init() {
    mountLaunchpad();
    global.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key === '?') {
        if (isEditableTarget(e.target) || isEditableTarget(document.activeElement)) return;
        if (hasBlockingModal()) return;
        e.preventDefault();
        open();
      }
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();

  function buildCommands(openPalette) {
    const b = global.WSStudioBridge;
    if (!b) return [];
    const st = b.getState?.() || {};
    const cmds = [
      { id: 'cmd-search', label: t('palette.tabSearch'), hint: `${MOD}Shift+F`, icon: 'ui-search', run: () => openPalette('search') },
      { id: 'cmd-tree', label: t('tree.toggle', null, 'Toggle file tree'), hint: `${MOD}\\`, icon: 'ui-list', run: () => b.toggleTree?.() },
      { id: 'cmd-chrome', label: t('shortcuts.toggleChrome', null, 'Toggle compact chrome'), hint: 'Alt+Z', icon: 'ui-expand-chrome', run: () => b.toggleChrome?.() },
      { id: 'cmd-traj', label: t('nav.trajectory', null, 'Trajectory'), hint: '', icon: 'nav-trajectory', run: () => b.switchMode?.(st.mode === 'trajectory' ? 'workbench' : 'trajectory') },
      { id: 'cmd-shortcuts', label: t('shortcuts.title'), hint: '?', icon: 'ui-keyboard', run: () => open() },
      { id: 'cmd-update', label: t('update.open', null, 'Check for updates'), hint: '', icon: 'ui-update', run: () => b.openUpdateModal?.() },
    ];
    for (const [id, key, patch] of [
      ['default', 'appearance.default', { skin: 'default' }],
      ['obsidian', 'appearance.obsidian', { skin: 'prism', prismVariant: 'obsidian-dark' }],
      ['charcoal', 'appearance.charcoal', { skin: 'prism', prismVariant: 'warm-charcoal' }],
      ['daylight', 'appearance.daylight', { skin: 'prism', prismVariant: 'daylight-crystal' }],
      ['alabaster', 'appearance.alabaster', { skin: 'prism', prismVariant: 'warm-alabaster' }],
    ]) {
      cmds.push({ id: `cmd-skin-${id}`, label: `${t('appearance.skin', null, 'Theme')}: ${t(key, null, id)}`, hint: '', icon: 'ui-appearance', run: () => b.setAppearance?.(patch) });
    }
    for (const [fileIconStyle, key] of [['material', 'appearance.fileIconsMaterial'], ['classic', 'appearance.fileIconsClassic']]) {
      cmds.push({
        id: `cmd-file-icons-${fileIconStyle}`, label: t(key), hint: '', icon: 'ui-appearance',
        run: () => b.setAppearance?.({ fileIconStyle }),
      });
    }
    if (st.activeFile && global.WSDiffReview) {
      cmds.unshift({ id: 'cmd-diff', label: t('diff.title'), hint: '', icon: 'ui-diff', run: () => global.WSDiffReview.open?.() });
    }
    if (st.activeFile && global.WSProvenancePanel) {
      cmds.unshift({ id: 'cmd-history', label: t('provenance.title'), hint: '', icon: 'ui-history', run: () => global.WSProvenancePanel.open?.() });
    }
    return cmds;
  }

  global.WSShortcutsModal = { open, close, buildCommands };
})(window);
