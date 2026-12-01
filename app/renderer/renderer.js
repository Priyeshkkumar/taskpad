'use strict';
/* global taskpad */

const $ = (sel) => document.querySelector(sel);
let state = { tasks: [], theme: 'system', tools: [], server: null };
let filter = 'all';
let toastTimer = null;

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  Object.assign(node, props);
  for (const c of children) node.append(c);
  return node;
}

async function act(promise) {
  const res = await promise;
  if (!res.ok) showToast({ message: res.error, kind: 'warning' });
  return res;
}

function renderList() {
  const tasks = state.tasks
    .filter((t) => (filter === 'open' ? !t.done : filter === 'done' ? t.done : true))
    .sort((a, b) => a.done - b.done || ['high', 'normal', 'low'].indexOf(a.priority) - ['high', 'normal', 'low'].indexOf(b.priority) || a.id - b.id);
  const list = $('#list');
  list.replaceChildren(
    ...tasks.map((t) => {
      const check = el('input', { type: 'checkbox', checked: t.done, title: t.done ? 'Mark not done' : 'Mark done' });
      check.addEventListener('change', () => act(taskpad.setDone({ id: t.id, done: check.checked })));
      const del = el('button', { className: 'del', textContent: '×', title: 'Delete task' });
      del.addEventListener('click', () => act(taskpad.deleteTask({ id: t.id })));
      const body = el('div', { className: 'body' }, [
        el('span', { className: 'title', textContent: t.title }),
        ...(t.notes ? [el('span', { className: 'notes', textContent: t.notes })] : []),
      ]);
      return el('li', { className: `task ${t.done ? 'done' : ''} p-${t.priority}` }, [
        check,
        el('span', { className: 'id', textContent: `#${t.id}` }),
        body,
        ...(t.priority !== 'normal' ? [el('span', { className: `badge ${t.priority}`, textContent: t.priority })] : []),
        del,
      ]);
    }),
  );
  $('#empty').hidden = tasks.length > 0;
  const open = state.tasks.filter((t) => !t.done).length;
  $('#counts').textContent = `${open} open · ${state.tasks.length - open} done`;
}

function renderTools() {
  $('#tools').replaceChildren(
    ...state.tools.map((t) => {
      const box = el('input', { type: 'checkbox', checked: t.enabled, disabled: t.locked });
      box.addEventListener('change', () => act(taskpad.setTool({ name: t.name, on: box.checked })));
      return el('label', { className: `tool ${t.locked ? 'locked' : ''}`, title: t.locked ? 'Always on' : `group: ${t.group}` }, [
        box,
        el('code', { textContent: t.name }),
        el('span', { className: 'group', textContent: t.group }),
      ]);
    }),
  );
  const on = state.tools.filter((t) => t.enabled).length;
  $('#tools-panel summary').textContent = `MCP tools (${on}/${state.tools.length} on)`;
}

function render() {
  document.documentElement.dataset.theme = state.theme;
  $('#theme').value = state.theme;
  const pill = $('#server');
  if (state.server) {
    const n = state.server.clients;
    pill.textContent = `MCP ● ${n} ${n === 1 ? 'chat' : 'chats'}`;
    pill.title = state.server.url;
    pill.className = `pill ${n ? 'live' : 'ok'}`;
  } else {
    pill.textContent = 'MCP off';
    pill.className = 'pill bad';
  }
  renderList();
  renderTools();
}

function showToast({ message, kind = 'info' }) {
  const box = $('#toast');
  box.textContent = message;
  box.className = kind;
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (box.hidden = true), 5000);
}

$('#add').addEventListener('submit', async (e) => {
  e.preventDefault();
  const title = $('#title').value.trim();
  if (!title) return;
  const res = await act(taskpad.addTask({ title, priority: $('#priority').value }));
  if (res.ok) $('#title').value = '';
});
$('#theme').addEventListener('change', () => act(taskpad.setTheme({ theme: $('#theme').value })));
$('#clear').addEventListener('click', () => act(taskpad.clearCompleted()));
for (const b of document.querySelectorAll('#filters button')) {
  b.addEventListener('click', () => {
    filter = b.dataset.filter;
    for (const x of document.querySelectorAll('#filters button')) x.classList.toggle('active', x === b);
    renderList();
  });
}

taskpad.onState((s) => {
  state = s;
  render();
});
taskpad.onToast(showToast);
taskpad.getState().then((res) => {
  if (res.ok) {
    state = res.value;
    render();
  }
});
