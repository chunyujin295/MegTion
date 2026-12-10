'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { Store } = require('../../desktop/state.cjs');

test('copies the v0.1 library, preserving exact Markdown, styles, bounds and recycle state', async t => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'magtion-state-test-'));
  t.after(() => {
    if (path.dirname(path.resolve(temporary)) === path.resolve(os.tmpdir()) &&
        path.basename(temporary).startsWith('magtion-state-test-'))
      fs.rmSync(temporary, { force: true, recursive: true });
  });
  const from = path.join(temporary, 'v1');
  fs.mkdirSync(path.join(from, 'notes'), { recursive: true });
  const id = '73fd56ad-d4dc-42cb-8e7c-df3a83c31313';
  const raw = '# 表格\r\n\r\n| 功能 | 状态 |\r\n| --- | --- |\r\n| 导入 | √ |\r\n';
  const mdFile = path.join(from, 'notes', id.replaceAll('-', '') + '.md');
  fs.writeFileSync(mdFile, raw);
  fs.writeFileSync(path.join(from, 'state.json'), JSON.stringify({
    defaults: { color: '#badbee', paper: true, textScale: 130 }, snap: false,
    notes: [{ id, title: '示例', archived: true, folded: true, bounds: { left: 50, top: 100, right: 450, bottom: 500 },
      appearance: { color: '#CFECDA', opacity: 68, frosted: true, textScale: 125, paper: true } }]
  }));
  const destination = path.join(temporary, 'v2');
  const v2 = new Store(destination);
  assert.equal(v2.importLibrary(from, bounds => ({ ...bounds, x: bounds.x + 20 })), 1);
  assert.equal(v2.importLibrary(from), 0);
  assert.equal(v2.preferences.appearance.textScale, 130);
  assert.equal(Object.hasOwn(v2.preferences.appearance, 'paper'), false);
  assert.equal(v2.preferences.noteFont, '');
  assert.equal(v2.preferences.theme, 'system');
  const imported = v2.notes.get(id);
  assert.equal(imported.body, raw);
  assert.deepEqual(imported.bounds, { x: 70, y: 100, width: 400, height: 400 });
  assert.equal(imported.archived, true);
  assert.equal(imported.appearance.opacity, 68);
  assert.equal(imported.appearance.frosted, true);
  assert.equal(Object.hasOwn(imported.appearance, 'paper'), false);
  await v2.flush();
  assert.equal(new Store(destination).notes.get(id).body, raw);
  assert.equal(fs.readFileSync(mdFile, 'utf8'), raw);

  imported.body = raw + '\n第一版';
  v2.mark(imported);
  const writing = v2.flush();
  imported.body = raw + '\n第二版';
  imported.archived = false;
  v2.preferences.noteFont = 'Microsoft YaHei UI';
  v2.preferences.theme = 'dark';
  v2.mark(imported);
  await Promise.all([writing, v2.flush()]);
  const stateAfter = new Store(destination);
  assert.equal(stateAfter.notes.get(id).body, imported.body);
  assert.equal(stateAfter.notes.get(id).archived, false);
  assert.equal(stateAfter.preferences.noteFont, 'Microsoft YaHei UI');
  assert.equal(stateAfter.preferences.theme, 'dark');
  assert.equal(fs.readFileSync(mdFile, 'utf8'), raw);
});

test('trash permanently removes empty notes even when a save is queued', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'magtion-state-test-'));
  t.after(() => {
    if (path.dirname(path.resolve(directory)) === path.resolve(os.tmpdir()) &&
        path.basename(directory).startsWith('magtion-state-test-'))
      fs.rmSync(directory, { force: true, recursive: true });
  });
  const store = new Store(directory);
  const blank = store.create({ title: ' ', body: 'Previous draft' });
  const titled = store.create({ title: 'Keep this title' });
  const written = store.create({ body: '- [ ] Keep this task' });
  await store.flush();

  blank.body = ' \r\n\t';
  store.mark(blank);
  const writing = store.flush();
  store.trash(blank);
  store.trash(titled);
  store.trash(written);
  await Promise.all([writing, store.flush()]);

  const reopened = new Store(directory);
  assert.equal(reopened.notes.has(blank.id), false);
  assert.equal(reopened.notes.get(titled.id).archived, true);
  assert.equal(reopened.notes.get(written.id).archived, true);
  assert.equal(fs.existsSync(store.bodyPath(blank.id)), false);
  assert.equal(fs.existsSync(store.bodyPath(blank.id) + '.bak'), false);

  fs.writeFileSync(store.file, '{ invalid');
  const recovered = new Store(directory);
  assert.equal(recovered.notes.has(blank.id), false);
  assert.equal(recovered.notes.get(written.id).body, '- [ ] Keep this task');
});
