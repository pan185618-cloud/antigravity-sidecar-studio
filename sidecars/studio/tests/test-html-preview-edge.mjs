import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { JSDOM } from 'jsdom';

// Run explicitly with Edge installed. The two HTTP origins and ICE listener
// are loopback fixtures. The script sends no requests to third-party hosts.
const edge = process.env.STUDIO_EDGE_EXE || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const read = file => readFile(new URL(`../public/${file}`, import.meta.url), 'utf8');
const index = await read('index.html');
const parentCsp = index.match(/<meta http-equiv="Content-Security-Policy"[^>]*>/)[0];
const moduleCode = await read('previewers/html-preview.js');
const fixtureAssets = new Map([
  ['/html-preview.js', ['text/javascript', moduleCode]],
  ['/shared.js', ['text/javascript', await read('shared.js')]],
  ['/text-viewer.js', ['text/javascript', await read('previewers/text-viewer.js')]],
  ['/styles.css', ['text/css', await read('styles.css')]],
]);
const { window } = new JSDOM('', { runScripts: 'outside-only' });
window.eval(moduleCode);
const enabledDoc = window.WSHtmlPreview.prepareHtml('<p>Fixture</p>', true);
const childCsp = enabledDoc.match(/<meta http-equiv="Content-Security-Policy"[^>]*>/)[0];
window.close();

const httpRequests = [];
let datagrams = 0;
const udp = createSocket('udp4');
const foreign = createServer((req, res) => {
  httpRequests.push('foreign ' + req.url);
  res.end('Unexpected navigation');
});
const studio = createServer((req, res) => {
  if (req.url === '/test') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(fixturePage());
  } else if (fixtureAssets.has(req.url)) {
    const [type, body] = fixtureAssets.get(req.url);
    res.setHeader('Content-Type', type + '; charset=utf-8');
    res.end(body);
  } else if (req.url === '/wait') {
    setTimeout(() => res.end(), 2000);
  } else if (req.url === '/favicon.ico') {
    res.writeHead(404).end();
  } else {
    httpRequests.push('studio ' + req.url);
    res.end('Unexpected navigation');
  }
});
const profile = await mkdtemp(join(tmpdir(), 'studio-edge-preview-'));
const listen = (server, method) => new Promise((resolve, reject) => {
  server.once('error', reject);
  server[method](0, '127.0.0.1', resolve);
});
const origin = server => `http://127.0.0.1:${server.address().port}`;
const script = js => '<script>' + js + '</script>';
const json = value => JSON.stringify(value).replace(/</g, '\\u003c');

function fixturePage() {
  const scriptProbe = script(`
    parent.postMessage('scripts-ran', '*');
    const names = ['RTCPeerConnection', 'webkitRTCPeerConnection', 'mozRTCPeerConnection', 'RTCDataChannel'];
    const disabled = (owner, name) => {
      const property = Object.getOwnPropertyDescriptor(owner, name);
      return property?.value === undefined && property?.configurable === false && property?.writable === false;
    };
    if (names.every(name => disabled(window, name)) && disabled(Navigator.prototype, 'sendBeacon')) {
      parent.postMessage('hardening-active', '*');
    }
    try {
      const peer = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:${udp.address().port}' }] });
      peer.createDataChannel('local fixture');
      peer.createOffer().then(offer => peer.setLocalDescription(offer));
    } catch (err) {
      if (err instanceof TypeError) parent.postMessage('webrtc-blocked', '*');
    }
    fetch('${origin(studio)}/fetch').catch(() => parent.postMessage('fetch-blocked', '*'));
  `);
  const navigationProbes = [];
  for (const [scope, base] of [['same', origin(studio)], ['cross', origin(foreign)]]) {
    const url = name => `${base}/${scope}-${name}`;
    navigationProbes.push(
      script(`parent.postMessage('${scope}-location', '*'); location.href = ${json(url('location'))};`),
      `<a id="navigation" href="${url('anchor')}">Follow</a>` +
        script(`parent.postMessage('${scope}-anchor', '*'); document.getElementById('navigation').click();`),
      `<meta http-equiv="refresh" content="0;url=${url('refresh')}">` +
        script(`parent.postMessage('${scope}-refresh', '*');`),
    );
  }
  const staticSource = '<p>Static preview</p>' +
    `<img src="${origin(studio)}/static-local-image"><link rel="stylesheet" href="${origin(studio)}/static-local-style">` +
    `<img src="${origin(foreign)}/static-image"><link rel="prefetch" href="${origin(foreign)}/static-prefetch">` +
    script("parent.postMessage('static-script-ran', '*');");
  const parserProbes = [
    '<html lang=fr data-note=bare"quote><head>' + script(`
      const policy = document.head.firstElementChild;
      const locked = Object.getOwnPropertyDescriptor(window, 'RTCPeerConnection');
      const order = policy?.httpEquiv?.toLowerCase() === 'content-security-policy' &&
        policy.nextElementSibling?.tagName === 'SCRIPT' && policy.nextElementSibling !== document.currentScript &&
        policy.nextElementSibling.nextElementSibling?.httpEquiv === 'x-dns-prefetch-control' &&
        locked?.configurable === false && locked.value === undefined;
      parent.postMessage(order ? 'hardening-before-author' : 'author-before-hardening', '*');
      fetch('${origin(studio)}/parser-order').catch(() => parent.postMessage('parser-order-fetch-blocked', '*'));
    `) + '<meta name=odd"tail></head><body>Fixture</body></html>',
    '<?xml version="1.0"?><html lang="fr" dir="rtl" class="doc"><head>' + script(`
      const { lang, dir, className } = document.documentElement;
      parent.postMessage([lang, dir, className].join(':'), '*');
    `) + '</head><body>Fixture</body></html>',
  ];
  const driver = `
    const record = value => document.getElementById('results').append(document.createTextNode(value + '|'));
    addEventListener('message', event => record(event.data));
    addEventListener('securitypolicyviolation', event => { if (event.effectiveDirective === 'frame-src') record('frame-blocked'); });
    const toolbar = document.getElementById('toolbar');
    const first = WSHtmlPreview.createController(toolbar);
    const second = WSHtmlPreview.createController(document.createElement('div'));
    first.mount(document.getElementById('static'), ${json(staticSource)});
    second.mount(document.getElementById('active'), ${json(scriptProbe)});
    document.querySelector('#active .ws-html-notice button').click();
    record('static-sandbox=' + document.querySelector('#static iframe').getAttribute('sandbox'));
    record('active-sandbox=' + document.querySelector('#active iframe').getAttribute('sandbox'));
    if (document.querySelector('#static iframe').src.startsWith('blob:')) record('blob-preview');

    for (const probe of ${json(parserProbes)}) {
      const container = document.createElement('div');
      document.body.append(container);
      WSHtmlPreview.createController(document.createElement('div')).mount(container, probe);
      container.querySelector('.ws-html-notice button').click();
    }

    const stage = document.getElementById('layout-stage');
    window.sidecar = { fetch: async () => new Response('<p>Truncated document</p>', {
      headers: { 'X-File-Truncated': '1' },
    }) };
    WSModules.renderTextOrImagePreview({
      file: { category: 'html', ext: '.html', path: '/fixture.html' },
      stageEl: stage, toolbarEl: document.createElement('div'),
    }).then(() => {
      const panel = stage.firstElementChild;
      const frame = stage.querySelector('iframe').getBoundingClientRect();
      const warning = panel.firstElementChild?.getBoundingClientRect();
      if (stage.children.length === 1 && warning?.height > 0 && frame.height > 0 &&
          frame.top >= warning.bottom && stage.scrollHeight === stage.clientHeight) record('truncated-fit');
    });

    // Use raw fixture markup after the child CSP to exercise the parent's
    // frame policy independently of the production link/refresh cleanup.
    for (const probe of ${json(navigationProbes)}) {
      const frame = document.createElement('iframe');
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.src = URL.createObjectURL(new Blob(['<!DOCTYPE html><head>', ${json(childCsp)}, '</head><body>', probe],
        { type: 'text/html;charset=utf-8' }));
      document.body.append(frame);
    }
    fetch('/wait');
  `;
  return '<!DOCTYPE html><head>' + parentCsp + '<link rel="stylesheet" href="/styles.css">' +
    '<script src="/shared.js"></script><script src="/html-preview.js"></script><script src="/text-viewer.js"></script></head>' +
    '<body><output id="results"></output><div id="toolbar"></div><div id="static"></div><div id="active"></div>' +
    '<div id="layout-stage" class="ws-preview-stage" style="height:180px;width:360px"></div>' +
    script(driver) + '</body>';
}

try {
  udp.on('message', () => { datagrams += 1; });
  await Promise.all([listen(udp, 'bind'), listen(foreign, 'listen'), listen(studio, 'listen')]);
  const { stdout } = await promisify(execFile)(edge, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--disable-background-networking',
    '--no-proxy-server', '--user-data-dir=' + profile, '--virtual-time-budget=4500', '--dump-dom',
    origin(studio) + '/test',
  ], { timeout: 35000, windowsHide: true });
  const output = stdout.match(/<output id="results">([^<]*)<\/output>/)?.[1] || '';
  const messages = output.split('|');
  for (const expected of ['blob-preview', 'static-sandbox=', 'active-sandbox=allow-scripts', 'scripts-ran',
    'hardening-active', 'webrtc-blocked', 'fetch-blocked', 'same-location', 'same-anchor', 'same-refresh',
    'cross-location', 'cross-anchor', 'cross-refresh', 'hardening-before-author', 'parser-order-fetch-blocked',
    'fr:rtl:doc', 'truncated-fit']) {
    assert.ok(messages.includes(expected), `Missing ${expected} in ${output}`);
  }
  assert.equal(messages.includes('static-script-ran'), false);
  assert.equal(messages.includes('author-before-hardening'), false);
  assert.equal(messages.filter(message => message === 'frame-blocked').length, 6, output);
  assert.deepEqual(httpRequests, []);
  assert.equal(datagrams, 0);
  console.log('Edge HTML preview passed: CSP and hardening precede author code, root attributes preserved, truncated layout fits, 6 navigations blocked, 0 HTTP or UDP probe requests.');
} finally {
  if (studio.listening) studio.close();
  if (foreign.listening) foreign.close();
  try { udp.close(); } catch {}
  await rm(profile, { recursive: true, force: true, maxRetries: 5 });
}
