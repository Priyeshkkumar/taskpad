'use strict';
// Where Taskpad keeps its files. Override the folder with TASKPAD_DATA_DIR (absolute path).
//   tasks.json   the tasks and the theme
//   config.json  tool on/off switches: {"tools": {"<name>": true|false}}
//   app.json     {url, token, pid} while the app runs, so connectors can find it (mode 0600)

const fs = require('fs');
const os = require('os');
const path = require('path');

const envDir = process.env.TASKPAD_DATA_DIR;
const DATA_DIR = envDir && path.isAbsolute(envDir) ? envDir : path.join(os.homedir(), '.taskpad');

const TASKS_FILE = path.join(DATA_DIR, 'tasks.json');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const DISCOVERY_FILE = path.join(DATA_DIR, 'app.json');

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function log(message) {
  process.stderr.write(`[taskpad] ${message}\n`);
}

module.exports = { DATA_DIR, TASKS_FILE, CONFIG_FILE, DISCOVERY_FILE, writeJsonAtomic, readJson, log };
