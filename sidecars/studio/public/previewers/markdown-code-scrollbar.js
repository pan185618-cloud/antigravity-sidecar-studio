(function (global) {
  'use strict';

  function matchCodeScrollOffsets(pres, snapshot) {
    if (!pres.length || !snapshot.length) return [];
    const nextTexts = pres.map((pre) => pre.textContent || '');
    if (pres.length === snapshot.length && nextTexts.every((t, i) => t === snapshot[i].text)) {
      return snapshot.map(({ scrollLeft }) => scrollLeft);
    }

    const sharedLength = Math.min(pres.length, snapshot.length);
    let prefix = 0;
    while (prefix < sharedLength && nextTexts[prefix] === snapshot[prefix].text) prefix++;

    let suffix = 0;
    while (suffix < sharedLength && nextTexts.at(-1 - suffix) === snapshot.at(-1 - suffix).text) suffix++;

    // Overlapping matches can refer to identical blocks on either side of an edit.
    const safePrefix = Math.min(prefix, sharedLength - suffix);
    const safeSuffix = Math.min(suffix, sharedLength - prefix);
    const scrollLefts = [];
    for (let i = 0; i < safePrefix; i++) {
      scrollLefts[i] = snapshot[i].scrollLeft;
    }
    for (let i = 1; i <= safeSuffix; i++) {
      scrollLefts[pres.length - i] = snapshot[snapshot.length - i].scrollLeft;
    }

    const prevEnd = snapshot.length - safeSuffix;
    const nextEnd = pres.length - safeSuffix;
    if (prevEnd - safePrefix === 1 && nextEnd - safePrefix === 1) {
      scrollLefts[safePrefix] = snapshot[safePrefix].scrollLeft;
      return scrollLefts;
    }

    const prevUnique = new Map();
    for (let i = safePrefix; i < prevEnd; i++) {
      const key = snapshot[i].text;
      prevUnique.set(key, prevUnique.has(key) ? -1 : i);
    }
    const nextUnique = new Map();
    for (let i = safePrefix; i < nextEnd; i++) {
      const key = nextTexts[i];
      nextUnique.set(key, nextUnique.has(key) ? -1 : i);
    }
    for (const [key, nextIdx] of nextUnique.entries()) {
      const prevIdx = prevUnique.get(key);
      if (nextIdx >= 0 && prevIdx >= 0) {
        scrollLefts[nextIdx] = snapshot[prevIdx].scrollLeft;
      }
    }
    return scrollLefts;
  }

  function createController() {
    let resizeObserver = null;
    const entries = new Map();

    function refreshAll() {
      for (const { refresh } of entries.values()) refresh();
    }

    function dispose(root) {
      if (!entries.size) return;
      for (const pre of root ? root.querySelectorAll('pre') : entries.keys()) {
        const entry = entries.get(pre);
        if (!entry) continue;
        if (root) {
          resizeObserver?.unobserve(pre);
          if (entry.code) resizeObserver?.unobserve(entry.code);
        }
        entry.dispose();
        entries.delete(pre);
      }
      if (!entries.size) {
        resizeObserver?.disconnect();
        resizeObserver = null;
        global.removeEventListener('resize', refreshAll);
      }
    }

    function snapshot() {
      return Array.from(entries, ([pre, entry]) => ({
        text: pre.textContent || '',
        scrollLeft: entry.getScrollLeft(),
      }));
    }

    function mount(root, prevSnapshot = []) {
      const pres = [...root.querySelectorAll('.ws-md-body pre')]
        .filter((pre) => !pre.closest('.ws-md-code-block, .ws-md-math-block, .ws-reader-paper, table'));
      const scrollLefts = matchCodeScrollOffsets(pres, prevSnapshot);
      for (const [index, pre] of pres.entries()) {
        const wrapper = document.createElement('div');
        wrapper.className = 'ws-md-code-block';
        const tray = document.createElement('span');
        tray.className = 'ws-md-code-scrollbar';
        tray.hidden = true;
        tray.setAttribute('aria-hidden', 'true');
        const track = document.createElement('span');
        track.className = 'ws-md-code-scroll-track';
        track.tabIndex = -1;
        const spacer = document.createElement('span');
        spacer.className = 'ws-md-code-scroll-spacer';
        track.appendChild(spacer);
        tray.appendChild(track);
        pre.replaceWith(wrapper);
        wrapper.append(pre, tray);

        let lastPreLeft = pre.scrollLeft;
        let lastTrackLeft = track.scrollLeft;
        let pendingScrollLeft = scrollLefts[index] || 0;

        function mirrorScroll(source, target, { preservePending = false } = {}) {
          if (!preservePending && pendingScrollLeft && (pre.scrollLeft !== lastPreLeft || track.scrollLeft !== lastTrackLeft)) {
            pendingScrollLeft = 0;
          }
          const left = source.scrollLeft;
          if (target.scrollLeft !== left) target.scrollLeft = left;
          // Scroll events from writes are queued. Record both actual offsets
          // so a rounded or clamped mirror value cannot echo back later.
          lastPreLeft = pre.scrollLeft;
          lastTrackLeft = track.scrollLeft;
        }
        function syncFromPre() {
          if (pre.scrollLeft !== lastPreLeft) mirrorScroll(pre, track);
        }
        function syncFromTrack() {
          if (track.scrollLeft !== lastTrackLeft) mirrorScroll(track, pre);
        }
        function reconcile() {
          if (track.scrollLeft !== lastTrackLeft && pre.scrollLeft === lastPreLeft) {
            mirrorScroll(track, pre);
          } else {
            mirrorScroll(pre, track);
          }
        }
        function refresh() {
          const width = pre.scrollWidth;
          const clientWidth = pre.clientWidth;
          // A 1px tolerance avoids false overflow at fractional DPI (e.g. Windows 125% or 150%).
          const overflowing = width > clientWidth + 1;
          track.style.width = clientWidth > 0 && clientWidth !== wrapper.clientWidth ? `${clientWidth}px` : '';
          const dir = global.getComputedStyle?.(pre)?.direction || pre.dir || '';
          track.style.direction = dir === 'rtl' || dir === 'ltr' ? dir : '';
          tray.classList.toggle('is-sticky', overflowing && pre.clientHeight >= 120);
          tray.hidden = !overflowing;
          spacer.style.width = `${width}px`;
          reconcile();
          if (overflowing && pendingScrollLeft) {
            pre.scrollLeft = pendingScrollLeft;
            if (Math.abs(pre.scrollLeft - pendingScrollLeft) <= 1) pendingScrollLeft = 0;
            mirrorScroll(pre, track, { preservePending: true });
          }
        }

        pre.addEventListener('scroll', syncFromPre, { passive: true });
        track.addEventListener('scroll', syncFromTrack, { passive: true });

        if (!entries.size) {
          if (typeof global.ResizeObserver === 'function') {
            resizeObserver = new global.ResizeObserver((obsEntries) => {
              const resized = new Set(obsEntries.map(({ target }) => (target.tagName === 'PRE' ? target : target.parentElement)));
              for (const resizedPre of resized) entries.get(resizedPre)?.refresh();
            });
          } else {
            global.addEventListener('resize', refreshAll);
          }
        }
        const code = pre.querySelector(':scope > code');
        entries.set(pre, {
          code,
          refresh,
          getScrollLeft() {
            reconcile();
            return pendingScrollLeft || pre.scrollLeft;
          },
          dispose() {
            pre.removeEventListener('scroll', syncFromPre);
            track.removeEventListener('scroll', syncFromTrack);
          },
        });
        resizeObserver?.observe(pre);
        if (code) resizeObserver?.observe(code);
        refresh();
      }
    }

    return { mount, refresh: refreshAll, snapshot, dispose };
  }

  global.WSMarkdownCodeScrollbar = { createController };
})(window);
