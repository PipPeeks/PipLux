'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const {
  parseRegDwordOutput,
  getSystemTheme,
} = require('../src/main/themeController');
const {
  DEFAULT_SETTINGS,
  validateSettings,
} = require('../src/main/settingsStore');
const { MIN_HYSTERESIS_GAP } = require('../src/shared/adaptiveEngine');

describe('themeController parseRegDwordOutput', () => {
  it('parses light mode (0x1) REG_DWORD output', () => {
    const sample = [
      '',
      'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize',
      '    AppsUseLightTheme    REG_DWORD    0x1',
      '    SystemUsesLightTheme    REG_DWORD    0x1',
      '',
    ].join('\r\n');

    assert.equal(parseRegDwordOutput(sample, 'AppsUseLightTheme'), 1);
    assert.equal(parseRegDwordOutput(sample, 'SystemUsesLightTheme'), 1);
    assert.equal(parseRegDwordOutput(sample), 1);
  });

  it('parses dark mode (0x0) REG_DWORD output', () => {
    const sample = [
      'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize',
      '    AppsUseLightTheme    REG_DWORD    0x0',
      '    SystemUsesLightTheme    REG_DWORD    0x0',
    ].join('\n');

    assert.equal(parseRegDwordOutput(sample, 'AppsUseLightTheme'), 0);
    assert.equal(parseRegDwordOutput(sample, 'SystemUsesLightTheme'), 0);
    assert.equal(parseRegDwordOutput(sample), 0);
  });

  it('handles mixed values, decimal values, and missing/malformed output safely', () => {
    const mixed = [
      '    AppsUseLightTheme    REG_DWORD    0x0',
      '    SystemUsesLightTheme    REG_DWORD    1',
    ].join('\n');

    assert.equal(parseRegDwordOutput(mixed, 'AppsUseLightTheme'), 0);
    assert.equal(parseRegDwordOutput(mixed, 'SystemUsesLightTheme'), 1);
    assert.equal(parseRegDwordOutput(mixed, 'NonExistentKey'), null);

    assert.equal(parseRegDwordOutput(''), null);
    assert.equal(parseRegDwordOutput(null), null);
    assert.equal(parseRegDwordOutput(undefined), null);
    assert.equal(parseRegDwordOutput('ERROR: The system was unable to find the specified registry key.'), null);
    assert.equal(parseRegDwordOutput('    AppsUseLightTheme    REG_SZ    light'), null);
    assert.equal(parseRegDwordOutput('    AppsUseLightTheme    REG_DWORD    notanumber'), null);
  });
});

describe('themeController getSystemTheme (read-only smoke check)', () => {
  it('returns { appsLight, systemLight, mode } without mutating Windows settings', async () => {
    const theme = await getSystemTheme();
    assert.equal(typeof theme, 'object');
    assert.equal(typeof theme.appsLight, 'boolean');
    assert.equal(typeof theme.systemLight, 'boolean');
    assert.ok(theme.mode === 'light' || theme.mode === 'dark');
    assert.equal(theme.mode, theme.appsLight ? 'light' : 'dark');
  });
});

describe('settingsStore validateSettings', () => {
  it('fills all defaults when given empty or non-object input', () => {
    assert.deepEqual(validateSettings(), { ...DEFAULT_SETTINGS });
    assert.deepEqual(validateSettings(null), { ...DEFAULT_SETTINGS });
    assert.deepEqual(validateSettings('bad'), { ...DEFAULT_SETTINGS });
  });

  it('clamps numeric ranges and enforces darkThreshold < lightThreshold', () => {
    const clamped = validateSettings({
      darkThreshold: -50,
      lightThreshold: 200,
      sustainSeconds: 999,
      sampleIntervalSeconds: 0,
    });
    assert.equal(clamped.darkThreshold, 0);
    assert.equal(clamped.lightThreshold, 100);
    assert.equal(clamped.sustainSeconds, 120);
    assert.equal(clamped.sampleIntervalSeconds, 2);

    const inverted = validateSettings({
      darkThreshold: 70,
      lightThreshold: 40,
    });
    assert.ok(inverted.darkThreshold < inverted.lightThreshold);
    assert.ok(inverted.lightThreshold - inverted.darkThreshold >= MIN_HYSTERESIS_GAP);

    // Updating only darkThreshold close to lightThreshold keeps minimum gap
    const nudgedLight = validateSettings(
      { darkThreshold: 53 },
      { ...DEFAULT_SETTINGS, darkThreshold: 30, lightThreshold: 55 }
    );
    assert.equal(nudgedLight.darkThreshold, 53);
    assert.equal(nudgedLight.lightThreshold, 53 + MIN_HYSTERESIS_GAP);

    // Updating only lightThreshold close to darkThreshold keeps minimum gap
    const nudgedDark = validateSettings(
      { lightThreshold: 32 },
      { ...DEFAULT_SETTINGS, darkThreshold: 30, lightThreshold: 55 }
    );
    assert.equal(nudgedDark.lightThreshold, 32);
    assert.equal(nudgedDark.darkThreshold, 32 - MIN_HYSTERESIS_GAP);
  });

  it('rejects invalid types and trims/caps cameraId', () => {
    const base = {
      ...DEFAULT_SETTINGS,
      enabled: false,
      darkThreshold: 25,
      lightThreshold: 60,
      sustainSeconds: 12,
      sampleIntervalSeconds: 15,
      cameraId: 'cam-1',
    };

    const validated = validateSettings({
      enabled: 'true',
      applyToApps: 1,
      applyToSystem: null,
      darkThreshold: '10',
      lightThreshold: NaN,
      sustainSeconds: Infinity,
      sampleIntervalSeconds: 'fast',
      cameraId: 12345,
      showPreview: 'yes',
      launchAtStartup: [],
      minimizeToTray: {},
      uiThemeFollowsSystem: 0,
    }, base);

    assert.equal(validated.enabled, false);
    assert.equal(validated.applyToApps, true);
    assert.equal(validated.applyToSystem, true);
    assert.equal(validated.darkThreshold, 25);
    assert.equal(validated.lightThreshold, 60);
    assert.equal(validated.sustainSeconds, 12);
    assert.equal(validated.sampleIntervalSeconds, 15);
    assert.equal(validated.cameraId, 'cam-1');
    assert.equal(validated.showPreview, false);
    assert.equal(validated.launchAtStartup, false);
    assert.equal(validated.minimizeToTray, true);
    assert.equal(validated.uiThemeFollowsSystem, true);

    const trimmed = validateSettings({ cameraId: `  ${'a'.repeat(300)}  ` });
    assert.equal(trimmed.cameraId.length, 256);
    assert.equal(trimmed.cameraId, 'a'.repeat(256));
  });
});
