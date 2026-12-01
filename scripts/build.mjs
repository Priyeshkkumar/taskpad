#!/usr/bin/env node
// 1. Syncs the shared files into both plugin folders (they are committed, so the Claude
//    marketplace can install straight from GitHub):
//      connector/connector.js -> plugins/{claude,chatgpt}/connector.js
//      plugins/skill.md       -> plugins/{claude,chatgpt}/skills/taskpad/SKILL.md
// 2. Builds dist/:
//      taskpad.mcpb                Claude Desktop extension (double-click to install)
//      taskpad-claude-plugin.zip   Claude: Customize > Plugins > Upload plugin
//      taskpad-chatgpt-plugin.zip  ChatGPT desktop plugin (or run npm run install-chatgpt)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const r = (...p) => path.join(ROOT, ...p);

export function sync() {
  for (const target of ['claude', 'chatgpt']) {
    fs.copyFileSync(r('connector', 'connector.js'), r('plugins', target, 'connector.js'));
    fs.mkdirSync(r('plugins', target, 'skills', 'taskpad'), { recursive: true });
    fs.copyFileSync(r('plugins', 'skill.md'), r('plugins', target, 'skills', 'taskpad', 'SKILL.md'));
  }
}

function zip(cwd, out, entries) {
  fs.rmSync(out, { force: true });
  execFileSync('zip', ['-qrX', out, ...entries, '-x', '*.DS_Store'], { cwd });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  sync();
  fs.mkdirSync(DIST, { recursive: true });
  zip(r('connector'), path.join(DIST, 'taskpad.mcpb'), ['manifest.json', 'connector.js']);
  zip(r('plugins', 'claude'), path.join(DIST, 'taskpad-claude-plugin.zip'), ['.claude-plugin', '.mcp.json', 'connector.js', 'skills']);
  zip(r('plugins', 'chatgpt'), path.join(DIST, 'taskpad-chatgpt-plugin.zip'), ['plugin.json', 'mcp.json', 'connector.js', 'skills']);
  for (const f of fs.readdirSync(DIST)) console.log(`built dist/${f}  (${fs.statSync(path.join(DIST, f)).size} bytes)`);
}
