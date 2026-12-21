import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';

const icons = [
  'archive-restore', 'check', 'chevron-down', 'code-xml', 'ellipsis', 'eye-off',
  'file-down', 'file-up', 'grip-vertical', 'heading-2', 'list', 'list-todo',
  'minus', 'plus', 'search', 'settings', 'smile', 'square-code', 'square-dashed', 'table-2', 'trash-2', 'x'
];
mkdirSync('dist/icons', { recursive: true });
for (const icon of icons) copyFileSync('node_modules/lucide-static/icons/' + icon + '.svg', 'dist/icons/' + icon + '.svg');
for (const file of ['index.html', 'styles.css']) copyFileSync('desktop/ui/' + file, 'dist/' + file);
copyFileSync('src/MagTion/Assets/MagTion.ico', 'dist/MagTion.ico');
if (process.platform === 'linux') {
  // Linux window and tray icons need the PNG payload embedded in the ICO.
  const ico = readFileSync('dist/MagTion.ico');
  const last = 6 + 16 * (ico.readUInt16LE(4) - 1);
  const start = ico.readUInt32LE(last + 12);
  writeFileSync('dist/MagTion.png', ico.subarray(start, start + ico.readUInt32LE(last + 8)));
}
await build({
  entryPoints: ['desktop/ui/renderer.js'], outfile: 'dist/renderer.js',
  bundle: true, minify: true, target: ['chrome130'], legalComments: 'eof'
});
