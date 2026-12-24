'use strict';

const fs = require('fs');
const path = require('path');
const { clampThresholds, MIN_HYSTERESIS_GAP } = require('../shared/adaptiveEngine');

const DEFAULT_SETTINGS = Object.freeze({
  enabled: true,
  darkThreshold: 30,
  lightThreshold: 55,
  sustainSeconds: 8,
  sampleIntervalSeconds: 5,
  applyToApps: true,
  applyToSystem: true,
  cameraId: '',
  showPreview: false,
  launchAtStartup: false,
  minimizeToTray: true,
  uiThemeFollowsSystem: true,
});

const BOOLEAN_KEYS = [
  'enabled',
  'applyToApps',
  'applyToSystem',
  'showPreview',
  'launchAtStartup',
  'minimizeToTray',
  'uiThemeFollowsSystem',
];

function clampNumber(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function validateSettings(input = {}, base = DEFAULT_SETTINGS) {
  const safeInput = input && typeof input === 'object' ? input : {};
  const safeBase = base && typeof base === 'object' ? base : DEFAULT_SETTINGS;

  const result = { ...DEFAULT_SETTINGS };

  // Seed from base with validation
  for (const key of BOOLEAN_KEYS) {
    if (typeof safeBase[key] === 'boolean') {
      result[key] = safeBase[key];
    }
  }
  if (typeof safeBase.cameraId === 'string') {
    result.cameraId = safeBase.cameraId.trim().slice(0, 256);
  }
  if (typeof safeBase.darkThreshold === 'number' && Number.isFinite(safeBase.darkThreshold)) {
    result.darkThreshold = Math.round(clampNumber(safeBase.darkThreshold, 0, 100));
  }
  if (typeof safeBase.lightThreshold === 'number' && Number.isFinite(safeBase.lightThreshold)) {
    result.lightThreshold = Math.round(clampNumber(safeBase.lightThreshold, 0, 100));
  }
  if (typeof safeBase.sustainSeconds === 'number' && Number.isFinite(safeBase.sustainSeconds)) {
    result.sustainSeconds = Math.round(clampNumber(safeBase.sustainSeconds, 0, 120));
  }
  if (typeof safeBase.sampleIntervalSeconds === 'number' && Number.isFinite(safeBase.sampleIntervalSeconds)) {
    result.sampleIntervalSeconds = Math.round(clampNumber(safeBase.sampleIntervalSeconds, 2, 300));
  }

  // Apply validated input overrides
  for (const key of BOOLEAN_KEYS) {
    if (typeof safeInput[key] === 'boolean') {
      result[key] = safeInput[key];
    }
  }
  if (typeof safeInput.cameraId === 'string') {
    result.cameraId = safeInput.cameraId.trim().slice(0, 256);
  }

  const hasDarkInput = typeof safeInput.darkThreshold === 'number' && Number.isFinite(safeInput.darkThreshold);
  const hasLightInput = typeof safeInput.lightThreshold === 'number' && Number.isFinite(safeInput.lightThreshold);

  if (hasDarkInput) {
    result.darkThreshold = Math.round(clampNumber(safeInput.darkThreshold, 0, 100));
  }
  if (hasLightInput) {
    result.lightThreshold = Math.round(clampNumber(safeInput.lightThreshold, 0, 100));
  }

  const anchor = hasDarkInput && !hasLightInput
    ? 'dark'
    : (!hasDarkInput && hasLightInput ? 'light' : 'both');

  const thresholds = clampThresholds(
    result.darkThreshold,
    result.lightThreshold,
    MIN_HYSTERESIS_GAP,
    anchor
  );
  result.darkThreshold = thresholds.darkThreshold;
  result.lightThreshold = thresholds.lightThreshold;

  if (typeof safeInput.sustainSeconds === 'number' && Number.isFinite(safeInput.sustainSeconds)) {
    result.sustainSeconds = Math.round(clampNumber(safeInput.sustainSeconds, 0, 120));
  }
  if (typeof safeInput.sampleIntervalSeconds === 'number' && Number.isFinite(safeInput.sampleIntervalSeconds)) {
    result.sampleIntervalSeconds = Math.round(clampNumber(safeInput.sampleIntervalSeconds, 2, 300));
  }

  return result;
}

function createSettingsStore(options = {}) {
  let filePath = options.filePath;
  if (!filePath) {
    const { app } = require('electron');
    filePath = path.join(app.getPath('userData'), 'settings.json');
  }

  let cache = null;

  function load() {
    try {
      if (fs.existsSync(filePath)) {
        const raw = fs.readFileSync(filePath, 'utf8');
        const parsed = JSON.parse(raw);
        cache = validateSettings(parsed, DEFAULT_SETTINGS);
        return { ...cache };
      }
    } catch (err) {
      console.warn('[settingsStore] Failed to load settings, using defaults:', err.message);
    }
    cache = { ...DEFAULT_SETTINGS };
    return { ...cache };
  }

  function get() {
    if (!cache) return load();
    return { ...cache };
  }

  function save(partial = {}) {
    const current = get();
    const next = validateSettings(partial, current);
    cache = next;

    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const tmpPath = `${filePath}.tmp`;
      const payload = JSON.stringify(next, null, 2);
      fs.writeFileSync(tmpPath, payload, 'utf8');
      try {
        fs.renameSync(tmpPath, filePath);
      } catch (_renameErr) {
        fs.writeFileSync(filePath, payload, 'utf8');
        try {
          fs.unlinkSync(tmpPath);
        } catch (_unlinkErr) {
          // ignore cleanup errors
        }
      }
    } catch (err) {
      console.error('[settingsStore] Failed to persist settings:', err.message);
    }

    return { ...cache };
  }

  return {
    filePath,
    load,
    get,
    save,
  };
}

module.exports = {
  DEFAULT_SETTINGS,
  validateSettings,
  createSettingsStore,
};
