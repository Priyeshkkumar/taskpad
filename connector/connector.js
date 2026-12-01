#!/usr/bin/env node
'use strict';
// Taskpad connector: the stdio MCP server Claude Desktop (.mcpb), Claude Code/Cowork and
// ChatGPT desktop start. Plain Node, no dependencies.
//
// Claude starts this over stdio. It holds no tools: it forwards every MCP request to the
// Taskpad app on 127.0.0.1 (found through <data dir>/app.json) and passes the app's
// notifications (tools/list_changed) back. Tools and their on/off switches live in the
// app, so they can change without this connector being reinstalled.
//
// If the app isn't running, the connector offers a single get_app_status tool that
// says so, keeps checking, and tells Claude to refresh its lists when the app comes back.

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const INFO = { name: 'taskpad', title: 'Taskpad', version: '1.0.0' };
const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const MAX_LINE_BYTES = 4 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 30000;
const RETRY_MS = Number(process.env.TASKPAD_CONNECTOR_RETRY_MS) || 2000;

const dataDirEnv = process.env.TASKPAD_DATA_DIR;
const DATA_DIR = dataDirEnv && path.isAbsolute(dataDirEnv) ? dataDirEnv : path.join(os.homedir(), '.taskpad');
const DISCOVERY_FILE = path.join(DATA_DIR, 'app.json');
const APP_URL = /^http:\/\/127\.0\.0\.1:\d{1,5}\/mcp$/;

const INSTRUCTIONS =
  "These tools control the Taskpad desktop app on the user's computer (a to-do list). Call " +
  'get_app_status first if unsure. If it says the app is not running, ask the user to open Taskpad.';

const APP_NOT_RUNNING = "The Taskpad desktop app isn't running. Ask the user to open it (npm start in the taskpad folder), then try again.";

const OFFLINE_TOOL = {
  name: 'get_app_status',
  title: 'Taskpad status',
  description: "Check that Taskpad is running and see task counts and which tools are switched on. Right now it reports that the Taskpad app isn't running.",
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { title: 'Taskpad status', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};

function log(message) {
  process.stderr.write(`[taskpad-connector] ${message}\n`);
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// ---------------------------------------------------------------------------
// Finding and talking to the app

// Returns {url, token} from app.json, or null if the app isn't running.
function readDiscovery() {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(DISCOVERY_FILE, 'utf8'));
  } catch {
    return null;
  }
  if (!isPlainObject(data) || typeof data.url !== 'string' || !APP_URL.test(data.url) || typeof data.token !== 'string') return null;
  if (Number.isInteger(data.pid)) {
    try {
      process.kill(data.pid, 0); // left behind by an app that crashed?
    } catch (err) {
      if (err.code === 'ESRCH') return null;
    }
  }
  return { url: data.url, token: data.token };
}

class AppUnavailable extends Error {}

function post(app, message) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(message);
    const req = http.request(
      app.url,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${app.token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'Content-Length': Buffer.byteLength(body),
        },
        timeout: REQUEST_TIMEOUT_MS,
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (text += c));
        res.on('end', () => {
          if (res.statusCode === 401) return reject(new AppUnavailable('token rejected'));
          if (res.statusCode === 202) return resolve(null);
          try {
            resolve(JSON.parse(text));
          } catch {
            reject(new Error(`app answered ${res.statusCode} without JSON`));
          }
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('the app did not answer in time')));
    req.on('error', (err) => reject(['ECONNREFUSED', 'ECONNRESET', 'ENOENT'].includes(err.code) ? new AppUnavailable(err.code) : err));
    req.end(body);
  });
}

// Sends one message to the app. Re-reads app.json once if the app restarted with a
// new port or token. Throws AppUnavailable when the app can't be reached.
async function forward(message) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const app = readDiscovery();
    if (!app) throw new AppUnavailable('no app.json');
    try {
      return await post(app, message);
    } catch (err) {
      if (!(err instanceof AppUnavailable) || attempt === 1) throw err;
    }
  }
  throw new AppUnavailable('unreachable');
}

// ---------------------------------------------------------------------------
// App up/down state and the notification stream

let clientReady = false;
let appUp = null; // unknown until the first check

function notifyListsChanged() {
  if (!clientReady) return;
  send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
}

function setAppUp(up) {
  if (appUp === up) return;
  const before = appUp;
  appUp = up;
  log(up ? 'Connected to the Taskpad app.' : 'The Taskpad app is not running; waiting for it.');
  if (before !== null) notifyListsChanged(); // the tool list just changed between online and offline
}

// Keeps one GET /mcp stream open to receive the app's notifications; reconnects forever.
function watchApp() {
  const retry = () => setTimeout(watchApp, RETRY_MS).unref();
  const app = readDiscovery();
  if (!app) {
    setAppUp(false);
    retry();
    return;
  }
  let retried = false;
  const again = () => {
    if (retried) return;
    retried = true;
    setAppUp(false);
    retry();
  };
  const req = http.request(app.url, { method: 'GET', headers: { Authorization: `Bearer ${app.token}`, Accept: 'text/event-stream' } }, (res) => {
    if (res.statusCode !== 200) {
      res.resume();
      again();
      return;
    }
    setAppUp(true);
    res.setEncoding('utf8');
    let buffer = '';
    res.on('data', (chunk) => {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf('\n\n')) !== -1) {
        const event = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const data = event
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n');
        if (!data) continue;
        try {
          const msg = JSON.parse(data);
          if (isPlainObject(msg) && typeof msg.method === 'string' && msg.method.startsWith('notifications/') && clientReady) send(msg);
        } catch {
          log('Ignored a notification that was not JSON.');
        }
      }
    });
    res.on('end', again);
    res.on('error', again);
  });
  req.on('error', again);
  req.end();
}

// ---------------------------------------------------------------------------
// Answers given by the connector itself

function offlineResult(method, params) {
  switch (method) {
    case 'tools/list':
      return { tools: [OFFLINE_TOOL] };
    case 'tools/call': {
      const name = isPlainObject(params) ? params.name : undefined;
      if (name === 'get_app_status') {
        const data = { appRunning: false, message: APP_NOT_RUNNING };
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }], structuredContent: data, isError: false };
      }
      return { content: [{ type: 'text', text: JSON.stringify({ error: APP_NOT_RUNNING }) }], isError: true };
    }
    default:
      return null;
  }
}

async function handleRequest(msg) {
  if (msg.method === 'initialize') {
    const requested = isPlainObject(msg.params) ? msg.params.protocolVersion : undefined;
    const version = PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0];
    return {
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: version,
        capabilities: { tools: { listChanged: true } },
        serverInfo: INFO,
        instructions: INSTRUCTIONS,
      },
    };
  }
  if (msg.method === 'ping') return { jsonrpc: '2.0', id: msg.id, result: {} };

  try {
    const response = await forward(msg);
    setAppUp(true);
    return response;
  } catch (err) {
    if (!(err instanceof AppUnavailable)) {
      log(`Forwarding ${msg.method} failed: ${err.message}`);
      return { jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: `The Taskpad app failed to answer: ${err.message}` } };
    }
    setAppUp(false);
    const result = offlineResult(msg.method, msg.params);
    if (result) return { jsonrpc: '2.0', id: msg.id, result };
    return { jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: APP_NOT_RUNNING } };
  }
}

async function handleLine(line) {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }
  const hasId = isPlainObject(msg) && (typeof msg.id === 'string' || typeof msg.id === 'number');
  if (!isPlainObject(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    if (isPlainObject(msg) && msg.jsonrpc === '2.0' && ('result' in msg || 'error' in msg)) return;
    send({ jsonrpc: '2.0', id: hasId ? msg.id : null, error: { code: -32600, message: 'Invalid request' } });
    return;
  }
  if (!hasId) {
    if (msg.method === 'notifications/initialized') clientReady = true;
    return; // the app is stateless, so client notifications need not be forwarded
  }
  const response = await handleRequest(msg);
  if (response) send(response);
}

// ---------------------------------------------------------------------------
// stdio loop

function start() {
  let buffer = Buffer.alloc(0);
  let pending = 0;
  let ended = false;
  const maybeExit = () => {
    if (ended && pending === 0) process.exit(0);
  };
  process.stdin.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    let nl;
    while ((nl = buffer.indexOf(10)) !== -1) {
      const line = buffer.subarray(0, nl).toString('utf8').trim();
      buffer = buffer.subarray(nl + 1);
      if (!line) continue;
      pending++;
      handleLine(line).finally(() => {
        pending--;
        maybeExit();
      });
    }
    if (buffer.length > MAX_LINE_BYTES) {
      log('Dropped a message larger than 4 MB.');
      buffer = Buffer.alloc(0);
    }
  });
  process.stdin.on('end', () => {
    ended = true;
    maybeExit();
  });
  process.stdout.on('error', (err) => {
    if (err.code === 'EPIPE') process.exit(0);
  });
  process.on('SIGTERM', () => process.exit(0));
  process.on('SIGINT', () => process.exit(0));
  log(`started v${INFO.version} (node ${process.version}); looking for the app in ${DISCOVERY_FILE}`);
  watchApp();
}

start();
