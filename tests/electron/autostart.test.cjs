'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { autostart } = require('../../desktop/autostart.cjs');

function fixture(t, command) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'magtion-autostart-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { item: autostart(root, command), file: path.join(root, 'autostart', 'magtion.desktop') };
}

test('Linux login is opt-in and changes only the MagTion entry', t => {
  const { item, file } = fixture(t, ['/opt/便签 100%/MagTion']);
  assert.equal(item.enabled(), false);
  assert.equal(fs.existsSync(file), false);
  item.setEnabled(true);
  const contents = fs.readFileSync(file, 'utf8');
  assert.ok(contents.includes('TryExec=/opt/便签 100%/MagTion\n'));
  assert.match(contents, /^Exec="\/opt\/便签 100%%\/MagTion" --autostart$/m);
  assert.equal(item.enabled(), true);
  fs.appendFileSync(file, 'Hidden=true\n');
  assert.equal(item.enabled(), false);
  item.setEnabled(true);
  assert.equal(fs.readFileSync(file, 'utf8'), contents);
  item.setEnabled(false);
  item.setEnabled(false);
  assert.equal(fs.existsSync(file), false);
  fs.writeFileSync(file, '[Desktop Entry]\nName=Existing\n');
  assert.throws(() => item.setEnabled(true));
  assert.throws(() => item.setEnabled(false));
  assert.equal(fs.readFileSync(file, 'utf8'), '[Desktop Entry]\nName=Existing\n');
});

test('Linux login preserves separate development arguments and rejects extra lines', t => {
  const { item, file } = fixture(t, ['/opt/electron', '--ozone-platform=x11', '/home/user/My Notes']);
  item.setEnabled(true);
  assert.match(fs.readFileSync(file, 'utf8'), /^Exec="\/opt\/electron" "--ozone-platform=x11" "\/home\/user\/My Notes" --autostart$/m);
  const invalid = fixture(t, ['/app\nHidden=true']);
  assert.throws(() => invalid.item.setEnabled(true));
  assert.equal(fs.existsSync(invalid.file), false);
});
