'use strict';
// MCP prompts: ready-made requests that chat apps show as commands. Claude Code lists them
// as /mcp__<server>__<name>; Claude Desktop under + → Taskpad. (ChatGPT doesn't read MCP
// prompts yet; the plugin's skills cover it there.)
//
// Each prompt takes at most one argument: Claude Code splits /command arguments on spaces
// (ignoring quotes), so a single free-text argument is the only reliable shape.
//
// They are dynamic in two ways:
//   - a prompt is listed only while every tool it needs is switched on, and the app sends
//     prompts/list_changed when that changes;
//   - the text is built when the prompt is picked, with the current tasks in it, so the
//     model can match "the milk one" to an id without another round trip.

const PROMPTS = [
  {
    name: 'add',
    title: 'Add tasks',
    description: 'Add one or more tasks to Taskpad',
    needs: ['add_task'],
    arguments: [{ name: 'tasks', description: 'What to add; separate several with commas. Words like urgent or someday set the priority.', required: true }],
    text: ({ tasks }, ctx) =>
      [
        `Add these tasks to Taskpad: ${tasks}`,
        'Infer priority from words like urgent/asap/important/high (high) or someday/later/low (low); otherwise normal. Remove those words from the title.',
        'Split separate tasks on commas, semicolons or new lines. Put details after a dash or in brackets into notes. Call the tool ending in `add_task` once per task.',
        ctx.openTasks.length ? `Already open (don't add duplicates):\n${ctx.list(ctx.openTasks)}` : '',
        'Reply with one line per task: `Added #5 Buy milk (high)`.',
      ],
  },
  {
    name: 'list',
    title: 'Show tasks',
    description: 'Show the tasks on the Taskpad list',
    needs: ['list_tasks'],
    arguments: [{ name: 'status', description: 'open (default), done or all' }],
    text: ({ status }) => [
      `Call the tool ending in \`list_tasks\` with status "${['open', 'done', 'all'].includes(status) ? status : 'open'}".`,
      'Show a compact table `| # | Task | Priority | Notes |`, high priority first, leaving out Notes when empty, then one line of counts like `4 open · 2 done`.',
    ],
  },
  {
    name: 'done',
    title: 'Mark done',
    description: 'Mark Taskpad tasks as done',
    needs: ['complete_task'],
    arguments: [{ name: 'task', description: 'Task id (#3) or words from its title', required: true }],
    text: ({ task }, ctx) => [
      `Mark this Taskpad task as done: ${task}`,
      ctx.openTasks.length ? `Open tasks:\n${ctx.list(ctx.openTasks)}` : 'There are no open tasks; say so.',
      'Match by id or title words. If several match, ask which. Call the tool ending in `complete_task` with the id, then reply `✓ #3 Write report` and how many are left open.',
    ],
  },
  {
    name: 'edit',
    title: 'Edit task',
    description: "Change a Taskpad task's title, notes or priority",
    needs: ['update_task'],
    arguments: [{ name: 'request', description: 'Which task and what to change, e.g. "#3 high priority" or "milk rename to Buy oat milk"', required: true }],
    text: ({ request }, ctx) => [
      `Edit a Taskpad task: ${request}`,
      ctx.allTasks.length ? `Tasks:\n${ctx.list(ctx.allTasks)}` : 'There are no tasks; say so.',
      'Find the task by id or title words (ask if unclear). Call the tool ending in `update_task` with only the fields that change; when adding notes, append to existing notes. Reply in one line.',
    ],
  },
  {
    name: 'remove',
    title: 'Remove task',
    description: 'Delete a task from Taskpad',
    needs: ['delete_task'],
    arguments: [{ name: 'task', description: 'Task id (#3) or words from its title', required: true }],
    text: ({ task }, ctx) => [
      `Delete this Taskpad task: ${task}`,
      ctx.allTasks.length ? `Tasks:\n${ctx.list(ctx.allTasks)}` : 'There are no tasks; say so.',
      'If the user gave an exact id, delete it. If you matched by words, show the match and ask for a yes first: deleting cannot be undone. Use the tool ending in `delete_task`, then reply `Removed #3 Write report`.',
    ],
  },
  {
    name: 'clear-done',
    title: 'Clear completed',
    description: 'Delete every completed task',
    needs: ['clear_completed'],
    arguments: [],
    text: (_, ctx) => [
      ctx.doneTasks.length
        ? `The user wants to delete all ${ctx.doneTasks.length} completed Taskpad tasks:\n${ctx.list(ctx.doneTasks)}\nCall the tool ending in \`clear_completed\`, then reply with how many were cleared and how many are open.`
        : 'The user wants to clear completed Taskpad tasks, but none are done. Say there is nothing to clear.',
    ],
  },
  {
    name: 'review',
    title: 'Review my list',
    description: 'Pick the next three tasks and show them in the Taskpad window',
    needs: ['list_tasks', 'show_message'],
    arguments: [{ name: 'focus', description: 'Optional: a time frame or area, e.g. "today" or "work"' }],
    text: ({ focus }, ctx) => [
      `Review the user's Taskpad list${focus ? ` with this focus: ${focus}` : ''}.`,
      ctx.openTasks.length ? `Open tasks (created date in brackets):\n${ctx.list(ctx.openTasks, true)}` : 'There are no open tasks; say the list is clear and stop.',
      'Give: Next up (three tasks, by priority then oldest, one short reason each); tasks open more than 7 days; likely duplicates; one line of counts.',
      'Then call the tool ending in `show_message` with one line like `Next: #1 Buy milk · #4 Call plumber`. Offer follow-ups, but change nothing without a yes.',
    ],
  },
];

const BY_NAME = new Map(PROMPTS.map((p) => [p.name, p]));

function line(t, withDate) {
  const bits = [`#${t.id} ${t.title}`];
  if (t.priority !== 'normal') bits.push(`(${t.priority})`);
  if (t.done) bits.push('✓');
  if (t.notes) bits.push(`— ${t.notes}`);
  if (withDate && t.createdAt) bits.push(`[${t.createdAt.slice(0, 10)}]`);
  return `- ${bits.join(' ')}`;
}

function context(store) {
  const allTasks = store.list('all');
  return {
    allTasks,
    openTasks: allTasks.filter((t) => !t.done),
    doneTasks: allTasks.filter((t) => t.done),
    list: (tasks, withDate = false) => tasks.slice(0, 200).map((t) => line(t, withDate)).join('\n'),
  };
}

function isAvailable(prompt, enabled) {
  return prompt.needs.every((tool) => enabled.has(tool));
}

function listPrompts(enabled) {
  return PROMPTS.filter((p) => isAvailable(p, enabled)).map((p) => ({
    name: p.name,
    title: p.title,
    description: p.description,
    arguments: p.arguments.map((a) => ({ name: a.name, description: a.description, required: Boolean(a.required) })),
  }));
}

// Returns {description, messages} or throws {code, message} for protocol errors.
function getPrompt(params, enabled, store) {
  const prompt = params && typeof params.name === 'string' ? BY_NAME.get(params.name) : undefined;
  if (!prompt) {
    const err = new Error(`Unknown prompt: ${String(params && params.name).slice(0, 100)}`);
    err.rpc = { code: -32602, message: err.message };
    throw err;
  }
  const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
  const missing = prompt.arguments.filter((a) => a.required && !String(args[a.name] ?? '').trim()).map((a) => a.name);
  if (missing.length) {
    const err = new Error(`Missing argument(s): ${missing.join(', ')}`);
    err.rpc = { code: -32602, message: err.message };
    throw err;
  }
  let text;
  if (!isAvailable(prompt, enabled)) {
    // A chat app can keep an old prompt menu (Claude Desktop does), so a prompt whose tool
    // was switched off may still be picked. Explain instead of failing.
    const off = prompt.needs.filter((t) => !enabled.has(t));
    text =
      `The user picked the Taskpad "${prompt.title}" command, but it needs ${off.map((t) => `\`${t}\``).join(' and ')}, which is switched off in Taskpad. ` +
      `Tell them in one sentence that they can turn it on in Taskpad's MCP tools panel or with \`taskpad tools enable ${off.join(' ')}\`. Don't do it another way.`;
  } else {
    const clean = Object.fromEntries(prompt.arguments.map((a) => [a.name, String(args[a.name] ?? '').trim().slice(0, 500)]));
    text = prompt.text(clean, context(store)).filter(Boolean).join('\n\n');
  }
  return { description: prompt.description, messages: [{ role: 'user', content: { type: 'text', text } }] };
}

// The set of listed prompts for an enabled-tool set, to tell whether the list changed.
function promptKey(enabled) {
  return PROMPTS.filter((p) => isAvailable(p, enabled)).map((p) => p.name).join(',');
}

module.exports = { PROMPTS, listPrompts, getPrompt, promptKey };
