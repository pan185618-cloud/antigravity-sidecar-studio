(function (global) {
  'use strict';

  const $ = id => document.getElementById(id);
  const fontEvent = 'ws-md-font-size-change';
  const validMdFontSize = value => Number.isInteger(value) && value >= 12 && value <= 24;

  function bindFontControls(group, onChange) {
    const controller = new AbortController();
    const { signal } = controller;
    const api = global.WSMdFontSize;
    const decrease = group.querySelector('[data-font-action="decrease"]');
    const reset = group.querySelector('[data-font-action="reset"]');
    const increase = group.querySelector('[data-font-action="increase"]');

    function sync() {
      const size = api.get();
      decrease.disabled = size === 12;
      increase.disabled = size === 24;
      reset.textContent = size + 'px';
      reset.setAttribute('aria-label', size + 'px · ' + reset.title);
    }
    decrease.setAttribute('aria-label', decrease.title);
    increase.setAttribute('aria-label', increase.title);
    decrease.addEventListener('click', () => api.step(-1), { signal });
    increase.addEventListener('click', () => api.step(1), { signal });
    reset.addEventListener('click', () => api.reset(), { signal });
    global.addEventListener(fontEvent, () => {
      sync();
      onChange?.();
    }, { signal });
    sync();
    return () => controller.abort();
  }

  function mountFontControls(parent, onChange) {
    const group = $('appearancePopover').querySelector('.ws-md-font-controls').cloneNode(true);
    parent.appendChild(group);
    return bindFontControls(group, onChange);
  }

  function initFileMenu() {
    const wrap = $('previewHeaderMoreWrap');
    const trigger = $('previewHeaderMoreBtn');
    const menu = $('previewHeaderMoreMenu');
    const openLocal = $('previewOpenLocalBtn');
    const localItem = menu.querySelector('[data-file-action="previewOpenLocalBtn"]');
    const revealBtn = $('previewRevealBtn');
    const revealItem = menu.querySelector('[data-file-action="previewRevealBtn"]');
    const isOpen = () => trigger.getAttribute('aria-expanded') === 'true';

    function syncButtonItem(btn, item, syncText = false) {
      if (!btn || !item) return;
      item.disabled = btn.disabled;
      item.classList.toggle('is-hidden', btn.hidden || btn.classList.contains('is-hidden'));
      item.title = btn.title;
      if (syncText && btn.textContent) item.textContent = btn.textContent;
    }

    function syncAccess() {
      syncButtonItem(openLocal, localItem);
      syncButtonItem(revealBtn, revealItem, true);
    }
    function close(restoreFocus = false) {
      if (!isOpen()) return;
      trigger.setAttribute('aria-expanded', 'false');
      menu.classList.add('is-hidden');
      if (restoreFocus) trigger.focus();
    }
    function enabledItems() {
      return [...menu.querySelectorAll('button:not(:disabled):not(.is-hidden)')];
    }
    function open(last = false) {
      syncAccess();
      menu.classList.remove('is-hidden');
      trigger.setAttribute('aria-expanded', 'true');
      enabledItems().at(last ? -1 : 0)?.focus();
    }
    trigger.addEventListener('click', () => isOpen() ? close(true) : open());
    wrap.addEventListener('keydown', event => {
      const { key } = event;
      if (key === 'Tab' && isOpen()) {
        close(true);
        return;
      }
      if (key === 'Escape' && isOpen()) {
        event.preventDefault();
        event.stopPropagation();
        close(true);
        return;
      }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) return;
      event.preventDefault();
      event.stopPropagation();
      if (!isOpen()) {
        open(key === 'ArrowUp' || key === 'End');
        return;
      }
      const items = enabledItems();
      const index = items.indexOf(document.activeElement);
      let next = index + (key === 'ArrowUp' ? -1 : 1);
      if (key === 'Home') next = 0;
      if (key === 'End') next = items.length - 1;
      items[(next + items.length) % items.length]?.focus();
    });
    menu.addEventListener('click', event => {
      const item = event.target.closest('[data-file-action]');
      if (!item || item.disabled) return;
      close(true);
      $(item.dataset.fileAction).click();
    });
    wrap.addEventListener('focusout', event => {
      if (!wrap.contains(event.relatedTarget)) close();
    });
    document.addEventListener('click', event => {
      if (!wrap.contains(event.target)) close();
    });
    return { close, syncAccess };
  }

  function init({ state, setAppearance, closeAppearancePopover, closeOpenTabsPopover }) {
    const app = $('ws-app');
    const toggle = $('toggleChromeBtn');
    const staged = $('collapsedStagedBtn');
    const chromeBars = [app.querySelector('.ws-topbar'), $('producedStrip'), $('previewHeader')].filter(Boolean);
    const fileMenu = initFileMenu();
    const t = global.WSI18n.t;
    let appliedSize;
    let prevEffectiveCollapsed = null;
    let chromeAnimTimer = null;
    let animSeq = 0;
    function setFontSize(size) {
      if (validMdFontSize(size) && size !== state.appearance.mdFontSize) setAppearance({ mdFontSize: size });
    }
    global.WSMdFontSize = {
      get: () => state.appearance.mdFontSize,
      set: setFontSize,
      step(delta) {
        if (Number.isInteger(delta)) setFontSize(Math.min(24, Math.max(12, state.appearance.mdFontSize + delta)));
      },
      reset: () => setFontSize(14),
    };
    bindFontControls($('appearancePopover').querySelector('.ws-md-font-controls'));

    function applyFontSize() {
      const size = global.WSMdFontSize.get();
      if (appliedSize === size) return;
      appliedSize = size;
      document.documentElement.style.setProperty('--ws-md-font-size', size + 'px');
      global.dispatchEvent(new CustomEvent(fontEvent, { detail: size }));
    }
    function stagedTrigger() {
      return app.classList.contains('is-chrome-collapsed') ? staged : $('stagedCommentsBtn');
    }
    function positionStagedPopover() {
      if (!state.stagedPopoverOpen || stagedTrigger() !== staged) return;
      let top;
      if (app.classList.contains('is-chrome-animating')) {
        const errEl = $('wsStartupError');
        const bannerEl = $('wsVendorBanner');
        const barEl = $('previewSubtoolbarBar');
        const offset =
          (errEl && !errEl.classList.contains('is-hidden') ? errEl.offsetHeight : 0) +
          (bannerEl && !bannerEl.classList.contains('is-hidden') ? bannerEl.offsetHeight : 0) +
          (barEl ? barEl.offsetHeight : 32);
        top = offset + 4;
      } else {
        const anchor = staged.getClientRects().length ? staged : $('previewSubtoolbarBar');
        top = anchor.getBoundingClientRect().bottom - app.getBoundingClientRect().top + 4;
      }
      $('stagedCommentsPopover').style.setProperty('--ws-staged-top', top + 'px');
    }
    function settleChromeAnimation(seq) {
      if (seq !== animSeq) return;
      if (chromeAnimTimer) {
        clearTimeout(chromeAnimTimer);
        chromeAnimTimer = null;
      }
      app.classList.remove('is-chrome-animating');
      positionStagedPopover();
    }
    function syncChromeCollapseUi() {
      const hasActiveFile = Boolean(state.activeFile);
      const effectiveCollapsed = state.mode === 'workbench' && hasActiveFile && Boolean(state.appearance.chromeCollapsed);
      const focusInHeader = document.activeElement?.closest('.ws-topbar, .ws-produced-strip, #previewHeader');
      const shouldAnimate = prevEffectiveCollapsed !== null && prevEffectiveCollapsed !== effectiveCollapsed;
      prevEffectiveCollapsed = effectiveCollapsed;
      let seq = animSeq;
      if (shouldAnimate) {
        seq = ++animSeq;
        if (chromeAnimTimer) clearTimeout(chromeAnimTimer);
        app.classList.add('is-chrome-animating');
      }
      app.classList.toggle('is-chrome-collapsed', effectiveCollapsed);
      for (const bar of chromeBars) bar.inert = effectiveCollapsed;
      $('previewSubtoolbarBar').classList.toggle('is-hidden', !hasActiveFile);
      const label = t(effectiveCollapsed ? 'preview.expandChrome' : 'preview.collapseChrome');
      const pressed = String(effectiveCollapsed);
      if (!toggle.firstElementChild || toggle.getAttribute('aria-pressed') !== pressed) {
        toggle.innerHTML = global.WSIcons.render(effectiveCollapsed ? 'ui-expand-chrome' : 'ui-collapse-chrome', { size: 16 });
      }
      toggle.title = label;
      toggle.setAttribute('aria-label', label);
      toggle.setAttribute('aria-pressed', pressed);
      const count = state.stagedComments.length;
      staged.classList.toggle('is-hidden', !effectiveCollapsed || !count);
      staged.querySelector('.ws-badge').textContent = String(count);
      staged.setAttribute('aria-label', t('staged.count', { count }));
      staged.setAttribute('aria-expanded', String(state.stagedPopoverOpen));
      staged.classList.toggle('is-active', state.stagedPopoverOpen);
      if (effectiveCollapsed || !hasActiveFile || state.mode !== 'workbench') fileMenu.close();
      if (effectiveCollapsed && focusInHeader) toggle.focus();
      positionStagedPopover();
      if (shouldAnimate) {
        const transitions = chromeBars
          .flatMap(bar => bar.getAnimations?.() || [])
          .filter(anim => typeof global.CSSTransition === 'function' && anim instanceof global.CSSTransition);
        if (transitions.length) {
          Promise.allSettled(transitions.map(anim => anim.finished)).then(() => settleChromeAnimation(seq));
        }
        chromeAnimTimer = setTimeout(() => settleChromeAnimation(seq), 320);
      }
    }
    function toggleChrome() {
      if (state.mode !== 'workbench' || !state.activeFile) return;
      closeAppearancePopover();
      closeOpenTabsPopover();
      setAppearance({ chromeCollapsed: !state.appearance.chromeCollapsed });
    }
    toggle.addEventListener('click', toggleChrome);
    global.addEventListener('keydown', event => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.repeat || event.isComposing || event.defaultPrevented) return;
      if (event.code !== 'KeyZ' && event.key.toLowerCase() !== 'z') return;
      if (document.querySelector('dialog[open], [aria-modal="true"]:not(.is-hidden):not(dialog)')) return;
      const editable = 'input, textarea, select, [contenteditable]';
      if (event.target.closest?.(editable) || document.activeElement?.closest(editable)) return;
      if (state.mode !== 'workbench' || !state.activeFile) return;
      event.preventDefault();
      toggleChrome();
    });
    new ResizeObserver(() => {
      if (!$('previewHeaderMoreWrap').getClientRects().length) fileMenu.close();
      positionStagedPopover();
    }).observe($('previewPane'));

    const splitter = $('paneSplitter');
    const treePane = $('treePane');
    if (splitter && treePane && !splitter.dataset.v2Bound) {
      splitter.dataset.v2Bound = '1';
      splitter.tabIndex = 0;
      splitter.setAttribute('aria-valuemin', '150');
      splitter.setAttribute('aria-valuemax', '460');
      const setWidth = (w) => {
        const clamped = Math.min(460, Math.max(150, Math.round(w)));
        treePane.style.width = `${clamped}px`;
        splitter.setAttribute('aria-valuenow', String(clamped));
      };
      splitter.setAttribute('aria-valuenow', String(Math.round(treePane.getBoundingClientRect().width || 250)));
      splitter.addEventListener('dblclick', () => setWidth(250));
      splitter.addEventListener('keydown', (e) => {
        const cur = Math.round(treePane.getBoundingClientRect().width || 250);
        const step = e.shiftKey ? 48 : 16;
        if (e.key === 'ArrowLeft') { e.preventDefault(); setWidth(cur - step); }
        else if (e.key === 'ArrowRight') { e.preventDefault(); setWidth(cur + step); }
        else if (e.key === 'Home') { e.preventDefault(); setWidth(150); }
        else if (e.key === 'End') { e.preventDefault(); setWidth(460); }
      });
    }

    return { applyFontSize, syncChromeCollapseUi, stagedTrigger, fileMenu };
  }

  global.WSCompactChrome = { init, validMdFontSize, mountFontControls };
})(window);
