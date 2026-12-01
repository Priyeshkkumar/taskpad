#!/usr/bin/env node
// Installs the Taskpad plugin into your ChatGPT desktop personal marketplace:
//   copies plugins/chatgpt to ~/.codex/plugins/taskpad
//   adds (or updates) its entry in ~/.agents/plugins/marketplace.json, keeping other
//   entries (a .bak copy is written first)
// Desktop apps start with a short PATH, so the absolute path of this Node is written into
// the installed mcp.json. Restart ChatGPT afterwards and install Taskpad from your plugins.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sync } from './build.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NAME = 'taskpad';
const home = os.homedir();

sync();
const dest = path.join(home, '.codex', 'plugins', NAME);
fs.rmSync(dest, { recursive: true, force: true });
fs.cpSync(path.join(ROOT, 'plugins', 'chatgpt'), dest, { recursive: true });
const mcpFile = path.join(dest, 'mcp.json');
const mcp = JSON.parse(fs.readFileSync(mcpFile, 'utf8'));
mcp.mcpServers[NAME].command = process.execPath;
fs.writeFileSync(mcpFile, `${JSON.stringify(mcp, null, 2)}\n`);

const marketFile = path.join(home, '.agents', 'plugins', 'marketplace.json');
fs.mkdirSync(path.dirname(marketFile), { recursive: true });
let market = { name: 'my-personal', interface: { displayName: 'My Plugins' }, plugins: [] };
if (fs.existsSync(marketFile)) {
  fs.copyFileSync(marketFile, `${marketFile}.bak`);
  market = JSON.parse(fs.readFileSync(marketFile, 'utf8'));
}
const entry = {
  name: NAME,
  source: { source: 'local', path: `./.codex/plugins/${NAME}` },
  policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
  category: 'Productivity',
};
market.plugins = [...(market.plugins || []).filter((p) => p.name !== NAME), entry];
fs.writeFileSync(marketFile, `${JSON.stringify(market, null, 2)}\n`);

console.log(`Installed to ${dest}`);
console.log(`Listed in ${marketFile}`);
console.log('Restart the ChatGPT desktop app, then install Taskpad from your personal plugins.');
console.log('Keep the Taskpad app open while you use it (npm start).');
