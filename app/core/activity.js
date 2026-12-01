'use strict';
// Activity log: which chat app called which tool or prompt, and how it went.
//
// The client is known from the X-Taskpad-Client header the plugin's connector sends
// ("<clientInfo.name> <clientInfo.version>", taken from the chat app's initialize).
// Clients that talk to the HTTP server directly send no header; their User-Agent is used.
//
// Each call becomes one JSON line in ~/.taskpad/activity.log (rotated at 1 MB to
// activity.log.1), one line on stderr, and an 'entry' event the window shows.

const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { DATA_DIR, log } = require('./paths');

const LOG_FILE = path.join(DATA_DIR, 'activity.log');
const MAX_BYTES = 1024 * 1024;
const KEEP_IN_MEMORY = 50;

// clientInfo.name -> what people call the app. Unknown names are shown as sent.
const KNOWN = [
  [/^claude-ai$/i, 'Claude Desktop'],
  [/^claude[-_ ]?code/i, 'Claude Code'],
  [/cowork/i, 'Claude Cowork'],
  [/^(codex|chatgpt|openai)/i, 'ChatGPT'],
];

function clean(value, max = 120) {
  return String(value || '').replace(/[^\x20-\x7e]/g, '').trim().slice(0, max);
}

// From the request headers to {app, raw, via}.
function identify(headers = {}) {
  const fromConnector = clean(headers['x-taskpad-client']);
  const raw = fromConnector || clean(headers['user-agent']) || 'unknown';
  const name = raw.split(' ')[0];
  const known = KNOWN.find(([re]) => re.test(name));
  return { app: known ? known[1] : name || 'unknown', raw, via: fromConnector ? 'connector' : 'direct' };
}

class Activity extends EventEmitter {
  constructor(file = LOG_FILE) {
    super();
    this.file = file;
    this.recent = [];
  }

  record({ client, kind, name, ok, ms, error }) {
    const entry = {
      at: new Date().toISOString(),
      app: client ? client.app : 'unknown',
      client: client ? client.raw : 'unknown',
      via: client ? client.via : 'direct',
      kind,
      name,
      ok,
      ms,
      ...(error ? { error: String(error).slice(0, 200) } : {}),
    };
    log(`${entry.app} → ${kind} ${name} (${ok ? 'ok' : `error: ${entry.error || 'failed'}`}, ${ms} ms)`);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      try {
        if (fs.statSync(this.file).size > MAX_BYTES) fs.renameSync(this.file, `${this.file}.1`);
      } catch {
        // no log yet
      }
      fs.appendFileSync(this.file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    } catch (err) {
      log(`could not write ${this.file}: ${err.message}`);
    }
    this.recent = [entry, ...this.recent].slice(0, KEEP_IN_MEMORY);
    this.emit('entry', entry);
    return entry;
  }
}

module.exports = { Activity, identify, LOG_FILE };
