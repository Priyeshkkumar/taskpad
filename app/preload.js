'use strict';
// The only bridge between the window and the app: a fixed list of actions, no Node access.
const { contextBridge, ipcRenderer } = require('electron');

const call = (channel) => (args) => ipcRenderer.invoke(channel, args);

contextBridge.exposeInMainWorld('taskpad', {
  getState: call('get-state'),
  addTask: call('add-task'),
  setDone: call('set-done'),
  deleteTask: call('delete-task'),
  clearCompleted: call('clear-completed'),
  setTheme: call('set-theme'),
  setTool: call('set-tool'),
  onState: (fn) => ipcRenderer.on('state', (_e, s) => fn(s)),
  onToast: (fn) => ipcRenderer.on('toast', (_e, t) => fn(t)),
});
