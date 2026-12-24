'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, cb) {
  if (typeof cb !== 'function') {
    return () => {};
  }
  const handler = (_event, payload) => {
    cb(payload);
  };
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

contextBridge.exposeInMainWorld('pipLux', {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (partial) => ipcRenderer.invoke('settings:save', partial),
  getSystemTheme: () => ipcRenderer.invoke('theme:get'),
  setSystemTheme: (mode, opts) => ipcRenderer.invoke('theme:set', mode, opts),
  reportLuminance: (sample) => ipcRenderer.invoke('engine:reportLuminance', sample),
  getEngineState: () => ipcRenderer.invoke('engine:getState'),
  setManualOverride: (mode) => ipcRenderer.invoke('engine:setManualOverride', mode),
  pauseAuto: (minutes) => ipcRenderer.invoke('engine:pauseAuto', minutes),
  calibrate: (target, luminance) => ipcRenderer.invoke('engine:calibrate', target, luminance),
  windowAction: (action) => ipcRenderer.send('window:action', action),
  onStateUpdate: (cb) => subscribe('state-update', cb),
  onRequestSample: (cb) => subscribe('request-sample', cb),
});
