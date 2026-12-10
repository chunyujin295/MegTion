'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { dialog, screen } = require('electron');
const koffi = require('koffi');

const user32 = koffi.load('user32.dll');
const cursorTo = user32.func('bool SetCursorPos(int x, int y)');
const mouseEvent = user32.func('void mouse_event(uint32_t flags, uint32_t dx, uint32_t dy, uint32_t data, uintptr_t extra)');
const Point = koffi.struct('SmokePoint', { x: 'long', y: 'long' });
const atPoint = user32.func('uintptr_t WindowFromPoint(SmokePoint point)');
const rootOf = user32.func('uintptr_t GetAncestor(uintptr_t h, unsigned int flags)');
const rectOf = user32.func('bool GetWindowRect(uintptr_t h, void *rect)');
const windowStyle = user32.func('long GetWindowLongW(uintptr_t h, int flag)');
const SendMessage = user32.func('intptr_t SendMessageW(uintptr_t h, unsigned int msg, uintptr_t wp, intptr_t lp)');
const diagnostic = [];

const body = '## 周三交付\n\n- [x] 整理会议纪要\n- [ ] 核对发布清单\n\n| 项目 | 状态 |\n| --- | --- |\n| 表格 | 完成 |\n\n' +
  '\x60\x60\x60js\nconsole.log("MagTion");\n\x60\x60\x60\n\n> 先交付，再整理细节。\n';

async function waitFor(description, predicate, ms = 6500) {
  const limit = Date.now() + ms;
  while (Date.now() < limit) {
    if (await predicate()) return;
    await sleep(70);
  }
  throw new Error('Timeout: ' + description);
}

const script = (window, text) => window.webContents.executeJavaScript(text);

async function pointerDrag(window, selector, deltaX, deltaY) {
  const position = await script(window, '(() => { const r=document.querySelector(' + JSON.stringify(selector) +
    ').getBoundingClientRect(); return { x:r.x+r.width/2, y:r.y+r.height/2 }; })()');
  const original = screen.dipToScreenPoint(screen.getCursorScreenPoint());
  const bounds = window.getBounds();
  const x = bounds.x + position.x, y = bounds.y + position.y;
  await script(window, 'window.__pointerTest = []; for (const type of ["pointerdown","pointerup","pointercancel"]) document.addEventListener(type, e => window.__pointerTest.push([e.type,e.target.className,e.clientX,e.clientY]), {capture:true});');
  const hwnd = window.getNativeWindowHandle().readBigUInt64LE();
  const physical = screen.dipToScreenPoint({ x: Math.round(x), y: Math.round(y) });
  const raw = Buffer.alloc(16);
  rectOf(hwnd, raw);
  const selected = atPoint(physical);
  diagnostic.push({ selector, hwnd: String(hwnd), bounds, position, physical, actual: [0, 4, 8, 12].map(i => raw.readInt32LE(i)),
    pointed: String(selected), pointedRoot: String(rootOf(selected, 2)),
    noteStyle: windowStyle(hwnd, -20), pointedStyle: windowStyle(rootOf(selected, 2), -20),
    hit: Number(SendMessage(hwnd, 0x84, 0, (physical.x & 0xffff) | physical.y << 16)) });
  assert.equal(BigInt(rootOf(selected, 2)), hwnd, 'Mouse hit goes to the note instead of Explorer');
  assert.equal(window.isAlwaysOnTop(), false);
  function move(pointX, pointY) {
    const point = screen.dipToScreenPoint({ x: Math.round(pointX), y: Math.round(pointY) });
    cursorTo(point.x, point.y);
  }
  try {
    move(x, y);
    await sleep(65);
    mouseEvent(2, 0, 0, 0, 0);
    await sleep(70);
    for (let i = 1; i <= 7; i++) {
      move(x + deltaX * i / 7, y + deltaY * i / 7);
      await sleep(18);
    }
    mouseEvent(4, 0, 0, 0, 0);
    await sleep(65);
    diagnostic.at(-1).events = await script(window, 'window.__pointerTest');
  } finally {
    mouseEvent(4, 0, 0, 0, 0);
    cursorTo(original.x, original.y);
  }
}

module.exports = async function smoke(deps) {
  const { app, notes, addNote, openPanel, getPanel, getInspector, native, store } = deps;
  const initial = native.foregroundHandle();
  const output = path.join(store.directory, 'smoke.json');
  const steps = [];
  const mark = title => { steps.push(title); fs.writeFileSync(output, JSON.stringify({ steps }, null, 2)); };
  try {
    openPanel();
    await waitFor('library shown', async () => getPanel()?.isVisible() &&
      await script(getPanel(), 'document.querySelector(".library-layout") !== null'));
    mark('Library initialized with a real native window');

    const demo = addNote({ title: '今日清单', body, appearance: { color: '#FFEDBB', paper: true } });
    const note = notes.get(demo.id).window;
    await waitFor('new note reveals Explorer desktop and becomes visible', async () => native.visible(note) &&
      await script(note, '!!document.querySelector(".tiptap table") && !!document.querySelector(".tiptap pre")'));
    mark('New note reveals the desktop from the library and renders a table and code block');
    let layout = await script(note, '({ paper: document.querySelector(".note").classList.contains("paper"), radius: getComputedStyle(document.querySelector(".note")).borderRadius, title: document.querySelector(".note-title").value, resizers: document.querySelectorAll(".resize-edge").length })');
    assert.deepEqual(layout, { paper: true, radius: '0px', title: '今日清单', resizers: 8 });
    fs.writeFileSync(path.join(store.directory, 'note.png'), (await note.webContents.capturePage()).toPNG());

    await script(note, 'document.querySelector(".tiptap").focus(); document.execCommand("insertText", false, "已编辑 ");');
    await waitFor('live Markdown editing persisted', () => demo.body.includes('已编辑') && demo.body.includes('MagTion'));
    assert.equal(await script(note, 'document.querySelector(".tiptap").textContent.includes("已编辑")'), true);
    mark('WYSIWYG updates Markdown after typing in the actual editor');

    const initialSize = note.getBounds();
    await script(note, 'document.querySelector("button[aria-label=折叠便签]").click()');
    await waitFor('folded HWND', async () => note.getBounds().height < initialSize.height / 2 &&
      await script(note, '!!document.querySelector("button[aria-label=展开便签]")'));
    await script(note, 'document.querySelector("button[aria-label=展开便签]").click()');
    await waitFor('expanded HWND size', () => note.getBounds().height === initialSize.height);
    note.setBounds({ ...initialSize, width: initialSize.width + 34, height: initialSize.height + 23 });
    await waitFor('transparent Electron window accepts resizing', () =>
      note.getBounds().width === initialSize.width + 34 && note.getBounds().height === initialSize.height + 23);
    note.setBounds(initialSize);
    mark('Collapse, expand and native size changes work on the transparent card');
    await pointerDrag(note, '[data-edge=se]', 48, 40);
    const resized = note.getBounds();
    assert.ok(Math.abs(resized.width - initialSize.width - 48) <= 3 &&
      Math.abs(resized.height - initialSize.height - 40) <= 3, JSON.stringify({ initialSize, resized }));
    await pointerDrag(note, '[data-edge=nw]', -24, -24);
    const northwest = note.getBounds();
    assert.equal(northwest.x + northwest.width, resized.x + resized.width);
    assert.equal(northwest.y + northwest.height, resized.y + resized.height);
    assert.ok(northwest.width > resized.width && northwest.height > resized.height);
    await pointerDrag(note, '.note-grip', 46, 38);
    const moved = note.getBounds();
    assert.ok(moved.x > northwest.x + 25 && moved.y > northwest.y + 20, JSON.stringify({ northwest, moved }));
    mark('Real mouse input resizes from opposite corners and drags the card by its grip');

    await script(note, 'document.querySelector("button[aria-label=便签外观]").click()');
    await waitFor('appearance window', async () => getInspector()?.isVisible() &&
      await script(getInspector(), '!!document.querySelector(".appearance-controls")'));
    const inspector = getInspector();
    await script(inspector, 'const r = document.querySelector("input[aria-label=整体字号]"); r.value = "130"; r.dispatchEvent(new Event("input"));');
    await waitFor('text scale applied', async () =>
      await script(note, 'getComputedStyle(document.querySelector(".note-title")).fontSize') === '16.9px');
    await script(inspector, 'document.querySelector("button[aria-label=关闭]").click()');
    await waitFor('appearance closed', () => !getInspector());
    mark('The real appearance panel adjusts the title and body scale');

    openPanel('settings');
    await waitFor('ordinary panel foreground', () => native.foregroundHandle() === native.handleOf(getPanel()));
    await waitFor('note hidden with ordinary app foreground', () => !native.visible(note));
    assert.ok(native.showDesktopShortcut(), 'Win+D dispatched');
    await waitFor('Win+D makes native card visible', () => native.visible(note));
    await sleep(380);
    assert.equal(native.visible(note), true);
    const screenBounds = note.getBounds();
    const target = screen.dipToScreenPoint({ x: screenBounds.x + 25, y: screenBounds.y + 35 });
    await waitFor('Win+D note receives physical pointer instead of Explorer',
      () => BigInt(rootOf(atPoint(target), 2)) === native.handleOf(note));
    assert.equal(note.isAlwaysOnTop(), false);
    assert.equal(windowStyle(native.handleOf(note), -20) & 8, 0);
    assert.ok(native.showDesktopShortcut(), 'second Win+D dispatched');
    await waitFor('second Win+D hides cards', () => !native.visible(note));
    mark('Normal foreground hides notes and repeated native Win+D shows and hides them');

    openPanel('library');
    await waitFor('library shows fixture', () => script(getPanel(), '!!document.querySelector(".library-row")'));
    await script(getPanel(), '[...document.querySelectorAll(".library-actions button")].find(b => b.textContent === "移到回收站").click()');
    await waitFor('archive persisted in model', () => demo.archived && !notes.has(demo.id));
    await script(getPanel(), '[...document.querySelectorAll(".library-tabs button")].find(b => b.textContent === "回收站").click()');
    await waitFor('recycle bin shows archived note', () => script(getPanel(), 'document.querySelector(".library-row strong")?.textContent === "今日清单"'));
    fs.writeFileSync(path.join(store.directory, 'trash.png'), (await getPanel().webContents.capturePage()).toPNG());
    await script(getPanel(), '[...document.querySelectorAll(".library-actions button")].find(b => b.textContent === "恢复便签").click()');
    await waitFor('restored note', () => !demo.archived && !demo.hidden);
    mark('The recycle bin removes and restores real notes through the UI');

    const importedFile = path.join(store.directory, '导入验证.md');
    const raw = '## 原文\r\n\r\n| A | B |\r\n| --- | --- |\r\n| 1 | 2 |\r\n';
    fs.writeFileSync(importedFile, raw);
    const chooseOpen = dialog.showOpenDialog;
    const chooseSave = dialog.showSaveDialog;
    const exportedFile = path.join(path.dirname(store.directory), path.basename(store.directory) + '-export.md');
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [importedFile] });
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: exportedFile });
    try {
      await script(getPanel(), '[...document.querySelectorAll(".library-tabs button")].find(b => b.textContent === "便签").click()');
      await script(getPanel(), '[...document.querySelectorAll(".library-tools button")].find(b => b.textContent === "导入").click()');
      await waitFor('Markdown selected through the library import flow', () =>
        [...store.notes.values()].some(note => note.title === '导入验证' && note.body === raw));
      await waitFor('imported Markdown row shown', () => script(getPanel(),
        '[...document.querySelectorAll(".library-row strong")].some(item => item.textContent === "导入验证")'));
      await script(getPanel(), '[...document.querySelectorAll(".library-row")].find(b => b.getAttribute("aria-label") === "导入验证").click()');
      await script(getPanel(), '[...document.querySelectorAll(".library-actions button")].find(b => b.textContent === "导出 Markdown…").click()');
      await waitFor('Markdown exported through the library', () => fs.existsSync(exportedFile) &&
        fs.readFileSync(exportedFile, 'utf8') === raw);
      mark('The library imports and exports unedited Markdown with the original line endings');
    } finally {
      dialog.showOpenDialog = chooseOpen;
      dialog.showSaveDialog = chooseSave;
      if (fs.existsSync(exportedFile)) fs.unlinkSync(exportedFile);
    }
    fs.writeFileSync(output, JSON.stringify({ ok: true, steps }, null, 2));
  } catch (error) {
    let panelState;
    if (getPanel() && !getPanel().isDestroyed()) {
      panelState = await script(getPanel(), '({ kind: document.body.dataset.kind, text: document.body.textContent.slice(0, 160), location: location.href })').catch(() => null);
    }
    fs.writeFileSync(output, JSON.stringify({
      ok: false, error: error.stack, steps, panelState, diagnostic, foreground: String(native.foregroundHandle()),
      windowClass: native.classOf(native.foregroundHandle()), shell: String(native.shellHandle())
    }, null, 2));
    process.exitCode = 1;
  } finally {
    if (initial) native.setForeground(initial);
    app.quit();
  }
};
