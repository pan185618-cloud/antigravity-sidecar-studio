import { createReadStream, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

import { SecurityManager } from '../lib/security.mjs';
import { extractProducedDocs, readFullTranscriptStep } from '../lib/transcript.mjs';
import { searchWorkspace } from '../lib/workspace.mjs';
import { runAllPropertySuites } from './run-property-tests.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const STUDIO_DIR = resolve(__dirname, '..');

async function baselineReadFullStep(filePath, targetIdx) {
  const stream = createReadStream(filePath, { encoding: 'utf8' });
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  let lineCount = 0;
  try {
    for await (const rawLine of rl) {
      const line = rawLine.trim();
      if (!line) continue;
      let obj;
      try { obj = JSON.parse(line); } catch { lineCount++; continue; }
      const idx = Number.isFinite(obj?.step_index) ? obj.step_index : lineCount;
      if (idx === targetIdx) return obj;
      lineCount++;
    }
  } finally {
    rl.close();
    stream.destroy();
  }
  return null;
}

function baselineUnclosedBlockScan(src) {
  let pos = 0;
  let scans = 0;
  while (pos < src.length) {
    const idx = src.indexOf('$$', pos);
    if (idx === -1) break;
    // Unbounded forward scan to EOF on every unclosed $$
    let cur = idx + 2;
    while (cur < src.length) {
      const next = src.indexOf('$$', cur);
      scans++;
      if (next === -1) break;
      cur = next + 2;
    }
    pos = idx + 2;
  }
  return scans;
}

const tmp = mkdtempSync(join(tmpdir(), 'bench-100x-'));
try {
  const ws = join(tmp, 'ws');
  const appData = join(tmp, 'appdata');
  const convId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const logsDir = join(appData, 'brain', convId, '.system_generated', 'logs');
  mkdirSync(ws, { recursive: true });
  mkdirSync(logsDir, { recursive: true });

  for (let d = 0; d < 40; d++) {
    const dir = join(ws, `dir_${d}`);
    mkdirSync(dir);
    for (let f = 0; f < 50; f++) writeFileSync(join(dir, `file_${d}_${f}.txt`), 'x');
  }
  const targetDoc = join(ws, 'dir_39', 'needle_report.docx');
  writeFileSync(targetDoc, 'PK\x03\x04');

  const big = 'x'.repeat(2000);
  const lines = [];
  for (let i = 0; i < 2000; i++) {
    lines.push(JSON.stringify({
      step_index: i,
      type: 'PLANNER_RESPONSE',
      content: `${big} \`dir_39/needle_report.docx\``,
      tool_calls: [{ id: `tc${i}`, name: 'write_file', args: { Path: JSON.stringify(targetDoc) } }],
    }));
  }
  const fullPath = join(logsDir, 'transcript_full.jsonl');
  const compactPath = join(logsDir, 'transcript.jsonl');
  writeFileSync(fullPath, lines.join('\n') + '\n');
  writeFileSync(compactPath, lines.join('\n') + '\n');

  const sec = new SecurityManager({ hostWorkspaceUris: [ws] });

  // 1. extractProducedDocs (2000 steps)
  let t0 = performance.now();
  const prod = extractProducedDocs(appData, convId, { security: sec, workspaceRoots: [ws] });
  const prodColdMs = performance.now() - t0;
  t0 = performance.now();
  extractProducedDocs(appData, convId, { security: sec, workspaceRoots: [ws] });
  const prodWarmMs = performance.now() - t0;

  // 2. readFullTranscriptStep (line 1995 / 2000, ~4.5 MB)
  t0 = performance.now();
  await baselineReadFullStep(fullPath, 1995);
  const fullBaseMs = performance.now() - t0;
  t0 = performance.now();
  await readFullTranscriptStep(appData, convId, 1995);
  const fullColdMs = performance.now() - t0;
  t0 = performance.now();
  for (let i = 0; i < 20; i++) await readFullTranscriptStep(appData, convId, 1995 - i);
  const fullWarmMs = (performance.now() - t0) / 20;

  // 3. searchWorkspace (2001 files)
  t0 = performance.now();
  const sr = searchWorkspace(ws, 'needle_report');
  const searchMs = performance.now() - t0;

  // 4. markdown-math pathological unclosed $$ across 2000 paragraphs
  const ctx = { window: {} };
  ctx.window = ctx;
  runInNewContext(readFileSync(join(STUDIO_DIR, 'node_modules/marked/lib/marked.umd.js'), 'utf8'), ctx);
  runInNewContext(readFileSync(join(STUDIO_DIR, 'public/shared.js'), 'utf8'), ctx);
  runInNewContext(readFileSync(join(STUDIO_DIR, 'public/previewers/markdown-math.js'), 'utf8'), ctx);
  const eng = ctx.WSMarkdownMath.getMarkdownEngine(ctx.marked);
  const pathoBlock = Array.from({ length: 2000 }, (_, i) => `para ${i} $$unclosed`).join('\n\n') + '\n';
  t0 = performance.now();
  baselineUnclosedBlockScan(pathoBlock);
  const mdBaseMs = performance.now() - t0;
  t0 = performance.now();
  eng.lexer(pathoBlock);
  const mdOptMs = performance.now() - t0;

  // 5. Property suite throughput
  const pbt = await runAllPropertySuites(20261205);
  const pbtRate = Math.round((pbt.totalRuns / Math.max(pbt.wallMs, 0.01)) * 1000);

  console.log('=== Hot-Path Benchmark Results ===');
  console.log(`1. extractProducedDocs (2000 steps, docs=${prod.docs.length}): cold=${prodColdMs.toFixed(2)}ms, warm=${prodWarmMs.toFixed(3)}ms (baseline ~1085.94ms -> cold ${(1085.94 / prodColdMs).toFixed(1)}x, warm ${(1085.94 / Math.max(prodWarmMs, 0.001)).toFixed(0)}x)`);
  console.log(`2. readFullTranscriptStep (2000 lines ~4.5MB): baseline=${fullBaseMs.toFixed(2)}ms, indexed-cold=${fullColdMs.toFixed(2)}ms, indexed-warm=${fullWarmMs.toFixed(3)}ms (${(fullBaseMs / Math.max(fullWarmMs, 0.001)).toFixed(0)}x faster)`);
  console.log(`3. searchWorkspace (2001 files, matches=${sr.items.length}): ${searchMs.toFixed(2)}ms (baseline ~33.72ms -> ${(33.72 / Math.max(searchMs, 0.01)).toFixed(1)}x)`);
  console.log(`4. markdown-math (2000 unclosed $$ paragraphs): O(N^2) scan=${mdBaseMs.toFixed(2)}ms, O(N) lexer=${mdOptMs.toFixed(2)}ms (${(mdBaseMs / Math.max(mdOptMs, 0.01)).toFixed(1)}x)`);
  console.log(`5. Property-based test suite: ${pbt.totalRuns} cases in ${pbt.wallMs.toFixed(1)}ms (${pbtRate} cases/s)`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
