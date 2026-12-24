'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const {
  createAdaptiveEngine,
  calibrateThresholds,
  clampThresholds,
  MIN_HYSTERESIS_GAP,
  MAX_HISTORY_LENGTH,
} = require('../src/shared/adaptiveEngine');

function createClock(start = 1_000_000) {
  let current = start;
  return {
    now: () => current,
    advance: (ms) => {
      current += ms;
      return current;
    },
    set: (ts) => {
      current = ts;
      return current;
    },
  };
}

describe('adaptiveEngine hysteresis & sustain timing', () => {
  it('holds current mode inside the hysteresis dead zone', () => {
    const clock = createClock();
    const engine = createAdaptiveEngine({
      now: clock.now,
      initialMode: 'light',
      settings: { enabled: true, darkThreshold: 30, lightThreshold: 55, sustainSeconds: 5 },
    });

    for (const lum of [31, 40, 48, 54, 42]) {
      const state = engine.reportLuminance({ luminance: lum, timestamp: clock.advance(5000), source: 'webcam' });
      assert.equal(state.currentMode, 'light');
      assert.equal(state.pendingMode, null);
      assert.equal(state.pendingProgress, 0);
      assert.equal(state.switched, false);
    }

    // Starting in dark mode also stays dark inside dead zone
    const darkEngine = createAdaptiveEngine({
      now: clock.now,
      initialMode: 'dark',
      settings: { enabled: true, darkThreshold: 30, lightThreshold: 55, sustainSeconds: 5 },
    });

    for (const lum of [31, 40, 50, 54]) {
      const state = darkEngine.reportLuminance({ luminance: lum, timestamp: clock.advance(5000), source: 'webcam' });
      assert.equal(state.currentMode, 'dark');
      assert.equal(state.pendingMode, null);
      assert.equal(state.pendingProgress, 0);
      assert.equal(state.switched, false);
    }
  });

  it('switches light -> dark and dark -> light only after sustainSeconds elapses', () => {
    const clock = createClock(10_000);
    const engine = createAdaptiveEngine({
      now: clock.now,
      initialMode: 'light',
      settings: { enabled: true, darkThreshold: 30, lightThreshold: 55, sustainSeconds: 10 },
    });

    // Enter dark zone at t=10s
    let state = engine.reportLuminance({ luminance: 25, timestamp: clock.now() });
    assert.equal(state.currentMode, 'light');
    assert.equal(state.pendingMode, 'dark');
    assert.equal(state.pendingProgress, 0);
    assert.equal(state.switched, false);

    // At t=15s (50%)
    clock.advance(5000);
    state = engine.reportLuminance({ luminance: 22, timestamp: clock.now() });
    assert.equal(state.currentMode, 'light');
    assert.equal(state.pendingMode, 'dark');
    assert.equal(state.pendingProgress, 0.5);
    assert.equal(state.switched, false);

    // At t=19.9s (99%)
    clock.advance(4900);
    state = engine.reportLuminance({ luminance: 20, timestamp: clock.now() });
    assert.equal(state.currentMode, 'light');
    assert.equal(state.pendingMode, 'dark');
    assert.ok(state.pendingProgress > 0.98 && state.pendingProgress < 1);
    assert.equal(state.switched, false);

    // At t=20s (100%) -> switches to dark
    clock.advance(100);
    state = engine.reportLuminance({ luminance: 20, timestamp: clock.now() });
    assert.equal(state.currentMode, 'dark');
    assert.equal(state.pendingMode, null);
    assert.equal(state.pendingProgress, 0);
    assert.equal(state.switched, true);

    // Now enter light zone at t=25s
    clock.advance(5000);
    state = engine.reportLuminance({ luminance: 60, timestamp: clock.now() });
    assert.equal(state.currentMode, 'dark');
    assert.equal(state.pendingMode, 'light');
    assert.equal(state.pendingProgress, 0);
    assert.equal(state.switched, false);

    // At t=35s -> switches to light
    clock.advance(10_000);
    state = engine.reportLuminance({ luminance: 65, timestamp: clock.now() });
    assert.equal(state.currentMode, 'light');
    assert.equal(state.pendingMode, null);
    assert.equal(state.pendingProgress, 0);
    assert.equal(state.switched, true);
  });

  it('resets pendingMode and pendingProgress when luminance leaves candidate zone', () => {
    const clock = createClock(0);
    const engine = createAdaptiveEngine({
      now: clock.now,
      initialMode: 'light',
      settings: { enabled: true, darkThreshold: 30, lightThreshold: 55, sustainSeconds: 10 },
    });

    let state = engine.reportLuminance({ luminance: 20, timestamp: clock.now() });
    assert.equal(state.pendingMode, 'dark');
    assert.equal(state.pendingProgress, 0);

    clock.advance(6000);
    state = engine.reportLuminance({ luminance: 25, timestamp: clock.now() });
    assert.equal(state.pendingMode, 'dark');
    assert.equal(state.pendingProgress, 0.6);

    // Bounce back into dead zone -> resets pending state
    clock.advance(1000);
    state = engine.reportLuminance({ luminance: 35, timestamp: clock.now() });
    assert.equal(state.currentMode, 'light');
    assert.equal(state.pendingMode, null);
    assert.equal(state.pendingProgress, 0);
    assert.equal(state.switched, false);

    // Re-entering candidate zone starts timer from 0 again
    clock.advance(1000);
    state = engine.reportLuminance({ luminance: 20, timestamp: clock.now() });
    assert.equal(state.pendingMode, 'dark');
    assert.equal(state.pendingProgress, 0);
  });

  it('switches immediately when sustainSeconds is 0', () => {
    const clock = createClock(0);
    const engine = createAdaptiveEngine({
      now: clock.now,
      initialMode: 'light',
      settings: { enabled: true, darkThreshold: 30, lightThreshold: 55, sustainSeconds: 0 },
    });

    const state = engine.reportLuminance({ luminance: 30, timestamp: clock.now() });
    assert.equal(state.currentMode, 'dark');
    assert.equal(state.switched, true);
    assert.equal(state.pendingMode, null);
    assert.equal(state.pendingProgress, 0);
  });
});

describe('adaptiveEngine manualOverride & pauseAuto', () => {
  it('respects manualOverride until cleared back to null', () => {
    const clock = createClock(0);
    const engine = createAdaptiveEngine({
      now: clock.now,
      initialMode: 'light',
      settings: { enabled: true, darkThreshold: 30, lightThreshold: 55, sustainSeconds: 0 },
    });

    let state = engine.setManualOverride('dark');
    assert.equal(state.manualOverride, 'dark');
    assert.equal(state.currentMode, 'dark');
    assert.equal(state.switched, true);

    // Very bright luminance should NOT override manual dark
    state = engine.reportLuminance({ luminance: 95, timestamp: clock.advance(10_000) });
    assert.equal(state.currentMode, 'dark');
    assert.equal(state.manualOverride, 'dark');
    assert.equal(state.pendingMode, null);
    assert.equal(state.switched, false);

    // Switch override to light
    state = engine.setManualOverride('light');
    assert.equal(state.manualOverride, 'light');
    assert.equal(state.currentMode, 'light');
    assert.equal(state.switched, true);

    // Clear override -> auto resumes on next sample
    state = engine.setManualOverride(null);
    assert.equal(state.manualOverride, null);
    assert.equal(state.switched, false);

    state = engine.reportLuminance({ luminance: 10, timestamp: clock.advance(1000) });
    assert.equal(state.currentMode, 'dark');
    assert.equal(state.switched, true);

    assert.throws(() => engine.setManualOverride('invalid'), TypeError);
  });

  it('handles timed pause, indefinite pause (-1), and resume (0)', () => {
    const clock = createClock(100_000);
    const engine = createAdaptiveEngine({
      now: clock.now,
      initialMode: 'light',
      settings: { enabled: true, darkThreshold: 30, lightThreshold: 55, sustainSeconds: 0 },
    });

    // Timed pause: 10 minutes
    let state = engine.pauseAuto(10);
    assert.equal(state.pausedUntil, 100_000 + 10 * 60_000);
    assert.equal(engine.isPaused(), true);

    clock.advance(5 * 60_000);
    state = engine.reportLuminance({ luminance: 10, timestamp: clock.now() });
    assert.equal(state.currentMode, 'light');
    assert.equal(state.switched, false);
    assert.equal(state.pendingMode, null);

    // Advance past expiry
    clock.advance(5 * 60_000);
    assert.equal(engine.isPaused(), false);
    state = engine.reportLuminance({ luminance: 10, timestamp: clock.now() });
    assert.equal(state.pausedUntil, null);
    assert.equal(state.currentMode, 'dark');
    assert.equal(state.switched, true);

    // Indefinite pause (-1)
    state = engine.pauseAuto(-1);
    assert.equal(state.pausedUntil, -1);
    assert.equal(engine.isPaused(), true);

    clock.advance(24 * 60 * 60_000);
    state = engine.reportLuminance({ luminance: 99, timestamp: clock.now() });
    assert.equal(state.pausedUntil, -1);
    assert.equal(state.currentMode, 'dark');
    assert.equal(state.switched, false);

    // Resume (0)
    state = engine.pauseAuto(0);
    assert.equal(state.pausedUntil, null);
    assert.equal(engine.isPaused(), false);

    state = engine.reportLuminance({ luminance: 99, timestamp: clock.now() });
    assert.equal(state.currentMode, 'light');
    assert.equal(state.switched, true);
  });
});

describe('adaptiveEngine calibrate & history cap', () => {
  it('clamps calibrated thresholds to [0, 100] and enforces minimum hysteresis gap', () => {
    const engine = createAdaptiveEngine({
      settings: { darkThreshold: 30, lightThreshold: 55 },
    });

    // Calibrate dark above current light threshold -> pushes light up to preserve gap
    let next = engine.calibrate('dark', 52);
    assert.equal(next.darkThreshold, 52);
    assert.ok(next.lightThreshold - next.darkThreshold >= MIN_HYSTERESIS_GAP);
    assert.equal(next.lightThreshold, 52 + MIN_HYSTERESIS_GAP);

    // Calibrate dark beyond 100 -> clamps dark so light stays <= 100
    next = engine.calibrate('dark', 150);
    assert.equal(next.darkThreshold, 100 - MIN_HYSTERESIS_GAP);
    assert.equal(next.lightThreshold, 100);

    // Calibrate light below 0 -> clamps light so dark stays >= 0
    next = engine.calibrate('light', -20);
    assert.equal(next.darkThreshold, 0);
    assert.equal(next.lightThreshold, MIN_HYSTERESIS_GAP);

    // Pure helper sanity check
    const clamped = clampThresholds(45, 46, MIN_HYSTERESIS_GAP);
    assert.ok(clamped.lightThreshold - clamped.darkThreshold >= MIN_HYSTERESIS_GAP);
    assert.throws(() => calibrateThresholds({ darkThreshold: 30, lightThreshold: 55 }, 'mid', 40), TypeError);
    assert.throws(() => calibrateThresholds({ darkThreshold: 30, lightThreshold: 55 }, 'dark', NaN), TypeError);
  });

  it('caps rolling history at 60 items (oldest evicted)', () => {
    const clock = createClock(0);
    const engine = createAdaptiveEngine({
      now: clock.now,
      settings: { enabled: true, darkThreshold: 30, lightThreshold: 55, sustainSeconds: 10 },
    });

    const total = MAX_HISTORY_LENGTH + 25;
    let state;
    for (let i = 1; i <= total; i += 1) {
      state = engine.reportLuminance({
        luminance: i % 100,
        timestamp: clock.advance(1000),
        source: 'simulated',
      });
    }

    assert.equal(MAX_HISTORY_LENGTH, 60);
    assert.equal(state.history.length, 60);
    assert.equal(state.history[0].timestamp, 26_000);
    assert.equal(state.history[59].timestamp, total * 1000);
    assert.equal(state.history[59].source, 'simulated');
  });
});
