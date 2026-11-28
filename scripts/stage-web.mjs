// Copies the page into src-tauri/web/, which the new shell builds into the app. Only what index.html
// loads goes in: its scripts and stylesheets, the files those stylesheets name (fonts), and assets/
// without the unused jellyfish videos. Run after `npm run build` (the page scripts come from dist/).
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'src-tauri', 'web');
// Not used by the page; kept in the repository, left out of the app.
const LEAVE_OUT = new Set(['assets/jellyfish/clade-jellyfish-clay.mp4', 'assets/jellyfish/clade-jellyfish-sky.mp4']);

fs.rmSync(out, { recursive: true, force: true });
// The build tool refuses a folder named node_modules in the page, so those files go under lib/.
const place = (rel) => rel.replace(/^node_modules\//, 'lib/');
const copy = (rel) => {
  const to = path.join(out, place(rel));
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(path.join(root, rel), to);
};

let html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
// The shell's calls go over its own ipc: scheme; the page's policy is otherwise the same.
const policy = "default-src 'self';";
if (!html.includes(policy)) throw new Error('index.html: Content-Security-Policy changed; update stage-web.mjs');
html = html.replace(policy, "default-src 'self'; connect-src 'self' ipc: http://ipc.localhost;");
const refs = [...html.matchAll(/<(?:script|link)[^>]+(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
html = html.replace(/((?:src|href)=")node_modules\//g, '$1lib/');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'index.html'), html);
for (const rel of refs) {
  copy(rel);
  if (!rel.endsWith('.css')) continue;
  // url(...) in a stylesheet: fonts and the like, relative to the stylesheet
  const css = fs.readFileSync(path.join(root, rel), 'utf8');
  for (const [, u] of css.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)) {
    if (/^(data:|https?:|#)/.test(u)) continue;
    const file = path.posix.normalize(path.posix.join(path.posix.dirname(rel), u.split(/[?#]/)[0]));
    if (fs.existsSync(path.join(root, file))) copy(file);
  }
}

const walk = (rel) => {
  for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const r = path.posix.join(rel, e.name);
    if (e.isDirectory()) walk(r);
    else if (e.isFile() && !LEAVE_OUT.has(r) && e.name !== '.DS_Store') copy(r);
  }
};
walk('assets');

let bytes = 0;
const count = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (e.isDirectory()) count(path.join(d, e.name));
    else bytes += fs.statSync(path.join(d, e.name)).size;
  }
};
count(out);
console.log(`src-tauri/web: ${(bytes / 1048576).toFixed(1)} MiB`);
