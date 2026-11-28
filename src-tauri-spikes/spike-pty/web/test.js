// Spike A + B, scripted. Every step reports to Rust (stdout + results/spike-pty.log).
// Model: Haiku, low effort, set by flag (never typed into Claude Code).
const { invoke, Channel } = window.__TAURI__.core;
const report = (line) => invoke('report', { line: String(line) });
const status = (t) => (document.getElementById('status').textContent = t);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const term = new Terminal({ fontFamily: 'Menlo, monospace' });
const fit = new FitAddon.FitAddon();
term.loadAddon(fit);
term.open(document.getElementById('term'));
fit.fit();

let got = 0;
let firstByteAt = 0;
const t0 = performance.now();
const ch = new Channel();
ch.onmessage = (buf) => {
  // Raw bytes from Rust: an ArrayBuffer (no JSON on the way).
  const bytes = buf instanceof ArrayBuffer ? new Uint8Array(buf) : new Uint8Array(buf);
  if (!firstByteAt) firstByteAt = performance.now();
  got += bytes.length;
  term.write(bytes);
};

function screen(n = 500) {
  const b = term.buffer.active;
  const out = [];
  for (let i = Math.max(0, b.length - n); i < b.length; i++) out.push(b.getLine(i)?.translateToString(true) ?? '');
  return out;
}
const visible = () => screen(term.rows);
const longestRule = (lines) => Math.max(0, ...lines.map((l) => Math.max(0, ...(l.match(/─+/g) ?? ['']).map((s) => s.length))));
const boxShown = () => {
  const rows = screen().map((l) => l.replace(/\s+$/, ''));
  for (let i = rows.length - 1; i > 0; i--) if (rows[i].startsWith('❯') && /^─{10,}/.test(rows[i - 1] ?? '')) return true;
  return false;
};
async function waitFor(cond, ms, step = 100) {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    if (cond()) return true;
    await sleep(step);
  }
  return cond();
}
let lastSize = '';
async function refit() {
  fit.fit();
  const key = `${term.cols}x${term.rows}`;
  if (key === lastSize) return null;
  lastSize = key;
  return invoke('pty_resize', { cols: term.cols, rows: term.rows });
}
new ResizeObserver(() => void refit()).observe(document.getElementById('term'));

async function typeText(text) {
  await invoke('pty_write', { data: text.includes('\n') ? `\x1b[200~${text}\x1b[201~` : text });
  await sleep(150);
  await invoke('pty_write', { data: '\r' });
}
term.onData((d) => invoke('pty_write', { data: d }));

async function run() {
  report(`UA: ${navigator.userAgent}`);
  // ---- Spike A: spawn, draw, resize ----
  status('A: spawning claude');
  const pid = await invoke('pty_spawn', { cols: term.cols, rows: term.rows, args: ['--model', 'haiku', '--effort', 'low'], onData: ch });
  lastSize = `${term.cols}x${term.rows}`;
  report(`A: claude pid ${pid}, pty ${lastSize}`);
  const drawn = await waitFor(boxShown, 40000);
  report(`A: first bytes after ${Math.round(firstByteAt - t0)} ms; input box drawn: ${drawn}; bytes so far ${got}`);
  if (!drawn) {
    report('A: screen at give-up:\n' + visible().join('\n'));
    report('DONE (A failed)');
    return invoke('quit');
  }
  const trust = /trust this folder|Do you trust/i.test(visible().join('\n'));
  report(`A: trust dialog on screen: ${trust}`);
  report('A: screen sample:\n' + visible().filter((l) => l.trim()).slice(-8).join('\n'));
  const before = { cols: term.cols, rule: longestRule(visible()) };
  await invoke('set_window_size', { width: 720, height: 520 });
  await sleep(2500);
  const ptySize = await invoke('pty_resize', { cols: term.cols, rows: term.rows }); // no-op resize, returns what the pty has
  const after = { cols: term.cols, rule: longestRule(visible()) };
  report(`A: resize ${before.cols} cols (rule ${before.rule}) -> ${after.cols} cols (rule ${after.rule}); pty says ${ptySize}`);
  report(`A: resize ${after.rule > 0 && after.rule <= after.cols && after.rule < before.rule ? 'PASS' : 'CHECK'}`);
  await invoke('set_window_size', { width: 1100, height: 760 });
  await sleep(2000);
  report(`A: grown back to ${term.cols}x${term.rows}, rule ${longestRule(visible())}`);

  // ---- Spike B: read the growing reply off the screen (the app's own stream.js) ----
  status('B: sending a message');
  const ask = 'Write five short numbered lines about the sea. No tools.';
  const m0 = await invoke('get_modes');
  report(`B: Rust read mode=${m0.mode} effort=${m0.effort} from ${m0.chunks} chunks / ${m0.bytes} bytes`);
  await typeText(ask);
  const growth = [];
  let lastText = '';
  let sawBusy = false;
  const end = performance.now() + 90000;
  while (performance.now() < end) {
    await sleep(120);
    const r = replyOnScreen(screen(), term.cols);
    const busy = /esc to interrupt/i.test(visible().join('\n'));
    sawBusy ||= busy;
    if (r && r.text !== lastText) {
      lastText = r.text;
      growth.push({ ms: Math.round(performance.now() - t0), len: r.text.length, blocks: r.blocks, user: r.user.slice(0, 30) });
    }
    if (sawBusy && !busy && lastText) break;
  }
  report(`B: saw "esc to interrupt": ${sawBusy}; text changes seen: ${growth.length}`);
  report('B: growth (ms, length): ' + growth.map((g) => `${g.ms}:${g.len}`).join(' '));
  report(`B: user line matched: ${growth.length ? JSON.stringify(growth[growth.length - 1].user) : '-'}`);
  report('B: final text from screen:\n' + lastText);
  report(`B: ${growth.length >= 1 && lastText.split('\n').filter((l) => /^\s*\d+[.)]/.test(l)).length >= 3 ? 'PASS' : 'CHECK'} (reply read off the screen)`);

  // Mode: Shift+Tab once, Rust reads the status line.
  await invoke('pty_write', { data: '\x1b[Z' });
  await sleep(1200);
  const m1 = await invoke('get_modes');
  report(`B: after Shift+Tab, Rust read mode=${m1.mode} effort=${m1.effort} (was ${m0.mode})`);
  // put the mode back as it was: cycle until it returns (at most 6 presses)
  for (let i = 0; i < 6; i++) {
    if ((await invoke('get_modes')).mode === m0.mode) break;
    await invoke('pty_write', { data: '\x1b[Z' });
    await sleep(900);
  }
  report(`B: mode back to ${(await invoke('get_modes')).mode}`);

  // Usage screen: /usage, read with the app's own usage.js, then Esc.
  status('B: /usage');
  await typeText('/usage');
  let limits = null;
  await waitFor(() => (limits = parseUsage(screen(term.rows + 20))) !== null, 12000, 150);
  report(`B: /usage read: ${limits ? JSON.stringify(limits) : 'nothing (see screen)'}`);
  if (!limits) report('B: usage screen:\n' + visible().filter((l) => l.trim()).join('\n'));
  await invoke('pty_write', { data: '\x1b' });
  await sleep(800);
  report(`B: total ${got} bytes into xterm.js`);
  report('DONE');
  status('done');
  await sleep(500);
  await invoke('quit');
}
run().catch((e) => {
  report('ERROR ' + (e?.stack ?? e));
  invoke('quit');
});
