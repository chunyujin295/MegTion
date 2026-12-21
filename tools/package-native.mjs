import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

if (process.argv.includes('--deb') && process.platform !== 'linux') throw new Error('请在 Linux x64 下构建 Debian 安装包。');
if (process.platform === 'linux') {
  run(process.execPath, ['tools/build.mjs']);
  await import('./package.mjs');
  process.exit(0);
}
if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('打包入口适用于 Windows x64 和 Linux x64。');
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
copyFileSync('README.md', join(portable, 'README.md'));
const quote = input => "'" + input.replaceAll("'", "''") + "'";
run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
  'Compress-Archive -ErrorAction Stop -CompressionLevel Optimal -Force -LiteralPath @(' +
  [exe, join(portable, 'README.md')].map(quote).join(',') + ') -DestinationPath ' + quote(zip)
]);
console.log(zip);
