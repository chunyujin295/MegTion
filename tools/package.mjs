import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { rcedit } from 'rcedit';

const require = createRequire(import.meta.url);
const linux = process.platform === 'linux';
if ((!linux && process.platform !== 'win32') || process.arch !== 'x64') throw new Error('打包入口适用于 Windows x64 和 Linux x64。');
const { name, productName, version, main } = require('../package.json');
const folder = productName + '-' + version + (linux ? '-linux-x64' : '-win-x64');
const portable = resolve('artifacts', folder);
// Package from a clean tree so files added to a previous local build are never shipped.
const staging = linux ? mkdtempSync(join(tmpdir(), 'magtion-build-')) : null;
if (staging) process.on('exit', () => rmSync(staging, { recursive: true, force: true }));
const target = linux ? join(staging, folder) : portable;
const binary = linux ? 'electron' : 'electron.exe';
const appBinary = linux ? name + '-bin' : productName + '.exe';
const payload = join(target, 'resources', 'app');
const source = dirname(require('electron'));
const entries = readdirSync(source);
mkdirSync(target, { recursive: true });
for (const entry of entries) {
  if (entry === binary) continue;
  cpSync(join(source, entry), join(target, entry), { recursive: true, force: true });
}
const executable = join(target, appBinary);
copyFileSync(join(source, binary), executable);
if (!linux) await rcedit(executable, {
  icon: resolve('dist/MagTion.ico'), 'file-version': version, 'product-version': version,
  'version-string': { 'ProductName': productName, 'FileDescription': 'MagTion 桌面便签', 'OriginalFilename': 'MagTion.exe' }
});
mkdirSync(payload, { recursive: true });
for (const entry of ['desktop', 'dist']) {
  cpSync(resolve(entry), join(payload, entry), {
    recursive: true, filter: filename => entry !== 'desktop' || !filename.startsWith(resolve('desktop/ui'))
  });
}
writeFileSync(join(payload, 'package.json'), JSON.stringify({ name, version, productName, main }));
for (const dependency of ['koffi', '@koromix/koffi-' + process.platform + '-x64']) {
  cpSync(resolve('node_modules', dependency), join(payload, 'node_modules', dependency), { recursive: true });
}
copyFileSync('README.md', join(target, 'README.md'));

const notices = join(target, 'third-party-licenses');
mkdirSync(notices, { recursive: true });
for (const outer of readdirSync('node_modules', { withFileTypes: true })) {
  if (!outer.isDirectory() || outer.name.startsWith('.') || ['electron', 'rcedit'].includes(outer.name)) continue;
  const publicRoot = join('node_modules', outer.name);
  const candidates = outer.name.startsWith('@')
    ? readdirSync(publicRoot, { withFileTypes: true }).filter(item => item.isDirectory()).map(item => join(publicRoot, item.name))
    : [publicRoot];
  for (const current of candidates) {
    const pkg = join(current, 'package.json');
    if (!existsSync(pkg)) continue;
    const label = require(resolve(pkg)).name?.replace(/^@/, '').replaceAll('/', '-');
    if (!label) continue;
    for (const file of readdirSync(current, { withFileTypes: true })) {
      if (file.isFile() && /^(?:license|copying|notice)(?:[.-].*)?$/i.test(file.name))
        copyFileSync(join(current, file.name), join(notices, label + '-' + file.name));
    }
  }
}

const archive = portable + (linux ? '.tar.gz' : '.zip');
const artifactEntries = [...entries.filter(entry => entry !== binary), appBinary,
  'README.md', 'third-party-licenses'];
if (linux) {
  const launcher = join(target, productName);
  writeFileSync(launcher, `#!/bin/sh
exec "$(dirname "$(readlink -f "$0")")/${appBinary}" --ozone-platform=x11 "$@"
`, { mode: 0o755 });
  mkdirSync(dirname(portable), { recursive: true });
  const debOnly = process.argv.includes('--deb');
  if (!debOnly) {
    cpSync(target, portable, { recursive: true });
    const tar = spawnSync('tar', ['-czf', archive, '-C', staging, folder], { stdio: 'inherit' });
    if (tar.status !== 0) throw new Error(tar.error?.message || '压缩便携版失败。');
    console.log(archive);
  }
  if (debOnly || spawnSync('dpkg-deb', ['--version']).status === 0) {
    const { buildDeb } = await import('./linux/deb.mjs');
    buildDeb(target, version);
  }
} else {
  const quote = text => "'" + text.replaceAll("'", "''") + "'";
  const zip = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "$ErrorActionPreference='Stop'\nCompress-Archive -CompressionLevel Optimal -Force -LiteralPath @(" +
    artifactEntries.map(entry => quote(join(target, entry))).join(',') + ') -DestinationPath ' + quote(archive)
  ], { stdio: 'inherit' });
  if (zip.status !== 0) throw new Error('压缩便携版失败。');
  console.log(archive);
}
