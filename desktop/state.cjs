'use strict';

const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const defaults = Object.freeze({ color: '#FFEDBB', opacity: 100, textScale: 100, frosted: false });
const canonicalId = value => typeof value === 'string' && /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value)
  ? value.toLowerCase() : null;
const clamp = (value, min, max, fallback) => Number.isFinite(value) ? Math.max(min, Math.min(max, Math.round(value))) : fallback;
const isBlank = note => !note.title.trim() && !note.body.trim();

function appearance(value = {}) {
  return {
    color: typeof value?.color === 'string' && /^#[\da-f]{6}$/i.test(value.color) ? value.color.toUpperCase() : defaults.color,
    opacity: clamp(value?.opacity, 0, 100, 100),
    textScale: clamp(value?.textScale, 80, 160, 100),
    frosted: value?.frosted === true
  };
}

function preferencesFrom(state) {
  return {
    appearance: appearance(state.preferences?.appearance ?? state.defaults),
    noteFont: typeof state.preferences?.noteFont === 'string' ? state.preferences.noteFont.trim() : '',
    theme: ['light', 'dark', 'system'].includes(state.preferences?.theme) ? state.preferences.theme : 'system',
    snap: (state.preferences?.snap ?? state.snap) !== false
  };
}

function boundsOf(value) {
  if (!value) return null;
  const bounds = {
    x: Number(value.x ?? value.left),
    y: Number(value.y ?? value.top),
    width: Number(value.width ?? (value.right - value.left)),
    height: Number(value.height ?? (value.bottom - value.top))
  };
  if (!Object.values(bounds).every(Number.isFinite) || bounds.width < 1 || bounds.height < 1) return null;
  return Object.fromEntries(Object.entries(bounds).map(([key, number]) => [key, Math.round(number)]));
}

function noteFrom(record) {
  return {
    id: canonicalId(record.id),
    title: typeof record.title === 'string' ? record.title.slice(0, 120) : '',
    body: '',
    bounds: boundsOf(record.bounds),
    appearance: appearance(record.appearance),
    folded: record.folded === true,
    hidden: record.hidden === true,
    archived: record.archived === true
  };
}

function uuidFromFile(basename) {
  if (!/^[\da-f]{32}\.md$/i.test(basename)) return null;
  return basename.slice(0, -3).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5').toLowerCase();
}

function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

function readJson(file) {
  const source = readText(file);
  if (source === null) return null;
  try { return JSON.parse(source); } catch { return null; }
}

async function atomic(file, data) {
  const temporary = file + '.' + process.pid + '.tmp';
  const fd = await fs.promises.open(temporary, 'w');
  try {
    await fd.writeFile(data);
    await fd.sync();
  } finally { await fd.close(); }
  await fs.promises.rename(temporary, file);
}

class Store {
  constructor(directory) {
    this.directory = directory;
    this.notesDirectory = path.join(directory, 'notes');
    this.file = path.join(directory, 'state.json');
    this.changedBodies = new Set();
    this.removed = new Set();
    this.dirty = false;
    fs.mkdirSync(this.notesDirectory, { recursive: true });
    const saved = readJson(this.file) ?? readJson(this.file + '.bak') ?? {};
    this.firstRun = !fs.existsSync(this.file) && !fs.existsSync(this.file + '.bak');
    this.previousSource = typeof saved.previousSource === 'string' ? saved.previousSource : '';
    this.version = saved.version ?? 1;
    this.preferences = preferencesFrom(saved);
    this.notes = new Map();
    for (const candidate of Array.isArray(saved.notes) ? saved.notes : []) {
      if (!candidate || !canonicalId(candidate.id)) continue;
      const note = noteFrom(candidate);
      note.body = readText(this.bodyPath(note.id)) ?? readText(this.bodyPath(note.id) + '.bak') ?? '';
      this.notes.set(note.id, note);
    }
    for (const file of fs.readdirSync(this.notesDirectory)) {
      const id = uuidFromFile(file);
      if (!id || this.notes.has(id)) continue;
      this.notes.set(id, { ...noteFrom({ id, title: '恢复的便签', hidden: true }), body: readText(this.bodyPath(id)) ?? '' });
    }
  }

  bodyPath(id) { return path.join(this.notesDirectory, id.replaceAll('-', '') + '.md'); }

  create(values = {}) {
    const id = randomUUID();
    const note = noteFrom({ appearance: this.preferences.appearance, ...values, id });
    note.body = typeof values.body === 'string' ? values.body : '';
    this.notes.set(id, note);
    this.mark(note);
    return note;
  }

  mark(bodyNote) {
    this.dirty = true;
    if (bodyNote) this.changedBodies.add(bodyNote.id);
  }

  trash(note) {
    if (isBlank(note)) {
      this.notes.delete(note.id);
      this.changedBodies.delete(note.id);
      this.removed.add(note.id);
    } else note.archived = true;
    this.mark();
  }

  async flush() {
    if (this.writing) {
      await this.writing;
      return this.flush();
    }
    if (!this.dirty) return;
    const bodies = [...this.changedBodies].map(id => [id, this.notes.get(id).body]);
    const removed = new Set(this.removed);
    const metadata = JSON.stringify({
      version: 2, preferences: this.preferences, previousSource: this.previousSource,
      notes: [...this.notes.values()].map(({ body, ...note }) => note)
    }, null, 2);
    this.dirty = false;
    this.changedBodies.clear();
    this.removed.clear();
    this.writing = this.write(bodies, metadata, removed);
    try { await this.writing; }
    catch (error) {
      this.dirty = true;
      for (const [id] of bodies) if (this.notes.has(id)) this.changedBodies.add(id);
      for (const id of removed) this.removed.add(id);
      throw error;
    } finally { this.writing = undefined; }
  }

  async write(bodies, metadata, removed) {
    for (const id of removed) {
      const target = this.bodyPath(id);
      await fs.promises.rm(target + '.bak', { force: true });
      await fs.promises.rm(target, { force: true });
    }
    for (const [id, body] of bodies) {
      const target = this.bodyPath(id);
      const previous = readText(target);
      if (previous !== null) await atomic(target + '.bak', previous);
      await atomic(target, body);
    }
    const previous = readJson(this.file) ?? readJson(this.file + '.bak');
    if (previous !== null) {
      if (Array.isArray(previous.notes)) previous.notes = previous.notes.filter(note => !removed.has(canonicalId(note?.id)));
      await atomic(this.file + '.bak', JSON.stringify(previous, null, 2));
    }
    await atomic(this.file, metadata);
  }

  importLibrary(directory, convertBounds = bounds => bounds) {
    if (path.resolve(directory).toLowerCase() === path.resolve(this.directory).toLowerCase())
      return 0;
    const statePath = path.join(directory, 'state.json');
    const old = readJson(statePath) ?? readJson(statePath + '.bak');
    if (!Array.isArray(old?.notes)) throw new Error('所选目录内没有可读取的 MagTion 状态文件。');
    let count = 0;
    for (const candidate of old.notes) {
      const id = canonicalId(candidate?.id);
      if (!id || this.notes.has(id)) continue;
      const note = noteFrom(candidate);
      if (note.bounds && old.version !== 2) note.bounds = convertBounds(note.bounds);
      const file = path.join(directory, 'notes', id.replaceAll('-', '') + '.md');
      note.body = readText(file) ?? readText(file + '.bak') ?? '';
      this.notes.set(id, note);
      this.mark(note);
      count++;
    }
    if (this.firstRun && !this.previousSource) this.preferences = preferencesFrom(old);
    this.previousSource = path.resolve(directory);
    this.mark();
    return count;
  }
}

module.exports = { Store, appearance, boundsOf, clamp, isBlank };
