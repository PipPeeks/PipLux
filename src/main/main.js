'use strict';

const path = require('path');
const { pathToFileURL } = require('url');
const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  ipcMain,
  nativeImage,
  session,
} = require('electron');

const { createAdaptiveEngine } = require('../shared/adaptiveEngine');
const { createSettingsStore } = require('./settingsStore');
const { getSystemTheme, setSystemTheme } = require('./themeController');

const ASSETS_DIR = path.join(__dirname, '..', '..', 'assets');
const RENDERER_HTML = path.join(__dirname, '..', 'renderer', 'index.html');
const RENDERER_URL = pathToFileURL(RENDERER_HTML).toString();

let mainWindow = null;
let tray = null;
let settingsStore = null;
let engine = null;
let isQuitting = false;
let pauseCheckTimer = null;
let lastKnownPaused = false;
let trayIcons = null;

// Enforce single instance
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showMainWindow();
  });
}

function loadTrayIcons() {
  if (trayIcons) return trayIcons;
  trayIcons = {
    light: nativeImage.createFromPath(path.join(ASSETS_DIR, 'tray-light.png')),
    dark: nativeImage.createFromPath(path.join(ASSETS_DIR, 'tray-dark.png')),
    paused: nativeImage.createFromPath(path.join(ASSETS_DIR, 'tray-paused.png')),
  };
  return trayIcons;
}

function isAppOrigin(urlString) {
  if (!urlString || typeof urlString !== 'string') return false;
  return urlString === RENDERER_URL || urlString.startsWith('file://');
}

function configurePermissions() {
  const defaultSession = session.defaultSession;
  if (!defaultSession) return;

  defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
    if (permission === 'media' || permission === 'videoCapture') {
      const currentUrl = webContents ? webContents.getURL() : '';
      return isAppOrigin(requestingOrigin) || isAppOrigin(currentUrl);
    }
    return false;
  });

  defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    if (permission === 'media') {
      const origin = (details && details.requestingUrl) || (webContents ? webContents.getURL() : '');
      callback(isAppOrigin(origin));
      return;
    }
    callback(false);
  });
}

function applyLoginItem(enabled) {
  if (process.platform !== 'win32') return;
  try {
    app.setLoginItemSettings({ openAtLogin: !!enabled });
  } catch (err) {
    console.warn('[main] setLoginItemSettings failed:', err.message);
  }
}

function broadcastStateUpdate(state) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const payload = state || engine.getState();
  mainWindow.webContents.send('state-update', payload);
}

function requestRendererSample() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('request-sample');
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
}

function getTrayVisualState() {
  const settings = settingsStore.get();
  const state = engine.getState();
  const paused = !settings.enabled || engine.isPaused();
  return { settings, state, paused };
}

function updateTray() {
  if (!tray) return;
  const icons = loadTrayIcons();
  const { settings, state, paused } = getTrayVisualState();

  lastKnownPaused = paused;
  const icon = paused
    ? icons.paused
    : (state.currentMode === 'dark' ? icons.dark : icons.light);
  tray.setImage(icon);

  const modeLabel = state.currentMode === 'dark' ? 'Dark' : 'Light';
  let statusLabel = 'Auto';
  if (state.manualOverride) {
    statusLabel = 'Manual';
  } else if (!settings.enabled) {
    statusLabel = 'Off';
  } else if (state.pausedUntil === -1) {
    statusLabel = 'Paused';
  } else if (typeof state.pausedUntil === 'number' && state.pausedUntil > Date.now()) {
    const minsLeft = Math.max(1, Math.ceil((state.pausedUntil - Date.now()) / 60000));
    statusLabel = `Paused (${minsLeft}m)`;
  }

  tray.setToolTip(`PipLux — ${modeLabel} (${statusLabel})`);

  const contextMenu = Menu.buildFromTemplate([
    {
      label: settings.enabled ? 'Auto Switching: On' : 'Auto Switching: Off',
      type: 'checkbox',
      checked: !!settings.enabled,
      click: (item) => {
        const updated = settingsStore.save({ enabled: item.checked });
        engine.updateSettings(updated);
        updateTray();
        broadcastStateUpdate();
      },
    },
    {
      label: 'Sample Now',
      click: () => {
        requestRendererSample();
      },
    },
    { type: 'separator' },
    {
      label: 'Force Light',
      type: 'radio',
      checked: state.manualOverride === 'light',
      click: async () => {
        await handleManualOverride('light');
      },
    },
    {
      label: 'Force Dark',
      type: 'radio',
      checked: state.manualOverride === 'dark',
      click: async () => {
        await handleManualOverride('dark');
      },
    },
    {
      label: 'Resume Auto',
      enabled: state.manualOverride !== null || engine.isPaused() || !settings.enabled,
      click: () => {
        if (!settings.enabled) {
          const updated = settingsStore.save({ enabled: true });
          engine.updateSettings(updated);
        }
        engine.setManualOverride(null);
        const nextState = engine.pauseAuto(0);
        updateTray();
        broadcastStateUpdate(nextState);
      },
    },
    { type: 'separator' },
    {
      label: 'Open PipLux',
      click: () => {
        showMainWindow();
      },
    },
    {
      label: 'Quit',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(contextMenu);
}

function createTray() {
  if (tray) return tray;
  const icons = loadTrayIcons();
  tray = new Tray(icons.light);
  tray.on('click', () => {
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
      mainWindow.focus();
    } else {
      showMainWindow();
    }
  });
  tray.on('double-click', () => {
    showMainWindow();
  });
  updateTray();
  return tray;
}

async function applyThemeFromSettings(mode, overrideOpts) {
  const settings = settingsStore.get();
  const opts = {
    applyToApps: overrideOpts && typeof overrideOpts.applyToApps === 'boolean'
      ? overrideOpts.applyToApps
      : settings.applyToApps,
    applyToSystem: overrideOpts && typeof overrideOpts.applyToSystem === 'boolean'
      ? overrideOpts.applyToSystem
      : settings.applyToSystem,
  };
  return setSystemTheme(mode, opts);
}

async function handleManualOverride(mode) {
  const normalized = mode === 'light' || mode === 'dark' ? mode : null;
  const nextState = engine.setManualOverride(normalized);
  if (normalized) {
    await applyThemeFromSettings(normalized);
  }
  updateTray();
  broadcastStateUpdate(nextState);
  return nextState;
}

function registerIpcHandlers() {
  ipcMain.handle('settings:get', () => {
    return settingsStore.get();
  });

  ipcMain.handle('settings:save', (_event, partial) => {
    const previous = settingsStore.get();
    const updated = settingsStore.save(partial);
    engine.updateSettings(updated);
    if (previous.launchAtStartup !== updated.launchAtStartup) {
      applyLoginItem(updated.launchAtStartup);
    }
    updateTray();
    broadcastStateUpdate();
    return updated;
  });

  ipcMain.handle('theme:get', async () => {
    return getSystemTheme();
  });

  ipcMain.handle('theme:set', async (_event, mode, opts) => {
    const result = await applyThemeFromSettings(mode, opts);
    if (result.ok) {
      engine.syncSystemMode(mode);
      updateTray();
      broadcastStateUpdate();
    }
    return result;
  });

  ipcMain.handle('engine:reportLuminance', async (_event, sample) => {
    const state = engine.reportLuminance(sample);
    if (state.switched) {
      await applyThemeFromSettings(state.currentMode);
    }
    updateTray();
    broadcastStateUpdate(state);
    return state;
  });

  ipcMain.handle('engine:getState', () => {
    return engine.getState();
  });

  ipcMain.handle('engine:setManualOverride', async (_event, mode) => {
    return handleManualOverride(mode);
  });

  ipcMain.handle('engine:pauseAuto', (_event, minutes) => {
    const nextState = engine.pauseAuto(minutes);
    updateTray();
    broadcastStateUpdate(nextState);
    return nextState;
  });

  ipcMain.handle('engine:calibrate', (_event, target, luminance) => {
    const nextThresholds = engine.calibrate(target, luminance);
    const updated = settingsStore.save(nextThresholds);
    updateTray();
    broadcastStateUpdate();
    return updated;
  });

  ipcMain.on('window:action', (_event, action) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    switch (action) {
      case 'minimize':
        mainWindow.minimize();
        break;
      case 'maximize':
        if (mainWindow.isMaximized()) {
          mainWindow.unmaximize();
        } else {
          mainWindow.maximize();
        }
        break;
      case 'close':
        mainWindow.close();
        break;
      default:
        break;
    }
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 960,
    height: 720,
    minWidth: 760,
    minHeight: 600,
    frame: false,
    autoHideMenuBar: true,
    show: false,
    backgroundColor: '#121318',
    icon: path.join(ASSETS_DIR, 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  mainWindow.once('ready-to-show', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
    }
  });

  mainWindow.on('close', (event) => {
    if (!isQuitting && settingsStore && settingsStore.get().minimizeToTray) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.loadFile(RENDERER_HTML);
}

function startPauseExpiryMonitor() {
  if (pauseCheckTimer) return;
  pauseCheckTimer = setInterval(() => {
    if (!engine || !settingsStore) return;
    const { paused } = getTrayVisualState();
    if (paused !== lastKnownPaused) {
      updateTray();
      broadcastStateUpdate();
    }
  }, 15000);
  if (typeof pauseCheckTimer.unref === 'function') {
    pauseCheckTimer.unref();
  }
}

if (hasSingleInstanceLock) {
  app.whenReady().then(async () => {
    if (process.platform === 'win32') {
      app.setAppUserModelId('com.pippeeks.piplux');
    }

    settingsStore = createSettingsStore();
    const settings = settingsStore.load();
    const systemTheme = await getSystemTheme();

    engine = createAdaptiveEngine({
      settings,
      initialMode: systemTheme.mode,
    });

    configurePermissions();
    registerIpcHandlers();
    createWindow();
    createTray();
    startPauseExpiryMonitor();

    if (settings.launchAtStartup) {
      applyLoginItem(true);
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      } else {
        showMainWindow();
      }
    });
  });

  app.on('before-quit', () => {
    isQuitting = true;
    if (pauseCheckTimer) {
      clearInterval(pauseCheckTimer);
      pauseCheckTimer = null;
    }
  });

  app.on('window-all-closed', () => {
    if (isQuitting || !settingsStore || !settingsStore.get().minimizeToTray) {
      app.quit();
    }
  });
}
