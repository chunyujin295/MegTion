'use strict';

const { app, BrowserWindow, Menu, Tray, clipboard, dialog, globalShortcut, ipcMain, nativeImage, screen, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { Store, appearance, isBlank } = require('./state.cjs');
const linux = process.platform === 'linux';
const native = linux ? require('./linux.cjs') : require('./native.cjs');

const appDir = app.isPackaged ? path.dirname(process.execPath) : path.resolve(__dirname, '..');
const smoke = !app.isPackaged && process.argv.includes('--smoke');
const defaultDataDir = linux
  ? path.join(process.env.XDG_DATA_HOME || path.join(app.getPath('home'), '.local', 'share'), 'magtion')
  : path.join(appDir, 'data');
const dataDir = smoke
  ? path.resolve(process.env.MAGTION_SMOKE_DATA || fs.mkdtempSync(path.join(app.getPath('temp'), 'magtion-smoke-')))
  : defaultDataDir;
const loginItem = linux && require('./autostart.cjs').autostart(
  smoke ? path.join(dataDir, 'config') : app.getPath('appData'),
  app.isPackaged ? [path.join(appDir, 'MagTion')] : [process.execPath, '--ozone-platform=x11', app.getAppPath()]
);
const uiFile = path.join(app.getAppPath(), 'dist', 'index.html');
const uiUrl = pathToFileURL(uiFile).href;
const iconPath = path.join(app.getAppPath(), 'dist', linux ? 'MagTion.png' : 'MagTion.ico');
fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
app.setName('MagTion');
app.setPath('userData', path.join(dataDir, 'runtime'));
if (linux) app.setDesktopName('magtion.desktop');
else app.setAppUserModelId('MagTion.Desktop');

const notes = new Map();
const senders = new Map();
let store, tray, panel, inspector, disposeWatcher, fallback, saveTimer, wallpaper;
let foreground = 'application';
let hiddenAll = false;
let quitting = false;
let quittingFlushed = false;
let pendingFocus;
let dragState;
let renderSyncQueued = false;
let hotkey = false;
let x11;

const displayName = note => note.title.trim() || '未命名便签';
const noteIsOnDesktop = note => !note.hidden && !note.archived;
const shouldShow = () => !hiddenAll && foreground !== 'application';

function update(window, data) {
  if (window && !window.isDestroyed() && !window.webContents.isDestroyed())
    window.webContents.send('magtion:update', data);
}

async function safeFlush() {
  if (!store) return;
  try { await store.flush(); }
  catch (error) {
    if (linux) dialog.showErrorBox('MagTion 未能保存便签', error.message);
    else tray?.displayBalloon({ title: 'MagTion 未能保存便签', content: error.message.slice(0, 240) });
  }
}

function save(body) {
  store.mark(body);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(safeFlush, 440);
}

function library() {
  return [...store.notes.values()].reverse().map(note => ({
    id: note.id, title: displayName(note), preview: note.body,
    hidden: note.hidden, folded: note.folded, archived: note.archived, color: note.appearance.color
  }));
}

function refreshPanel() {
  if (panel?.isVisible())
    update(panel, { library: library(), preferences: store.preferences, activeHotkey: hotkey });
}

function updateNoteFont() {
  const updateFont = { noteFont: store.preferences.noteFont };
  for (const { window, ready } of notes.values()) if (ready) update(window, updateFont);
}

function updateTheme() {
  const theme = store.preferences.theme;
  for (const { window, ready } of senders.values()) if (ready) update(window, { theme });
}

function getStartup() {
  if (!linux) return app.isPackaged && app.getLoginItemSettings().openAtLogin;
  try { return loginItem.enabled(); }
  catch (error) { console.error(error.message); return false; }
}

function setStartup(enabled) {
  try {
    if (linux) loginItem.setEnabled(enabled);
    else if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: enabled });
  } catch (error) {
    dialog.showErrorBox('无法更改开机自启动', error.message);
  }
  update(panel, { startup: getStartup() });
  refreshTray();
}

function workFor(bounds) { return screen.getDisplayMatching(bounds).workArea; }
function fit(bounds, area = workFor(bounds), minWidth = 184, minHeight = 104) {
  const width = Math.min(area.width, Math.max(minWidth, bounds.width));
  const height = Math.min(area.height, Math.max(minHeight, bounds.height));
  const x = Math.round(Math.max(area.x, Math.min(area.x + area.width - width, bounds.x)));
  const y = Math.round(Math.max(area.y, Math.min(area.y + area.height - height, bounds.y)));
  return { x, y, width: Math.round(width), height: Math.round(height) };
}

function findPlacement() {
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const occupied = new Set([...store.notes.values()].filter(noteIsOnDesktop).map(note => {
    const bounds = note.bounds;
    return bounds && Math.round(bounds.x / 24) + ':' + Math.round(bounds.y / 24);
  }));
  for (let offset = 0; offset < 12; offset++) {
    const initial = fit({ x: area.x + 46 + offset * 24, y: area.y + 56 + offset * 24,
      width: 301, height: 250 }, area);
    if (!occupied.has(Math.round(initial.x / 24) + ':' + Math.round(initial.y / 24))) return initial;
  }
  return fit({ x: area.x + 46, y: area.y + 56, width: 301, height: 250 }, area);
}

function geometry(note) {
  note.bounds ??= findPlacement();
  if (!note.folded) return fit(note.bounds);
  return fit({ ...note.bounds, height: Math.max(44, Math.ceil(24 + 20 * note.appearance.textScale / 100)) },
    workFor(note.bounds), 184, 44);
}

function windowOptions() {
  return {
    frame: false, show: false, autoHideMenuBar: true, icon: iconPath,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true,
      nodeIntegration: false, spellcheck: false, backgroundThrottling: true, devTools: smoke
    }
  };
}

function createWindow(kind, options, note) {
  const window = new BrowserWindow({ ...windowOptions(), ...options });
  const context = { kind, window, note, ready: false, closing: false };
  senders.set(window.webContents.id, context);
  const senderId = window.webContents.id;
  window.setMenu(null);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.on('will-attach-webview', event => event.preventDefault());
  window.webContents.on('render-process-gone', (_, details) => {
    if (!quitting && details.reason !== 'clean-exit') {
      context.ready = false;
      window.webContents.reload();
    }
  });
  window.on('closed', () => { senders.delete(senderId); queueReconcile(); });
  window.loadURL(uiUrl).catch(error => {
    if (!window.isDestroyed()) {
      console.error(error);
      window.destroy();
    }
  });
  return context;
}

function ensureNote(note) {
  if (notes.has(note.id)) return notes.get(note.id);
  const context = createWindow('note', {
    ...geometry(note), title: displayName(note), skipTaskbar: true,
    transparent: true, backgroundColor: '#00000000', hasShadow: false,
    resizable: false, minimizable: false, maximizable: false, fullscreenable: false
  }, note);
  notes.set(note.id, context);
  if (linux) {
    context.window.on('show', () => x11.setBelow(context.window, true));
    context.window.on('blur', () => x11.setBelow(context.window, true));
    context.window.on('close', event => {
      if (quitting) return;
      event.preventDefault();
      hideNote(note, false);
    });
  }
  context.window.on('focus', queueReconcile);
  context.window.on('blur', queueReconcile);
  context.window.on('minimize', queueReconcile);
  context.window.on('restore', queueReconcile);
  context.window.on('closed', () => { notes.delete(note.id); });
  return context;
}

function desktopHandles() {
  const handles = new Set();
  for (const { window } of notes.values()) if (!window.isDestroyed()) handles.add(native.handleOf(window));
  if (inspector && !inspector.isDestroyed()) handles.add(native.handleOf(inspector));
  return handles;
}

function queueReconcile() {
  if (quitting || renderSyncQueued) return;
  renderSyncQueued = true;
  setImmediate(() => {
    renderSyncQueued = false;
    if (!quitting) reconcile();
  });
}

function desktopForeground() {
  if (linux) return 'desktop';
  // The tray's menu is a temporary foreground window. Keep the state of its owner.
  return native.foregroundKind(desktopHandles(), foreground);
}

function reconcile() {
  foreground = desktopForeground();
  if (!shouldShow()) {
    closeInspector();
    stopDrag(false);
    for (const { window } of notes.values())
      if (!window.isDestroyed() && (window.isVisible() || (!linux && native.visible(window)))) window.hide();
    return;
  }
  for (const note of store.notes.values()) {
    if (!noteIsOnDesktop(note)) continue;
    const context = ensureNote(note);
    const window = context.window;
    if (!context.ready || window.isDestroyed()) continue;
    if (linux) {
      if (!window.isVisible()) window.showInactive();
      if (context.reveal) {
        // A newly requested note may be covered by another application.
        context.reveal = false;
        x11.setBelow(window, false);
        window.focus();
        // GNOME may deny focus to a background application. In that case
        // there will be no blur event to restore the desktop layer.
        setTimeout(() => {
          if (!quitting && !window.isDestroyed() && !window.isFocused()) x11.setBelow(window, true);
        }, 500);
        if (pendingFocus === note.id) {
          pendingFocus = undefined;
          update(window, { focusTitle: true });
        }
      }
      continue;
    }
    const needsShow = !window.isVisible() || !native.visible(window);
    if (!window.isVisible()) window.showInactive();
    // Explorer can minimize or cloak a HWND while Chromium still considers it shown.
    if (!native.visible(window)) native.restoreInactive(window);
    if (needsShow) native.raiseInactive(window);
    if (foreground === 'desktop') native.revealPastExplorer(window);
    if (pendingFocus === note.id && native.visible(window)) {
      pendingFocus = undefined;
      window.focus();
      update(window, { focusTitle: true });
    }
  }
}

function showOnDesktop(note, focusTitle = false) {
  hiddenAll = false;
  note.hidden = false;
  save();
  if (focusTitle) pendingFocus = note.id;
  const context = ensureNote(note);
  if (linux) context.reveal = true;
  // Decide while the panel is still foreground. Hide it after asking Explorer to
  // show the desktop, so closing the panel cannot reverse an existing Win+D state.
  const mustReveal = desktopForeground() === 'application';
  if (mustReveal) native.showDesktopShortcut();
  if (panel?.isVisible()) panel.hide();
  refreshTray();
  queueReconcile();
}

function addNote(values, show = true) {
  const note = store.create({ bounds: findPlacement(), ...values });
  save(note);
  refreshPanel();
  refreshTray();
  if (show) showOnDesktop(note, !values?.title);
  return note;
}

function newNote(anchor) {
  const anchorWindow = anchor && notes.get(anchor.id)?.window;
  const frame = anchorWindow && !anchorWindow.isDestroyed() ? anchorWindow.getBounds() : null;
  const area = frame ? workFor(frame) : screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const width = 301;
  const height = 250;
  const offset = 22;
  const shift = (origin, size, end) => origin + offset + size <= end ? origin + offset : origin - offset;
  const x = frame ? shift(frame.x, width, area.x + area.width) : area.x;
  const y = frame ? shift(frame.y, height, area.y + area.height) : area.y;
  closeInspector();
  return addNote({ bounds: fit({ x, y, width, height }, area) });
}

function trashNote(note, expectedBlank) {
  const context = notes.get(note.id);
  if (context?.ready && !context.window.isDestroyed() && !context.window.webContents.isDestroyed()) {
    update(context.window, { trashRequested: true, expectedBlank });
  } else finishTrashNote(note, expectedBlank);
}

function finishTrashNote(note, expectedBlank) {
  const blank = isBlank(note);
  if (typeof expectedBlank === 'boolean' && expectedBlank !== blank) {
    if (inspector && !inspector.isDestroyed() && senders.get(inspector.webContents.id)?.note?.id === note.id) {
      update(inspector, { trashStatus: blank });
    }
    return;
  }
  hideNote(note, true);
}

function hideNote(note, archived) {
  if (archived) store.trash(note);
  else note.hidden = true;
  if (pendingFocus === note.id) pendingFocus = undefined;
  closeInspector();
  const context = notes.get(note.id);
  if (context && !context.window.isDestroyed()) context.window.destroy();
  save();
  refreshPanel();
  refreshTray();
}

function toggleFold(context) {
  const { note, window } = context;
  closeInspector();
  note.folded = !note.folded;
  window.setBounds(geometry(note));
  update(window, { note });
  save();
  refreshPanel();
}

function openPanel(view = 'library') {
  closeInspector();
  if (!panel || panel.isDestroyed()) {
    const context = createWindow('panel', {
      width: 620, height: 560, minWidth: 395, minHeight: 415,
      backgroundColor: '#fcfdfb', title: 'MagTion'
    });
    panel = context.window;
    context.view = view;
    panel.on('closed', () => { panel = undefined; });
    panel.on('focus', queueReconcile);
    panel.on('blur', queueReconcile);
  } else {
    const context = senders.get(panel.webContents.id);
    context.view = view;
    if (context.ready) { panel.show(); panel.focus(); }
    update(panel, { view, startup: getStartup() });
    refreshPanel();
  }
}

function openInspector(context, confirmDelete) {
  if (!confirmDelete && inspector && !inspector.isDestroyed() && senders.get(inspector.webContents.id)?.note?.id === context.note.id) {
    closeInspector();
    return;
  }
  closeInspector();
  const origin = context.window.getBounds();
  const bounds = fit({ x: origin.x + origin.width - 264, y: origin.y + 48, width: 264, height: linux ? 436 : 388 },
    workFor(origin), 120, 100);
  const next = createWindow('appearance', {
    ...bounds, resizable: false, skipTaskbar: true, hasShadow: true,
    backgroundColor: '#fcfdfb', title: '便签外观', parent: context.window
  }, context.note);
  next.confirmDelete = confirmDelete;
  inspector = next.window;
  inspector.on('closed', () => {
    if (inspector === next.window) inspector = undefined;
  });
}

function closeInspector() {
  if (inspector && !inspector.isDestroyed()) inspector.destroy();
  inspector = undefined;
}

function wallpaperInfo(context) {
  if (!context.note?.appearance.frosted || context.note.appearance.opacity === 100) return null;
  if (!wallpaper || Date.now() > wallpaper.expires) {
    try {
      const file = native.wallpaperPath();
      const image = file && nativeImage.createFromPath(file);
      const sourceSize = image && !image.isEmpty() ? image.getSize() : null;
      wallpaper = {
        expires: Date.now() + 45000,
        image: sourceSize ? image.resize({ width: Math.min(720, sourceSize.width) }).toDataURL() : '',
        size: sourceSize
      };
    } catch { wallpaper = { expires: Date.now() + 45000, image: '' }; }
  }
  if (!wallpaper.image) return null;
  const source = context.window.getBounds();
  const display = screen.getDisplayMatching(source).bounds;
  const scale = Math.max(display.width / wallpaper.size.width, display.height / wallpaper.size.height);
  const width = Math.round(wallpaper.size.width * scale);
  const height = Math.round(wallpaper.size.height * scale);
  return { url: wallpaper.image, width, height,
    x: Math.round(display.x - source.x - (width - display.width) / 2),
    y: Math.round(display.y - source.y - (height - display.height) / 2) };
}

function applyAppearance(note, values) {
  const previouslyFrosted = note.appearance.frosted && note.appearance.opacity < 100;
  note.appearance = appearance({ ...note.appearance, ...values });
  save();
  const context = notes.get(note.id);
  if (context && !context.window.isDestroyed()) {
    if (note.folded) context.window.setBounds(geometry(note));
    const patch = { appearance: note.appearance };
    if (previouslyFrosted !== (note.appearance.frosted && note.appearance.opacity < 100))
      patch.wallpaper = wallpaperInfo(context);
    update(context.window, patch);
  }
  refreshPanel();
}

function refreshTray() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: hotkey ? '新建便签    Ctrl+Alt+N' : '新建便签', click: () => newNote() },
    { label: '所有便签', click: () => openPanel() },
    { label: '导入 Markdown…', click: () => importMarkdown() },
    { label: hiddenAll ? '恢复显示便签' : '暂时隐藏全部', click: () => {
      hiddenAll = !hiddenAll; refreshTray(); queueReconcile();
    } },
    { type: 'separator' },
    ...(linux ? [{ label: '开机自启动', type: 'checkbox', checked: getStartup(),
      click: item => setStartup(item.checked) }] : []),
    { label: '设置', click: () => openPanel('settings') },
    { label: '退出 MagTion', click: () => app.quit() }
  ]));
}

function readMarkdown(file) {
  const bytes = fs.readFileSync(file);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString('utf16le');
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be', { fatal: true }).decode(bytes);
  return new TextDecoder('utf8', { fatal: true }).decode(bytes);
}

function ownerOf(window) { return window && !window.isDestroyed() && window.isVisible() ? [window] : []; }

async function importMarkdown(owner) {
  const picked = await dialog.showOpenDialog(...ownerOf(owner), {
    title: '导入 Markdown', properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Markdown', extensions: ['md', 'markdown', 'mdown'] }, { name: '所有文件', extensions: ['*'] }]
  });
  if (picked.canceled) return;
  let last;
  const skipped = [];
  for (const file of picked.filePaths) {
    try { last = addNote({ title: path.parse(file).name, body: readMarkdown(file) }, false); }
    catch { skipped.push(path.basename(file)); }
  }
  if (skipped.length) dialog.showErrorBox('部分文件无法读取', skipped.join('\n'));
  if (last && !owner) showOnDesktop(last);
  else if (last && linux) queueReconcile();
}

async function exportMarkdown(note, owner) {
  const stem = displayName(note).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[ .]+$/, '') || '便签';
  const picked = await dialog.showSaveDialog(...ownerOf(owner), {
    title: '导出 Markdown', defaultPath: stem + '.md', filters: [{ name: 'Markdown', extensions: ['md'] }]
  });
  if (picked.canceled || !picked.filePath) return;
  if (path.resolve(picked.filePath).toLowerCase().startsWith(dataDir.toLowerCase() + path.sep)) {
    dialog.showErrorBox('请选择其他目录', '请保存到 MagTion 数据目录之外的位置。');
    return;
  }
  try { await fs.promises.writeFile(picked.filePath, note.body); }
  catch (error) { dialog.showErrorBox('导出失败', error.message); }
}

async function importOld(owner) {
  const picked = await dialog.showOpenDialog(...ownerOf(owner), {
    title: '选择旧版程序的 data 目录', properties: ['openDirectory']
  });
  if (picked.canceled) return;
  try {
    const count = loadOld(picked.filePaths[0]);
    save();
    updateNoteFont();
    updateTheme();
    refreshPanel();
    refreshTray();
    queueReconcile();
    return { message: count ? '已导入 ' + count + ' 张便签' : '目录里的便签已导入' };
  } catch (error) { return { message: error.message }; }
}

function loadOld(directory) {
  return store.importLibrary(directory, linux ? undefined : bounds => screen.screenToDipRect(null, bounds));
}

function allowContext(event) {
  const context = senders.get(event.sender.id);
  if (!context || event.senderFrame?.url !== uiUrl || event.senderFrame !== event.sender.mainFrame)
    throw new Error('Unexpected renderer');
  return context;
}

ipcMain.handle('magtion:init', event => {
  const context = allowContext(event);
  if (context.kind === 'note') return { kind: 'note', note: context.note, wallpaper: wallpaperInfo(context), noteFont: store.preferences.noteFont, theme: store.preferences.theme };
  if (context.kind === 'appearance') return {
    kind: 'appearance', note: context.note, confirmDelete: context.confirmDelete, theme: store.preferences.theme, linux
  };
  return { kind: 'panel', view: context.view, library: library(), preferences: store.preferences,
    startup: getStartup(), startupAvailable: linux || app.isPackaged, linux, dataDir, activeHotkey: hotkey, fontFamilies: native.fontFamilies() };
});

ipcMain.handle('magtion:action', async (event, action, values) => {
  const context = allowContext(event);
  const { kind, window, note } = context;
  if (action === 'ready') {
    context.ready = true;
    update(window, { theme: store.preferences.theme });
    if (kind === 'note') {
      update(window, { noteFont: store.preferences.noteFont });
      queueReconcile();
    }
    else { window.show(); window.focus(); }
    return;
  }
  if (action === 'open-link') {
    try {
      const uri = new URL(values);
      if (['https:', 'http:', 'mailto:'].includes(uri.protocol)) await shell.openExternal(uri.href);
    } catch { /* malformed links remain ordinary text */ }
    return;
  }
  if (action === 'close' && kind !== 'note') {
    if (kind === 'panel') window.hide();
    else window.destroy();
    return;
  }
  if (action === 'new') { newNote(note); return; }
  if (kind === 'note') {
    if (action === 'body' && typeof values === 'string') { note.body = values; save(note); refreshPanel(); }
    if (action === 'title' && typeof values === 'string') {
      note.title = values.slice(0, 120); window.setTitle(displayName(note)); save(); refreshPanel();
    }
    if (action === 'fold') toggleFold(context);
    if (action === 'hide') hideNote(note, false);
    if (action === 'export') await exportMarkdown(note, window);
    if (action === 'trash') finishTrashNote(note, values);
    if (action === 'appearance') openInspector(context, values?.confirmDelete === true);
    if (action === 'paste') return clipboard.readText();
    return;
  }
  if (kind === 'appearance') {
    if (linux && action === 'library') openPanel();
    if (action === 'style') applyAppearance(note, values);
    if (action === 'hide') hideNote(note, false);
    if (action === 'trash-status') return isBlank(note);
    if (action === 'trash-confirm' && typeof values === 'boolean') {
      trashNote(note, values);
      return true;
    }
    if (action === 'export') await exportMarkdown(note, window);
    return;
  }
  if (action === 'import') await importMarkdown(window);
  if (action === 'import-old') return importOld(window);
  if (action === 'open-data') await shell.openPath(dataDir);
  if (action === 'preferences') {
    store.preferences.appearance = appearance({ ...store.preferences.appearance, ...values?.appearance });
    if (typeof values?.snap === 'boolean') store.preferences.snap = values.snap;
    if (typeof values?.noteFont === 'string' && values.noteFont.trim() !== store.preferences.noteFont) {
      store.preferences.noteFont = values.noteFont.trim();
      updateNoteFont();
    }
    if (['light', 'dark', 'system'].includes(values?.theme) && values.theme !== store.preferences.theme) {
      store.preferences.theme = values.theme;
      updateTheme();
    }
    save();
  }
  if (linux && action === 'quit') app.quit();
  if (action === 'startup' && typeof values === 'boolean') setStartup(values);
  const selected = store.notes.get(values?.id);
  if (!selected) return;
  if (action === 'locate' && !selected.archived) showOnDesktop(selected);
  if (action === 'trash') trashNote(selected);
  if (action === 'export') await exportMarkdown(selected, window);
  if (action === 'restore') {
    selected.archived = false;
    save();
    refreshPanel();
    refreshTray();
    queueReconcile();
  }
});

function resizeBounds(start, edge, dx, dy, area) {
  const right = start.x + start.width;
  const bottom = start.y + start.height;
  const x = edge.includes('w') ? Math.min(right - 184, Math.max(area.x, start.x + dx)) : start.x;
  const y = edge.includes('n') ? Math.min(bottom - 104, Math.max(area.y, start.y + dy)) : start.y;
  const r = edge.includes('e') ? Math.max(x + 184, Math.min(area.x + area.width, right + dx)) : right;
  const b = edge.includes('s') ? Math.max(y + 104, Math.min(area.y + area.height, bottom + dy)) : bottom;
  return { x, y, width: r - x, height: b - y };
}

function moveDrag() {
  const { point, starting, context, edge, area, last } = dragState;
  const { window, note } = context;
  if (window.isDestroyed()) return stopDrag(false);
  const here = screen.getCursorScreenPoint();
  const dx = here.x - point.x;
  const dy = here.y - point.y;
  if (last?.x === here.x && last?.y === here.y) return;
  dragState.last = here;
  const bounds = edge === 'move'
    ? fit({ ...starting, x: starting.x + dx, y: starting.y + dy },
      screen.getDisplayNearestPoint(here).workArea, 184, note.folded ? 44 : 104)
    : resizeBounds(starting, edge, dx, dy, area);
  window.setBounds(bounds);
}

function stopDrag(commit) {
  if (!dragState) return;
  const { timer, context, edge } = dragState;
  clearInterval(timer);
  dragState = undefined;
  const { note, window } = context;
  if (window.isDestroyed() || quitting) return;
  let bounds = window.getBounds();
  if (commit && edge === 'move' && store.preferences.snap) {
    bounds = fit({ ...bounds, x: Math.round(bounds.x / 8) * 8, y: Math.round(bounds.y / 8) * 8 }, workFor(bounds), 184, note.folded ? 44 : 104);
    window.setBounds(bounds);
  }
  note.bounds = note.folded ? { ...bounds, height: note.bounds.height } : bounds;
  update(window, { wallpaper: wallpaperInfo(context) });
  save();
}

ipcMain.on('magtion:drag', (event, phase, detail) => {
  const context = allowContext(event);
  if (context.kind !== 'note') return;
  if (phase === 'end' && dragState?.context === context) { moveDrag(); stopDrag(true); return; }
  if (phase !== 'start' || dragState) return;
  const edge = detail?.edge;
  if (!['move', 'n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se'].includes(edge) || context.note.folded && edge !== 'move') return;
  closeInspector();
  const point = screen.getCursorScreenPoint();
  const starting = context.window.getBounds();
  const area = workFor(starting);
  dragState = { context, point, starting, edge, area, timer: setInterval(moveDrag, 15) };
});

async function setup() {
  if (linux) {
    x11 = native.openDisplay();
    process.on('SIGINT', () => app.quit());
    process.on('SIGTERM', () => app.quit());
    app.on('will-quit', () => x11.close());
  }
  store = new Store(dataDir);
  if (!linux && !store.firstRun && store.version !== 2) {
    for (const note of store.notes.values())
      if (note.bounds) note.bounds = screen.screenToDipRect(null, note.bounds);
    store.mark();
    await safeFlush();
  }
  if (store.firstRun && !store.notes.size && !smoke) {
    const sibling = path.join(appDir, '..', 'MagTion-0.1.0-win-x64', 'data');
    const fromWorkspace = path.join(appDir, 'artifacts', 'MagTion-0.1.0-win-x64', 'data');
    for (const candidate of linux ? [] : [sibling, fromWorkspace]) {
      if (!fs.existsSync(path.join(candidate, 'state.json'))) continue;
      try { loadOld(candidate); break; } catch (error) { console.error(error.message); }
    }
    if (!store.notes.size)
      store.create({ title: '随手记', bounds: findPlacement(), body: '## 写点什么\n\n点击正文就能输入 **Markdown**。右键可以查看源码，右键点击表格可以调整行列数。' });
    await safeFlush();
  }

  const icon = nativeImage.createFromPath(iconPath);
  tray = new Tray(linux ? icon.resize({ width: 24 }) : icon);
  tray.setToolTip('MagTion 桌面便签');
  tray.on('click', () => openPanel());
  hotkey = globalShortcut.register('Control+Alt+N', () => {
    const active = BrowserWindow.getFocusedWindow();
    const context = active && senders.get(active.webContents.id);
    newNote(context?.note);
  });
  refreshTray();
  if (!linux) {
    try { disposeWatcher = native.watchForeground(queueReconcile); }
    catch (error) { console.error('Foreground event subscription:', error.message); }
    fallback = setInterval(queueReconcile, 160);
  }
  const displayChanged = () => {
    wallpaper = undefined;
    for (const context of notes.values()) {
      context.window.setBounds(geometry(context.note));
      update(context.window, { wallpaper: wallpaperInfo(context) });
    }
    queueReconcile();
  };
  for (const event of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(event, displayChanged);
  reconcile();
  if (linux && !smoke && !process.argv.includes('--autostart')) openPanel();
  if (smoke) require(linux ? '../tests/electron/linux-smoke.cjs' : '../tests/electron/smoke.cjs')({ app, BrowserWindow, notes, store, addNote, openPanel,
    getPanel: () => panel, getInspector: () => inspector, native, queueReconcile, showOnDesktop, resizeBounds });
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', (_, argv) => {
    if (store && !(linux && argv.includes('--autostart'))) openPanel();
  });
  app.on('window-all-closed', () => {});
  app.whenReady().then(setup).catch(error => {
    if (smoke) console.error(error);
    else dialog.showErrorBox('MagTion 启动失败', error.stack || error.message);
    app.exit(1);
  });
}

app.on('before-quit', event => {
  if (quittingFlushed) return;
  event.preventDefault();
  if (quitting) return;
  quitting = true;
  clearTimeout(saveTimer);
  clearInterval(fallback);
  stopDrag(false);
  disposeWatcher?.();
  globalShortcut.unregisterAll();
  safeFlush().finally(() => {
    quittingFlushed = true;
    tray?.destroy();
    app.quit();
  });
});
