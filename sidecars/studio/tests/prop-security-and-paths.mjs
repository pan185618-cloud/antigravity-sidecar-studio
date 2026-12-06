import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  decodeBase64Payload,
  parseByteRange,
  validateSaveAsFileName,
} from '../lib/http-helpers.mjs';
import {
  appendBounded,
  assertSafeLocalOpenTarget,
  buildLocalOpenCommand,
} from '../lib/local-opener.mjs';
import {
  ALLOWED_EXTERNAL_PREVIEW_EXTS,
  isUnderRoot,
  localPathToUri,
  MAX_EXTERNAL_PREVIEW_FILES,
  normalizeWinDevicePrefix,
  SecurityManager,
  uriToLocalPath,
} from '../lib/security.mjs';
import { createDynamicVendorDirHandler, inspectVendorAssets } from '../lib/static-registry.mjs';
import { Arb, createSuiteRunner } from './pbt-engine.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const STUDIO_DIR = resolve(__dirname, '..');

export async function runSecurityAndPathProperties(baseSeed) {
  const suite = createSuiteRunner('security-and-paths', baseSeed);
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'pbt-sec-')));
  try {
    const ws = join(tmp, 'ws');
    const ws2 = join(tmp, 'ws2');
    const outside = join(tmp, 'outside');
    const appData = join(tmp, 'appdata');
    const convA = '11111111-1111-1111-1111-111111111111';
    const convB = '22222222-2222-2222-2222-222222222222';
    const brainA = join(appData, 'brain', convA);
    const brainB = join(appData, 'brain', convB);
    mkdirSync(ws, { recursive: true });
    mkdirSync(ws2, { recursive: true });
    mkdirSync(outside, { recursive: true });
    mkdirSync(join(brainA, '.system_generated'), { recursive: true });
    mkdirSync(join(brainB, '.system_generated'), { recursive: true });
    const wsDoc = join(ws, 'doc.md');
    const brainBDoc = join(brainB, 'note.md');
    const brainBSys = join(brainB, '.system_generated', 'secret.txt');
    const extAllowed = join(outside, 'ext.md');
    writeFileSync(wsDoc, '# ok');
    writeFileSync(brainBDoc, '# b');
    writeFileSync(brainBSys, 'sys');
    writeFileSync(extAllowed, '# ext');

    // 1. isUnderRoot prefix boundary safety
    suite.forAll(
      'isUnderRoot rejects sibling prefix (/ws2 vs /ws) and allows nested children',
      Arb.tuple(Arb.safeName(1, 8), Arb.safeName(1, 8)),
      ([rootSeg, childSeg]) => {
        const root = join(tmp, rootSeg);
        const sibling = join(tmp, `${rootSeg}2`, childSeg);
        const child = join(root, childSeg);
        assert.equal(isUnderRoot(root, root), true);
        assert.equal(isUnderRoot(child, root), true);
        assert.equal(isUnderRoot(sibling, root), false);
      },
      { runs: 300 }
    );

    // 2. uriToLocalPath / localPathToUri round-trip & null-byte/length guard
    suite.forAll(
      'uriToLocalPath round-trips localPathToUri and rejects null bytes / >4096 chars',
      Arb.tuple(Arb.safeName(1, 10), Arb.safeName(1, 10)),
      ([dirSeg, fileSeg]) => {
        const p = join(ws, dirSeg, `${fileSeg}.md`);
        const uri = localPathToUri(p);
        assert.equal(uriToLocalPath(uri), resolve(p));
        assert.equal(uriToLocalPath(`${p}\0bad`), '');
        assert.equal(uriToLocalPath('a'.repeat(4097)), '');
      },
      { runs: 250 }
    );

    // 3. CE3: Windows \\?\ and \\.\ device paths never bypass blocked external preview
    const sec = new SecurityManager({ hostWorkspaceUris: [] });
    sec.registerWorkspaceUris([ws]);
    const sensitiveSegs = ['.system_generated', '.ssh', '.gnupg', '.aws', '.kube'];
    suite.forAll(
      'CE3: Windows extended/device prefixes never bypass sensitive external preview block',
      Arb.tuple(
        Arb.elements(['\\\\?\\', '\\\\.\\', '\\\\?\\UNC\\localhost\\c$\\']),
        Arb.elements(sensitiveSegs),
        Arb.safeName(1, 8),
        Arb.elements(['.md', '.txt', '.png', '.pdf'])
      ),
      ([prefix, sens, name, ext]) => {
        const p1 = prefix.includes('UNC\\')
          ? `${prefix}Windows\\${name}${ext}`
          : `${prefix}C:\\Windows\\${name}${ext}`;
        const p2 = prefix.includes('UNC\\')
          ? `${prefix}demo\\${sens}\\${name}${ext}`
          : `${prefix}C:\\demo\\${sens}\\${name}${ext}`;
        assert.equal(sec.canRequestExternalPreview(p1, { appDataDir: appData }), false);
        assert.equal(sec.canRequestExternalPreview(p2, { appDataDir: appData }), false);
        if (process.platform === 'win32') {
          assert.equal(normalizeWinDevicePrefix('\\\\.\\PhysicalDrive0'), '');
        }
      },
      { runs: 250 }
    );

    // 4. CE5: mustExist:false resolves existing ancestor symlinks/junctions
    const escapeLink = join(ws, 'escape_junc');
    let hasJunction = false;
    try {
      symlinkSync(outside, escapeLink, process.platform === 'win32' ? 'junction' : 'dir');
      hasJunction = true;
    } catch {}
    if (hasJunction) {
      suite.forAll(
        'CE5: assertAllowedPath(mustExist:false) blocks non-existent path inside escaping symlink/junction',
        Arb.tuple(Arb.safeName(1, 8), Arb.safeName(1, 8)),
        ([sub, file]) => {
          const target = join(escapeLink, sub, `${file}.txt`);
          assert.throws(
            () => sec.assertAllowedPath(target, { appDataDir: appData, convId: convA, mustExist: false }),
            (err) => err?.status === 403
          );
        },
        { runs: 150 }
      );
    }

    // 5. SecurityManager monotonic generation, host-lock, LRU cap <= 32, scope monotonicity
    suite.forAll(
      'SecurityManager generation is strictly monotonic and host-locked roots reject external preview',
      Arb.array(Arb.elements([ws, ws2, outside, '']), { minLen: 0, maxLen: 5 }),
      (uris) => {
        const mgr = new SecurityManager({ hostWorkspaceUris: [ws] });
        assert.equal(mgr.hasHostLockedRoots(), true);
        assert.equal(mgr.canRequestExternalPreview(extAllowed, { appDataDir: appData }), false);
        assert.throws(() => mgr.allowPreviewFile(extAllowed, { appDataDir: appData }), (e) => e.status === 403);
        const g0 = mgr.getGeneration();
        const res = mgr.registerWorkspaceUris(uris);
        assert.equal(res.applied, true);
        assert.ok(res.generation > g0);
        // Host-locked: no root outside ws can ever be registered
        for (const r of res.roots) assert.ok(isUnderRoot(r.path, ws));
        // Stale generation rejected
        const stale = mgr.registerWorkspaceUris([ws], { generation: g0 });
        assert.equal(stale.applied, false);
      },
      { runs: 120 }
    );

    // LRU cap = MAX_EXTERNAL_PREVIEW_FILES (32)
    {
      const extMgr = new SecurityManager({ hostWorkspaceUris: [] });
      const created = [];
      for (let i = 0; i < MAX_EXTERNAL_PREVIEW_FILES + 8; i++) {
        const p = join(outside, `lru_${i}.md`);
        writeFileSync(p, String(i));
        created.push(p);
        extMgr.allowPreviewFile(p, { appDataDir: appData });
        assert.ok(extMgr.getPreviewFilePaths().length <= MAX_EXTERNAL_PREVIEW_FILES);
      }
      assert.equal(extMgr.isPreviewFileAllowed(created[0]), false);
      assert.equal(extMgr.isPreviewFileAllowed(created[created.length - 1]), true);
    }

    // classifyAccessScope privilege monotonicity
    suite.forAll(
      'classifyAccessScope never grants write/openLocal to non-workspace scopes',
      Arb.elements([
        { path: wsDoc, expected: 'workspace' },
        { path: join(brainA, 'art.md'), expected: 'brain' },
        { path: brainBDoc, expected: 'cross-conv-brain' },
        { path: brainBSys, expected: null },
      ]),
      ({ path, expected }) => {
        const scope = sec.classifyAccessScope(path, {
          appDataDir: appData,
          convId: convA,
          allowCrossConvBrain: true,
          allowExternalPreview: true,
        });
        if (expected === null) {
          assert.equal(scope, null);
        } else {
          assert.equal(scope.accessScope, expected);
          if (expected !== 'workspace') {
            assert.equal(scope.canSave, false);
            assert.equal(scope.readOnly, true);
          }
          if (expected === 'cross-conv-brain') {
            assert.equal(scope.canSaveAs, false);
            assert.equal(scope.canOpenLocal, false);
          }
        }
      },
      { runs: 80 }
    );

    // 6. CE2 & CE6: local-opener invariants
    suite.forAll(
      'CE2: assertSafeLocalOpenTarget throws 400 HttpError on invalid/non-string/relative inputs',
      Arb.oneOf(
        Arb.constant(null),
        Arb.constant(undefined),
        Arb.constant(123),
        Arb.constant({}),
        Arb.constant(''),
        Arb.constant('   '),
        Arb.string({ minLen: 1, maxLen: 12 }).map((s) => `rel/${s}`),
        Arb.safeName(1, 8).map((s) => `C:\\${s}\0bad.txt`)
      ),
      (bad) => {
        assert.throws(
          () => assertSafeLocalOpenTarget(bad, { platform: 'win32' }),
          (err) => err?.status === 400
        );
      },
      { runs: 250 }
    );

    suite.forAll(
      'CE6: appendBounded strictly respects UTF-8 byte budget without producing replacement chars',
      Arb.tuple(
        Arb.array(Arb.unicodeString(10, 40), { minLen: 1, maxLen: 20 }),
        Arb.int(16, 256)
      ),
      ([chunks, maxBytes]) => {
        let acc = '';
        for (const c of chunks) {
          acc = appendBounded(acc, c, maxBytes);
          assert.ok(Buffer.byteLength(acc, 'utf8') <= maxBytes);
        }
        assert.equal(Buffer.from(acc, 'utf8').toString('utf8'), acc);
      },
      { runs: 300 }
    );

    suite.forAll(
      'buildLocalOpenCommand produces safe argv without shell interpolation on all platforms',
      Arb.elements(['win32', 'darwin', 'linux']),
      (platform) => {
        const target = platform === 'win32' ? 'C:\\tmp\\a & b; calc.exe.md' : '/tmp/a & b; rm -rf.md';
        const plan = buildLocalOpenCommand(target, { platform, env: {} });
        assert.ok(Array.isArray(plan.args));
        assert.ok(plan.command.length > 0);
      },
      { runs: 60 }
    );

    // 7. static-registry traversal & inspectVendorAssets sanitization
    const vendorHandler = createDynamicVendorDirHandler(STUDIO_DIR);
    suite.forAll(
      'createDynamicVendorDirHandler rejects traversal, null bytes, backslashes, and bad prefixes',
      Arb.tuple(
        Arb.elements(['/vendor/katex/fonts/', '/vendor/pdfjs/cmaps/']),
        Arb.elements(['../server.mjs', '..\\server.mjs', '%2e%2e/server.mjs', '%ZZ', 'a\0b', '.'])
      ),
      ([prefix, bad]) => {
        const res = vendorHandler(`${prefix}${bad}`);
        assert.ok(res && res.status !== 200);
      },
      { runs: 150 }
    );
    for (const missingRoute of inspectVendorAssets(STUDIO_DIR)) {
      assert.ok(missingRoute.startsWith('/vendor/'));
    }

    // 8. RFC 9110 parseByteRange property
    suite.forAll(
      'parseByteRange satisfies RFC 9110 partition & bounds for valid and invalid headers',
      Arb.tuple(
        Arb.int(0, 4096),
        Arb.oneOf(
          Arb.tuple(Arb.nat(5000), Arb.nat(5000)).map(([a, b]) => `bytes=${a}-${b}`),
          Arb.nat(5000).map((a) => `bytes=${a}-`),
          Arb.nat(5000).map((n) => `bytes=-${n}`),
          Arb.elements(['bytes=0-1,2-3', 'bytes=-', 'bytes=abc-1', 'items=0-5', 'bytes=0-9999999999999999'])
        )
      ),
      ([size, header]) => {
        const res = parseByteRange(header, size);
        if (size === 0 || header.includes(',')) {
          assert.equal(res.ok, false);
          return;
        }
        if (res.ok) {
          assert.ok(Number.isSafeInteger(res.start) && Number.isSafeInteger(res.end));
          assert.ok(res.start >= 0 && res.start <= res.end && res.end < size);
          assert.ok(res.end - res.start + 1 <= size);
        }
      },
      { runs: 600 }
    );

    // 9. Base64 & save-as filename validation
    suite.forAll(
      'decodeBase64Payload round-trips arbitrary non-empty bytes even with whitespace',
      Arb.bytes(1, 200),
      (buf) => {
        const b64 = buf.toString('base64');
        const withWs = `${b64.slice(0, 2)}\n ${b64.slice(2)}`;
        const out = decodeBase64Payload(withWs);
        assert.equal(Buffer.compare(out, buf), 0);
      },
      { runs: 400 }
    );

    suite.forAll(
      'validateSaveAsFileName rejects Windows reserved names, separators, and disallowed exts',
      Arb.oneOf(
        Arb.elements(['CON.png', 'nul .jpg', 'COM1.webp', 'LPT¹.jpeg', '../a.png', 'a/b.png', 'a:b.png', 'x.exe', 'x.svg']),
        Arb.safeName(1, 10).map((s) => `${s}.png`)
      ),
      (name) => {
        const isValid = /^[a-z0-9_-]+\.png$/.test(name);
        if (isValid) {
          const parsed = validateSaveAsFileName(name, { platform: 'win32' });
          assert.equal(parsed.cleanName, name);
        } else {
          assert.throws(() => validateSaveAsFileName(name, { platform: 'win32' }), (e) => e.status === 400);
        }
      },
      { runs: 250 }
    );

    // Allowed external preview extensions sanity
    assert.ok(ALLOWED_EXTERNAL_PREVIEW_EXTS.has('.md'));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  return suite.summary();
}
