import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { rcedit } from 'rcedit';

if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('打包入口适用于 Windows x64。');
const version = readFileSync('native/Cargo.toml', 'utf8').match(/^version\s*=\s*"([^"]+)"/m)[1];
const portable = resolve('artifacts', 'MagTion-' + version + '-win-x64');
const zip = portable + '.zip';
const rustBin = join(process.env.USERPROFILE, '.cargo', 'bin');
const cargo = existsSync(join(rustBin, 'cargo.exe')) ? join(rustBin, 'cargo.exe') : 'cargo.exe';
const PATH = rustBin + ';' + process.env.PATH;
const RUSTFLAGS = ((process.env.RUSTFLAGS ?? '') + ' -C target-feature=+crt-static').trim();

function run(command, args, env = process.env) {
  const result = spawnSync(command, args, { env, stdio: 'inherit' });
  if (result.status !== 0) throw new Error(result.error?.message || command + ' failed');
}

run(process.execPath, ['tools/build.mjs']);
run(cargo, ['build', '--manifest-path', 'native/Cargo.toml', '--release', '--locked'], { ...process.env, PATH, RUSTFLAGS });
mkdirSync(portable, { recursive: true });
const exe = join(portable, 'MagTion.exe');
copyFileSync('native/target/release/magtion.exe', exe);
await rcedit(exe, {
  icon: resolve('dist/MagTion.ico'), 'file-version': version, 'product-version': version,
  'version-string': { 'ProductName': 'MagTion', 'FileDescription': 'MagTion 桌面便签', 'OriginalFilename': 'MagTion.exe' }
});
copyFileSync('README.md', join(portable, 'README.md'));
const quote = input => "'" + input.replaceAll("'", "''") + "'";
run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
  'Compress-Archive -ErrorAction Stop -CompressionLevel Optimal -Force -LiteralPath @(' +
  [exe, join(portable, 'README.md')].map(quote).join(',') + ') -DestinationPath ' + quote(zip)
]);
console.log(zip);
