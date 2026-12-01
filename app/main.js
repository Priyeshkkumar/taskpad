'use strict';
// Taskpad desktop app (Electron main process). It owns the task store, runs the MCP server
// on 127.0.0.1 and shows one small window. Tool switches can be flipped in the window or
// with `taskpad tools ...`; both write config.json, which the app watches.

const path = require('path');
const { app, BrowserWindow, ipcMain, nativeTheme } = require('electron');
const { Store } = require('./core/store');
const { ToggleWatcher, describe, setTools } = require('./core/toggles');
const { createMcp } = require('./core/mcp');
const { startServer } = require('./core/server');
const { log } = require('./core/paths');
const { Activity } = require('./core/activity');

const SMOKE = process.env.TASKPAD_SMOKE === '1'; // used by the tests: start, render, quit
// A smoke run gets its own Electron profile, so it never collides with (or quits because of)
// a Taskpad the user already has open.
if (SMOKE) app.setPath('userData', require('fs').mkdtempSync(path.join(require('os').tmpdir(), 'taskpad-smoke-')));

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let win = null;
  let server = null;
  let clients = 0;
  const store = new Store();
  const activity = new Activity();
  const toggles = new ToggleWatcher();

  const push = (channel, payload) => {
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
  };
  const state = () => ({ ...store.snapshot(), tools: describe(), activity: activity.recent.slice(0, 10), server: server ? { url: server.url, clients } : null });
  const pushState = () => push('state', state());

  store.on('change', (snap) => {
    nativeTheme.themeSource = snap.theme;
    pushState();
  });
  store.on('toast', (t) => {
    push('toast', t);
    if (win && !win.isDestroyed() && !win.isVisible()) win.showInactive();
  });
  toggles.on('change', pushState);
  activity.on('entry', pushState);

  function createWindow() {
    win = new BrowserWindow({
      width: 460,
      height: 640,
      minWidth: 360,
      minHeight: 420,
      title: 'Taskpad',
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#17181c' : '#f6f6f3',
      show: !SMOKE,
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
    win.on('closed', () => {
      win = null;
    });
    if (SMOKE) {
      win.webContents.once('did-finish-load', async () => {
        const rendered = await win.webContents.executeJavaScript('document.querySelectorAll("#tools input").length');
        if (process.env.TASKPAD_SCREENSHOT) {
          await win.webContents.executeJavaScript('document.querySelector("#tools-panel").open = true');
          await new Promise((r) => setTimeout(r, 300));
          require('fs').writeFileSync(process.env.TASKPAD_SCREENSHOT, (await win.webContents.capturePage()).toPNG());
        }
        process.stdout.write(`SMOKE ${JSON.stringify({ url: server && server.url, toolSwitches: rendered })}\n`);
        app.quit();
      });
    }
  }

  // Window -> app actions. Same store as the MCP tools, so both stay in sync.
  const actions = {
    'get-state': () => state(),
    'add-task': (args) => store.add(args),
    'set-done': ({ id, done }) => store.setDone(id, done),
    'delete-task': ({ id }) => store.remove(id),
    'clear-completed': () => store.clearCompleted(),
    'set-theme': ({ theme }) => store.setTheme(theme),
    'set-tool': ({ name, on }) => {
      setTools([name], on);
      toggles.check();
      return describe();
    },
  };
  for (const [channel, fn] of Object.entries(actions)) {
    ipcMain.handle(channel, async (_event, args) => {
      try {
        return { ok: true, value: await fn(args || {}) };
      } catch (err) {
        return { ok: false, error: err.message };
      }
    });
  }

  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(async () => {
    nativeTheme.themeSource = store.theme;
    toggles.start();
    const mcp = createMcp({ store, toggles, activity, appInfo: () => ({ windowOpen: Boolean(win && !win.isDestroyed() && win.isVisible()) }) });
    try {
      server = await startServer({
        mcp,
        toggles,
        port: Number(process.env.TASKPAD_PORT ?? 8795),
        onClients: (n) => {
          clients = n;
          pushState();
        },
      });
    } catch (err) {
      log(`MCP server could not start: ${err.message}`);
    }
    createWindow();
    app.on('activate', () => {
      if (!win) createWindow();
    });
  });

  // Closing the window keeps the app (and its MCP server) running on macOS, like other Mac apps.
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' || SMOKE) app.quit();
  });
  app.on('will-quit', () => {
    if (server) server.stop();
    toggles.stop();
  });
}
