'use strict';

const { execFileSync } = require('node:child_process');
const { fileURLToPath } = require('node:url');
const koffi = require('koffi');

function fontFamilies() {
  try {
    const names = execFileSync('fc-list', ['--format=%{family}\n'], { encoding: 'utf8', timeout: 2000 });
    return [...new Set(names.split(/[,\n]/).map(name => name.trim()).filter(Boolean))];
  } catch { return []; }
}

function wallpaperPath() {
  const setting = (schema, key) => execFileSync('gsettings', ['get', 'org.gnome.desktop.' + schema, key],
    { encoding: 'utf8', timeout: 1000 }).trim().replace(/^'|'$/g, '');
  try {
    const dark = setting('interface', 'color-scheme') === 'prefer-dark';
    const uri = setting('background', dark ? 'picture-uri-dark' : 'picture-uri');
    return uri.startsWith('file:') ? fileURLToPath(uri) : '';
  } catch { return ''; }
}

// XWayland exposes the same EWMH stacking hints as an X11 session. Only
// the window manager can change _NET_WM_STATE after a window is mapped.
function openDisplay() {
  const x11 = koffi.load('libX11.so.6');
  const open = x11.func('void *XOpenDisplay(const char *name)');
  const close = x11.func('int XCloseDisplay(void *display)');
  const rootWindow = x11.func('unsigned long XDefaultRootWindow(void *display)');
  const intern = x11.func('unsigned long XInternAtom(void *display, const char *name, int only_if_exists)');
  const send = x11.func('int XSendEvent(void *display, unsigned long target, int propagate, long mask, void *event)');
  const flush = x11.func('int XFlush(void *display)');
  const clientMessage = koffi.struct({
    type: 'int', serial: 'unsigned long', send_event: 'int', display: 'void *',
    window: 'unsigned long', message_type: 'unsigned long', format: 'int', data: koffi.array('long', 5)
  });
  const display = open(null);
  if (!display) throw new Error('无法连接 X11，请确认已启用 XWayland。');
  const root = rootWindow(display);
  const state = intern(display, '_NET_WM_STATE', 0);
  const below = intern(display, '_NET_WM_STATE_BELOW', 0);
  const mask = (1 << 19) | (1 << 20); // SubstructureNotifyMask | SubstructureRedirectMask
  return {
    setBelow(window, enabled) {
      const event = Buffer.alloc(24 * koffi.sizeof('long')); // XEvent union
      koffi.encode(event, clientMessage, {
        type: 33, display, window: window.getNativeWindowHandle().readUInt32LE(),
        message_type: state, format: 32, data: [enabled ? 1 : 0, below, 0, 1, 0]
      });
      send(display, root, 0, mask, event);
      flush(display);
    },
    close: () => close(display)
  };
}

module.exports = { openDisplay, fontFamilies, wallpaperPath };
