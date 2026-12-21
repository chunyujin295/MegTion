'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { screen } = require('electron');
const { Store } = require('../../desktop/state.cjs');

async function waitFor(description, check) {
  const limit = Date.now() + 6000;
  while (Date.now() < limit) {
    if (await check()) return;
    await sleep(60);
  }
  throw new Error('Timeout: ' + description);
}

const run = (window, script) => window.webContents.executeJavaScript(script);
// Let executeJavaScript return before a click can destroy its own frame.
const click = (window, selector) => run(window,
  `setTimeout(() => document.querySelector(${JSON.stringify(selector)}).click(), 0)`);

// Exercise the real IPC and window manager without moving the user's pointer.
async function drag(card, edge, dx, dy) {
  const start = card.getBounds();
  const original = screen.getCursorScreenPoint;
  const point = { x: start.x + 20, y: start.y + 20 };
  screen.getCursorScreenPoint = () => ({ ...point });
  try {
    await run(card, `window.magtion.drag("start", { edge: "${edge}" }); window.magtion.ready()`);
    point.x += dx;
    point.y += dy;
    const moved = () => {
      const bounds = card.getBounds();
      return edge === 'move'
        ? Math.abs(bounds.x - start.x - dx) <= 4 && Math.abs(bounds.y - start.y - dy) <= 4
        : bounds.width === start.width + dx && bounds.height === start.height + dy;
    };
    await waitFor(edge, moved);
    await run(card, 'window.magtion.drag("end")');
    await sleep(100);
    assert.ok(moved());
  } finally {
    screen.getCursorScreenPoint = original;
  }
}

module.exports = async function smoke({ app, store, openPanel, getPanel, getInspector, notes, addNote }) {
  try {
    openPanel();
    const panel = getPanel();
    await waitFor('library', () => panel.isVisible());
    assert.ok(await run(panel, '!!document.querySelector(".quit-app")'));
    const note = addNote({ title: 'Linux 测试', body: '# 标题\n\n- [ ] 待办\n' });
    const card = notes.get(note.id).window;
    await waitFor('note', () => card.isVisible());
    assert.ok(await run(card, '!!document.querySelector(".tiptap h1")'));
    await run(card, 'document.querySelector(".tiptap").focus(); document.execCommand("insertText", false, "已编辑")');
    await waitFor('edit', () => note.body.includes('已编辑'));
    const bounds = card.getBounds();
    await click(card, '[aria-label="折叠便签"]');
    await waitFor('fold', () => card.getBounds().height < bounds.height / 2);
    await click(card, '[aria-label="展开便签"]');
    await waitFor('expand', () => card.getBounds().height === bounds.height);
    await drag(card, 'se', 64, 40);
    await drag(card, 'move', 48, 24);
    await click(card, '[aria-label="便签外观"]');
    await waitFor('inspector', () => getInspector()?.isVisible());
    await click(getInspector(), '.inspector-actions button:last-child');
    await waitFor('library reopened from note', () => panel.isVisible() && !getInspector());
    assert.ok(card.isVisible());
    const id = String(card.getNativeWindowHandle().readUInt32LE());
    await waitFor('desktop stacking', () => execFileSync('xprop', ['-id', id, '_NET_WM_STATE'],
      { encoding: 'utf8' }).includes('_NET_WM_STATE_BELOW'));
    await click(panel, '.panel-nav button:nth-child(2)');
    await waitFor('settings', () => run(panel, 'document.querySelector(".font-setting select")?.options.length > 1'));
    const entry = path.join(store.directory, 'config', 'autostart', 'magtion.desktop');
    const startup = 'input[name="startup"]';
    await click(panel, startup);
    await waitFor('enable autostart', () => fs.existsSync(entry));
    assert.match(fs.readFileSync(entry, 'utf8'), /^Exec=.*--ozone-platform=x11.* --autostart$/m);
    await click(panel, '.window-close');
    await waitFor('panel hidden while notes stay on desktop', () => !panel.isVisible() && card.isVisible());
    openPanel('settings');
    await waitFor('autostart setting restored', () => panel.isVisible() &&
      run(panel, 'document.querySelector("input[name=startup]").checked'));
    await click(panel, startup);
    await waitFor('disable autostart', () => !fs.existsSync(entry));
    await store.flush();
    const reopened = new Store(store.directory).notes.get(note.id);
    assert.equal(reopened.body, note.body);
    assert.deepEqual(reopened.bounds, card.getBounds());
    console.log('Linux smoke passed:', store.directory);
    await click(panel, '.quit-app');
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
};
