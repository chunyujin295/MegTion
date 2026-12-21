'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Exec is parsed twice, first as a desktop-entry string and then as arguments.
// No shell is involved. A literal percent must survive field-code expansion.
function quoteArgument(value) {
  if (/[\r\n\0]/.test(value)) throw new Error('启动路径含有不支持的字符。');
  const quoted = value.replace(/["`$\\]/g, char => '\\' + char);
  return '"' + quoted.replaceAll('\\', '\\\\').replaceAll('%', '%%') + '"';
}

function autostart(configHome, command) {
  const directory = path.join(configHome, 'autostart');
  const file = path.join(directory, 'magtion.desktop');
  const marker = 'X-MagTion-Autostart=true';

  function read() {
    try { return fs.readFileSync(file, 'utf8'); }
    catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  function enabled() {
    const entry = read();
    return !!entry && entry.split(/\r?\n/).includes(marker) &&
      !/^(Hidden=true|X-GNOME-Autostart-enabled=false)\s*$/mi.test(entry);
  }

  function setEnabled(enable) {
    const current = read();
    if (current !== null && !current.split(/\r?\n/).includes(marker))
      throw new Error('已有其他程序创建的启动项，请先检查 ' + file);
    if (!enable) {
      if (current !== null) fs.unlinkSync(file);
      return;
    }
    const contents = [
      '[Desktop Entry]', 'Type=Application', 'Name=MagTion', 'Comment=MagTion 桌面便签',
      'Exec=' + command.map(quoteArgument).join(' ') + ' --autostart',
      // Skip this user preference while the package is uninstalled.
      'TryExec=' + command[0].replaceAll('\\', '\\\\'),
      'Terminal=false', 'StartupNotify=false', 'X-GNOME-Autostart-enabled=true', marker, ''
    ].join('\n');
    fs.mkdirSync(directory, { recursive: true });
    const temporary = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(temporary, contents, { mode: 0o600, flag: 'wx' });
    try { fs.renameSync(temporary, file); }
    catch (error) { fs.unlinkSync(temporary); throw error; }
  }

  return { enabled, setEnabled };
}

module.exports = { autostart };
