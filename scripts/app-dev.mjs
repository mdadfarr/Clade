// npm run app:dev: the new shell in development. Builds and stages the page, then runs `tauri dev`,
// which compiles the shell and opens Clade. The shell starts its own backend helper (dist/node-host.js),
// so nothing else needs to run. Extra arguments go to `tauri dev`.
//
// Chats and settings: a separate folder (.scratch/dev-data) so this can run next to the installed
// Clade without both writing the same files. CLADE_DATA=<folder> picks another one.
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = { ...process.env };

// cargo comes from rustup, which puts it in ~/.cargo/bin; found there even when that is not on PATH.
const cargoBin = path.join(os.homedir(), '.cargo', 'bin');
if (fs.existsSync(cargoBin) && !(env.PATH ?? '').split(path.delimiter).includes(cargoBin)) {
  env.PATH = [cargoBin, env.PATH].filter(Boolean).join(path.delimiter);
}
if (!env.CLADE_DATA) {
  env.CLADE_DATA = path.join(root, '.scratch', 'dev-data');
  fs.mkdirSync(env.CLADE_DATA, { recursive: true });
  // Start in the folder the installed Clade last used, instead of asking for one on the first run.
  const appData = process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support')
    : process.platform === 'win32' ? (env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming'))
    : (env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config'));
  const saved = path.join(appData, 'Clade', 'folder.json');
  const mine = path.join(env.CLADE_DATA, 'folder.json');
  if (!fs.existsSync(mine) && fs.existsSync(saved)) fs.copyFileSync(saved, mine);
}

const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { cwd: root, env, stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.error) throw r.error;
  if (r.status !== 0) process.exit(r.status ?? 1);
};
run(process.execPath, [path.join(root, 'node_modules', 'typescript', 'bin', 'tsc')]);
run(process.execPath, [path.join(root, 'scripts', 'stage-web.mjs')]);
console.log(`chats and settings: ${env.CLADE_DATA}`);
run(process.execPath, [path.join(root, 'node_modules', '@tauri-apps', 'cli', 'tauri.js'), 'dev', ...process.argv.slice(2)]);
