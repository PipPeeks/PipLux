'use strict';

const MIN_HYSTERESIS_GAP = 8;
const MAX_HISTORY_LENGTH = 60;

function clamp(value, min, max) {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function clampThresholds(darkThreshold, lightThreshold, minGap = MIN_HYSTERESIS_GAP, anchor = 'both') {
  const safeGap = Math.max(1, Math.min(50, Math.round(minGap)));
  let dark = Number.isFinite(darkThreshold) ? Math.round(darkThreshold) : 30;
  let light = Number.isFinite(lightThreshold) ? Math.round(lightThreshold) : 55;

  dark = clamp(dark, 0, 100 - safeGap);
  light = clamp(light, safeGap, 100);

  if (light - dark < safeGap) {
    if (anchor === 'dark') {
      light = clamp(dark + safeGap, safeGap, 100);
      dark = Math.min(dark, light - safeGap);
    } else if (anchor === 'light') {
      dark = clamp(light - safeGap, 0, 100 - safeGap);
      light = Math.max(light, dark + safeGap);
    } else {
      const mid = Math.round((dark + light) / 2);
      dark = clamp(mid - Math.floor(safeGap / 2), 0, 100 - safeGap);
      light = clamp(dark + safeGap, safeGap, 100);
    }
  }

  return { darkThreshold: dark, lightThreshold: light };
}

function calibrateThresholds(currentThresholds, target, luminance, minGap = MIN_HYSTERESIS_GAP) {
  if (!Number.isFinite(luminance)) {
    throw new TypeError('luminance must be a finite number');
  }
  if (target !== 'dark' && target !== 'light') {
    throw new TypeError('target must be "dark" or "light"');
  }

  const safeGap = Math.max(1, Math.min(50, Math.round(minGap)));
  const clampedLum = Math.round(clamp(luminance, 0, 100));
  const currentDark = Number.isFinite(currentThresholds && currentThresholds.darkThreshold)
    ? currentThresholds.darkThreshold
    : 30;
  const currentLight = Number.isFinite(currentThresholds && currentThresholds.lightThreshold)
    ? currentThresholds.lightThreshold
    : 55;

  if (target === 'dark') {
    return clampThresholds(clampedLum, currentLight, safeGap, 'dark');
  }
  return clampThresholds(currentDark, clampedLum, safeGap, 'light');
}

function createAdaptiveEngine(options = {}) {
  const nowFn = typeof options.now === 'function' ? options.now : () => Date.now();
  const initialSettings = options.settings || options;
  const thresholds = clampThresholds(
    initialSettings.darkThreshold,
    initialSettings.lightThreshold,
    MIN_HYSTERESIS_GAP
  );

  let enabled = initialSettings.enabled !== false;
  let darkThreshold = thresholds.darkThreshold;
  let lightThreshold = thresholds.lightThreshold;
  let sustainSeconds = Number.isFinite(initialSettings.sustainSeconds)
    ? clamp(initialSettings.sustainSeconds, 0, 120)
    : 8;

  let currentMode = options.initialMode === 'dark' ? 'dark' : 'light';
  let lastLuminance = null;
  let pendingMode = null;
  let pendingSince = null;
  let pendingProgress = 0;
  let pausedUntil = null;
  let manualOverride = null;
  let switched = false;
  const history = [];

  function clearPending() {
    pendingMode = null;
    pendingSince = null;
    pendingProgress = 0;
  }

  function refreshPauseExpiry(ts) {
    if (typeof pausedUntil === 'number' && pausedUntil > 0 && ts >= pausedUntil) {
      pausedUntil = null;
    }
  }

  function isPaused(ts = nowFn()) {
    refreshPauseExpiry(ts);
    return pausedUntil === -1 || (typeof pausedUntil === 'number' && pausedUntil > ts);
  }

  function getState(ts = nowFn()) {
    refreshPauseExpiry(ts);
    return {
      currentMode,
      lastLuminance,
      pendingMode,
      pendingProgress,
      pausedUntil,
      manualOverride,
      switched,
      history: history.map((item) => ({ ...item })),
    };
  }

  function updateSettings(partial = {}) {
    if (typeof partial.enabled === 'boolean') {
      enabled = partial.enabled;
      if (!enabled) clearPending();
    }

    const hasDark = typeof partial.darkThreshold === 'number' && Number.isFinite(partial.darkThreshold);
    const hasLight = typeof partial.lightThreshold === 'number' && Number.isFinite(partial.lightThreshold);
    if (hasDark || hasLight) {
      const anchor = hasDark && !hasLight ? 'dark' : (!hasDark && hasLight ? 'light' : 'both');
      const next = clampThresholds(
        hasDark ? partial.darkThreshold : darkThreshold,
        hasLight ? partial.lightThreshold : lightThreshold,
        MIN_HYSTERESIS_GAP,
        anchor
      );
      darkThreshold = next.darkThreshold;
      lightThreshold = next.lightThreshold;
      // Clear pending if last luminance no longer satisfies pending threshold
      if (pendingMode !== null && lastLuminance !== null) {
        const stillValid =
          (pendingMode === 'dark' && lastLuminance <= darkThreshold) ||
          (pendingMode === 'light' && lastLuminance >= lightThreshold);
        if (!stillValid) clearPending();
      }
    }

    if (typeof partial.sustainSeconds === 'number' && Number.isFinite(partial.sustainSeconds)) {
      sustainSeconds = clamp(partial.sustainSeconds, 0, 120);
    }

    return { enabled, darkThreshold, lightThreshold, sustainSeconds };
  }

  function reportLuminance(sample = {}) {
    const rawLum = sample.luminance;
    if (typeof rawLum !== 'number' || !Number.isFinite(rawLum)) {
      switched = false;
      return getState();
    }

    const lum = Math.round(clamp(rawLum, 0, 100) * 10) / 10;
    const ts = typeof sample.timestamp === 'number' && Number.isFinite(sample.timestamp)
      ? sample.timestamp
      : nowFn();
    const source = typeof sample.source === 'string' && sample.source.trim()
      ? sample.source.trim()
      : 'webcam';

    lastLuminance = lum;
    switched = false;

    history.push({ luminance: lum, timestamp: ts, source });
    if (history.length > MAX_HISTORY_LENGTH) {
      history.splice(0, history.length - MAX_HISTORY_LENGTH);
    }

    refreshPauseExpiry(ts);

    if (!enabled || manualOverride !== null || isPaused(ts)) {
      clearPending();
      return getState(ts);
    }

    let candidate = null;
    if (lum <= darkThreshold && currentMode !== 'dark') {
      candidate = 'dark';
    } else if (lum >= lightThreshold && currentMode !== 'light') {
      candidate = 'light';
    }

    if (candidate === null) {
      clearPending();
      return getState(ts);
    }

    if (sustainSeconds <= 0) {
      currentMode = candidate;
      switched = true;
      clearPending();
      return getState(ts);
    }

    const durationMs = sustainSeconds * 1000;
    if (pendingMode !== candidate) {
      pendingMode = candidate;
      pendingSince = ts;
      pendingProgress = 0;
      return getState(ts);
    }

    const elapsedMs = Math.max(0, ts - pendingSince);
    if (elapsedMs >= durationMs) {
      currentMode = candidate;
      switched = true;
      clearPending();
    } else {
      pendingProgress = clamp(elapsedMs / durationMs, 0, 1);
    }

    return getState(ts);
  }

  function setManualOverride(mode) {
    if (mode !== 'light' && mode !== 'dark' && mode !== null) {
      throw new TypeError('mode must be "light", "dark", or null');
    }
    manualOverride = mode;
    clearPending();
    if (mode === 'light' || mode === 'dark') {
      switched = currentMode !== mode;
      currentMode = mode;
    } else {
      switched = false;
    }
    return getState();
  }

  function pauseAuto(minutes) {
    const ts = nowFn();
    if (minutes === -1) {
      pausedUntil = -1;
      clearPending();
    } else if (typeof minutes === 'number' && Number.isFinite(minutes) && minutes > 0) {
      pausedUntil = ts + Math.round(minutes * 60 * 1000);
      clearPending();
    } else {
      pausedUntil = null;
    }
    switched = false;
    return getState(ts);
  }

  function calibrate(target, luminance) {
    const lum = typeof luminance === 'number' && Number.isFinite(luminance)
      ? luminance
      : lastLuminance;
    const next = calibrateThresholds({ darkThreshold, lightThreshold }, target, lum, MIN_HYSTERESIS_GAP);
    darkThreshold = next.darkThreshold;
    lightThreshold = next.lightThreshold;
    clearPending();
    return next;
  }

  function syncSystemMode(mode) {
    if ((mode === 'light' || mode === 'dark') && manualOverride === null) {
      currentMode = mode;
      switched = false;
    }
    return getState();
  }

  return {
    reportLuminance,
    getState,
    updateSettings,
    setManualOverride,
    pauseAuto,
    calibrate,
    syncSystemMode,
    isPaused,
  };
}

module.exports = {
  createAdaptiveEngine,
  calibrateThresholds,
  clampThresholds,
  MIN_HYSTERESIS_GAP,
  MAX_HISTORY_LENGTH,
};
