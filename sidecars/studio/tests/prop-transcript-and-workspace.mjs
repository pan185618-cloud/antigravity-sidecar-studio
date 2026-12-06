import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { isUnderRoot, normalizeCase } from '../lib/security.mjs';
import {
  parseJsonlLines,
  readFullTranscriptStep,
  unquoteArg,
} from '../lib/transcript.mjs';
import {
  classifyFile,
  fuzzyScore,
  isIgnoredName,
  searchWorkspace,
} from '../lib/workspace.mjs';
import { Arb, createSuiteRunner } from './pbt-engine.mjs';

function referenceSearchWorkspace(rootPath, query, { showIgnored = false, limit = 100 } = {}) {
  const q = String(query || '').trim().toLowerCase();
  const safeLimit = Math.max(0, Math.floor(Number(limit) || 0));
  if (!q) return { items: [], totalMatches: 0 };
  const rootReal = realpathSync(rootPath);
  const visited = new Set([normalizeCase(rootReal)]);
  const matches = [];
  const queue = [rootPath];
  const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });

  while (queue.length) {
    const dir = queue.shift();
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      if (!showIgnored && isIgnoredName(ent.name)) continue;
      const full = join(dir, ent.name);
      const lst = lstatSync(full);
      let isDir = lst.isDirectory();
      let real = full;
      if (lst.isSymbolicLink()) {
        real = realpathSync(full);
        if (!isUnderRoot(real, rootReal)) continue;
        isDir = statSync(real).isDirectory();
      }
      const relPath = full.slice(rootPath.length + 1).replace(/\\/g, '/');
      const score = Math.max(fuzzyScore(ent.name.toLowerCase(), q) * 2, fuzzyScore(relPath.toLowerCase(), q));
      if (score > 0) matches.push({ score, name: ent.name, relPath, isDir });
      if (isDir) {
        const k = normalizeCase(real);
        if (!visited.has(k)) {
          visited.add(k);
          queue.push(full);
        }
      }
    }
  }
  matches.sort((a, b) => b.score - a.score || (a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : collator.compare(a.name, b.name)));
  return {
    items: matches.slice(0, safeLimit).map((m) => m.relPath),
    totalMatches: matches.length,
  };
}

export async function runTranscriptAndWorkspaceProperties(baseSeed) {
  const suite = createSuiteRunner('transcript-and-workspace', baseSeed);
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'pbt-tw-')));

  try {
    // 1. CE8: parseJsonlLines incremental split homomorphism
    const jsonlLineArb = Arb.oneOf(
      Arb.record({ step_index: Arb.int(0, 999), content: Arb.unicodeString(0, 20) }).map((o) => JSON.stringify(o)),
      Arb.constant(''),
      Arb.constant('   '),
      Arb.constant('{"broken": '),
      Arb.constant('[1, 2, 3]'),
      Arb.constant('null'),
      Arb.constant('42')
    );

    suite.forAll(
      'CE8: parseJsonlLines incremental chunking equals single-pass parsing and ignores non-objects',
      Arb.tuple(
        Arb.array(jsonlLineArb, { minLen: 1, maxLen: 15 }),
        Arb.int(1, 200)
      ),
      ([lines, splitSeed]) => {
        const fullStr = lines.join('\n') + '\n';
        const fullBuf = Buffer.from(fullStr, 'utf8');
        const whole = parseJsonlLines(fullBuf, 0);

        let offset = 0;
        const incObjs = [];
        let chunkLen = (splitSeed % 17) + 1;
        while (offset < fullBuf.length) {
          const end = Math.min(fullBuf.length, offset + chunkLen);
          const { objs, nextOffset } = parseJsonlLines(fullBuf.subarray(offset, end), offset);
          incObjs.push(...objs);
          if (nextOffset === offset && end === fullBuf.length) break;
          if (nextOffset === offset) {
            chunkLen += 7;
          } else {
            offset = nextOffset;
            chunkLen = (splitSeed % 13) + 1;
          }
        }
        assert.deepEqual(incObjs, whole.objs);
        for (const o of whole.objs) {
          assert.equal(typeof o, 'object');
          assert.equal(Array.isArray(o), false);
        }
      },
      { runs: 300 }
    );

    // 2. unquoteArg round-trip & idempotence
    suite.forAll(
      'unquoteArg round-trips JSON.stringify(s) and handles nullish safely',
      Arb.unicodeString(0, 24),
      (s) => {
        assert.equal(unquoteArg(JSON.stringify(s)), s);
        assert.equal(unquoteArg(null), '');
        assert.equal(unquoteArg(undefined), '');
      },
      { runs: 250 }
    );

    // 3. readFullTranscriptStep differential oracle
    const appData = join(tmp, 'appdata');
    const convId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    const logsDir = join(appData, 'brain', convId, '.system_generated', 'logs');
    mkdirSync(logsDir, { recursive: true });
    const sampleSteps = [
      { step_index: 0, content: 'zero', thinking: 't0' },
      { step_index: 2, content: 'two', tool_calls: [{ name: 'read_file' }] },
      { content: 'implicit-line-2' },
      { step_index: 5, content: 'five', error: 'err5' },
    ];
    const fullText = [
      JSON.stringify(sampleSteps[0]),
      '',
      '{corrupt-line',
      JSON.stringify(sampleSteps[1]),
      JSON.stringify(sampleSteps[2]),
      JSON.stringify(sampleSteps[3]),
    ].join('\n') + '\n';
    writeFileSync(join(logsDir, 'transcript_full.jsonl'), fullText, 'utf8');
    writeFileSync(join(logsDir, 'transcript.jsonl'), JSON.stringify({ step_index: 9, content: 'compact9' }) + '\n', 'utf8');

    await suite.forAllAsync(
      'readFullTranscriptStep matches sequential JSONL lookup and falls back to compact transcript',
      Arb.elements([0, 1, 2, 3, 5, 9, 99, -1]),
      async (idx) => {
        const res = await readFullTranscriptStep(appData, convId, idx);
        if (idx === 0) assert.equal(res?.content, 'zero');
        else if (idx === 2) assert.equal(res?.content, 'two');
        else if (idx === 3) assert.equal(res?.content, 'implicit-line-2');
        else if (idx === 5) assert.equal(res?.error, 'err5');
        else if (idx === 9) {
          assert.equal(res?.fromFullFile, false);
          assert.equal(res?.content, 'compact9');
        } else {
          assert.equal(res, null);
        }
      },
      { runs: 32 }
    );

    // 4. CE10: fuzzyScore substring > subsequence invariant
    suite.forAll(
      'CE10: fuzzyScore is non-negative and every substring match strictly outscores any subsequence match',
      Arb.tuple(
        Arb.safeName(2, 24),
        Arb.safeName(1, 5)
      ),
      ([text, query]) => {
        assert.equal(fuzzyScore(text, ''), 1);
        const s = fuzzyScore(text, query);
        assert.ok(s >= 0);
        if (text.includes(query)) {
          assert.ok(s >= 400 && s <= 1000, `Substring score out of [400,1000]: ${s}`);
        } else if (s > 0) {
          assert.ok(s >= 1 && s <= 399, `Non-substring score must be < 400: ${s}`);
        }
      },
      { runs: 500 }
    );

    // 5. searchWorkspace differential oracle + symlink cycle/escape safety
    const ws = join(tmp, 'ws');
    const outside = join(tmp, 'outside');
    mkdirSync(join(ws, 'sub', 'deep'), { recursive: true });
    mkdirSync(join(ws, 'node_modules'), { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(ws, 'report.md'), 'r');
    writeFileSync(join(ws, '~$report.docx'), 'tmp');
    writeFileSync(join(ws, 'sub', 'alpha_report.pdf'), 'p');
    writeFileSync(join(ws, 'sub', 'deep', 'beta_notes.txt'), 'n');
    writeFileSync(join(ws, 'node_modules', 'hidden_report.js'), 'h');
    writeFileSync(join(outside, 'secret_report.md'), 's');
    try {
      symlinkSync(ws, join(ws, 'sub', 'loop_back'), process.platform === 'win32' ? 'junction' : 'dir');
      symlinkSync(outside, join(ws, 'escape_out'), process.platform === 'win32' ? 'junction' : 'dir');
    } catch {}

    suite.forAll(
      'searchWorkspace matches reference walker, handles negative/zero limit, and blocks symlink escapes/cycles',
      Arb.tuple(
        Arb.elements(['report', 'rp', 'deep', 'secret', 'hidden', '~$', '']),
        Arb.bool(0.3),
        Arb.elements([-5, 0, 1, 10])
      ),
      ([q, showIgnored, limit]) => {
        const actual = searchWorkspace(ws, q, { showIgnored, limit });
        const expected = referenceSearchWorkspace(ws, q, { showIgnored, limit });
        assert.deepEqual(actual.items.map((i) => i.relPath), expected.items);
        if (q) {
          assert.equal(actual.totalMatches, expected.totalMatches);
        }
        for (const item of actual.items) {
          assert.ok(!item.relPath.includes('escape_out'));
          if (!showIgnored) assert.ok(!item.name.startsWith('~$'));
        }
      },
      { runs: 100 }
    );

    // Sanity check classifyFile
    assert.equal(classifyFile('a.MDX'), 'markdown');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  return suite.summary();
}
