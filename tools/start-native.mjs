import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

function run(command, args, env = process.env) {
  const result = spawnSync(command, args, { env, stdio: 'inherit' });
  if (result.status !== 0) {
    if (result.error) console.error(result.error.message);
    process.exit(result.status ?? 1);
  }
}

run(process.execPath, ['tools/build.mjs']);
if (process.platform === 'linux' || process.argv[2] === '--electron') {
  const electron = createRequire(import.meta.url)('electron');
  // Select X11 before Electron initializes Ozone, including on Wayland desktops.
  const switches = process.platform === 'linux' ? ['--ozone-platform=x11'] : [];
  run(electron, [...switches, '.', ...process.argv.slice(process.argv[2] === '--electron' ? 3 : 2)]);
} else if (process.platform === 'win32') {
  const rustBin = join(process.env.USERPROFILE, '.cargo', 'bin');
  run('cargo.exe', ['run', '--manifest-path', 'native/Cargo.toml', '--release', '--locked', '--',
    '--default-data-dir', resolve('data'), '--open-library'], { ...process.env, PATH: rustBin + ';' + process.env.PATH });
} else throw new Error('目前支持 Windows 和 Linux。');
