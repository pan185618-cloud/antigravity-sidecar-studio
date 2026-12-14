(function (global) {
  'use strict';

  const classic = global.WSClassicFileIcons;
  const materialSprite = Object.values(global.WSMaterialIconSprites || {}).join('');
  const holdCheck = '<svg class="ws-hold-check" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  const iconNames = new Set([
    'hold-check',
    ...(classic?.names || []),
    ...Array.from(materialSprite.matchAll(/<symbol id="wsi-([a-z][a-z0-9-]*)"/g), ([, name]) => name),
  ]);
  const hydrated = new WeakSet();
  const previewBodies = [
    '.ws-md-body', '.ws-doc-stage', '.ws-docx-stage', '.ws-reader-paper', '.ws-pdf-scroll',
    '.ws-slide-stage', '.ws-pptx-stage', '.ws-xlsx-scroll', '.ws-xlsx-stage',
  ].join(', ');

  function isPreviewContent(el) {
    if (el.closest(previewBodies)) return true;
    // Only the workbench welcome card is eligible inside the document stage.
    return Boolean(el.closest('.ws-preview-stage') && !el.closest('#previewStage > #previewEmptyState'));
  }

  function ensureSprite() {
    if (!global.document) return;
    if (global.document.getElementById('ws-icon-sprite')) return;
    const host = global.document.body || global.document.documentElement;
    if (!host) return;
    const svg = global.document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.id = 'ws-icon-sprite';
    svg.setAttribute('aria-hidden', 'true');
    svg.style.cssText =
      'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none;opacity:0;';
    svg.innerHTML = materialSprite + (classic?.sprite || '');
    host.insertBefore(svg, host.firstChild);
  }

  function getFileIconStyle() {
    return global.document?.documentElement.dataset.fileIconStyle === 'classic' ? 'classic' : 'material';
  }

  function iconHref(name, isClassic) {
    return isClassic ? `#wsi-classic-${name}` : `#wsi-${name}`;
  }

  function setFileIconStyle(style) {
    const doc = global.document;
    if (!doc) return;
    const next = style === 'classic' ? 'classic' : 'material';
    if (doc.documentElement.dataset.fileIconStyle === next) return;
    doc.documentElement.dataset.fileIconStyle = next;

    const isClassic = next === 'classic';
    for (const svg of doc.querySelectorAll('svg[data-ws-file-icon]')) {
      const name = svg.getAttribute('data-ws-file-icon');
      if (!svg.classList.contains('ws-svg-icon') || !classic?.names.has(name) || isPreviewContent(svg)) continue;
      const use = svg.querySelector('use');
      if (!use || use.parentElement !== svg) continue;
      svg.classList.toggle('ws-ios-squircle', isClassic);
      svg.classList.toggle('ws-material-file-icon', !isClassic);
      use.setAttribute('href', iconHref(name, isClassic));
    }
  }

  function render(name, { size = 16, className = '' } = {}) {
    if (!iconNames.has(name)) return '';
    // The confirmation check draws its original path via stroke-dashoffset.
    if (name === 'hold-check') return holdCheck;
    ensureSprite();
    const isFile = classic?.names.has(name) ?? false;
    const isClassic = isFile && getFileIconStyle() === 'classic';
    const styleClass = isFile ? (isClassic ? 'ws-ios-squircle' : 'ws-material-file-icon') : '';
    const classes = typeof className === 'string'
      ? className.split(/\s+/).filter((token) => /^[a-zA-Z0-9_-]+$/.test(token))
      : [];
    const cls = ['ws-svg-icon', styleClass, ...classes]
      .filter(Boolean)
      .join(' ');
    const length = typeof size === 'number' || typeof size === 'string' ? Number(size) : NaN;
    const boundedSize = Number.isFinite(length) && length > 0
      ? Math.max(8, Math.min(128, Math.round(length)))
      : 16;
    const fileAttr = isFile ? ` data-ws-file-icon="${name}"` : '';
    return `<svg class="${cls}"${fileAttr} width="${boundedSize}" height="${boundedSize}" viewBox="0 0 24 24" aria-hidden="true"><use href="${iconHref(name, isClassic)}"></use></svg>`;
  }

  function fileIconName(item, { expanded = false } = {}) {
    if (!item) return 'other';
    if (item.isDir) return expanded ? 'dir-open' : 'dir';
    const ext = String(item.ext || '').toLowerCase();
    const cat = String(item.category || '').toLowerCase();
    const mapped = (cat && cat !== 'other' ? cat : '') || global.WSShared?.classifyClientExt?.(ext, '') || '';
    if (mapped === 'docx' || ext === '.doc') return 'docx';
    if (mapped === 'xlsx') return 'xlsx';
    if (mapped === 'pptx' || ext === '.ppt') return 'pptx';
    if (mapped === 'pdf') return 'pdf';
    if (mapped === 'markdown') return 'markdown';
    if (mapped === 'image') return 'image';
    if (mapped === 'video') return 'video';
    if (ext === '.py') return 'code-py';
    if (mapped === 'html' || ext === '.html' || ext === '.htm') return 'code-html';
    if (ext === '.json' || ext === '.jsonl' || ext === '.yaml' || ext === '.yml' || ext === '.toml') {
      return 'code-json';
    }
    if (cat === 'code') return 'code';
    return 'other';
  }

  function renderFile(item, { size = 17, expanded = false, className = '' } = {}) {
    return render(fileIconName(item, { expanded }), { size, className });
  }

  function hydrate(root = global.document) {
    if (!root) return;
    ensureSprite();
    for (const el of root.querySelectorAll('[data-ws-icon]')) {
      if (hydrated.has(el) || isPreviewContent(el)) continue;
      const name = el.getAttribute('data-ws-icon');
      if (!iconNames.has(name)) continue;
      el.innerHTML = render(name, { size: el.getAttribute('data-size') });
      hydrated.add(el);
    }
  }

  global.WSIcons = {
    ensureSprite,
    render,
    fileIconName,
    renderFile,
    hydrate,
    getFileIconStyle,
    setFileIconStyle,
  };
})(window);
