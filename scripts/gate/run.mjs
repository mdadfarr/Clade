// Performance gate: runs scripts/gate/driver.js in one shell and collects what it measures, plus memory
// from outside. Usage:
//   node scripts/gate/run.mjs electron|clade launch|full [runs]
// The current shell runs from this checkout (DevTools protocol for the page, the Node inspector for the
// main process); the new one from CLADE_BIN (default: the release bundle). Each gets its own scratch
// folder and data folder under .scratch/, so the user's own settings and chats are not touched.
// Results: .scratch/gate/<shell>-<plan>.json
import { execFileSync, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const [shell, plan = 'launch', runsArg = '1'] = process.argv.slice(2);
if (!['electron', 'clade'].includes(shell)) throw new Error('shell: electron or clade');
const scratch = path.join(root, '.scratch');
const folder = path.join(scratch, `gate-${shell}`);
const data = path.join(scratch, `data-${shell}`);
const outDir = path.join(scratch, 'gate');
fs.mkdirSync(outDir, { recursive: true });
const driver = fs.readFileSync(path.join(root, 'scripts', 'gate', 'driver.js'), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- processes and memory ----
function ps() {
  const out = execFileSync('ps', ['-axo', 'pid=,ppid=,rss=,etime=,comm='], { encoding: 'utf8' });
  return out.trim().split('\n').map((l) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(l);
    const et = m[4].split(/[-:]/).map(Number);
    const secs = et.length === 4 ? et[0] * 86400 + et[1] * 3600 + et[2] * 60 + et[3] : et.length === 3 ? et[0] * 3600 + et[1] * 60 + et[2] : et[0] * 60 + et[1];
    return { pid: +m[1], ppid: +m[2], rssMB: +m[3] / 1024, secs, comm: m[5] };
  });
}
/** phys_footprint (what Activity Monitor calls Memory), MB, per pid. */
function footprint(pids) {
  const res = {};
  for (const pid of pids) {
    try {
      const out = execFileSync('footprint', ['-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      const m = /phys_footprint:\s*([\d.]+)\s*([KMG]B)/.exec(out) ?? /Footprint:\s*([\d.]+)\s*([KMG]B)/.exec(out);
      res[pid] = m ? +m[1] * (m[2] === 'GB' ? 1024 : m[2] === 'KB' ? 1 / 1024 : 1) : null;
    } catch {
      res[pid] = null;
    }
  }
  return res;
}
function memory(appPid, extra) {
  const all = ps();
  const kids = (pid) => all.filter((p) => p.ppid === pid);
  const tree = (pid) => [all.find((p) => p.pid === pid), ...kids(pid).flatMap((k) => tree(k.pid))].filter(Boolean);
  const appRow = all.find((p) => p.pid === appPid);
  let mine;
  let helper = [];
  let claude = [];
  if (shell === 'electron') {
    const t = tree(appPid);
    mine = t.filter((p) => /Electron/.test(p.comm));
    claude = t.filter((p) => !/Electron/.test(p.comm));
  } else {
    const t = tree(appPid);
    const h = t.find((p) => p.pid === extra?.helper);
    helper = h ? tree(h.pid).filter((p) => /node$/.test(p.comm) && p.pid === h.pid) : [];
    claude = h ? tree(h.pid).filter((p) => p.pid !== h.pid) : [];
    // WebKit's processes for this app: its page's content process, and the networking and GPU processes
    // started since the app started (they belong to the app that started them).
    const wk = all.filter((p) => p.pid === extra?.webcontent || (/com\.apple\.WebKit\.(Networking|GPU)/.test(p.comm) && p.secs <= appRow.secs + 1));
    mine = [appRow, ...wk];
  }
  const fp = footprint([...mine, ...helper].map((p) => p.pid));
  const row = (p) => ({ pid: p.pid, name: p.comm.split('/').pop(), rssMB: +p.rssMB.toFixed(1), footprintMB: fp[p.pid] != null ? +fp[p.pid].toFixed(1) : null });
  const sum = (rows, k) => +rows.reduce((a, r) => a + (r[k] ?? 0), 0).toFixed(1);
  const appRows = mine.map(row);
  return {
    processes: appRows,
    count: appRows.length,
    webContent: appRows.filter((r) => /WebContent|Renderer/.test(r.name)).length,
    rssMB: sum(appRows, 'rssMB'),
    footprintMB: sum(appRows, 'footprintMB'),
    helper: helper.map(row),
    claudeProcesses: claude.length,
    claudeRssMB: +claude.reduce((a, p) => a + p.rssMB, 0).toFixed(1),
  };
}

// ---- DevTools protocol (current shell only) ----
class Cdp {
  constructor(url) {
    this.n = 0;
    this.wait = new Map();
    this.handlers = [];
    this.ws = new WebSocket(url);
    this.open = new Promise((r, j) => {
      this.ws.onopen = r;
      this.ws.onerror = j;
    });
    this.ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id && this.wait.has(m.id)) {
        this.wait.get(m.id)(m);
        this.wait.delete(m.id);
      } else if (m.method) for (const h of this.handlers) h(m);
    };
  }
  send(method, params = {}) {
    const id = ++this.n;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((r) => this.wait.set(id, r));
  }
  eval(expression) {
    return this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  }
}
async function target(port, pick) {
  for (let i = 0; i < 1000; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const t = list.find(pick);
      if (t) return t.webSocketDebuggerUrl;
    } catch {
      // not up yet
    }
    await sleep(10);
  }
  throw new Error(`no target on ${port}`);
}

async function runOnce(i) {
  const reports = [];
  let finished;
  const done = new Promise((r) => (finished = r));
  let pids = null;
  let child;
  let stopShell = async () => {};
  // Same start for every run: Haiku, low effort, no mode picked (the label then waits for Claude Code).
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ zoom: 1, model: 'haiku', effort: 'low', mode: '', toolsOpen: false, showAccount: false, seenDefault: '' }, null, 2) + '\n');
  const t0 = Date.now();
  const onReport = async (o, cmd) => {
    reports.push(o);
    if (o.step.startsWith('mem')) o.memory = memory(child.pid, o.pids);
    if (o.step.startsWith('mem')) console.log(`  ${o.step}: ` + `${o.memory.count} processes, ${o.memory.footprintMB} MB footprint, ${o.memory.rssMB} MB rss`);
    else console.log(`  ${o.step}: ${JSON.stringify(o).slice(0, 300)}`);
    if (o.step === 'done') finished();
  };
  if (shell === 'electron') {
    const bin = path.join(root, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron');
    const port = 9333 + 2 * i;
    child = spawn(bin, ['.', folder, `--user-data-dir=${data}`, `--remote-debugging-port=${port}`, `--inspect=${port + 1}`], { cwd: root, stdio: ['ignore', 'ignore', 'pipe'] });
    child.stderr.on('data', () => {});
    const mainCdp = new Cdp(await target(port + 1, () => true));
    stopShell = async () => {
      await el('app.exit(0);').catch(() => {});
    };
    await mainCdp.open;
    const el = (js) => mainCdp.eval(`(() => { const { app, BrowserWindow } = process.mainModule.require('electron'); const w = BrowserWindow.getAllWindows()[0]; ${js} })()`);
    const page = new Cdp(await target(port, (t) => t.type === 'page' && t.url.includes('index.html')));
    await page.open;
    await page.send('Runtime.enable');
    await page.send('Runtime.addBinding', { name: '__gateSend' });
    page.handlers.push(async (m) => {
      if (m.method !== 'Runtime.bindingCalled' || m.params.name !== '__gateSend') return;
      const msg = JSON.parse(m.params.payload);
      if (msg.k === 'r') return onReport(msg.o);
      let v = null;
      if (msg.name === 'top') await el(`w.setPosition(40, 60); w.setAlwaysOnTop(true); w.focus();`);
      if (msg.name === 'hide') await el(`app.hide();`);
      if (msg.name === 'show') await el(`app.show(); w.focus();`);
      if (msg.name === 'quit') return void el(`app.quit();`);
      await page.eval(`__gateDone(${msg.id}, ${JSON.stringify(v)})`);
    });
    const prelude = `window.__gatePlan = ${JSON.stringify(plan)};
      (() => { let n = 0; const w = new Map();
        window.__gateDone = (id, v) => { w.get(id)?.(v); w.delete(id); };
        window.__gate = { report: (o) => (__gateSend(JSON.stringify({ k: 'r', o })), Promise.resolve()),
          cmd: (name) => new Promise((r) => { const id = ++n; w.set(id, r); __gateSend(JSON.stringify({ k: 'c', id, name })); }) }; })();`;
    await page.eval(prelude + '\n' + driver);
  } else {
    const bin = process.env.CLADE_BIN ?? path.join(root, 'src-tauri-spikes', 'target', 'release', 'bundle', 'macos', 'Clade.app', 'Contents', 'MacOS', 'clade');
    const file = path.join(outDir, `driver-${plan}.js`);
    fs.writeFileSync(file, `window.__gatePlan = ${JSON.stringify(plan)};\n${driver}`);
    child = spawn(bin, [folder], { cwd: root, env: { ...process.env, CLADE_GATE: file, CLADE_DATA: data }, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stderr.on('data', () => {});
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d;
      let k;
      while ((k = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, k);
        buf = buf.slice(k + 1);
        if (line.startsWith('GATE ')) onReport(JSON.parse(line.slice(5)));
      }
    });
  }
  const timeout = setTimeout(() => finished(), plan === 'full' ? 900_000 : 90_000);
  await done;
  clearTimeout(timeout);
  // wait for the shell to quit (the driver asks it to), else stop it
  const gone = new Promise((r) => (child.exitCode !== null || child.signalCode !== null ? r(true) : child.on('exit', () => r(true))));
  let exited = await Promise.race([gone, sleep(8000).then(() => false)]);
  if (!exited) {
    console.log('  shell did not quit: asking it to exit');
    await Promise.race([stopShell(), sleep(2000)]);
    exited = await Promise.race([gone, sleep(4000).then(() => false)]);
  }
  if (!exited) {
    console.log('  still running: SIGKILL');
    child.kill('SIGKILL');
    await gone;
  }
  await sleep(1500);
  const launch = reports.find((r) => r.step === 'launch');
  if (launch) {
    launch.usableMs = launch.usableAt ? launch.usableAt - t0 : null;
    launch.claudeMs = launch.claudeAt ? launch.claudeAt - t0 : null;
    launch.pageStartMs = Math.round(launch.nav - t0);
    console.log(`  launch: usable ${launch.usableMs} ms, claude up ${launch.claudeMs} ms, page start ${launch.pageStartMs} ms${launch.alreadyUsable ? ' (driver came late)' : ''}`);
  }
  // Retry, from the files: the newest branch, and how often its session holds the retried message.
  try {
    const b = JSON.parse(fs.readFileSync(path.join(folder, 'branches.json'), 'utf8')).sessions.filter((x) => Date.parse(x.created) >= t0);
    const dir = path.join(os.homedir(), '.claude', 'projects', fs.realpathSync(folder).replace(/[^a-zA-Z0-9]/g, '-'));
    const users = (id) => {
      try {
        return fs.readFileSync(path.join(dir, `${id}.jsonl`), 'utf8').split('\n').filter((l) => l.includes('"type":"user"') && l.includes('Count from 1 to 80')).length;
      } catch {
        return null;
      }
    };
    const files = {};
    for (const x of b) files[x.forkWords] = users(x.id);
    reports.push({ step: 'branches', made: b.map((x) => x.forkWords), countPromptInSession: files });
    console.log(`  branches: ${JSON.stringify(files)}`);
  } catch (e) {
    reports.push({ step: 'branches', error: String(e) });
  }
  return { run: i, t0, reports };
}

const runs = [];
for (let i = 0; i < +runsArg; i++) {
  console.log(`${shell} ${plan} run ${i + 1}`);
  runs.push(await runOnce(i));
  await sleep(3000);
}
fs.writeFileSync(path.join(outDir, `${shell}-${plan}.json`), JSON.stringify({ shell, plan, when: new Date().toISOString(), host: os.hostname() === '' ? '' : 'this Mac', runs }, null, 2));
console.log(`wrote .scratch/gate/${shell}-${plan}.json`);
process.exit(0);
