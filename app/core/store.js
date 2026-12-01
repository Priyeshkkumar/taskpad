'use strict';
// The app's state: tasks and theme, saved to tasks.json. Emits 'change' with a fresh
// snapshot after every edit (the window re-renders from it) and 'toast' for messages
// that the window shows briefly.

const { EventEmitter } = require('events');
const { TASKS_FILE, writeJsonAtomic, readJson } = require('./paths');

const PRIORITIES = ['low', 'normal', 'high'];
const THEMES = ['system', 'light', 'dark'];
const MAX_TASKS = 1000;

class StoreError extends Error {}

class Store extends EventEmitter {
  constructor(file = TASKS_FILE) {
    super();
    this.file = file;
    const data = readJson(file) || {};
    this.tasks = Array.isArray(data.tasks) ? data.tasks.filter((t) => t && Number.isInteger(t.id) && typeof t.title === 'string') : [];
    this.nextId = Math.max(0, ...this.tasks.map((t) => t.id)) + 1;
    this.theme = THEMES.includes(data.theme) ? data.theme : 'system';
  }

  snapshot() {
    return { tasks: this.tasks.map((t) => ({ ...t })), theme: this.theme };
  }

  counts() {
    const done = this.tasks.filter((t) => t.done).length;
    return { total: this.tasks.length, open: this.tasks.length - done, done };
  }

  _commit() {
    writeJsonAtomic(this.file, { tasks: this.tasks, theme: this.theme });
    this.emit('change', this.snapshot());
  }

  _find(id) {
    const task = this.tasks.find((t) => t.id === id);
    if (!task) throw new StoreError(`No task with id ${id}. Call list_tasks to see the ids.`);
    return task;
  }

  list(status = 'all') {
    const tasks = this.snapshot().tasks;
    if (status === 'open') return tasks.filter((t) => !t.done);
    if (status === 'done') return tasks.filter((t) => t.done);
    return tasks;
  }

  add({ title, notes = '', priority = 'normal' }) {
    const clean = String(title).trim();
    if (!clean) throw new StoreError('A task needs a title.');
    if (this.tasks.length >= MAX_TASKS) throw new StoreError(`Taskpad holds at most ${MAX_TASKS} tasks. Clear completed ones first.`);
    if (!PRIORITIES.includes(priority)) throw new StoreError(`priority must be one of: ${PRIORITIES.join(', ')}.`);
    const task = { id: this.nextId++, title: clean, notes: String(notes).trim(), priority, done: false, createdAt: new Date().toISOString(), doneAt: null };
    this.tasks.push(task);
    this._commit();
    return { ...task };
  }

  setDone(id, done = true) {
    const task = this._find(id);
    task.done = Boolean(done);
    task.doneAt = task.done ? new Date().toISOString() : null;
    this._commit();
    return { ...task };
  }

  update(id, patch) {
    const task = this._find(id);
    if (patch.title !== undefined) {
      if (!String(patch.title).trim()) throw new StoreError('title cannot be empty.');
      task.title = String(patch.title).trim();
    }
    if (patch.notes !== undefined) task.notes = String(patch.notes).trim();
    if (patch.priority !== undefined) {
      if (!PRIORITIES.includes(patch.priority)) throw new StoreError(`priority must be one of: ${PRIORITIES.join(', ')}.`);
      task.priority = patch.priority;
    }
    this._commit();
    return { ...task };
  }

  remove(id) {
    const task = this._find(id);
    this.tasks = this.tasks.filter((t) => t !== task);
    this._commit();
    return { ...task };
  }

  clearCompleted() {
    const removed = this.tasks.filter((t) => t.done).length;
    this.tasks = this.tasks.filter((t) => !t.done);
    this._commit();
    return removed;
  }

  setTheme(theme) {
    if (!THEMES.includes(theme)) throw new StoreError(`theme must be one of: ${THEMES.join(', ')}.`);
    this.theme = theme;
    this._commit();
    return theme;
  }

  toast(message, kind = 'info') {
    this.emit('toast', { message: String(message).slice(0, 300), kind });
  }
}

module.exports = { Store, StoreError, PRIORITIES, THEMES };
