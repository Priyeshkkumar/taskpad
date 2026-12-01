#!/usr/bin/env node
// End-to-end checks:
//   chat app (this test) --stdio--> connector --HTTP--> Taskpad (headless) ; CLI switches tools
// Uses a temporary data folder and a random port, so your real tasks are never touched.
// If Electron is installed, also starts the real app once (hidden window) as a smoke test.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taskpad-test-'));
const env = { ...process.env, TASKPAD_DATA_DIR: dataDir, TASKPAD_PORT: '0', TASKPAD_CONNECTOR_RETRY_MS: '200' };
const discoveryFile = path.join(dataDir, 'app.json');

let passed = 0;
function check(condition, message) {
  if (!condition) throw new Error(`FAIL: ${message}`);
  passed++;
  console.log(`  ok  ${message}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(test, what, timeoutMs = 6000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await test();
    if (value !== undefined && value !== false && value !== null) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(40);
  }
}

// ---------------------------------------------------------------- the app ---
let appProc = null;
async function startApp() {
  appProc = spawn(process.execPath, [path.join(ROOT, 'app', 'headless.js')], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  appProc.stderr.on('data', () => {});
  const pid = appProc.pid;
  return until(() => {
    try {
      const d = JSON.parse(fs.readFileSync(discoveryFile, 'utf8'));
      return d.pid === pid ? d : undefined;
    } catch {
      return undefined;
    }
  }, 'app.json');
}
async function stopApp() {
  const p = appProc;
  p.kill('SIGTERM');
  await until(() => p.exitCode !== null || p.signalCode !== null, 'app exit');
}

function rawRequest(info, { method = 'POST', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(info.url, { method, headers }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', reject);
    req.end(body);
  });
}

// --------------------------------------------------------- the connector ---
function startConnector() {
  const proc = spawn(process.execPath, [path.join(ROOT, 'connector', 'connector.js')], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  proc.stderr.on('data', () => {});
  const pending = new Map();
  const notes = [];
  let buf = '';
  let nextId = 1;
  proc.stdout.on('data', (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const msg = JSON.parse(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
      if (msg.id !== undefined && pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
      } else if (msg.method) notes.push(msg.method);
    }
  });
  const request = (method, params) =>
    new Promise((resolve) => {
      const id = nextId++;
      pending.set(id, resolve);
      proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  const notify = (method) => proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method })}\n`);
  const call = async (name, args = {}) => {
    const res = await request('tools/call', { name, arguments: args });
    return { isError: res.result.isError, data: JSON.parse(res.result.content[0].text) };
  };
  const toolNames = async () => (await request('tools/list')).result.tools.map((t) => t.name).sort();
  const waitForListChanged = async (what) => {
    const before = notes.filter((n) => n === 'notifications/tools/list_changed').length;
    return { wait: () => until(() => notes.filter((n) => n === 'notifications/tools/list_changed').length > before, `list_changed (${what})`) };
  };
  return { proc, request, notify, call, toolNames, waitForListChanged };
}

function cli(...args) {
  return spawnSync(process.execPath, [path.join(ROOT, 'cli', 'taskpad.js'), ...args], { env, encoding: 'utf8' });
}

// ------------------------------------------------------------------ tests ---
async function main() {
  console.log(`data folder: ${dataDir}`);
  const info = await startApp();
  check(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(info.url) && (fs.statSync(discoveryFile).mode & 0o777) === 0o600, 'app writes app.json (0600) with a loopback URL');

  const init = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  const json = { 'Content-Type': 'application/json' };
  const auth = { ...json, Authorization: `Bearer ${info.token}` };
  check((await rawRequest(info, { headers: json, body: init })) === 401, 'no token -> 401');
  check((await rawRequest(info, { headers: { ...auth, Host: `evil.example:${info.port}` }, body: init })) === 403, 'foreign Host header -> 403');
  check((await rawRequest(info, { headers: { ...auth, Origin: 'https://evil.example' }, body: init })) === 403, 'request from a web page (Origin) -> 403');
  check((await rawRequest(info, { headers: auth, body: init })) === 200, 'token + loopback host -> 200');

  const c = startConnector();
  const initRes = await c.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e' } });
  c.notify('notifications/initialized');
  check(initRes.result.capabilities.tools.listChanged === true, 'connector advertises tools.listChanged');

  const defaults = await c.toolNames();
  check(defaults.length === 8 && !defaults.includes('clear_completed'), 'default tools: 8 on, clear_completed off');

  const a = await c.call('add_task', { title: 'Buy milk', priority: 'high' });
  const b = await c.call('add_task', { title: 'Write report', notes: 'Q4 numbers' });
  check(!a.isError && a.data.added.id === 1 && b.data.added.id === 2, 'add_task adds tasks with ids');
  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'tasks.json'), 'utf8'));
  check(saved.tasks.length === 2 && saved.tasks[0].priority === 'high', 'tasks are saved to tasks.json');
  check((await c.call('complete_task', { id: 1 })).data.task.done === true, 'complete_task marks done');
  check((await c.call('update_task', { id: 2, priority: 'low' })).data.task.priority === 'low', 'update_task edits');
  const open = await c.call('list_tasks', { status: 'open' });
  check(open.data.tasks.length === 1 && open.data.counts.done === 1, 'list_tasks filters by status');
  check((await c.call('set_theme', { theme: 'dark' })).data.theme === 'dark', 'set_theme');
  check((await c.call('show_message', { message: 'hi' })).data.shown === true, 'show_message');
  const bad = await c.call('complete_task', { id: 99 });
  check(bad.isError && /No task with id 99/.test(bad.data.error), 'unknown id -> readable tool error');
  const badArg = await c.call('add_task', { title: 'x', colour: 'red' });
  check(badArg.isError && /Unknown argument/.test(badArg.data.error), 'unknown argument rejected');

  // CLI switches, applied live
  let changed = await c.waitForListChanged('disable delete_task');
  const off = cli('tools', 'disable', 'delete_task');
  check(off.status === 0 && /delete_task\s+cleanup\s+off/.test(off.stdout), 'CLI disables a tool');
  await changed.wait();
  check(!(await c.toolNames()).includes('delete_task'), 'connector relays list_changed; tool is gone');
  const refused = await c.call('delete_task', { id: 2 });
  check(refused.isError && /taskpad tools enable delete_task/.test(refused.data.error), 'switched-off tool refuses to run');

  changed = await c.waitForListChanged('enable cleanup');
  cli('tools', 'enable', '--group', 'cleanup');
  await changed.wait();
  const cleared = await c.call('clear_completed');
  check(!cleared.isError && cleared.data.removed === 1, 'enabling a group works; clear_completed runs');

  check(cli('tools', 'disable', 'rm_rf').status === 1, 'CLI rejects unknown tools');
  check(cli('tools', 'disable', 'get_app_status').status === 1, 'CLI refuses to switch off core tool');
  check(cli('tools', 'reset').status === 0 && JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8')).tools && true, 'CLI reset');

  // app stops and starts again
  changed = await c.waitForListChanged('app stopped');
  await stopApp();
  check(!fs.existsSync(discoveryFile), 'app removes app.json when it stops');
  await changed.wait();
  check((await c.toolNames()).join() === 'get_app_status', 'app down -> connector offers only get_app_status');
  check((await c.call('get_app_status')).data.appRunning === false, 'get_app_status says the app is not running');
  changed = await c.waitForListChanged('app restarted');
  await startApp();
  await changed.wait();
  check((await c.toolNames()).length === 8, 'app back (new port and token) -> tools return');
  const status = await c.call('get_app_status');
  check(status.data.appRunning === true && status.data.tasks.total === 1, 'state survived the restart');

  c.proc.kill();
  await stopApp();

  // plugin copies match their sources
  const same = (x, y) => fs.readFileSync(path.join(ROOT, x), 'utf8') === fs.readFileSync(path.join(ROOT, y), 'utf8');
  check(
    ['claude', 'chatgpt'].every((t) => same('connector/connector.js', `plugins/${t}/connector.js`) && same('plugins/skill.md', `plugins/${t}/skills/taskpad/SKILL.md`)),
    'plugin folders are in sync (run npm run build if not)',
  );

  // real Electron app, hidden window
  const electronBin = path.join(ROOT, 'node_modules', '.bin', 'electron');
  if (fs.existsSync(electronBin)) {
    const smoke = spawnSync(electronBin, ['.'], { cwd: ROOT, env: { ...env, TASKPAD_SMOKE: '1' }, encoding: 'utf8', timeout: 60000 });
    const line = (smoke.stdout || '').split('\n').find((l) => l.startsWith('SMOKE '));
    const result = line ? JSON.parse(line.slice(6)) : {};
    check(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(result.url || '') && result.toolSwitches === 9, 'Electron app starts its MCP server and renders the window');
  } else {
    console.log('  --  Electron not installed; skipped the desktop smoke test (npm install)');
  }

  console.log(`\n${passed} checks passed`);
}

main()
  .catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  })
  .finally(() => {
    if (appProc && appProc.exitCode === null) appProc.kill();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
