'use strict';

const { execFile } = require('child_process');

const PERSONALIZE_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize';

const BROADCAST_PS_SCRIPT = [
  '$sig = @\'',
  'using System;',
  'using System.Runtime.InteropServices;',
  'public static class PipLuxWin32 {',
  '  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]',
  '  public static extern IntPtr SendMessageTimeoutW(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);',
  '}',
  '\'@',
  'Add-Type -TypeDefinition $sig -ErrorAction Stop',
  '$result = [UIntPtr]::Zero',
  '[void][PipLuxWin32]::SendMessageTimeoutW([IntPtr]0xffff, 0x001A, [UIntPtr]::Zero, "ImmersiveColorSet", 0x0002, 2000, [ref]$result)',
].join('\n');

function execFileAsync(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { windowsHide: true, timeout: 6000, ...options }, (err, stdout, stderr) => {
      if (err) {
        err.stdout = stdout;
        err.stderr = stderr;
        reject(err);
        return;
      }
      resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseRegDwordOutput(stdout, valueName) {
  if (typeof stdout !== 'string' || !stdout.trim()) {
    return null;
  }

  const pattern = valueName
    ? new RegExp(`^\\s*${escapeRegExp(valueName)}\\s+REG_DWORD\\s+(0x[0-9a-fA-F]+|\\d+)\\b`, 'im')
    : /^\s*\S+\s+REG_DWORD\s+(0x[0-9a-fA-F]+|\d+)\b/im;

  const match = stdout.match(pattern);
  if (!match) return null;

  const raw = match[1];
  const parsed = raw.toLowerCase().startsWith('0x')
    ? parseInt(raw, 16)
    : parseInt(raw, 10);

  return Number.isFinite(parsed) ? parsed : null;
}

async function getSystemTheme() {
  if (process.platform !== 'win32') {
    return { appsLight: true, systemLight: true, mode: 'light' };
  }

  try {
    const { stdout } = await execFileAsync('reg.exe', ['query', PERSONALIZE_KEY]);
    const appsVal = parseRegDwordOutput(stdout, 'AppsUseLightTheme');
    const systemVal = parseRegDwordOutput(stdout, 'SystemUsesLightTheme');

    const appsLight = appsVal !== null ? appsVal !== 0 : (systemVal !== null ? systemVal !== 0 : true);
    const systemLight = systemVal !== null ? systemVal !== 0 : appsLight;

    return {
      appsLight,
      systemLight,
      mode: appsLight ? 'light' : 'dark',
    };
  } catch (err) {
    console.warn('[themeController] getSystemTheme failed:', err.message);
    return { appsLight: true, systemLight: true, mode: 'light' };
  }
}

async function broadcastThemeChange() {
  if (process.platform !== 'win32') return;
  try {
    await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', BROADCAST_PS_SCRIPT],
      { timeout: 8000 }
    );
  } catch (err) {
    console.warn('[themeController] WM_SETTINGCHANGE broadcast warning:', err.message);
  }
}

async function setSystemTheme(mode, opts = {}) {
  if (mode !== 'light' && mode !== 'dark') {
    return { ok: false, mode, error: 'mode must be "light" or "dark"' };
  }

  if (process.platform !== 'win32') {
    return { ok: false, mode, error: 'Windows theme switching is only supported on Windows' };
  }

  const applyToApps = opts && typeof opts.applyToApps === 'boolean' ? opts.applyToApps : true;
  const applyToSystem = opts && typeof opts.applyToSystem === 'boolean' ? opts.applyToSystem : true;

  if (!applyToApps && !applyToSystem) {
    return { ok: true, mode };
  }

  const dwordValue = mode === 'light' ? '1' : '0';
  const targets = [];
  if (applyToApps) targets.push('AppsUseLightTheme');
  if (applyToSystem) targets.push('SystemUsesLightTheme');

  try {
    for (const valueName of targets) {
      await execFileAsync('reg.exe', [
        'add',
        PERSONALIZE_KEY,
        '/v',
        valueName,
        '/t',
        'REG_DWORD',
        '/d',
        dwordValue,
        '/f',
      ]);
    }
    await broadcastThemeChange();
    return { ok: true, mode };
  } catch (err) {
    return {
      ok: false,
      mode,
      error: err && err.message ? err.message : 'Failed to update Windows theme registry',
    };
  }
}

module.exports = {
  PERSONALIZE_KEY,
  parseRegDwordOutput,
  getSystemTheme,
  setSystemTheme,
  broadcastThemeChange,
};
