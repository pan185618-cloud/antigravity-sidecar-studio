import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { posix as posixPath, win32 as win32Path } from 'node:path';
import { makeHttpError } from './security.mjs';

export const BLOCKED_LOCAL_OPEN_EXTS = new Set([
  '.exe',
  '.com',
  '.msi',
  '.msp',
  '.msu',
  '.scr',
  '.pif',
  '.cpl',
  '.msc',
  '.bat',
  '.cmd',
  '.vbs',
  '.vbe',
  '.jse',
  '.wsf',
  '.wsh',
  '.hta',
  '.lnk',
  '.url',
  '.reg',
  '.scf',
  '.command',
  '.app',
  '.dmg',
  '.pkg',
  '.desktop',
  '.appimage',
]);

const MAX_STDIO_BYTES = 8192;

export const MAC_PACKAGE_EXTS = new Set([
  '.app',
  '.pkg',
  '.mpkg',
  '.bundle',
  '.prefpane',
  '.framework',
  '.kext',
  '.plugin',
  '.qlgenerator',
  '.saver',
  '.wdgt',
  '.xpc',
  '.appex',
]);

const WIN_SHELL_OPEN_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)',
  '$target = $env:SIDECAR_OPEN_TARGET',
  '$workdir = $env:SIDECAR_OPEN_WORKDIR',
  '$psi = New-Object System.Diagnostics.ProcessStartInfo',
  '$psi.FileName = $target',
  '$psi.UseShellExecute = $true',
  '$psi.ErrorDialog = $false',
  'if ($workdir) { $psi.WorkingDirectory = $workdir }',
  'try {',
  '  $proc = [System.Diagnostics.Process]::Start($psi)',
  '  if ($proc) { $proc.Dispose() }',
  '} catch {',
  '  $ex = $_.Exception',
  '  $win32 = $null',
  '  while ($ex) {',
  '    if ($ex -is [System.ComponentModel.Win32Exception]) { $win32 = $ex; break }',
  '    $ex = $ex.InnerException',
  '  }',
  '  if ($win32 -and $win32.NativeErrorCode -eq 1155) {',
  '    $psiOpenAs = New-Object System.Diagnostics.ProcessStartInfo',
  '    $psiOpenAs.FileName = $target',
  "    $psiOpenAs.Verb = 'openas'",
  '    $psiOpenAs.UseShellExecute = $true',
  '    $psiOpenAs.ErrorDialog = $false',
  '    if ($workdir) { $psiOpenAs.WorkingDirectory = $workdir }',
  '    $proc2 = [System.Diagnostics.Process]::Start($psiOpenAs)',
  '    if ($proc2) { $proc2.Dispose() }',
  "    Write-Output 'OPEN_AS'",
  '  } else {',
  '    $msg = if ($win32) { $win32.Message } else { $_.Exception.Message }',
  '    [Console]::Error.WriteLine($msg)',
  '    exit 1',
  '  }',
  '}',
].join('\n');

const WIN_SHELL_OPEN_ENCODED = Buffer.from(WIN_SHELL_OPEN_SCRIPT, 'utf16le').toString('base64');

const WIN_REVEAL_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)',
  '$target = $env:SIDECAR_REVEAL_TARGET',
  '$isDir = $env:SIDECAR_REVEAL_IS_DIR',
  "$sysRoot = if ($env:SystemRoot) { $env:SystemRoot } else { 'C:\\Windows' }",
  "$explorer = Join-Path $sysRoot 'explorer.exe'",
  '$psi = New-Object System.Diagnostics.ProcessStartInfo',
  '$psi.FileName = $explorer',
  '$psi.UseShellExecute = $false',
  "if ($isDir -eq '1') {",
  '  $psi.Arguments = \'"\' + $target + \'"\'',
  '} else {',
  '  $psi.Arguments = \'/select,"\' + $target + \'"\'',
  '}',
  'try {',
  '  $proc = [System.Diagnostics.Process]::Start($psi)',
  '  if ($proc) { $proc.Dispose() }',
  '} catch {',
  '  [Console]::Error.WriteLine($_.Exception.Message)',
  '  exit 1',
  '}',
].join('\n');

const WIN_REVEAL_ENCODED = Buffer.from(WIN_REVEAL_SCRIPT, 'utf16le').toString('base64');

const WIN_BACKSLASH_ABS_RE = /^(?:[a-zA-Z]:\\|\\\\[^\\]+\\[^\\]+)/;

function resolvePathValidation(targetPath, { platform } = {}) {
  if (typeof targetPath !== 'string' || !targetPath.trim() || targetPath.includes('\0')) {
    throw makeHttpError(400, 'Invalid local file path');
  }
  const useWin =
    platform === 'win32' || (platform === undefined && WIN_BACKSLASH_ABS_RE.test(targetPath));
  const pathLib = useWin ? win32Path : posixPath;
  if (!pathLib.isAbsolute(targetPath)) {
    throw makeHttpError(400, 'Invalid local file path');
  }
  return { useWin, pathLib };
}

/**
 * Validate that the target path is safe to launch with the local OS default application.
 */
export function assertSafeLocalOpenTarget(targetPath, { platform } = {}) {
  const { pathLib } = resolvePathValidation(targetPath, { platform });
  const ext = pathLib.extname(targetPath).toLowerCase();
  if (ext && BLOCKED_LOCAL_OPEN_EXTS.has(ext)) {
    throw makeHttpError(403, `出于安全限制，不支持直接通过本地默认应用运行此类文件 (${ext})`);
  }
  return targetPath;
}

/**
 * Validate that the target path is safe to reveal or open in the OS file manager.
 */
export function assertSafeRevealTarget(targetPath, { platform } = {}) {
  const { useWin } = resolvePathValidation(targetPath, { platform });
  if (useWin && targetPath.includes('"')) {
    throw makeHttpError(400, 'Invalid local file path');
  }
  return targetPath;
}

function resolveWinPowerShellCommand(platform, env) {
  const sysPs = win32Path.join(
    env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe'
  );
  return platform === process.platform && !existsSync(sysPs) ? 'powershell.exe' : sysPs;
}

function resolveMacOpenCommand(platform) {
  return platform === process.platform && !existsSync('/usr/bin/open') ? 'open' : '/usr/bin/open';
}

/**
 * Build the OS-specific command and environment to open a file with its default app.
 */
export function buildLocalOpenCommand(targetPath, { platform = process.platform, env = process.env } = {}) {
  assertSafeLocalOpenTarget(targetPath, { platform });

  if (platform === 'win32') {
    return {
      command: resolveWinPowerShellCommand(platform, env),
      args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', WIN_SHELL_OPEN_ENCODED],
      env: {
        ...env,
        SIDECAR_OPEN_TARGET: targetPath,
        SIDECAR_OPEN_WORKDIR: win32Path.dirname(targetPath),
      },
      detached: false,
      waitMode: 'exit',
    };
  }

  if (platform === 'darwin') {
    return {
      command: resolveMacOpenCommand(platform),
      args: [targetPath],
      env: { ...env },
      detached: false,
      waitMode: 'exit',
    };
  }

  return {
    command: 'xdg-open',
    args: [targetPath],
    env: { ...env },
    detached: true,
    waitMode: 'grace',
  };
}

/**
 * Build the OS-specific command and environment to reveal a file or open a folder in the file manager.
 */
export function buildRevealCommand(
  targetPath,
  { isDir = false, platform = process.platform, env = process.env } = {}
) {
  assertSafeRevealTarget(targetPath, { platform });

  if (platform === 'win32') {
    return {
      command: resolveWinPowerShellCommand(platform, env),
      args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', WIN_REVEAL_ENCODED],
      env: {
        ...env,
        SIDECAR_REVEAL_TARGET: targetPath,
        SIDECAR_REVEAL_IS_DIR: isDir ? '1' : '0',
      },
      detached: false,
      waitMode: 'exit',
      mode: isDir ? 'open-folder' : 'reveal',
    };
  }

  if (platform === 'darwin') {
    const ext = posixPath.extname(targetPath).toLowerCase();
    const openAsFolder = Boolean(isDir) && !MAC_PACKAGE_EXTS.has(ext);
    return {
      command: resolveMacOpenCommand(platform),
      args: openAsFolder ? [targetPath] : ['-R', targetPath],
      env: { ...env },
      detached: false,
      waitMode: 'exit',
      mode: openAsFolder ? 'open-folder' : 'reveal',
    };
  }

  const openTarget = isDir ? targetPath : posixPath.dirname(targetPath);
  return {
    command: 'xdg-open',
    args: [openTarget],
    env: { ...env },
    detached: true,
    waitMode: 'grace',
    mode: isDir ? 'open-folder' : 'reveal',
  };
}

export function appendBounded(current, chunk, maxBytes = MAX_STDIO_BYTES) {
  const curBytes = Buffer.byteLength(current, 'utf8');
  if (curBytes >= maxBytes) return current;
  const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
  const next = current + text;
  const buf = Buffer.from(next, 'utf8');
  if (buf.length <= maxBytes) return next;
  let end = maxBytes;
  while (end > 0 && (buf[end] & 0xc0) === 0x80) {
    end -= 1;
  }
  return buf.subarray(0, end).toString('utf8');
}

function runLocalProcessPlan(
  plan,
  {
    timeoutMs = 10000,
    graceMs = 800,
    spawnFn = spawn,
    timeoutErrorMessage = '使用本机默认应用打开超时',
    failurePrefix = '本地默认应用启动失败',
    resolveMode = (stdout) => (stdout.includes('OPEN_AS') ? 'open-with' : 'default'),
  } = {}
) {
  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    let timeoutTimer = null;
    let graceTimer = null;
    let drainTimer = null;
    let stdout = '';
    let stderr = '';
    let child = null;

    const cleanup = () => {
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
        timeoutTimer = null;
      }
      if (graceTimer) {
        clearTimeout(graceTimer);
        graceTimer = null;
      }
      if (drainTimer) {
        clearTimeout(drainTimer);
        drainTimer = null;
      }
      try {
        if (child?.stdout && !child.stdout.destroyed) child.stdout.destroy();
      } catch {}
      try {
        if (child?.stderr && !child.stderr.destroyed) child.stderr.destroy();
      } catch {}
    };

    const resolveOnce = (value) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolvePromise(value);
    };

    const rejectOnce = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectPromise(err);
    };

    try {
      child = spawnFn(plan.command, plan.args, {
        env: plan.env,
        windowsHide: true,
        detached: plan.detached,
        stdio: plan.waitMode === 'grace' ? ['ignore', 'ignore', 'pipe'] : ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      rejectOnce(
        err?.code === 'ENOENT'
          ? new Error(`未找到系统打开程序 (${plan.command})`)
          : err
      );
      return;
    }

    if (child.stdout) {
      child.stdout.on('data', (chunk) => {
        stdout = appendBounded(stdout, chunk);
      });
    }
    if (child.stderr) {
      child.stderr.on('data', (chunk) => {
        stderr = appendBounded(stderr, chunk);
      });
    }

    timeoutTimer = setTimeout(() => {
      try {
        child?.kill?.();
      } catch {}
      rejectOnce(new Error(timeoutErrorMessage));
    }, timeoutMs);

    child.on('error', (err) => {
      rejectOnce(
        err?.code === 'ENOENT'
          ? new Error(`未找到系统打开程序 (${plan.command})`)
          : err
      );
    });

    if (plan.waitMode === 'grace') {
      graceTimer = setTimeout(() => {
        try {
          child?.unref?.();
        } catch {}
        resolveOnce({ launched: true, mode: resolveMode('') });
      }, graceMs);
    }

    child.on('exit', (code, signal) => {
      const finishOnExit = () => {
        if (code === 0) {
          resolveOnce({
            launched: true,
            mode: resolveMode(stdout),
          });
        } else {
          const msg = stderr.trim();
          rejectOnce(new Error(msg || `${failurePrefix} (code=${code ?? signal})`));
        }
      };

      const stdoutOpen = Boolean(child.stdout && !child.stdout.readableEnded && !child.stdout.destroyed);
      const stderrOpen = Boolean(child.stderr && !child.stderr.readableEnded && !child.stderr.destroyed);
      if (!stdoutOpen && !stderrOpen) {
        finishOnExit();
        return;
      }
      // Briefly drain buffered pipe data after process exit, then destroy any inherited FDs.
      drainTimer = setTimeout(finishOnExit, 30);
    });
  });
}

/**
 * Open a validated file path using the local OS default application without shell interpolation.
 */
export function openFileWithDefaultApp(
  targetPath,
  {
    platform = process.platform,
    env = process.env,
    timeoutMs = 10000,
    graceMs = 800,
    spawnFn = spawn,
  } = {}
) {
  const plan = buildLocalOpenCommand(targetPath, { platform, env });
  return runLocalProcessPlan(plan, {
    timeoutMs,
    graceMs,
    spawnFn,
    timeoutErrorMessage: '使用本机默认应用打开超时',
    failurePrefix: '本地默认应用启动失败',
    resolveMode: (stdout) => (stdout.includes('OPEN_AS') ? 'open-with' : 'default'),
  });
}

/**
 * Reveal a validated file or open a validated directory in the local OS file manager.
 */
export function revealPathInFileManager(
  targetPath,
  {
    isDir = false,
    platform = process.platform,
    env = process.env,
    timeoutMs = 10000,
    graceMs = 800,
    spawnFn = spawn,
  } = {}
) {
  const plan = buildRevealCommand(targetPath, { isDir, platform, env });
  return runLocalProcessPlan(plan, {
    timeoutMs,
    graceMs,
    spawnFn,
    timeoutErrorMessage: '打开文件管理器超时',
    failurePrefix: '打开文件管理器失败',
    resolveMode: () => plan.mode,
  });
}

export const revealFileInFolder = revealPathInFileManager;
