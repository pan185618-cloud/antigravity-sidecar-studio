import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readFileTranscriptHistory } from '../lib/artifact-history.mjs';
import { searchWorkspaceContent } from '../lib/content-search.mjs';
import { SecurityManager } from '../lib/security.mjs';

function makeEnv() {
  const root = mkdtempSync(join(tmpdir(), 'ws-v2-backend-'));
  const wsDir = join(root, 'workspace');
  const outsideDir = join(root, 'outside');
  const appDataDir = join(root, 'appdata');
  const convId = '11111111-1111-4111-8111-111111111111';
  const logsDir = join(appDataDir, 'brain', convId, '.system_generated', 'logs');
  mkdirSync(wsDir, { recursive: true });
  mkdirSync(outsideDir, { recursive: true });
  mkdirSync(logsDir, { recursive: true });
  return { root, wsDir, outsideDir, appDataDir, convId, logsDir };
}

async function runTests() {
  const env = makeEnv();
  try {
    const docA = join(env.wsDir, 'docs', 'report.md');
    const codeB = join(env.wsDir, 'src', 'app.js');
    const secret = join(env.outsideDir, 'secret.txt');
    const binFile = join(env.wsDir, 'data.txt');
    mkdirSync(join(env.wsDir, 'docs'), { recursive: true });
    mkdirSync(join(env.wsDir, 'src'), { recursive: true });

    writeFileSync(docA, '# Title\nAlpha a[0]+(b) line\nBeta\n', 'utf8');
    writeFileSync(codeB, 'const marker = "a[0]+(b)";\nconsole.log(marker);\n', 'utf8');
    writeFileSync(secret, 'a[0]+(b) top secret', 'utf8');
    writeFileSync(binFile, Buffer.from([0x61, 0x00, 0x62, 0x61, 0x5b, 0x30, 0x5d]));

    const security = new SecurityManager({ appDataDir: env.appDataDir, conversationId: env.convId });
    security.registerWorkspaceUris([pathToFileURL(env.wsDir).href]);
    const readSec = {
      assertAllowedRoot: (r) => security.assertAllowedRoot(r),
      assertAllowedPath: (f, opts) => security.assertAllowedPath(f, { ...opts, allowBrain: true }),
    };

    // 1. Transcript file history: priority write > read > mention, chronological, auth
    const steps = [
      {
        type: 'USER_INPUT',
        timestamp: '2026-12-06T01:00:00Z',
        content: `Please check ${docA}`,
      },
      {
        type: 'PLANNER_RESPONSE',
        timestamp: '2026-12-06T01:01:00Z',
        tool_calls: [
          { name: 'read_file', args: { Path: docA } },
          { name: 'write_file', args: { Path: docA } },
        ],
        content: `Updated ${docA}`,
      },
      {
        type: 'PLANNER_RESPONSE',
        timestamp: '2026-12-06T01:02:00Z',
        tool_calls: [{ name: 'read_file', args: { Path: docA } }],
      },
    ];
    writeFileSync(
      join(env.logsDir, 'transcript.jsonl'),
      steps.map((s) => JSON.stringify(s)).join('\n') + '\n',
      'utf8'
    );

    const hist = readFileTranscriptHistory(env.appDataDir, env.convId, docA, {
      security: readSec,
      workspaceRoots: [env.wsDir],
    });
    assert.equal(hist.entries.length, 3);
    assert.deepEqual(
      hist.entries.map((e) => [e.stepIndex, e.relation]),
      [
        [0, 'mention'],
        [1, 'write'],
        [2, 'read'],
      ]
    );

    assert.throws(
      () => readFileTranscriptHistory(env.appDataDir, env.convId, secret, {
        security: readSec,
        workspaceRoots: [env.wsDir],
      }),
      (err) => err?.statusCode === 403 || err?.status === 403
    );

    const emptyHist = readFileTranscriptHistory(env.appDataDir, '22222222-2222-4222-8222-222222222222', docA, {
      security: readSec,
      workspaceRoots: [env.wsDir],
    });
    assert.deepEqual(emptyHist.entries, []);

    // 2. Content search: literal substring (regex metacharacters), binary skip, scope filtering
    const wsRes = await searchWorkspaceContent({
      roots: [env.wsDir],
      rootPath: env.wsDir,
      query: 'a[0]+(b)',
      scope: 'workspace',
      security: readSec,
    });
    assert.equal(wsRes.matches.length, 2, 'Should find literal a[0]+(b) in docA and codeB, skipping binary');
    assert.equal(wsRes.matches.some((m) => m.name === 'data.txt'), false, 'Binary NUL file must be skipped');

    const openRes = await searchWorkspaceContent({
      roots: [env.wsDir],
      query: 'a[0]+(b)',
      scope: 'open',
      candidatePaths: [docA, secret],
      security: readSec,
    });
    assert.equal(openRes.matches.length, 1);
    assert.equal(openRes.matches[0].name, 'report.md');

    const truncRes = await searchWorkspaceContent({
      roots: [env.wsDir],
      rootPath: env.wsDir,
      query: 'a[0]+(b)',
      scope: 'workspace',
      limit: 1,
      security: readSec,
    });
    assert.equal(truncRes.matches.length, 1);
    assert.equal(truncRes.truncated, true);

    await assert.rejects(
      () => searchWorkspaceContent({ roots: [env.wsDir], rootPath: env.wsDir, query: '', security: readSec }),
      (err) => err?.status === 400 || err?.statusCode === 400
    );

    console.log('[test-v2-backend] ALL PASSED');
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
