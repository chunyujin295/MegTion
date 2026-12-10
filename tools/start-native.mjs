import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';

const rustBin = join(process.env.USERPROFILE, '.cargo', 'bin');
const env = { ...process.env, PATH: rustBin + ';' + process.env.PATH };
for (const [command, args] of [
  [process.execPath, ['tools/build.mjs']],
  ['cargo.exe', ['run', '--manifest-path', 'native/Cargo.toml', '--release', '--locked', '--',
    '--default-data-dir', resolve('data'), '--open-library']]
]) {
  const result = spawnSync(command, args, { env, stdio: 'inherit' });
  if (result.status !== 0) {
    if (result.error) console.error(result.error.message);
    process.exit(result.status ?? 1);
  }
}
