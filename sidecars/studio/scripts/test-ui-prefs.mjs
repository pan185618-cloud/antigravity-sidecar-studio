import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { UiPrefsStore } from '../lib/ui-prefs.mjs';

export async function testUiPrefs({ base, token, store, prefsPath, prefsDataDir }) {
  // UI preferences (defaults, authentication, validation, and disk persistence).
  const prefsUrl = `${base}/api/ui/prefs`;
  const getUiPrefs = async () => {
    const response = await fetch(prefsUrl);
    assert.equal(response.status, 200, 'GET UI preferences');
    return response.json();
  };
  const postUiPrefsJson = (body, auth = true) =>
    fetch(prefsUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(auth ? { 'X-Sidecar-Token': token } : {}),
      },
      body,
    });
  const postUiPrefs = (patch, auth = true) => postUiPrefsJson(JSON.stringify(patch), auth);
  const defaultPrefs = { skin: 'default', prismVariant: 'auto', motion: 'full', chromeCollapsed: false, treeCollapsed: false, mdFontSize: 14, fileIconStyle: 'material', externalPreview: 'auto' };
  assert.deepEqual(await getUiPrefs(), { success: true, prefs: defaultPrefs });
  assert.equal(store.getFilePath(), prefsPath, 'UI preferences stay inside the test root');
  assert.equal(existsSync(prefsPath), false, 'reading defaults does not create a file');

  const customPrefs = { skin: 'prism', prismVariant: 'warm-charcoal', motion: 'reduced', chromeCollapsed: true, treeCollapsed: true, mdFontSize: 24, fileIconStyle: 'classic', externalPreview: 'confirm' };
  const prefsUnauth = await postUiPrefs(customPrefs, false);
  assert.equal(prefsUnauth.status, 401, 'POST UI preferences requires a token');
  assert.equal(existsSync(prefsPath), false, 'unauthorized POST does not create a file');

  const prefsSaved = await postUiPrefs(customPrefs);
  assert.equal(prefsSaved.status, 200, 'POST UI preferences');
  assert.deepEqual(await prefsSaved.json(), { success: true, prefs: customPrefs });
  assert.deepEqual(JSON.parse(readFileSync(prefsPath, 'utf8')), customPrefs);
  assert.deepEqual(await getUiPrefs(), { success: true, prefs: customPrefs });
  assert.deepEqual(new UiPrefsStore({ dataDir: prefsDataDir }).load(), customPrefs);

  const expandedPrefs = { ...customPrefs, chromeCollapsed: false };
  const expanded = await postUiPrefs({ chromeCollapsed: false });
  assert.equal(expanded.status, 200);
  assert.deepEqual(await expanded.json(), { success: true, prefs: expandedPrefs });
  const partialPrefs = await postUiPrefs({ mdFontSize: 12 });
  const mergedPrefs = { ...expandedPrefs, mdFontSize: 12 };
  assert.equal(partialPrefs.status, 200, 'POST partial UI preferences');
  assert.deepEqual(await partialPrefs.json(), { success: true, prefs: mergedPrefs });
  const treeExpanded = await postUiPrefs({ treeCollapsed: false });
  const finalPrefs = { ...mergedPrefs, treeCollapsed: false };
  assert.equal(treeExpanded.status, 200, 'POST tree expansion');
  assert.deepEqual(await treeExpanded.json(), { success: true, prefs: finalPrefs });
  const persistedPrefs = readFileSync(prefsPath, 'utf8');
  assert.deepEqual(JSON.parse(persistedPrefs), finalPrefs);

  assert.deepEqual(new UiPrefsStore({ dataDir: prefsDataDir }).load(), finalPrefs);
  const invalidPrefs = [
    ...[0, 1, 'false', null, {}].map(chromeCollapsed => [{ chromeCollapsed }, 'Invalid chromeCollapsed value']),
    ...[0, 1, 'false', 'true', null, {}, []].map(treeCollapsed => [{ mdFontSize: 14, treeCollapsed }, 'Invalid treeCollapsed value']),
    ...[11, 25, 13.5, '14', null, true].map(mdFontSize => [{ chromeCollapsed: true, mdFontSize }, 'Invalid mdFontSize value']),
    [{ skin: 'neon' }, 'Invalid skin value'],
    [{ prismVariant: 'bad' }, 'Invalid prismVariant value'],
    [{ skin: 'default', motion: 'turbo' }, 'Invalid motion value'],
    [{ externalPreview: 'always' }, 'Invalid externalPreview value'],
    ...['default', 'Classic', true, null, {}].map(fileIconStyle => [{ fileIconStyle }, 'Invalid fileIconStyle value']),
    [{ foo: 'bar' }, 'Unsupported UI preference key: foo'],
    [null, 'Invalid UI preferences payload: expected a JSON object'],
    [[], 'Invalid UI preferences payload: expected a JSON object'],
  ];
  for (const [patch, error] of invalidPrefs) {
    const response = await postUiPrefs(patch);
    assert.equal(response.status, 400, `rejects UI preferences ${JSON.stringify(patch)}`);
    assert.deepEqual(await response.json(), { success: false, error });
    assert.equal(readFileSync(prefsPath, 'utf8'), persistedPrefs);
  }
  const malformedPrefs = await postUiPrefsJson('{not-json');
  assert.equal(malformedPrefs.status, 400, 'rejects malformed UI preferences JSON');
  const deepPrefs = await postUiPrefsJson(`{"foo":${'['.repeat(12_000)}null${']'.repeat(12_000)}}`);
  assert.equal(deepPrefs.status, 400, 'rejects deeply nested unknown preferences');
  assert.equal(readFileSync(prefsPath, 'utf8'), persistedPrefs);
  assert.deepEqual(await getUiPrefs(), { success: true, prefs: finalPrefs });

  writeFileSync(prefsPath, JSON.stringify({ skin: 'prism', prismVariant: 'bad', chromeCollapsed: 'false', treeCollapsed: 'true', mdFontSize: 21, fileIconStyle: 'colorful', foo: 'bar' }), 'utf8');
  assert.deepEqual(await getUiPrefs(), {
    success: true,
    prefs: { ...defaultPrefs, skin: 'prism', mdFontSize: 21 },
  });
  writeFileSync(prefsPath, JSON.stringify({ chromeCollapsed: true, mdFontSize: 25 }), 'utf8');
  assert.deepEqual(await getUiPrefs(), { success: true, prefs: { ...defaultPrefs, chromeCollapsed: true } });
  writeFileSync(prefsPath, JSON.stringify({ motion: 'reduced' }), 'utf8');
  assert.deepEqual(await getUiPrefs(), { success: true, prefs: { ...defaultPrefs, motion: 'reduced' } });
  writeFileSync(prefsPath, '{not-json', 'utf8');
  assert.deepEqual(await getUiPrefs(), { success: true, prefs: defaultPrefs });
}

const isMain =
  process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();

if (isMain) {
  const token = 'ws-test-token';
  process.env.ANTIGRAVITY_LS_ADDRESS = '127.0.0.1:59999';
  process.env.ANTIGRAVITY_CSRF_TOKEN = 'test-csrf';
  process.env.ANTIGRAVITY_SIDECAR_WEB_PORT = '0';
  process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN = token;

  const { createStudioServer, loadSdk } = await import('../server.mjs');
  const { SidecarApp, Response } = await loadSdk();
  const fixture = mkdtempSync(join(tmpdir(), 'ws-ui-prefs-test-'));
  const prefsDataDir = join(fixture, 'prefs');
  const studio = createStudioServer({
    SidecarApp, Response, appDataDir: fixture, dataDir: prefsDataDir, cacheDir: join(fixture, 'cache'),
  });
  try {
    const httpServer = await studio.app.run();
    const base = `http://127.0.0.1:${httpServer.address().port}`;
    await testUiPrefs({
      base, token, store: studio.uiPrefs, prefsPath: join(prefsDataDir, 'ui-prefs.json'), prefsDataDir,
    });
    console.log('[test-ui-prefs] ALL PASSED');
  } finally {
    await studio.close();
    rmSync(fixture, { recursive: true, force: true });
  }
}
