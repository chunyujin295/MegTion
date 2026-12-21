import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

// The portable build is already staged in a private temporary directory.
// Move it into the package tree only after producing the portable artifacts.
export function buildDeb(target, version) {
  const root = join(dirname(target), 'deb');
  const app = join(root, 'usr/lib/magtion');
  const icons = join(root, 'usr/share/icons/hicolor/128x128/apps');
  const applications = join(root, 'usr/share/applications');
  const bin = join(root, 'usr/bin');
  for (const folder of [dirname(app), icons, applications, bin, join(root, 'DEBIAN')])
    mkdirSync(folder, { recursive: true });
  renameSync(target, app);
  symlinkSync('../lib/magtion/MagTion', join(bin, 'magtion'));
  copyFileSync(join(app, 'resources/app/dist/MagTion.png'), join(icons, 'magtion.png'));
  copyFileSync(new URL('./magtion.desktop', import.meta.url), join(applications, 'magtion.desktop'));

  const size = execFileSync('du', ['-sk', join(root, 'usr')], { encoding: 'utf8' }).split('\t')[0];
  writeFileSync(join(root, 'DEBIAN/control'), `Package: magtion
Version: ${version}-1
Architecture: amd64
Section: utils
Priority: optional
Maintainer: MagTion <magtion@localhost>
Homepage: https://github.com/chunyujin295/MegTion
Installed-Size: ${size}
Depends: libc6 (>= 2.34), libgcc-s1, libstdc++6 (>= 10.2), libgtk-3-0t64, libglib2.0-0t64,
 libasound2t64, libatk-bridge2.0-0t64, libatk1.0-0t64, libatspi2.0-0t64, libcairo2,
 libcups2t64, libdbus-1-3, libexpat1, libgbm1, libnspr4, libnss3, libpango-1.0-0,
 libudev1, libx11-6, libxcb1, libxcomposite1, libxdamage1, libxext6, libxfixes3,
 libxkbcommon0, libxrandr2, fontconfig, xdg-utils
Recommends: xwayland, libglib2.0-bin
Suggests: gnome-shell-extension-appindicator
Description: Desktop sticky notes with Markdown support
 Create and edit local Markdown notes, search your library and keep
 tasks visible on the desktop. Supports a tray menu and login autostart.
`);
  // Never propagate developer group-write permissions into system directories.
  execFileSync('chmod', ['-R', 'u+rwX,go+rX,go-w', root]);
  const deb = resolve('artifacts', `magtion_${version}-1_amd64.deb`);
  execFileSync('dpkg-deb', ['--root-owner-group', '-Zzstd', '-z6', '--build', root, deb], { stdio: 'inherit' });
  console.log(deb);
}
