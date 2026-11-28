// Copies the app's own browser files (xterm.js, the screen readers, the artifact libraries) into each
// spike's web/vendor folder. Run from src-tauri-spikes: node prepare.mjs (after `npm run build` in the app).
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const app = path.join(here, '..');
const nm = path.join(app, 'node_modules');
const copy = (from, to) => {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
};

const pty = path.join(here, 'spike-pty', 'web', 'vendor');
copy(path.join(nm, '@xterm', 'xterm', 'lib', 'xterm.js'), path.join(pty, 'xterm.js'));
copy(path.join(nm, '@xterm', 'xterm', 'css', 'xterm.css'), path.join(pty, 'xterm.css'));
copy(path.join(nm, '@xterm', 'addon-fit', 'lib', 'addon-fit.js'), path.join(pty, 'addon-fit.js'));
// The real screen readers the app uses today (compiled by tsc into dist/).
copy(path.join(app, 'dist', 'stream.js'), path.join(pty, 'stream.js'));
copy(path.join(app, 'dist', 'usage.js'), path.join(pty, 'usage.js'));
console.log('prepared', path.relative(here, pty));
