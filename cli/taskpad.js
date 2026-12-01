#!/usr/bin/env node
'use strict';
// taskpad tools list | enable NAME... | disable NAME... | reset [NAME...]
//   --group GROUP  every tool in a group (tasks, cleanup, ui)
//   --all          every tool that can be switched
// Writes ~/.taskpad/config.json; a running Taskpad app applies it at once and tells
// connected chats that its tool list changed.

const { CATALOG, GROUPS, BY_NAME, describe, setTools, resetTools } = require('../app/core/toggles');
const { CONFIG_FILE } = require('../app/core/paths');

const USAGE = `Usage:
  taskpad tools list
  taskpad tools enable  NAME... | --group GROUP | --all
  taskpad tools disable NAME... | --group GROUP | --all
  taskpad tools reset   [NAME...]

Groups: ${GROUPS.filter((g) => g !== 'core').join(', ')}`;

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function printTable() {
  const rows = describe();
  const w = Math.max(...rows.map((r) => r.name.length));
  console.log(`${'TOOL'.padEnd(w)}  ${'GROUP'.padEnd(8)}  STATE  DEFAULT`);
  for (const r of rows) {
    const state = r.locked ? 'on*' : r.enabled ? 'on' : 'off';
    const changed = !r.locked && r.enabled !== r.default ? '  (changed)' : '';
    console.log(`${r.name.padEnd(w)}  ${r.group.padEnd(8)}  ${state.padEnd(5)}  ${r.default ? 'on' : 'off'}${changed}`);
  }
  const on = rows.filter((r) => r.enabled).length;
  console.log(`\n${on}/${rows.length} on. * always on. Saved in ${CONFIG_FILE}; a running Taskpad applies changes at once.`);
}

function targets(args) {
  const names = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--all') names.push(...CATALOG.filter((t) => t.group !== 'core').map((t) => t.name));
    else if (a === '--group') {
      const g = args[++i];
      if (!GROUPS.includes(g) || g === 'core') fail(`Unknown group: ${g}. Groups: ${GROUPS.filter((x) => x !== 'core').join(', ')}`);
      names.push(...CATALOG.filter((t) => t.group === g).map((t) => t.name));
    } else names.push(a);
  }
  const unknown = names.filter((n) => !BY_NAME.has(n));
  if (unknown.length) fail(`Unknown tool(s): ${unknown.join(', ')}. Run \`taskpad tools list\` to see names.`);
  const locked = names.filter((n) => BY_NAME.get(n).group === 'core');
  if (locked.length) fail(`${locked.join(', ')} is always on and can't be switched.`);
  return [...new Set(names)];
}

function main(argv) {
  const [cmd, sub, ...rest] = argv;
  if (cmd !== 'tools' || !sub) fail(USAGE);
  switch (sub) {
    case 'list':
      break;
    case 'enable':
    case 'disable': {
      const names = targets(rest);
      if (!names.length) fail(`Name at least one tool, or use --group / --all.\n\n${USAGE}`);
      setTools(names, sub === 'enable');
      break;
    }
    case 'reset':
      resetTools(rest.length ? targets(rest) : []);
      break;
    default:
      fail(USAGE);
  }
  printTable();
}

main(process.argv.slice(2));
