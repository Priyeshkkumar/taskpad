'use strict';
// MCP tools for Taskpad and the JSON-RPC handling. Transport-agnostic: server.js serves
// it over HTTP. Only switched-on tools are listed; a switched-off tool refuses to run.

const { StoreError, PRIORITIES, THEMES } = require('./store');
const { BY_NAME } = require('./toggles');
const prompts = require('./prompts');
const { log } = require('./paths');

const SERVER_INFO = { name: 'taskpad', title: 'Taskpad', version: '1.2.0' };
const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const INSTRUCTIONS =
  "These tools control the Taskpad desktop app on the user's computer: a to-do list shown in its window. " +
  'Changes appear in the window immediately. Task ids come from list_tasks. Some tools may be switched ' +
  'off by the user; get_app_status lists the ones that are on.';

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const EDIT = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };

const ID = { type: 'integer', minimum: 1, description: 'Task id (from list_tasks)' };

function defineTools(store, appInfo) {
  return [
    {
      name: 'get_app_status',
      title: 'Taskpad status',
      description: 'Check that Taskpad is running and see task counts, the theme, whether the window is open, and which tools are switched on.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: READ_ONLY,
      run: (_, ctx) => ({ appRunning: true, version: SERVER_INFO.version, ...appInfo(), tasks: store.counts(), theme: store.theme, enabledTools: [...ctx.enabled] }),
    },
    {
      name: 'list_tasks',
      title: 'List tasks',
      description: 'List the tasks on the Taskpad board with id, title, notes, priority and done state.',
      inputSchema: {
        type: 'object',
        properties: { status: { type: 'string', enum: ['all', 'open', 'done'], default: 'all', description: 'Which tasks to list' } },
        additionalProperties: false,
      },
      annotations: READ_ONLY,
      run: ({ status }) => ({ tasks: store.list(status), counts: store.counts() }),
    },
    {
      name: 'add_task',
      title: 'Add task',
      description: 'Add a task to the Taskpad board. It appears in the window right away.',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', minLength: 1, maxLength: 200, description: 'What needs doing' },
          notes: { type: 'string', maxLength: 2000, description: 'Optional details' },
          priority: { type: 'string', enum: PRIORITIES, default: 'normal', description: 'low, normal or high' },
        },
        required: ['title'],
        additionalProperties: false,
      },
      annotations: EDIT,
      run: (args) => ({ added: store.add(args) }),
    },
    {
      name: 'complete_task',
      title: 'Complete task',
      description: 'Mark a task done (or not done again with done=false).',
      inputSchema: {
        type: 'object',
        properties: { id: ID, done: { type: 'boolean', default: true, description: 'false re-opens the task' } },
        required: ['id'],
        additionalProperties: false,
      },
      annotations: { ...EDIT, idempotentHint: true },
      run: ({ id, done }) => ({ task: store.setDone(id, done) }),
    },
    {
      name: 'update_task',
      title: 'Edit task',
      description: "Change a task's title, notes or priority. Leave out what shouldn't change.",
      inputSchema: {
        type: 'object',
        properties: {
          id: ID,
          title: { type: 'string', minLength: 1, maxLength: 200 },
          notes: { type: 'string', maxLength: 2000 },
          priority: { type: 'string', enum: PRIORITIES },
        },
        required: ['id'],
        additionalProperties: false,
      },
      annotations: { ...EDIT, idempotentHint: true },
      run: ({ id, ...patch }) => ({ task: store.update(id, patch) }),
    },
    {
      name: 'delete_task',
      title: 'Delete task',
      description: 'Delete one task from the board. This cannot be undone.',
      inputSchema: { type: 'object', properties: { id: ID }, required: ['id'], additionalProperties: false },
      annotations: DESTRUCTIVE,
      run: ({ id }) => ({ deleted: store.remove(id) }),
    },
    {
      name: 'clear_completed',
      title: 'Clear completed',
      description: 'Delete every task that is marked done. This cannot be undone.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: DESTRUCTIVE,
      run: () => ({ removed: store.clearCompleted(), counts: store.counts() }),
    },
    {
      name: 'set_theme',
      title: 'Set theme',
      description: "Switch the Taskpad window between light, dark, or following the system's appearance.",
      inputSchema: {
        type: 'object',
        properties: { theme: { type: 'string', enum: THEMES, description: 'system, light or dark' } },
        required: ['theme'],
        additionalProperties: false,
      },
      annotations: { ...EDIT, idempotentHint: true },
      run: ({ theme }) => ({ theme: store.setTheme(theme) }),
    },
    {
      name: 'show_message',
      title: 'Show message',
      description: 'Show a short message as a banner in the Taskpad window for a few seconds (e.g. a reminder or a summary).',
      inputSchema: {
        type: 'object',
        properties: {
          message: { type: 'string', minLength: 1, maxLength: 300 },
          kind: { type: 'string', enum: ['info', 'success', 'warning'], default: 'info' },
        },
        required: ['message'],
        additionalProperties: false,
      },
      annotations: EDIT,
      run: ({ message, kind }) => {
        store.toast(message, kind);
        return { shown: true, windowOpen: appInfo().windowOpen };
      },
    },
  ];
}

// ---------------------------------------------------------------------------
// Argument checks (a small subset of JSON Schema, enough for the schemas above)

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function checkValue(name, schema, value) {
  const fail = (message) => `\`${name}\` ${message}`;
  switch (schema.type) {
    case 'string':
      if (typeof value !== 'string') return fail('must be a string.');
      if (schema.minLength !== undefined && value.trim().length < schema.minLength) return fail(`must be at least ${schema.minLength} characters.`);
      if (schema.maxLength !== undefined && [...value].length > schema.maxLength) return fail(`must be at most ${schema.maxLength} characters.`);
      break;
    case 'integer':
      if (typeof value !== 'number' || !Number.isInteger(value)) return fail('must be a whole number.');
      if (schema.minimum !== undefined && value < schema.minimum) return fail(`must be at least ${schema.minimum}.`);
      break;
    case 'boolean':
      if (typeof value !== 'boolean') return fail('must be true or false.');
      break;
    default:
      break;
  }
  if (schema.enum && !schema.enum.includes(value)) return fail(`must be one of: ${schema.enum.join(', ')}.`);
  return null;
}

function validate(schema, args) {
  if (!isPlainObject(args)) return { error: 'Arguments must be an object.' };
  const props = schema.properties || {};
  for (const key of Object.keys(args)) {
    if (!(key in props)) return { error: `Unknown argument \`${key}\`.` };
  }
  const value = {};
  for (const [key, prop] of Object.entries(props)) {
    if (args[key] === undefined) {
      if ((schema.required || []).includes(key)) return { error: `\`${key}\` is required.` };
      if (prop.default !== undefined) value[key] = prop.default;
      continue;
    }
    const error = checkValue(key, prop, args[key]);
    if (error) return { error };
    value[key] = args[key];
  }
  return { value };
}

// ---------------------------------------------------------------------------
// JSON-RPC

function rpcError(code, message) {
  const err = new Error(message);
  err.rpc = { code, message };
  return err;
}

function toolResult(data, isError) {
  const result = { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }], isError };
  if (!isError) result.structuredContent = data;
  return result;
}

// store: Store; toggles: ToggleWatcher; appInfo: () => ({windowOpen, ...});
// activity: Activity (optional) records which client called which tool or prompt.
function createMcp({ store, toggles, activity = null, appInfo = () => ({ windowOpen: false }) }) {
  const tools = defineTools(store, appInfo);
  const byName = new Map(tools.map((t) => [t.name, t]));
  for (const t of tools) if (!BY_NAME.has(t.name)) throw new Error(`tool ${t.name} missing from the toggles catalog`);

  const publicTool = (t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema, annotations: { title: t.title, ...t.annotations } });

  // Runs fn and records the call (client, name, ok, time) in the activity log.
  async function recorded(client, kind, name, fn) {
    const start = Date.now();
    try {
      const result = await fn();
      const failed = result && result.isError === true;
      let error;
      if (failed) {
        try {
          error = JSON.parse(result.content[0].text).error;
        } catch {
          error = 'failed';
        }
      }
      if (activity) activity.record({ client, kind, name, ok: !failed, ms: Date.now() - start, error });
      return result;
    } catch (err) {
      if (activity) activity.record({ client, kind, name, ok: false, ms: Date.now() - start, error: err.message });
      throw err;
    }
  }

  async function callTool(params, client) {
    if (!isPlainObject(params) || typeof params.name !== 'string') throw rpcError(-32602, 'tools/call needs a tool name.');
    const tool = byName.get(params.name);
    if (!tool) throw rpcError(-32602, `Unknown tool: ${params.name.slice(0, 100)}`);
    return recorded(client, 'tool', tool.name, () => runTool(tool, params));
  }

  async function runTool(tool, params) {
    toggles.check();
    if (!toggles.enabled.has(tool.name)) {
      return toolResult({ error: `${tool.title} is switched off in Taskpad. The user can turn it on in the app's Tools panel or with: taskpad tools enable ${tool.name}` }, true);
    }
    const checked = validate(tool.inputSchema, params.arguments === undefined ? {} : params.arguments);
    if (checked.error) return toolResult({ error: checked.error }, true);
    try {
      return toolResult(await tool.run(checked.value, { enabled: toggles.enabled }), false);
    } catch (err) {
      if (err instanceof StoreError) return toolResult({ error: err.message }, true);
      log(`${tool.name} failed: ${err && err.message}`);
      return toolResult({ error: `Internal error while running ${tool.name}.` }, true);
    }
  }

  async function dispatch(method, params, client) {
    switch (method) {
      case 'initialize': {
        const requested = isPlainObject(params) ? params.protocolVersion : undefined;
        const name = isPlainObject(params) && isPlainObject(params.clientInfo) ? String(params.clientInfo.name).slice(0, 100) : 'unknown';
        log(`initialize from ${name}${client ? ` (${client.app}, via ${client.via})` : ''}`);
        return {
          protocolVersion: PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: true }, prompts: { listChanged: true } },
          serverInfo: SERVER_INFO,
          instructions: INSTRUCTIONS,
        };
      }
      case 'ping':
        return {};
      case 'tools/list':
        toggles.check();
        return { tools: tools.filter((t) => toggles.enabled.has(t.name)).map(publicTool) };
      case 'tools/call':
        return callTool(params, client);
      case 'prompts/list':
        toggles.check();
        return { prompts: prompts.listPrompts(toggles.enabled) };
      case 'prompts/get':
        toggles.check();
        return recorded(client, 'prompt', isPlainObject(params) ? String(params.name).slice(0, 64) : '?', () => prompts.getPrompt(params, toggles.enabled, store));
      default:
        throw rpcError(-32601, `Method not found: ${String(method).slice(0, 100)}`);
    }
  }

  // One parsed JSON-RPC message in; the response out, or null for notifications.
  // client: from activity.identify(request headers), for the activity log.
  async function handleMessage(msg, client) {
    const hasId = isPlainObject(msg) && (typeof msg.id === 'string' || typeof msg.id === 'number');
    if (!isPlainObject(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      if (isPlainObject(msg) && msg.jsonrpc === '2.0' && ('result' in msg || 'error' in msg)) return null;
      return { jsonrpc: '2.0', id: hasId ? msg.id : null, error: { code: -32600, message: 'Invalid request' } };
    }
    if (!hasId) return null;
    try {
      return { jsonrpc: '2.0', id: msg.id, result: await dispatch(msg.method, msg.params, client) };
    } catch (err) {
      if (err.rpc) return { jsonrpc: '2.0', id: msg.id, error: err.rpc };
      log(`Unexpected error in ${msg.method}: ${err.message}`);
      return { jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: 'Internal error' } };
    }
  }

  return { handleMessage, tools };
}

module.exports = { createMcp, SERVER_INFO };
