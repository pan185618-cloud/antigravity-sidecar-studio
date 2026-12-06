(function (global) {
  'use strict';
  const doc = global.document;
  const label = (name, fallback) => {
    const key = `outline.${name}`;
    const value = global.WSI18n?.t(key);
    return value && value !== key ? value : fallback;
  };
  let serial = 0;

  function mount(subtoolbarEl, articleEl, { onSelectHeading } = {}) {
    const headings = [...articleEl.querySelectorAll('h1,h2,h3,h4')];
    if (headings.length < 2) return () => {};

    const wrapper = doc.createElement('div');
    wrapper.className = 'ws-md-outline';
    const toggle = doc.createElement('button');
    toggle.className = 'ws-btn-ghost ws-md-outline-toggle';
    toggle.type = 'button';
    toggle.textContent = label('button', 'Outline / 大纲');
    const panel = doc.createElement('nav');
    panel.className = 'ws-v2-popover ws-md-outline-popover';
    panel.id = `ws-md-outline-${++serial}`;
    panel.setAttribute('aria-label', label('title', 'Markdown outline / Markdown 大纲'));
    toggle.setAttribute('aria-controls', panel.id);
    wrapper.append(toggle);
    subtoolbarEl.append(wrapper);
    doc.body.append(panel);

    const listeners = new AbortController();
    const { signal } = listeners;
    const scrollRoot = articleEl.closest('.ws-preview-stage') || articleEl.parentElement;
    let active = -1;
    let frame = 0;
    const entries = headings.map(heading => {
      const item = doc.createElement('button');
      item.type = 'button';
      item.className = `ws-md-outline-entry ws-md-outline-level-${heading.tagName[1]}`;
      item.textContent = heading.textContent;
      item.addEventListener('click', () => {
        heading.scrollIntoView({ behavior: 'smooth', block: 'start' });
        setOpen(false, true);
        onSelectHeading?.(heading);
      }, { signal });
      return item;
    });
    panel.append(...entries);

    function updateActive() {
      frame = 0;
      const threshold = Math.max(0, scrollRoot?.getBoundingClientRect().top ?? 0) + 24;
      let next = 0;
      for (let index = 0; index < headings.length; index++) {
        if (headings[index].getBoundingClientRect().top > threshold) break;
        next = index;
      }
      if (active === next) return;
      entries[active]?.removeAttribute('aria-current');
      entries[active]?.classList.remove('is-active');
      entries[next].setAttribute('aria-current', 'location');
      entries[next].classList.add('is-active');
      active = next;
    }

    function scheduleUpdate() {
      if (!panel.hidden && !frame) frame = global.requestAnimationFrame(updateActive);
    }

    function setOpen(open, restoreFocus = false) {
      panel.hidden = !open;
      toggle.setAttribute('aria-expanded', String(open));
      if (open) {
        const r = toggle.getBoundingClientRect();
        panel.style.top = `${Math.round(r.bottom + 6)}px`;
        panel.style.right = `${Math.max(12, Math.round((global.innerWidth || 800) - r.right))}px`;
        panel.style.left = 'auto';
        scheduleUpdate();
      } else if (restoreFocus) toggle.focus({ preventScroll: true });
    }

    setOpen(false);
    toggle.addEventListener('click', () => setOpen(panel.hidden), { signal });
    doc.addEventListener('scroll', scheduleUpdate, { capture: true, passive: true, signal });
    global.addEventListener('resize', scheduleUpdate, { signal });
    doc.addEventListener('pointerdown', event => {
      if (!panel.hidden && !wrapper.contains(event.target) && !panel.contains(event.target)) setOpen(false);
    }, { signal });
    doc.addEventListener('keydown', event => {
      if (!panel.hidden && event.key === 'Escape') setOpen(false, true);
    }, { signal });
    return () => {
      listeners.abort();
      if (frame) global.cancelAnimationFrame(frame);
      panel.remove();
      wrapper.remove();
    };
  }

  global.WSMdOutline = { mount };
})(window);
