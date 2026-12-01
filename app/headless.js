#!/usr/bin/env node
'use strict';
// Runs Taskpad's MCP server without the window (plain Node). Used by the tests, and handy
// for trying the tools from a terminal. `npm start` runs the real desktop app.

const { Store } = require('./core/store');
const { ToggleWatcher } = require('./core/toggles');
const { createMcp } = require('./core/mcp');
const { startServer } = require('./core/server');
const { log } = require('./core/paths');
const { Activity } = require('./core/activity');

async function main() {
  const store = new Store();
  const toggles = new ToggleWatcher();
  toggles.start();
  store.on('toast', (t) => log(`message (${t.kind}): ${t.message}`));
  const activity = new Activity();
  const mcp = createMcp({ store, toggles, activity, appInfo: () => ({ windowOpen: false, headless: true }) });
  const port = Number(process.env.TASKPAD_PORT ?? 8795);
  const server = await startServer({ mcp, toggles, port });
  const shutdown = () => {
    server.stop();
    toggles.stop();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((err) => {
  log(`Could not start: ${err.message}`);
  process.exit(1);
});
