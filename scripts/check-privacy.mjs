#!/usr/bin/env node
import { readdirSync, readFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_IGNORE_DIRS = new Set(['.git', 'node_modules', 'cache', '.cache', 'tmp']);
const BINARY_EXTS = new Set([
  '.png', '.svg', '.jpg', '.jpeg', '.webp', '.woff', '.woff2', '.ttf', '.wasm', '.bin', '.zip', '.bcmap',
]);
const ALLOWED_USERNAMES = new Set(['burnerous', 'lu0h1n', 'user', 'admin', 'root', 'node']);
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

export function collectFiles(dir, ignoreDirs = DEFAULT_IGNORE_DIRS) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (ignoreDirs.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFiles(full, ignoreDirs));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

export function scanPrivacyViolations(repoRoot) {
  const files = collectFiles(repoRoot, DEFAULT_IGNORE_DIRS);
  let osUsername = '';
  try {
    osUsername = userInfo().username || '';
  } catch {}

  const checks = [
    { name: 'legacy-slug', re: new RegExp('workspace' + '-studio', 'i') },
    { name: 'legacy-title', re: new RegExp('Workspace' + ' Studio', 'i') },
    { name: 'win-user-path', re: /[A-Za-z]:\\Users\\[^\\\s"'`<>]+\\/i },
    { name: 'mac-user-path', re: /\/Users\/[^/\s"'`<>]+\// },
    { name: 'linux-home-path', re: /\/home\/[^/\s"'`<>]+\// },
  ];

  if (osUsername && osUsername.length >= 4 && !ALLOWED_USERNAMES.has(osUsername.toLowerCase())) {
    const escaped = osUsername.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    checks.push({
      name: 'local-os-username',
      re: new RegExp(`(?<![A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])`, 'i'),
    });
  }

  const hits = [];
  for (const full of files) {
    const rel = relative(repoRoot, full).replace(/\\/g, '/');
    if (
      rel === 'scripts/check-privacy.mjs' ||
      rel === 'sidecars/studio/package-lock.json' ||
      rel.startsWith('sidecars/studio/public/previewers/')
    ) {
      continue;
    }
    const extIdx = rel.lastIndexOf('.');
    if (extIdx !== -1 && BINARY_EXTS.has(rel.slice(extIdx).toLowerCase())) {
      continue;
    }

    const lines = readFileSync(full, 'utf8').split(/\r?\n/);
    lines.forEach((line, idx) => {
      for (const chk of checks) {
        if (chk.re.test(line)) {
          hits.push(`${rel}:${idx + 1} [${chk.name}] ${line.trim()}`);
        }
      }
      const emails = line.match(EMAIL_RE) || [];
      for (const email of emails) {
        const lower = email.toLowerCase();
        if (!lower.endsWith('@users.noreply.github.com') && !lower.endsWith('@example.com')) {
          hits.push(`${rel}:${idx + 1} [raw-email] ${email}`);
        }
      }
    });
  }

  return hits;
}

const isMain =
  process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();

if (isMain) {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const hits = scanPrivacyViolations(repoRoot);
  if (hits.length > 0) {
    console.error(`[check-privacy] 发现 ${hits.length} 处异常:\n  - ${hits.join('\n  - ')}`);
    process.exit(1);
  }
  console.log('[check-privacy] 隐私与卫生扫描通过（0 异常）');
}
