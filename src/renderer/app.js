/* PipLux by PipPeeks — Renderer Controller */
/* Wires window.pipLux IPC, window.PipLuxCamera, and the Material 3 Expressive UI. */

(function () {
  'use strict';

  const DEFAULT_SETTINGS = {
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
    uiThemeFollowsSystem: true
  };

  const DEFAULT_ENGINE = {
    currentMode: 'light',
    lastLuminance: null,
    pendingMode: null,
    pendingProgress: 0,
    pausedUntil: null,
    manualOverride: null,
    switched: false,
    history: []
  };

  const MIN_HYSTERESIS_GAP = 8;
  const SPARK_W = 560;
  const SPARK_H = 190;
  const SPARK_PAD_Y = 14;
  const SPARK_PAD_X = 8;

  const hasIpc = typeof window.pipLux === 'object' && window.pipLux !== null;
  const api = hasIpc ? window.pipLux : null;
  const camera = window.PipLuxCamera || null;

  let settings = { ...DEFAULT_SETTINGS };
  let engineState = { ...DEFAULT_ENGINE };
  let systemTheme = { appsLight: true, systemLight: true, mode: 'light' };
  let simEnabled = false;
  let simValue = 45;
  let sampleTimerId = null;
  let toastTimerId = null;
  let unsubState = null;
  let unsubSample = null;
  let sliderSaveTimer = null;
  let lastKnownLuminance = null;
  let lastKnownSource = null;

  const $ = (id) => document.getElementById(id);

  const els = {
    html: document.documentElement,
    autoStatusDot: $('autoStatusDot'),
    autoStatusText: $('autoStatusText'),
    btnWinMinimize: $('btnWinMinimize'),
    btnWinMaximize: $('btnWinMaximize'),
    btnWinClose: $('btnWinClose'),

    liveModePill: $('liveModePill'),
    liveModeIcon: $('liveModeIcon'),
    liveModeLabel: $('liveModeLabel'),
    sourceChip: $('sourceChip'),
    pauseChip: $('pauseChip'),
    luminanceValue: $('luminanceValue'),
    luminanceDescriptor: $('luminanceDescriptor'),
    lastSampleTime: $('lastSampleTime'),
    btnSampleNow: $('btnSampleNow'),
    btnPauseToggle: $('btnPauseToggle'),
    pauseToggleLabel: $('pauseToggleLabel'),
    pauseIcon: $('pauseIcon'),

    heroMeter: $('heroMeter'),
    meterDarkLabel: $('meterDarkLabel'),
    meterLightLabel: $('meterLightLabel'),
    pendingBanner: $('pendingBanner'),
    pendingLabel: $('pendingLabel'),
    pendingPct: $('pendingPct'),
    pendingFill: $('pendingFill'),

    segControl: document.querySelector('.segmented-control'),
    segLight: $('segLight'),
    segAuto: $('segAuto'),
    segDark: $('segDark'),
    systemStateText: $('systemStateText'),

    historyCount: $('historyCount'),
    sparkGrid: $('sparkGrid'),
    sparkDeadZone: $('sparkDeadZone'),
    sparkLightLine: $('sparkLightLine'),
    sparkDarkLine: $('sparkDarkLine'),
    sparkLightText: $('sparkLightText'),
    sparkDarkText: $('sparkDarkText'),
    sparkAreaPath: $('sparkAreaPath'),
    sparkLinePath: $('sparkLinePath'),
    sparkLatestHalo: $('sparkLatestHalo'),
    sparkLatestDot: $('sparkLatestDot'),
    sparklineEmpty: $('sparklineEmpty'),
    statMin: $('statMin'),
    statAvg: $('statAvg'),
    statMax: $('statMax'),

    hysteresisGapChip: $('hysteresisGapChip'),
    thresholdBandViz: document.querySelector('.threshold-band-viz'),
    sliderDarkThreshold: $('sliderDarkThreshold'),
    sliderLightThreshold: $('sliderLightThreshold'),
    valDarkThreshold: $('valDarkThreshold'),
    valLightThreshold: $('valLightThreshold'),
    btnCalibrateDark: $('btnCalibrateDark'),
    btnCalibrateLight: $('btnCalibrateLight'),
    sliderSustain: $('sliderSustain'),
    valSustain: $('valSustain'),
    sliderInterval: $('sliderInterval'),
    valInterval: $('valInterval'),

    privacyBadge: $('privacyBadge'),
    cameraSelect: $('cameraSelect'),
    btnRefreshCameras: $('btnRefreshCameras'),
    cameraStatus: $('cameraStatus'),
    cameraStatusText: $('cameraStatusText'),
    togglePreview: $('togglePreview'),
    previewFrame: $('previewFrame'),
    cameraPreviewVideo: $('cameraPreviewVideo'),

    toggleSimulation: $('toggleSimulation'),
    simulationPanel: $('simulationPanel'),
    sliderSimulation: $('sliderSimulation'),
    valSimulation: $('valSimulation'),

    toggleApplyApps: $('toggleApplyApps'),
    toggleApplySystem: $('toggleApplySystem'),
    toggleStartup: $('toggleStartup'),
    toggleTray: $('toggleTray'),
    toggleFollowSystem: $('toggleFollowSystem'),
    btnToggleIndefinitePause: $('btnToggleIndefinitePause'),

    toast: $('toast'),
    toastMessage: $('toastMessage')
  };

  /* --------------------------------------------------------------------------
   * Helpers
   * ------------------------------------------------------------------------ */

  const MODE_ICONS = {
    light: '<svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="4.2" fill="currentColor"/><path d="M10 2v2.2M10 15.8V18M2 10h2.2M15.8 10H18M4.3 4.3l1.6 1.6M14.1 14.1l1.6 1.6M15.7 4.3l-1.6 1.6M5.9 14.1l-1.6 1.6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    dark: '<svg viewBox="0 0 20 20"><path d="M15.8 12.2A6.5 6.5 0 0 1 7.8 4.2a6.6 6.6 0 1 0 8 8Z" fill="currentColor"/></svg>',
    paused: '<svg viewBox="0 0 20 20"><rect x="6" y="4.5" width="3" height="11" rx="1.2" fill="currentColor"/><rect x="11" y="4.5" width="3" height="11" rx="1.2" fill="currentColor"/></svg>',
    switching: '<svg viewBox="0 0 20 20"><path d="M16.5 10a6.5 6.5 0 1 1-1.9-4.6M16.5 3.5v3.2h-3.2" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>'
  };

  function setPauseIcon(paused) {
    if (!els.pauseIcon) return;
    els.pauseIcon.innerHTML = paused
      ? '<path d="M7 5.2v9.6a.8.8 0 0 0 1.2.7l7.6-4.8a.8.8 0 0 0 0-1.4L8.2 4.5A.8.8 0 0 0 7 5.2Z" fill="currentColor"/>'
      : '<rect x="6" y="4.5" width="3" height="11" rx="1.2" fill="currentColor"/><rect x="11" y="4.5" width="3" height="11" rx="1.2" fill="currentColor"/>';
  }

  function clamp(num, min, max) {
    return Math.min(max, Math.max(min, num));
  }

  function formatTime(ts) {
    if (!ts) return 'No reading yet';
    try {
      const d = new Date(ts);
      return 'Updated ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch (_err) {
      return 'Updated just now';
    }
  }

  function describeBrightness(lum) {
    if (lum === null || lum === undefined || Number.isNaN(lum)) return 'Room brightness';
    if (lum <= 15) return 'Dim / Night room';
    if (lum <= settings.darkThreshold) return 'Low ambient light';
    if (lum < settings.lightThreshold) return 'Balanced dead zone';
    if (lum < 80) return 'Well-lit room';
    return 'Bright daylight';
  }

  function isPaused(state) {
    const p = state && state.pausedUntil;
    if (p === -1) return true;
    return typeof p === 'number' && p > Date.now();
  }

  function showToast(message, tone) {
    if (!els.toast || !els.toastMessage) return;
    els.toastMessage.textContent = message;
    els.toast.classList.remove('is-error', 'is-success');
    if (tone === 'error') els.toast.classList.add('is-error');
    if (tone === 'success') els.toast.classList.add('is-success');
    els.toast.hidden = false;

    if (toastTimerId) clearTimeout(toastTimerId);
    toastTimerId = setTimeout(() => {
      els.toast.hidden = true;
    }, 2800);
  }

  function setCameraStatus(state, text) {
    if (!els.cameraStatus || !els.cameraStatusText) return;
    els.cameraStatus.setAttribute('data-state', state);
    els.cameraStatusText.textContent = text;
  }

  function setPrivacyBadge(isLive) {
    if (!els.privacyBadge) return;
    els.privacyBadge.classList.toggle('is-live', Boolean(isLive));
    const span = els.privacyBadge.querySelector('span');
    if (span) span.textContent = isLive ? 'Camera Live' : 'LED Off';
  }

  function syncUiTheme() {
    let target = 'light';
    if (settings.uiThemeFollowsSystem) {
      const mode = (systemTheme && systemTheme.mode) || (engineState && engineState.currentMode);
      if (mode === 'dark' || mode === 'light') {
        target = mode;
      } else if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
        target = 'dark';
      }
    } else {
      target = engineState.currentMode === 'dark' ? 'dark' : 'light';
    }
    els.html.setAttribute('data-theme', target);
  }

  /* --------------------------------------------------------------------------
   * SVG Sparkline Renderer
   * ------------------------------------------------------------------------ */

  function yForLum(lum) {
    const usableH = SPARK_H - SPARK_PAD_Y * 2;
    return SPARK_PAD_Y + usableH * (1 - clamp(lum, 0, 100) / 100);
  }

  function initSparkGrid() {
    if (!els.sparkGrid) return;
    const ns = 'http://www.w3.org/2000/svg';
    els.sparkGrid.innerHTML = '';
    [0, 25, 50, 75, 100].forEach((val) => {
      const y = yForLum(val);
      const line = document.createElementNS(ns, 'line');
      line.setAttribute('x1', '0');
      line.setAttribute('x2', String(SPARK_W));
      line.setAttribute('y1', y.toFixed(1));
      line.setAttribute('y2', y.toFixed(1));
      els.sparkGrid.appendChild(line);
    });
  }

  function renderSparkline() {
    const yLight = yForLum(settings.lightThreshold);
    const yDark = yForLum(settings.darkThreshold);
    const bandTop = Math.min(yLight, yDark);
    const bandHeight = Math.max(2, Math.abs(yDark - yLight));

    if (els.sparkDeadZone) {
      els.sparkDeadZone.setAttribute('y', bandTop.toFixed(1));
      els.sparkDeadZone.setAttribute('height', bandHeight.toFixed(1));
    }
    if (els.sparkLightLine) {
      els.sparkLightLine.setAttribute('y1', yLight.toFixed(1));
      els.sparkLightLine.setAttribute('y2', yLight.toFixed(1));
    }
    if (els.sparkDarkLine) {
      els.sparkDarkLine.setAttribute('y1', yDark.toFixed(1));
      els.sparkDarkLine.setAttribute('y2', yDark.toFixed(1));
    }
    if (els.sparkLightText) {
      els.sparkLightText.textContent = `Light ${settings.lightThreshold}%`;
      els.sparkLightText.setAttribute('y', String(Math.max(12, yLight - 5)));
    }
    if (els.sparkDarkText) {
      els.sparkDarkText.textContent = `Dark ${settings.darkThreshold}%`;
      els.sparkDarkText.setAttribute('y', String(Math.min(SPARK_H - 6, yDark + 13)));
    }

    const history = Array.isArray(engineState.history) ? engineState.history : [];
    if (els.historyCount) els.historyCount.textContent = String(history.length);

    if (history.length === 0) {
      if (els.sparkAreaPath) els.sparkAreaPath.setAttribute('d', '');
      if (els.sparkLinePath) els.sparkLinePath.setAttribute('d', '');
      if (els.sparkLatestDot) {
        els.sparkLatestDot.setAttribute('cx', '-20');
        els.sparkLatestDot.setAttribute('cy', '-20');
      }
      if (els.sparkLatestHalo) {
        els.sparkLatestHalo.setAttribute('cx', '-20');
        els.sparkLatestHalo.setAttribute('cy', '-20');
      }
      if (els.sparklineEmpty) els.sparklineEmpty.hidden = false;
      if (els.statMin) els.statMin.textContent = '--';
      if (els.statAvg) els.statAvg.textContent = '--';
      if (els.statMax) els.statMax.textContent = '--';
      return;
    }

    if (els.sparklineEmpty) els.sparklineEmpty.hidden = true;

    const values = history.map((pt) => clamp(Number(pt && pt.luminance) || 0, 0, 100));
    const usableW = SPARK_W - SPARK_PAD_X * 2;
    const stepX = values.length > 1 ? usableW / (values.length - 1) : 0;

    const points = values.map((v, i) => ({
      x: values.length > 1 ? SPARK_PAD_X + i * stepX : SPARK_W - SPARK_PAD_X,
      y: yForLum(v)
    }));

    let lineD = '';
    if (points.length === 1) {
      lineD = `M ${SPARK_PAD_X} ${points[0].y.toFixed(1)} L ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
    } else {
      lineD = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
      for (let i = 1; i < points.length; i += 1) {
        const prev = points[i - 1];
        const curr = points[i];
        const midX = ((prev.x + curr.x) / 2).toFixed(1);
        lineD += ` C ${midX} ${prev.y.toFixed(1)}, ${midX} ${curr.y.toFixed(1)}, ${curr.x.toFixed(1)} ${curr.y.toFixed(1)}`;
      }
    }

    const baseY = SPARK_H - SPARK_PAD_Y;
    const firstX = points.length === 1 ? SPARK_PAD_X : points[0].x;
    const last = points[points.length - 1];
    const areaD = `${lineD} L ${last.x.toFixed(1)} ${baseY.toFixed(1)} L ${firstX.toFixed(1)} ${baseY.toFixed(1)} Z`;

    if (els.sparkLinePath) els.sparkLinePath.setAttribute('d', lineD);
    if (els.sparkAreaPath) els.sparkAreaPath.setAttribute('d', areaD);
    if (els.sparkLatestDot) {
      els.sparkLatestDot.setAttribute('cx', last.x.toFixed(1));
      els.sparkLatestDot.setAttribute('cy', last.y.toFixed(1));
    }
    if (els.sparkLatestHalo) {
      els.sparkLatestHalo.setAttribute('cx', last.x.toFixed(1));
      els.sparkLatestHalo.setAttribute('cy', last.y.toFixed(1));
    }

    let min = values[0];
    let max = values[0];
    let sum = 0;
    for (let i = 0; i < values.length; i += 1) {
      if (values[i] < min) min = values[i];
      if (values[i] > max) max = values[i];
      sum += values[i];
    }
    const avg = sum / values.length;
    if (els.statMin) els.statMin.textContent = `${Math.round(min)}%`;
    if (els.statAvg) els.statAvg.textContent = `${Math.round(avg)}%`;
    if (els.statMax) els.statMax.textContent = `${Math.round(max)}%`;
  }

  /* --------------------------------------------------------------------------
   * UI Render
   * ------------------------------------------------------------------------ */

  function renderSettings() {
    const darkT = clamp(Math.round(settings.darkThreshold), 0, 92);
    const lightT = clamp(Math.round(settings.lightThreshold), darkT + MIN_HYSTERESIS_GAP, 100);
    const gap = lightT - darkT;

    if (els.sliderDarkThreshold) els.sliderDarkThreshold.value = String(darkT);
    if (els.sliderLightThreshold) els.sliderLightThreshold.value = String(lightT);
    if (els.valDarkThreshold) els.valDarkThreshold.textContent = `${darkT}%`;
    if (els.valLightThreshold) els.valLightThreshold.textContent = `${lightT}%`;
    if (els.meterDarkLabel) els.meterDarkLabel.textContent = `${darkT}%`;
    if (els.meterLightLabel) els.meterLightLabel.textContent = `${lightT}%`;
    if (els.hysteresisGapChip) els.hysteresisGapChip.textContent = `Gap: ${gap}%`;

    if (els.heroMeter) {
      els.heroMeter.style.setProperty('--dark-pct', `${darkT}%`);
      els.heroMeter.style.setProperty('--light-pct', `${lightT}%`);
      els.heroMeter.style.setProperty('--dead-width', `${gap}%`);
    }

    if (els.thresholdBandViz) {
      els.thresholdBandViz.style.setProperty('--dark-pct', `${darkT}%`);
      els.thresholdBandViz.style.setProperty('--dead-pct', `${gap}%`);
      els.thresholdBandViz.style.setProperty('--light-pct', `${100 - lightT}%`);
    }

    if (els.sliderSustain) els.sliderSustain.value = String(settings.sustainSeconds);
    if (els.valSustain) els.valSustain.textContent = `${settings.sustainSeconds}s`;
    if (els.sliderInterval) els.sliderInterval.value = String(settings.sampleIntervalSeconds);
    if (els.valInterval) els.valInterval.textContent = `${settings.sampleIntervalSeconds}s`;

    if (els.toggleApplyApps) els.toggleApplyApps.checked = Boolean(settings.applyToApps);
    if (els.toggleApplySystem) els.toggleApplySystem.checked = Boolean(settings.applyToSystem);
    if (els.toggleStartup) els.toggleStartup.checked = Boolean(settings.launchAtStartup);
    if (els.toggleTray) els.toggleTray.checked = Boolean(settings.minimizeToTray);
    if (els.toggleFollowSystem) els.toggleFollowSystem.checked = Boolean(settings.uiThemeFollowsSystem);
    if (els.togglePreview) els.togglePreview.checked = Boolean(settings.showPreview);
    if (els.cameraSelect && settings.cameraId !== undefined) {
      const hasOption = Array.from(els.cameraSelect.options).some((o) => o.value === settings.cameraId);
      if (hasOption) els.cameraSelect.value = settings.cameraId;
    }

    renderSparkline();
    syncUiTheme();
  }

  function renderEngineState() {
    const paused = isPaused(engineState);
    const manual = engineState.manualOverride;
    const pending = engineState.pendingMode;
    const lum = engineState.lastLuminance;
    const hasLum = typeof lum === 'number' && !Number.isNaN(lum);

    if (hasLum) {
      lastKnownLuminance = lum;
    }

    // Readout
    if (els.luminanceValue) {
      els.luminanceValue.textContent = hasLum ? String(Math.round(lum)) : '--';
    }
    if (els.luminanceDescriptor) {
      els.luminanceDescriptor.textContent = describeBrightness(hasLum ? lum : null);
    }

    const history = Array.isArray(engineState.history) ? engineState.history : [];
    const latestPoint = history.length > 0 ? history[history.length - 1] : null;
    if (latestPoint) {
      lastKnownSource = latestPoint.source || lastKnownSource;
      if (els.lastSampleTime) els.lastSampleTime.textContent = formatTime(latestPoint.timestamp);
      if (els.sourceChip) {
        els.sourceChip.textContent =
          latestPoint.source === 'simulated' ? 'Simulated input' : 'Webcam sample';
      }
    }

    // Meter fill
    if (els.heroMeter) {
      const pct = hasLum ? clamp(lum, 0, 100) : 0;
      els.heroMeter.style.setProperty('--level', `${pct}%`);
      els.heroMeter.setAttribute('aria-valuenow', String(Math.round(pct)));
      els.heroMeter.classList.toggle('is-empty', !hasLum);
    }

    // Titlebar status dot & mode pill
    if (els.autoStatusDot && els.autoStatusText) {
      els.autoStatusDot.classList.remove('is-active', 'is-paused', 'is-manual');
      if (paused) {
        els.autoStatusDot.classList.add('is-paused');
        els.autoStatusText.textContent = engineState.pausedUntil === -1 ? 'Paused' : 'Paused (1h)';
      } else if (manual) {
        els.autoStatusDot.classList.add('is-manual');
        els.autoStatusText.textContent = `Manual ${manual === 'dark' ? 'Dark' : 'Light'}`;
      } else if (!settings.enabled) {
        els.autoStatusDot.classList.add('is-paused');
        els.autoStatusText.textContent = 'Auto Off';
      } else {
        els.autoStatusDot.classList.add('is-active');
        els.autoStatusText.textContent = 'Auto Active';
      }
    }

    if (els.liveModePill && els.liveModeLabel) {
      els.liveModePill.classList.remove('is-dark', 'is-paused', 'is-switching');
      if (paused) {
        els.liveModePill.classList.add('is-paused');
        els.liveModeLabel.textContent = 'Paused';
        if (els.liveModeIcon) els.liveModeIcon.innerHTML = MODE_ICONS.paused;
      } else if (pending) {
        els.liveModePill.classList.add('is-switching');
        els.liveModeLabel.textContent = `Switching to ${pending === 'dark' ? 'Dark' : 'Light'}…`;
        if (els.liveModeIcon) els.liveModeIcon.innerHTML = MODE_ICONS.switching;
      } else if (manual) {
        if (manual === 'dark') els.liveModePill.classList.add('is-dark');
        els.liveModeLabel.textContent = `Manual · ${manual === 'dark' ? 'Dark' : 'Light'}`;
        if (els.liveModeIcon) els.liveModeIcon.innerHTML = manual === 'dark' ? MODE_ICONS.dark : MODE_ICONS.light;
      } else {
        const mode = engineState.currentMode || systemTheme.mode || 'light';
        if (mode === 'dark') els.liveModePill.classList.add('is-dark');
        els.liveModeLabel.textContent = `Auto · ${mode === 'dark' ? 'Dark' : 'Light'}`;
        if (els.liveModeIcon) els.liveModeIcon.innerHTML = mode === 'dark' ? MODE_ICONS.dark : MODE_ICONS.light;
      }
    }

    // Pause chips and buttons
    if (els.pauseChip) {
      if (paused) {
        els.pauseChip.hidden = false;
        if (engineState.pausedUntil === -1) {
          els.pauseChip.textContent = 'Paused indefinitely';
        } else {
          const minsLeft = Math.max(1, Math.ceil((engineState.pausedUntil - Date.now()) / 60000));
          els.pauseChip.textContent = `Paused · ${minsLeft}m left`;
        }
      } else {
        els.pauseChip.hidden = true;
      }
    }

    if (els.btnPauseToggle && els.pauseToggleLabel) {
      els.btnPauseToggle.classList.toggle('is-paused', paused);
      els.pauseToggleLabel.textContent = paused ? 'Resume Auto' : 'Pause 1h';
      setPauseIcon(paused);
    }
    if (els.btnToggleIndefinitePause) {
      els.btnToggleIndefinitePause.textContent = paused ? 'Resume automatic sensing' : 'Pause indefinitely';
    }

    // Pending debounce progress bar
    if (els.pendingBanner) {
      if (pending && !paused && !manual) {
        const pct = Math.round(clamp(Number(engineState.pendingProgress) || 0, 0, 1) * 100);
        els.pendingBanner.hidden = false;
        if (els.pendingLabel) {
          els.pendingLabel.textContent = `Switching to ${pending === 'dark' ? 'Dark' : 'Light'} mode (holding steady)…`;
        }
        if (els.pendingPct) els.pendingPct.textContent = `${pct}%`;
        if (els.pendingFill) els.pendingFill.style.setProperty('--progress', `${pct}%`);
      } else {
        els.pendingBanner.hidden = true;
      }
    }

    // Segmented mode control
    const segMode = manual === 'light' ? 'light' : manual === 'dark' ? 'dark' : 'auto';
    const segIndex = segMode === 'light' ? 0 : segMode === 'auto' ? 1 : 2;
    if (els.segControl) {
      els.segControl.style.setProperty('--seg-index', String(segIndex));
    }
    [
      [els.segLight, 'light'],
      [els.segAuto, 'auto'],
      [els.segDark, 'dark']
    ].forEach(([btn, mode]) => {
      if (!btn) return;
      const active = mode === segMode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-checked', String(active));
    });

    // Calibration button availability
    const canCalibrate = hasLum || simEnabled;
    if (els.btnCalibrateDark) els.btnCalibrateDark.disabled = !canCalibrate;
    if (els.btnCalibrateLight) els.btnCalibrateLight.disabled = !canCalibrate;

    // System summary
    if (els.systemStateText) {
      const apps = systemTheme.appsLight ? 'Light' : 'Dark';
      const sys = systemTheme.systemLight ? 'Light' : 'Dark';
      els.systemStateText.textContent =
        apps === sys ? `Windows: ${apps} mode` : `Apps: ${apps} · System: ${sys}`;
    }

    renderSparkline();
    syncUiTheme();
  }

  /* --------------------------------------------------------------------------
   * Persistence & IPC Wrappers
   * ------------------------------------------------------------------------ */

  async function savePartialSettings(partial) {
    settings = { ...settings, ...partial };
    renderSettings();
    if (!api) return settings;
    try {
      const saved = await api.saveSettings(partial);
      if (saved && typeof saved === 'object') {
        settings = { ...settings, ...saved };
        renderSettings();
      }
    } catch (_err) {
      showToast('Could not save settings.', 'error');
    }
    return settings;
  }

  function scheduleSliderSave(partial) {
    if (sliderSaveTimer) clearTimeout(sliderSaveTimer);
    sliderSaveTimer = setTimeout(() => {
      savePartialSettings(partial);
    }, 180);
  }

  async function refreshSystemTheme() {
    if (!api) {
      const isDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
      systemTheme = { appsLight: !isDark, systemLight: !isDark, mode: isDark ? 'dark' : 'light' };
      return;
    }
    try {
      const res = await api.getSystemTheme();
      if (res && typeof res === 'object') {
        systemTheme = res;
      }
    } catch (_err) {
      // Keep last known theme.
    }
  }

  async function sendLuminanceReading(luminance, source) {
    lastKnownLuminance = luminance;
    lastKnownSource = source;

    if (!api) {
      // Graceful standalone preview fallback when IPC is absent
      const nextHistory = Array.isArray(engineState.history) ? engineState.history.slice(-59) : [];
      nextHistory.push({ luminance, timestamp: Date.now(), source });
      engineState = {
        ...engineState,
        lastLuminance: luminance,
        history: nextHistory
      };
      if (!isPaused(engineState) && !engineState.manualOverride) {
        if (luminance <= settings.darkThreshold) engineState.currentMode = 'dark';
        else if (luminance >= settings.lightThreshold) engineState.currentMode = 'light';
        systemTheme = {
          appsLight: engineState.currentMode === 'light',
          systemLight: engineState.currentMode === 'light',
          mode: engineState.currentMode
        };
      }
      renderEngineState();
      return;
    }

    try {
      const prevMode = engineState.currentMode;
      const nextState = await api.reportLuminance({
        luminance,
        timestamp: Date.now(),
        source
      });
      if (nextState && typeof nextState === 'object') {
        engineState = nextState;
        if (nextState.switched && nextState.currentMode !== prevMode) {
          showToast(`Switched Windows to ${nextState.currentMode === 'dark' ? 'Dark' : 'Light'} mode`, 'success');
          await refreshSystemTheme();
        }
        renderEngineState();
      }
    } catch (_err) {
      showToast('Failed to send brightness reading.', 'error');
    }
  }

  /* --------------------------------------------------------------------------
   * Camera & Sampling Loop
   * ------------------------------------------------------------------------ */

  async function populateCameraList(devicesFromEvent) {
    if (!els.cameraSelect) return;
    let devices = devicesFromEvent;
    if (!devices) {
      if (!camera) {
        setCameraStatus('warning', 'Camera sensor script unavailable — use Simulation Slider.');
        return;
      }
      const res = await camera.listCameras();
      if (!res.ok) {
        setCameraStatus(res.errorCode === 'no-camera' ? 'warning' : 'error', res.errorMessage);
        devices = [];
      } else {
        devices = res.devices;
      }
    }

    const currentVal = settings.cameraId || '';
    els.cameraSelect.innerHTML = '';

    const defaultOpt = document.createElement('option');
    defaultOpt.value = '';
    defaultOpt.textContent = devices.length > 0 ? 'Default camera' : 'No camera found';
    els.cameraSelect.appendChild(defaultOpt);

    devices.forEach((d) => {
      const opt = document.createElement('option');
      opt.value = d.deviceId;
      opt.textContent = d.label;
      els.cameraSelect.appendChild(opt);
    });

    const found = Array.from(els.cameraSelect.options).some((o) => o.value === currentVal);
    els.cameraSelect.value = found ? currentVal : '';
  }

  async function applyPreviewState(show) {
    if (!camera || !els.previewFrame || !els.cameraPreviewVideo) return;
    if (show) {
      setCameraStatus('active', 'Starting live preview…');
      const res = await camera.startPreview(els.cameraPreviewVideo, settings.cameraId);
      if (res.ok) {
        els.previewFrame.hidden = false;
        setPrivacyBadge(true);
        setCameraStatus('active', 'Live preview active — reading directly from stream');
      } else {
        els.previewFrame.hidden = true;
        setPrivacyBadge(false);
        const stateKind = res.errorCode === 'camera-busy' ? 'busy' : 'error';
        setCameraStatus(stateKind, res.errorMessage);
        if (els.togglePreview) els.togglePreview.checked = false;
        if (settings.showPreview) {
          await savePartialSettings({ showPreview: false });
        }
        showToast(res.errorMessage, 'error');
      }
    } else {
      camera.stopPreview();
      els.previewFrame.hidden = true;
      setPrivacyBadge(false);
      setCameraStatus('sleeping', 'Sensor ready — camera LED sleeps between samples');
    }
  }

  async function performSample(manualTrigger) {
    if (simEnabled) {
      setCameraStatus('active', `Simulation active (${simValue}%) — camera unused`);
      await sendLuminanceReading(simValue, 'simulated');
      return;
    }

    if (isPaused(engineState) && !manualTrigger) {
      return;
    }

    if (!camera) {
      setCameraStatus('warning', 'Camera unavailable — enable Simulation Slider to test.');
      return;
    }

    const usingLivePreview = Boolean(settings.showPreview && camera.isPreviewActive());
    if (!usingLivePreview) {
      setCameraStatus('active', 'Sampling ambient brightness…');
    }

    const res = await camera.sampleOnce(settings.cameraId);
    if (res.ok) {
      if (usingLivePreview) {
        setCameraStatus('active', `Live preview active · ${Math.round(res.luminance)}% luminance`);
      } else {
        setCameraStatus('sleeping', `Captured ${Math.round(res.luminance)}% — camera released (LED off)`);
      }
      await sendLuminanceReading(res.luminance, 'camera');
      if (manualTrigger) {
        showToast(`Sampled ${Math.round(res.luminance)}% brightness`, 'success');
      }
    } else if (res.errorCode === 'sampling-busy') {
      return;
    } else {
      const kind = res.errorCode === 'camera-busy' ? 'busy' : res.errorCode === 'no-camera' ? 'warning' : 'error';
      setCameraStatus(kind, res.errorMessage);
      if (manualTrigger) {
        showToast(res.errorMessage, 'error');
      }
    }
  }

  function restartPollingTimer() {
    if (sampleTimerId) {
      clearInterval(sampleTimerId);
      sampleTimerId = null;
    }
    const intervalMs = clamp(Number(settings.sampleIntervalSeconds) || 5, 2, 60) * 1000;
    sampleTimerId = setInterval(() => {
      performSample(false);
    }, intervalMs);
  }

  /* --------------------------------------------------------------------------
   * Event Listeners
   * ------------------------------------------------------------------------ */

  function bindEvents() {
    // Window controls
    if (els.btnWinMinimize) {
      els.btnWinMinimize.addEventListener('click', () => api && api.windowAction('minimize'));
    }
    if (els.btnWinMaximize) {
      els.btnWinMaximize.addEventListener('click', () => api && api.windowAction('maximize'));
    }
    if (els.btnWinClose) {
      els.btnWinClose.addEventListener('click', () => api && api.windowAction('close'));
    }

    // Hero quick actions
    if (els.btnSampleNow) {
      els.btnSampleNow.addEventListener('click', () => performSample(true));
    }
    if (els.btnPauseToggle) {
      els.btnPauseToggle.addEventListener('click', async () => {
        const paused = isPaused(engineState);
        const mins = paused ? 0 : 60;
        if (api) {
          const next = await api.pauseAuto(mins);
          if (next) engineState = next;
        } else {
          engineState.pausedUntil = mins === 0 ? null : Date.now() + mins * 60000;
        }
        renderEngineState();
        showToast(paused ? 'Auto switching resumed' : 'Auto switching paused for 1 hour');
      });
    }
    if (els.btnToggleIndefinitePause) {
      els.btnToggleIndefinitePause.addEventListener('click', async () => {
        const paused = isPaused(engineState);
        const mins = paused ? 0 : -1;
        if (api) {
          const next = await api.pauseAuto(mins);
          if (next) engineState = next;
        } else {
          engineState.pausedUntil = mins === 0 ? null : -1;
        }
        renderEngineState();
        showToast(paused ? 'Auto switching resumed' : 'Auto switching paused indefinitely');
      });
    }

    // Segmented mode control
    [
      [els.segLight, 'light'],
      [els.segAuto, null],
      [els.segDark, 'dark']
    ].forEach(([btn, mode]) => {
      if (!btn) return;
      btn.addEventListener('click', async () => {
        if (api) {
          const next = await api.setManualOverride(mode);
          if (next) engineState = next;
          await refreshSystemTheme();
        } else {
          engineState.manualOverride = mode;
          if (mode) {
            engineState.currentMode = mode;
            systemTheme = { appsLight: mode === 'light', systemLight: mode === 'light', mode };
          }
        }
        renderEngineState();
        if (mode === null) showToast('Switched to Automatic mode', 'success');
        else showToast(`Locked to ${mode === 'dark' ? 'Dark' : 'Light'} mode`);
      });
    });

    // Dual thresholds (enforce minimum gap)
    if (els.sliderDarkThreshold) {
      els.sliderDarkThreshold.addEventListener('input', () => {
        const darkVal = Number(els.sliderDarkThreshold.value);
        const lightVal = Math.max(settings.lightThreshold, darkVal + MIN_HYSTERESIS_GAP);
        settings.darkThreshold = clamp(darkVal, 0, 100 - MIN_HYSTERESIS_GAP);
        settings.lightThreshold = clamp(lightVal, MIN_HYSTERESIS_GAP, 100);
        renderSettings();
        scheduleSliderSave({
          darkThreshold: settings.darkThreshold,
          lightThreshold: settings.lightThreshold
        });
      });
    }

    if (els.sliderLightThreshold) {
      els.sliderLightThreshold.addEventListener('input', () => {
        const lightVal = Number(els.sliderLightThreshold.value);
        const darkVal = Math.min(settings.darkThreshold, lightVal - MIN_HYSTERESIS_GAP);
        settings.lightThreshold = clamp(lightVal, MIN_HYSTERESIS_GAP, 100);
        settings.darkThreshold = clamp(darkVal, 0, 100 - MIN_HYSTERESIS_GAP);
        renderSettings();
        scheduleSliderSave({
          darkThreshold: settings.darkThreshold,
          lightThreshold: settings.lightThreshold
        });
      });
    }

    // One-click calibration
    async function handleCalibrate(target) {
      const lum = simEnabled ? simValue : lastKnownLuminance;
      if (typeof lum !== 'number' || Number.isNaN(lum)) {
        showToast('Take a brightness sample first to calibrate.', 'error');
        return;
      }
      if (api) {
        try {
          const updated = await api.calibrate(target, lum);
          if (updated && typeof updated === 'object') {
            settings = { ...settings, ...updated };
          }
        } catch (_err) {
          showToast('Calibration failed.', 'error');
          return;
        }
      } else {
        const rounded = Math.round(clamp(lum, 0, 100));
        if (target === 'dark') {
          settings.darkThreshold = clamp(rounded, 0, 100 - MIN_HYSTERESIS_GAP);
          settings.lightThreshold = Math.max(settings.lightThreshold, settings.darkThreshold + MIN_HYSTERESIS_GAP);
        } else {
          settings.lightThreshold = clamp(rounded, MIN_HYSTERESIS_GAP, 100);
          settings.darkThreshold = Math.min(settings.darkThreshold, settings.lightThreshold - MIN_HYSTERESIS_GAP);
        }
      }
      renderSettings();
      showToast(
        `Calibrated ${target === 'dark' ? 'Dark' : 'Light'} threshold to ${Math.round(target === 'dark' ? settings.darkThreshold : settings.lightThreshold)}%`,
        'success'
      );
    }

    if (els.btnCalibrateDark) {
      els.btnCalibrateDark.addEventListener('click', () => handleCalibrate('dark'));
    }
    if (els.btnCalibrateLight) {
      els.btnCalibrateLight.addEventListener('click', () => handleCalibrate('light'));
    }

    // Sustain & Interval sliders
    if (els.sliderSustain) {
      els.sliderSustain.addEventListener('input', () => {
        settings.sustainSeconds = Number(els.sliderSustain.value);
        renderSettings();
        scheduleSliderSave({ sustainSeconds: settings.sustainSeconds });
      });
    }
    if (els.sliderInterval) {
      els.sliderInterval.addEventListener('input', () => {
        settings.sampleIntervalSeconds = Number(els.sliderInterval.value);
        renderSettings();
        restartPollingTimer();
        scheduleSliderSave({ sampleIntervalSeconds: settings.sampleIntervalSeconds });
      });
    }

    // Camera selection & preview
    if (els.cameraSelect) {
      els.cameraSelect.addEventListener('change', async () => {
        const newId = els.cameraSelect.value || '';
        await savePartialSettings({ cameraId: newId });
        if (settings.showPreview) {
          await applyPreviewState(true);
        } else {
          setCameraStatus('sleeping', 'Camera updated — ready to sample');
          performSample(false);
        }
      });
    }

    if (els.btnRefreshCameras) {
      els.btnRefreshCameras.addEventListener('click', async () => {
        await populateCameraList();
        showToast('Camera list refreshed');
      });
    }

    if (els.togglePreview) {
      els.togglePreview.addEventListener('change', async () => {
        const show = Boolean(els.togglePreview.checked);
        await savePartialSettings({ showPreview: show });
        await applyPreviewState(show);
      });
    }

    // Simulation mode
    if (els.toggleSimulation) {
      els.toggleSimulation.addEventListener('change', () => {
        simEnabled = Boolean(els.toggleSimulation.checked);
        if (els.simulationPanel) els.simulationPanel.hidden = !simEnabled;
        renderEngineState();
        if (simEnabled) {
          if (camera && camera.isPreviewActive()) {
            applyPreviewState(false);
            savePartialSettings({ showPreview: false });
          }
          setCameraStatus('active', `Simulation active (${simValue}%) — camera unused`);
          sendLuminanceReading(simValue, 'simulated');
        } else {
          setCameraStatus('sleeping', 'Simulation off — returning to webcam sensor');
          performSample(false);
        }
      });
    }

    if (els.sliderSimulation) {
      els.sliderSimulation.addEventListener('input', () => {
        simValue = Number(els.sliderSimulation.value);
        if (els.valSimulation) els.valSimulation.textContent = `${simValue}%`;
        if (simEnabled) {
          setCameraStatus('active', `Simulation active (${simValue}%) — camera unused`);
          sendLuminanceReading(simValue, 'simulated');
        }
      });
    }

    document.querySelectorAll('[data-sim]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = Number(btn.getAttribute('data-sim'));
        if (Number.isNaN(val)) return;
        simValue = val;
        if (els.sliderSimulation) els.sliderSimulation.value = String(val);
        if (els.valSimulation) els.valSimulation.textContent = `${val}%`;
        if (simEnabled) {
          sendLuminanceReading(val, 'simulated');
        }
      });
    });

    // Preference switches
    const prefBindings = [
      [els.toggleApplyApps, 'applyToApps'],
      [els.toggleApplySystem, 'applyToSystem'],
      [els.toggleStartup, 'launchAtStartup'],
      [els.toggleTray, 'minimizeToTray'],
      [els.toggleFollowSystem, 'uiThemeFollowsSystem']
    ];
    prefBindings.forEach(([el, key]) => {
      if (!el) return;
      el.addEventListener('change', () => {
        savePartialSettings({ [key]: Boolean(el.checked) });
      });
    });

    if (camera) {
      camera.onDevicesUpdated((devices) => {
        populateCameraList(devices);
      });
    }

    // Cleanup listeners on unload
    window.addEventListener('beforeunload', () => {
      if (sampleTimerId) clearInterval(sampleTimerId);
      if (typeof unsubState === 'function') unsubState();
      if (typeof unsubSample === 'function') unsubSample();
    });
  }

  /* --------------------------------------------------------------------------
   * Initialization
   * ------------------------------------------------------------------------ */

  async function init() {
    initSparkGrid();
    bindEvents();

    if (api) {
      try {
        const [loadedSettings, loadedState, loadedTheme] = await Promise.all([
          api.getSettings(),
          api.getEngineState(),
          api.getSystemTheme()
        ]);
        if (loadedSettings && typeof loadedSettings === 'object') {
          settings = { ...DEFAULT_SETTINGS, ...loadedSettings };
        }
        if (loadedState && typeof loadedState === 'object') {
          engineState = { ...DEFAULT_ENGINE, ...loadedState };
        }
        if (loadedTheme && typeof loadedTheme === 'object') {
          systemTheme = loadedTheme;
        }
      } catch (_err) {
        showToast('Started with default settings', 'error');
      }

      unsubState = api.onStateUpdate((nextState) => {
        if (!nextState || typeof nextState !== 'object') return;
        const prevMode = engineState.currentMode;
        engineState = { ...engineState, ...nextState };
        if (nextState.currentMode !== prevMode) {
          refreshSystemTheme().then(renderEngineState);
        } else {
          renderEngineState();
        }
      });

      unsubSample = api.onRequestSample(() => {
        performSample(true);
      });
    } else {
      await refreshSystemTheme();
    }

    renderSettings();
    renderEngineState();
    await populateCameraList();

    if (settings.showPreview && camera) {
      await applyPreviewState(true);
    }

    restartPollingTimer();
    // Kick off an initial sample shortly after UI settles
    setTimeout(() => performSample(false), 350);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
