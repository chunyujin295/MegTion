'use strict';

const koffi = require('koffi');
const user32 = koffi.load('user32.dll');
const dwmapi = koffi.load('dwmapi.dll');
const gdi32 = koffi.load('gdi32.dll');
const getForeground = user32.func('uintptr_t GetForegroundWindow()');
const getDesktop = user32.func('uintptr_t GetDesktopWindow()');
const getShell = user32.func('uintptr_t GetShellWindow()');
const getAncestor = user32.func('uintptr_t GetAncestor(uintptr_t window, unsigned int flags)');
const getWindow = user32.func('uintptr_t GetWindow(uintptr_t window, unsigned int command)');
const isVisible = user32.func('bool IsWindowVisible(uintptr_t window)');
const isIconic = user32.func('bool IsIconic(uintptr_t window)');
const getClassName = user32.func('int GetClassNameW(uintptr_t window, void *text, int size)');
const getPid = user32.func('uint32_t GetWindowThreadProcessId(uintptr_t window, void *pid)');
const getCloaked = dwmapi.func('int DwmGetWindowAttribute(uintptr_t window, uint32_t attribute, void *data, uint32_t size)');
const showWindow = user32.func('bool ShowWindow(uintptr_t window, int command)');
const setForeground = user32.func('bool SetForegroundWindow(uintptr_t window)');
const setWindowPos = user32.func('bool SetWindowPos(uintptr_t window, uintptr_t after, int x, int y, int w, int h, uint32_t flags)');
const getWindowRect = user32.func('bool GetWindowRect(uintptr_t window, void *rect)');
const Point = koffi.struct('MagTionPoint', { x: 'long', y: 'long' });
const windowFromPoint = user32.func('uintptr_t WindowFromPoint(MagTionPoint point)');
const sendInput = user32.func('uint32_t SendInput(uint32_t count, void *input, int size)');
const getWallpaper = user32.func('bool SystemParametersInfoW(uint32_t action, uint32_t length, void *value, uint32_t flags)');
const WinEvent = koffi.proto('void __stdcall WinEvent(uintptr_t hook, uint32_t event, uintptr_t window, int object, int child, uint32_t thread, uint32_t time)');
const onWinEvent = user32.func('uintptr_t SetWinEventHook(uint32_t first, uint32_t last, uintptr_t module, WinEvent *callback, uint32_t pid, uint32_t tid, uint32_t flags)');
const unhookWinEvent = user32.func('bool UnhookWinEvent(uintptr_t hook)');
const LogFont = koffi.struct('MagTionLogFont', {
  height: 'long', width: 'long', escapement: 'long', orientation: 'long', weight: 'long',
  italic: 'uint8_t', underline: 'uint8_t', strikeOut: 'uint8_t', charSet: 'uint8_t',
  outPrecision: 'uint8_t', clipPrecision: 'uint8_t', quality: 'uint8_t', pitchAndFamily: 'uint8_t',
  faceName: koffi.array('char16_t', 32)
});
const FontEnum = koffi.proto('int __stdcall MagTionFontEnum(MagTionLogFont *font, void *metrics, uint32_t type, intptr_t data)');
const enumFontFamilies = gdi32.func('int EnumFontFamiliesExW(uintptr_t dc, MagTionLogFont *query, MagTionFontEnum *callback, intptr_t data, uint32_t flags)');
const getDeviceContext = user32.func('uintptr_t GetDC(uintptr_t window)');
const releaseDeviceContext = user32.func('int ReleaseDC(uintptr_t window, uintptr_t dc)');

const classBuffer = Buffer.alloc(512);
const dword = Buffer.alloc(4);
const desktopClasses = new Set(['Progman', 'WorkerW', 'SHELLDLL_DefView', 'SysListView32']);
const taskbarClasses = new Set(['Shell_TrayWnd', 'Shell_SecondaryTrayWnd', 'NotifyIconOverflowWindow', 'TopLevelWindowForOverflowXamlIsland', '#32768']);
const toHandle = value => BigInt(value ?? 0);
const handleOf = window => window.getNativeWindowHandle().readBigUInt64LE();

function classOf(window) {
  const length = getClassName(window, classBuffer, classBuffer.length / 2);
  return classBuffer.toString('utf16le', 0, length * 2);
}

function processOf(window) {
  dword.fill(0);
  getPid(window, dword);
  return dword.readUInt32LE();
}

function foregroundKind(notes, previous = 'application') {
  const active = toHandle(getForeground());
  if (!active) return 'desktop';
  const root = toHandle(getAncestor(active, 2)) || active;
  const owner = toHandle(getWindow(root, 4));
  if (notes.has(root) || notes.has(owner)) return 'note';
  const shell = toHandle(getShell());
  if (root === shell || root === toHandle(getDesktop())) return 'desktop';
  const rootClass = classOf(root);
  const pid = processOf(root);
  if (taskbarClasses.has(rootClass) && (pid === process.pid || !shell || pid === processOf(shell))) return previous;
  if (shell && pid === processOf(shell) && desktopClasses.has(rootClass)) return 'desktop';
  if (!isVisible(root) || isIconic(root)) return 'desktop';
  dword.fill(0);
  if (getCloaked(root, 14, dword, 4) === 0 && dword.readUInt32LE() !== 0) return 'desktop';
  return 'application';
}

function watchForeground(callback) {
  let update;
  const listener = koffi.register(() => {
    if (update) return;
    update = setImmediate(() => { update = null; callback(); });
  }, koffi.pointer(WinEvent));
  const hooks = [3, 0x16, 0x17, 0x20].map(event => onWinEvent(event, event, 0, listener, 0, 0, 0));
  return () => {
    if (update) clearImmediate(update);
    for (const hook of hooks) if (hook) unhookWinEvent(hook);
    koffi.unregister(listener);
  };
}

function showDesktopShortcut() {
  const inputs = Buffer.alloc(4 * 40);
  for (const [index, [key, flags]] of [[0x5b, 0], [0x44, 0], [0x44, 2], [0x5b, 2]].entries()) {
    const offset = index * 40;
    inputs.writeUInt32LE(1, offset);
    inputs.writeUInt16LE(key, offset + 8);
    inputs.writeUInt32LE(flags, offset + 12);
  }
  return sendInput(4, inputs, 40) === 4;
}

function wallpaperPath() {
  const buffer = Buffer.alloc(65536);
  return getWallpaper(0x73, buffer.length / 2, buffer, 0)
    ? buffer.toString('utf16le').split('\0', 1)[0] : '';
}

function fontFamilies() {
  const dc = getDeviceContext(0);
  if (!dc) return [];
  const families = new Set();
  try {
    enumFontFamilies(dc, { charSet: 1 }, font => {
      const name = koffi.decode(font, LogFont).faceName.trim();
      if (name && !name.startsWith('@')) families.add(name);
      return 1;
    }, 0, 0);
    return [...families];
  } finally {
    releaseDeviceContext(0, dc);
  }
}

const rectBuffer = Buffer.alloc(16);
const positionFlags = 0x0013; // SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE
const topmost = BigInt.asUintN(64, -1n);
const notTopmost = BigInt.asUintN(64, -2n);

function revealPastExplorer(window) {
  const hwnd = handleOf(window);
  if (!getWindowRect(hwnd, rectBuffer)) return;
  const x = rectBuffer.readInt32LE(0) + 28;
  const y = rectBuffer.readInt32LE(4) + 33;
  const hit = toHandle(windowFromPoint({ x, y }));
  const hitRoot = toHandle(getAncestor(hit, 2)) || hit;
  const shell = toHandle(getShell());
  if (!shell || !hitRoot || (hitRoot !== shell &&
      (!desktopClasses.has(classOf(hitRoot)) || processOf(hitRoot) !== processOf(shell)))) return;
  // Show Desktop can leave a shown window under Explorer even after HWND_TOP.
  // Reset its z-order band together, without activation or a persistent topmost flag.
  setWindowPos(hwnd, topmost, 0, 0, 0, 0, positionFlags);
  setWindowPos(hwnd, notTopmost, 0, 0, 0, 0, positionFlags);
}

module.exports = {
  foregroundKind, watchForeground, showDesktopShortcut, wallpaperPath, fontFamilies, handleOf, revealPastExplorer,
  foregroundHandle: () => toHandle(getForeground()), shellHandle: () => toHandle(getShell()), classOf, setForeground,
  raiseInactive: window => setWindowPos(handleOf(window), 0, 0, 0, 0, 0, positionFlags),
  visible: window => isVisible(handleOf(window)) && !isIconic(handleOf(window)),
  restoreInactive: window => showWindow(handleOf(window), 4)
};
