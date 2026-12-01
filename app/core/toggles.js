'use strict';
// Tool on/off switches. The catalog lives here (not next to the tool code) so the CLI can
// list and change switches without loading the app. Switches are saved in config.json as
// overrides of each tool's default; the app watches the file, so `taskpad tools disable X`
// or a switch in the window takes effect at once and connected chats get tools/list_changed.

const fs = require('fs');
const { EventEmitter } = require('events');
const { CONFIG_FILE, writeJsonAtomic, readJson } = require('./paths');

// group 'core' tools can't be switched off: they are how a chat learns the app's state.
const CATALOG = [
  { name: 'get_app_status', group: 'core', default: true },
  { name: 'list_tasks', group: 'tasks', default: true },
  { name: 'add_task', group: 'tasks', default: true },
  { name: 'complete_task', group: 'tasks', default: true },
  { name: 'update_task', group: 'tasks', default: true },
  { name: 'delete_task', group: 'cleanup', default: true },
  { name: 'clear_completed', group: 'cleanup', default: false },
  { name: 'set_theme', group: 'ui', default: true },
  { name: 'show_message', group: 'ui', default: true },
];
const BY_NAME = new Map(CATALOG.map((t) => [t.name, t]));
const GROUPS = [...new Set(CATALOG.map((t) => t.group))];

function readOverrides() {
  const data = readJson(CONFIG_FILE);
  const tools = data && typeof data.tools === 'object' && data.tools ? data.tools : {};
  const out = {};
  for (const [name, value] of Object.entries(tools)) {
    if (BY_NAME.has(name) && typeof value === 'boolean') out[name] = value;
  }
  return out;
}

function enabledSet(overrides = readOverrides()) {
  return new Set(CATALOG.filter((t) => t.group === 'core' || (overrides[t.name] ?? t.default)).map((t) => t.name));
}

// Sets each named tool on or off. Returns the names it refused (core tools, unknown names).
function setTools(names, on) {
  const overrides = readOverrides();
  const refused = [];
  for (const name of names) {
    const tool = BY_NAME.get(name);
    if (!tool || tool.group === 'core') {
      refused.push(name);
      continue;
    }
    if (on === tool.default) delete overrides[name];
    else overrides[name] = on;
  }
  writeJsonAtomic(CONFIG_FILE, { tools: overrides });
  return refused;
}

function resetTools(names = []) {
  const overrides = readOverrides();
  for (const name of names.length ? names : Object.keys(overrides)) delete overrides[name];
  writeJsonAtomic(CONFIG_FILE, { tools: overrides });
}

function describe() {
  const on = enabledSet();
  return CATALOG.map((t) => ({ name: t.name, group: t.group, enabled: on.has(t.name), default: t.default, locked: t.group === 'core' }));
}

// Emits 'change' (with the new enabled set) when config.json changes the enabled tools.
class ToggleWatcher extends EventEmitter {
  constructor() {
    super();
    this.enabled = enabledSet();
    this._check = () => this.check();
  }

  check() {
    const next = enabledSet();
    const same = next.size === this.enabled.size && [...next].every((n) => this.enabled.has(n));
    if (!same) {
      this.enabled = next;
      this.emit('change', next);
    }
    return !same;
  }

  start() {
    fs.watchFile(CONFIG_FILE, { interval: 300 }, this._check).unref?.();
  }

  stop() {
    fs.unwatchFile(CONFIG_FILE, this._check);
  }
}

module.exports = { CATALOG, GROUPS, BY_NAME, readOverrides, enabledSet, setTools, resetTools, describe, ToggleWatcher };
