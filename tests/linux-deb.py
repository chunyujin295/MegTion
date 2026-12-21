"""Exercise the Debian package in a private dpkg root and graphical session profile."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time


project = Path(__file__).resolve().parents[1]
version = json.loads((project / 'package.json').read_text())['version']
package = project / 'artifacts' / f'magtion_{version}-1_amd64.deb'


def check_installation(base):
    root = base / 'system'
    database = root / 'var/lib/dpkg'
    database.mkdir(parents=True)
    (root / 'var/log').mkdir()
    # Resolve against installed libraries without touching the host package database.
    shutil.copyfile('/var/lib/dpkg/status', database / 'status')

    def dpkg(*args):
        result = subprocess.run([
            'dpkg', f'--root={root}', '--force-not-root', f'--log={base}/dpkg.log', *args
        ], text=True, capture_output=True)
        if result.returncode:
            raise RuntimeError(result.stderr[-2000:])

    dpkg('--install', package)
    launcher = root / 'usr/bin/magtion'
    desktop = root / 'usr/share/applications/magtion.desktop'
    icon = root / 'usr/share/icons/hicolor/128x128/apps/magtion.png'
    assert launcher.resolve() == root / 'usr/lib/magtion/MagTion'
    assert icon.read_bytes() == (project / 'dist/MagTion.png').read_bytes()
    subprocess.run(['desktop-file-validate', desktop], check=True)

    env = dict(os.environ, XDG_CONFIG_HOME=str(base / 'config'), XDG_DATA_HOME=str(base / 'data'),
               PATH=f"{root}/usr/bin:{os.environ['PATH']}",
               XDG_DATA_DIRS=f'{root}/usr/share:/usr/local/share:/usr/share')
    state = base / 'data/magtion/state.json'
    process = subprocess.Popen([launcher], env=env, cwd=base)
    try:
        deadline = time.monotonic() + 10
        while not state.exists() and process.poll() is None and time.monotonic() < deadline:
            time.sleep(0.1)
        assert state.exists() and process.poll() is None
        assert Path(f'/proc/{process.pid}/exe').resolve() == root / 'usr/lib/magtion/magtion-bin'
        subprocess.run(['gtk-launch', 'magtion'], env=env, cwd=base, timeout=5, check=True)
        time.sleep(1)
        assert process.poll() is None
    finally:
        process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
            raise
    assert process.returncode == 0

    note = next((state.parent / 'notes').glob('*.md'))
    saved = (state.read_bytes(), note.read_bytes())
    dpkg('--install', package)
    assert saved == (state.read_bytes(), note.read_bytes())
    dpkg('--purge', 'magtion')
    assert not launcher.is_symlink() and not desktop.exists() and not icon.exists()
    assert not (root / 'usr/lib/magtion').exists()
    assert saved == (state.read_bytes(), note.read_bytes())


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='magtion-deb-test-') as directory:
        check_installation(Path(directory))
    print('Debian package checks passed.')
