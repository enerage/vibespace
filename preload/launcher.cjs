'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('vs', {
  kind: 'launcher',
  platform: process.platform,
  editMenu: () => ipcRenderer.invoke('ui:editMenu'),
  listWorkspaces: () => ipcRenderer.invoke('launcher:list'),
  createWorkspace: (opts) => ipcRenderer.invoke('launcher:create', opts),
  removeWorkspace: (id) => ipcRenderer.invoke('launcher:remove', id),
  pickRepo: () => ipcRenderer.invoke('dialog:pickRepo'),
  pickLogo: () => ipcRenderer.invoke('dialog:pickLogo'),
  openWorkspace: (id) => ipcRenderer.invoke('app:openWorkspace', id),
  createShortcut: (id) => ipcRenderer.invoke('sc:create', id),
  contextMenu: (action) => ipcRenderer.invoke('sc:contextMenu', action),
  createLauncherShortcut: () => ipcRenderer.invoke('sc:launcherShortcut'),
  updateLogo: (id, logoPath) => ipcRenderer.invoke('ws:updateLogo', id, logoPath),
  claudeVersion: () => ipcRenderer.invoke('util:claudeVersion'),
  restartAllInfo: () => ipcRenderer.invoke('restartall:info'),
  restartAll: (ids) => ipcRenderer.invoke('restartall:go', ids),
  openLogs: () => ipcRenderer.invoke('util:openLogs'),
  imageDataUrl: (p) => ipcRenderer.invoke('util:imageDataUrl', p),
  reveal: (p) => ipcRenderer.invoke('fs:reveal', p),
  // packaged self-update (main/appupdate.cjs)
  appUpdateGet: () => ipcRenderer.invoke('appupdate:get'),
  appUpdateInstall: () => ipcRenderer.invoke('appupdate:install'),
  appUpdateBusy: () => ipcRenderer.invoke('appupdate:busyElsewhere'),
  appUpdateNotes: () => ipcRenderer.invoke('appupdate:notes'),
  onAppUpdateState: (cb) => ipcRenderer.on('appupdate:state', (e, v) => cb(v)),
});
