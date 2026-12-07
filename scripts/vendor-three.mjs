// Makes assets/vendor/three.min.js: three.js plus the few add-ons the 3D plots use, as one plain script
// (global THREE) so the page can load it without modules. Run by hand when updating three.js:
//   node scripts/vendor-three.mjs 0.187.0
// It installs three and esbuild into a temporary folder; nothing in this project's node_modules changes.
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const version = process.argv[2] ?? '0.187.0';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clade-three-'));
const run = (cmd, args) => execFileSync(cmd, args, { cwd: tmp, stdio: 'inherit' });
fs.writeFileSync(path.join(tmp, 'package.json'), '{"private":true}');
run('npm', ['install', '--no-audit', '--no-fund', `three@${version}`, 'esbuild']);
fs.writeFileSync(
  path.join(tmp, 'entry.js'),
  [
    "export * from 'three';",
    "export { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';",
    "export { CSS2DRenderer, CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';",
    "export { Line2 } from 'three/examples/jsm/lines/Line2.js';",
    "export { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';",
    "export { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';",
    "export { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';",
    "export { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';",
  ].join('\n'),
);
run('npx', ['esbuild', 'entry.js', '--bundle', '--minify', '--format=iife', '--global-name=THREE', '--legal-comments=none', '--outfile=out.js']);
const head = `/* three.js ${version} (MIT, Copyright 2010-2026 three.js authors) with OrbitControls, CSS2DRenderer and the Line2 fat lines, bundled as one script for Clade's 3D plots: esbuild entry.js --bundle --minify --format=iife --global-name=THREE (see scripts/vendor-three.mjs). */\n`;
fs.mkdirSync(path.join(root, 'assets', 'vendor'), { recursive: true });
fs.writeFileSync(path.join(root, 'assets', 'vendor', 'three.min.js'), head + fs.readFileSync(path.join(tmp, 'out.js'), 'utf8'));
fs.rmSync(tmp, { recursive: true, force: true });
console.log('assets/vendor/three.min.js written');
