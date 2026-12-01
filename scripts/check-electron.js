#!/usr/bin/env node
'use strict';
// Runs before `npm start`. Electron's binary is downloaded the first time it runs, and that
// download step needs Node 22.12+. If the binary is missing and this Node is older, say what
// to do instead of failing with ERR_REQUIRE_ESM.
const fs = require('fs');
const path = require('path');

const pkgDir = path.join(__dirname, '..', 'node_modules', 'electron');
let binary = null;
try {
  binary = path.join(pkgDir, 'dist', fs.readFileSync(path.join(pkgDir, 'path.txt'), 'utf8').trim());
} catch {
  // path.txt is written once the binary has been downloaded
}
if (binary && fs.existsSync(binary)) process.exit(0);

const [major, minor] = process.versions.node.split('.').map(Number);
if (major > 22 || (major === 22 && minor >= 12)) process.exit(0); // electron will download it now

console.error(`
Taskpad: Electron isn't downloaded yet, and downloading it needs Node 22.12 or newer.
This terminal has Node ${process.versions.node}. Run:

  nvm use          # this folder's .nvmrc picks Node 24
  npm start

After the first start, npm start works with any Node version.
`);
process.exit(1);
