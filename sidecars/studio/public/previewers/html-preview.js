(function (global) {
  'use strict';

  const { document, URL, Blob } = global;
  const t = key => global.WSI18n?.t(key) ?? key;
  const hardenScript = '<script>(() => {' +
    'const disable = (object, name) => { try {' +
    'Object.defineProperty(object, name, { value: undefined, writable: false, configurable: false });' +
    '} catch {} };' +
    'for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "mozRTCPeerConnection", "RTCDataChannel"]) {' +
    'disable(window, name); } try { disable(Navigator.prototype, "sendBeacon"); } catch {}' +
    '})();</script>';
  const dnsMeta = '<meta http-equiv="x-dns-prefetch-control" content="off">';
  const scriptType = /^(?:module|application\/(?:x-)?(?:java|ecma)script|text\/(?:(?:x-)?(?:java|ecma)script|javascript1\.[0-5]|jscript|livescript))$/i;
  const scriptEvent = /^on[a-z]+$/i;
  const resourceSources = new Set(['audio', 'embed', 'frame', 'iframe', 'img', 'source', 'track', 'video']);
  const svgResourceHrefs = new Set(['image', 'use', 'feimage', 'script']);
  const svgPresentation = new Set(['fill', 'stroke', 'clip-path', 'mask', 'filter', 'marker', 'marker-start', 'marker-mid', 'marker-end']);
  const backgroundElements = new Set(['body', 'table', 'tr', 'td', 'th']);
  const linkResources = new Set(['stylesheet', 'icon', 'apple-touch-icon', 'mask-icon', 'manifest', 'preload', 'modulepreload']);
  const networkHints = new Set(['dns-prefetch', 'preconnect', 'prefetch', 'prerender']);
  const cssTokens = /\/\*[\s\S]*?\*\/|\burl\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)|@import\s+(?:"([^"]*)"|'([^']*)')|(?<imageSet>(?:-webkit-)?image-set\()|(?<quoted>"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(?<paren>[()])/gi;

  function parseHtml(source) {
    // Parse a full, inactive HTML document. In particular, let the browser
    // tokenize malformed root markup and serialize it before it reaches the blob.
    return new global.DOMParser().parseFromString(source.replace(/^\uFEFF/, ''), 'text/html');
  }

  function* elements(root) {
    for (const element of root.querySelectorAll('*')) {
      yield element;
      if (element.localName === 'template' && element.content) yield* elements(element.content);
    }
  }

  function normalizeUrl(value) {
    return value.replace(/[\t\n\r]/g, '').trim();
  }

  function linkRelations(element) {
    return (element.getAttribute('rel') || '').toLowerCase().split(/\s+/);
  }

  function inspectTree(doc) {
    const result = { scripts: false, external: false, relative: false };
    function checkUrl(value) {
      const url = normalizeUrl(value);
      if (/^javascript:/i.test(url)) result.scripts = true;
      else if (/^(?:https?:|file:|[/\\]{2})/i.test(url)) result.external = true;
      else if (url && !/^(?:#|[a-z][\w+.-]*:)/i.test(url)) result.relative = true;
    }
    function checkCss(css) {
      let depth = 0;
      const imageSets = new Set();
      for (const match of css.matchAll(cssTokens)) {
        const { imageSet, quoted, paren } = match.groups;
        const url = match.slice(1, 6).find(value => value !== undefined);
        if (url !== undefined) checkUrl(url);
        else if (imageSet) imageSets.add(++depth);
        else if (paren === '(') depth++;
        else if (paren === ')') imageSets.delete(depth--);
        else if (quoted && imageSets.has(depth)) checkUrl(quoted.slice(1, -1));
      }
    }
    for (const element of elements(doc)) {
      const tag = element.localName.toLowerCase();
      const svg = element.namespaceURI === 'http://www.w3.org/2000/svg';
      const type = (element.getAttribute('type') || '').trim();
      const executable = tag === 'script' && (!type || scriptType.test(type));
      const linked = tag === 'link' && linkRelations(element).some(rel => linkResources.has(rel) || networkHints.has(rel));
      const hasSrc = executable || resourceSources.has(tag) || (tag === 'input' && element.type === 'image');
      if (executable) result.scripts = true;
      if (tag === 'style') checkCss(element.textContent);
      for (const { name, value } of element.attributes) {
        if (scriptEvent.test(name)) result.scripts = true;
        if (name === 'style' || (svg && svgPresentation.has(name))) checkCss(value);
        const href = name === 'href' || (svg && name === 'xlink:href');
        if (((href && (tag === 'a' || tag === 'area')) ||
            (name === 'action' && tag === 'form') ||
            (name === 'formaction' && (tag === 'button' || tag === 'input'))) &&
            /^javascript:/i.test(normalizeUrl(value))) {
          result.scripts = true;
        }
        if ((name === 'src' && hasSrc) || (name === 'poster' && tag === 'video') ||
            (name === 'background' && backgroundElements.has(tag)) ||
            (name === 'data' && tag === 'object') ||
            (href && (linked || (svg && svgResourceHrefs.has(tag) && (tag !== 'script' || executable))))) {
          checkUrl(value);
        }
        if ((name === 'srcset' && (tag === 'img' || tag === 'source')) ||
            (name === 'imagesrcset' && linked && linkRelations(element).includes('preload'))) {
          for (const match of value.matchAll(/(?:^|,)\s*(data:[^\s]+|[^,\s]+)[^,]*/gi)) checkUrl(match[1]);
        }
      }
    }
    return result;
  }

  function inspectHtml(source) {
    return inspectTree(parseHtml(source));
  }

  function prepare(source, scriptsEnabled, inspect = false) {
    const doc = parseHtml(source);
    const html = doc.documentElement;
    const findings = inspect ? inspectTree(doc) : null;
    for (const { name } of [...html.attributes]) {
      if (scriptEvent.test(name) || !/^[a-z_:][a-z0-9_.:-]*$/i.test(name)) html.removeAttribute(name);
    }
    for (const element of elements(doc)) {
      const tag = element.localName.toLowerCase();
      // Keep normal interaction inside the current document. The parent CSP
      // separately enforces the frame's blob-only navigation boundary.
      if (tag === 'a' || tag === 'area') {
        for (const attr of ['href', 'xlink:href']) {
          const url = normalizeUrl(element.getAttribute(attr) || '');
          if (!url.startsWith('#') && !(scriptsEnabled && /^javascript:/i.test(url))) {
            element.removeAttribute(attr);
          }
        }
        for (const attr of ['target', 'ping', 'download']) element.removeAttribute(attr);
      }
      if (tag === 'base' ||
          (tag === 'meta' && element.getAttribute('http-equiv')?.trim().toLowerCase() === 'refresh') ||
          (tag === 'link' && linkRelations(element).some(rel => networkHints.has(rel)))) {
        element.remove();
      }
    }

    const policy = "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; " +
      "script-src '" + (scriptsEnabled ? 'unsafe-inline' : 'none') + "'; connect-src 'none'; worker-src 'none'; " +
      "frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none';";
    const metas = '<meta http-equiv="Content-Security-Policy" content="' + policy + '">' +
      (scriptsEnabled ? hardenScript : '') + dnsMeta;
    doc.head.insertAdjacentHTML('afterbegin', metas);
    return {
      findings,
      html: '<!DOCTYPE html>' + html.outerHTML,
    };
  }

  function createController(toolbar) {
    let scriptsEnabled = false;
    let dismissed = false;
    let url = '';
    let frame;
    let notice;
    let lastSource;

    const toggle = button('html.enableScripts', toggleScripts);
    toggle.classList.add('is-hidden');
    toggle.title = t('html.trustedScripts');
    toolbar.appendChild(toggle);

    function button(key, onClick) {
      const control = document.createElement('button');
      control.type = 'button';
      control.className = 'ws-chip-btn';
      control.textContent = t(key);
      control.addEventListener('click', onClick);
      return control;
    }

    function toggleScripts() {
      if (!frame) return;
      scriptsEnabled = !scriptsEnabled;
      update(lastSource);
    }

    function revoke() {
      if (url) URL.revokeObjectURL(url);
      url = '';
    }

    function unmount() {
      frame?.parentElement?.remove();
      frame = notice = undefined;
      lastSource = undefined;
      toggle.classList.add('is-hidden');
      revoke();
    }

    function update(source) {
      if (!frame) return;
      lastSource = source;
      const { html, findings } = prepare(source, scriptsEnabled, !dismissed);
      const nextFrame = document.createElement('iframe');
      nextFrame.title = t('html.preview');
      nextFrame.setAttribute('sandbox', scriptsEnabled ? 'allow-scripts' : '');
      nextFrame.referrerPolicy = 'no-referrer';
      const nextUrl = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
      nextFrame.src = nextUrl;
      frame.replaceWith(nextFrame);
      frame = nextFrame;
      revoke();
      url = nextUrl;

      toggle.textContent = t(scriptsEnabled ? 'html.disableScripts' : 'html.enableScripts');
      toggle.setAttribute('aria-pressed', String(scriptsEnabled));
      toggle.classList.toggle('is-active', scriptsEnabled);
      notice.replaceChildren();
      const messages = [];
      if (findings?.scripts && !scriptsEnabled) messages.push(t('html.scriptsBlocked'), t('html.trustedScripts'));
      if (findings?.external || findings?.relative) messages.push(t('html.resourcesBlocked'));
      if (!messages.length) {
        notice.remove();
        return;
      }
      frame.before(notice);
      const text = document.createElement('span');
      text.textContent = messages.join(' ');
      notice.appendChild(text);
      if (findings.scripts && !scriptsEnabled) notice.appendChild(button('html.enableScripts', toggleScripts));
      notice.appendChild(button('html.dismissNotice', () => {
        dismissed = true;
        notice.remove();
      }));
    }

    function mount(container, source) {
      unmount();
      const shell = document.createElement('div');
      shell.className = 'ws-html-preview';
      notice = document.createElement('div');
      notice.className = 'ws-html-notice';
      frame = document.createElement('div');
      shell.appendChild(frame);
      update(source);
      container.appendChild(shell);
      toggle.classList.remove('is-hidden');
    }

    return {
      mount, update, unmount,
      destroy() {
        unmount();
        toggle.remove();
      },
    };
  }

  global.WSHtmlPreview = { prepareHtml: (source, scriptsEnabled) => prepare(source, scriptsEnabled).html, inspectHtml, createController };
})(window);
