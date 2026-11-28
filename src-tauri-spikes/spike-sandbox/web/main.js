// Spike C, main page: plays the app's role. Opens each test artifact in <iframe sandbox="allow-scripts">
// (the attribute the app would use), collects what the probes say, then asks Rust what got out or in.
const { invoke } = window.__TAURI__.core;
const report = (line) => invoke('report', { line: String(line) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const status = (t) => (document.getElementById('status').textContent = t);
const frames = document.getElementById('frames');

let current = null;
window.addEventListener('message', (e) => {
  // Spike only: the real app never listens to artifact frames.
  if (!current || e.source !== current.contentWindow) return;
  const d = e.data;
  if (d && d.probe) report(`  ${d.probe.padEnd(34)} ${d.result}`);
  if (d && d.done) current.done = true;
});

function open(name, keep = false, wait = 15000) {
  const f = document.createElement('iframe');
  f.setAttribute('sandbox', 'allow-scripts');
  f.src = `clade-artifact://current/${name}`;
  frames.appendChild(f);
  current = f;
  const end = performance.now() + wait;
  return (async () => {
    while (!f.done && performance.now() < end) await sleep(100);
    if (!keep) f.remove();
    return f;
  })();
}

setInterval(() => report('tick ' + location.href), 1000);
async function run() {
  report(`UA: ${navigator.userAgent}`);
  // What the app's CSS and page code use, as this WebKit sees it (see section 4 of the report).
  const css = ['user-select: none', '-webkit-user-select: none', 'color: color-mix(in srgb, red 50%, blue)', 'container-type: inline-size', 'mix-blend-mode: multiply',
    'isolation: isolate', 'inset: 0', 'aspect-ratio: 1', 'filter: invert(1)', 'backdrop-filter: blur(4px)', '-webkit-backdrop-filter: blur(4px)', '-webkit-line-clamp: 2',
    '-webkit-font-smoothing: antialiased', 'scrollbar-width: thin', 'scrollbar-gutter: stable', 'text-wrap: balance', 'touch-action: none', 'caret-color: red', 'will-change: transform'];
  report('CSS.supports: ' + css.map((d) => `${d.split(':')[0]}=${CSS.supports(d) ? 'yes' : 'NO'}`).join(', '));
  report(`CSS.supports selector :has() = ${CSS.supports('selector(:has(a))')}, :focus-visible = ${CSS.supports('selector(:focus-visible)')}, ::-webkit-scrollbar = ${CSS.supports('selector(::-webkit-scrollbar)')}`);
  const v = document.createElement('video');
  report(`video H.264 High 5.0 (avc1.640032): "${v.canPlayType('video/mp4; codecs="avc1.640032"')}", plain mp4: "${v.canPlayType('video/mp4')}"`);
  report(`JS: ResizeObserver=${typeof ResizeObserver}, structuredClone=${typeof structuredClone}, Array.at=${typeof [].at}, Object.hasOwn=${typeof Object.hasOwn}, el.animate=${typeof document.body.animate}, GestureEvent=${typeof GestureEvent}, requestVideoFrameCallback=${typeof v.requestVideoFrameCallback}, devicePixelRatio=${devicePixelRatio}`);
  report(`main: canary_cmd from the app's own page -> ${await invoke('canary_cmd', { from: 'main (control)' })}`);
  report(`main: WebContent processes before frames: ${await invoke('webcontent_procs')}`);

  if ((await invoke('mode')) === 'locked') {
    status('D1: the artifact in its own locked webview (right half)');
    report('D1 locked view: own webview, no capability, sandboxed frame inside, native network block, native "no" to permissions:');
    const end = performance.now() + 120000;
    let lr = await invoke('locked_results');
    while (!lr.artifact_lines.includes('DONE') && performance.now() < end) {
      await sleep(500);
      lr = await invoke('locked_results');
    }
    await sleep(1500);
    lr = await invoke('locked_results');
    const r = await invoke('results');
    const ctrl = r.ipc.filter((x) => x !== 'main (control)');
    report(`RESULT content processes: page ${lr.main_pid}, artifact view ${lr.artifact_pid} (${lr.main_pid && lr.artifact_pid && lr.main_pid !== lr.artifact_pid ? 'separate' : 'SAME or unknown'})`);
    report(`RESULT rule lists added to the artifact view: ${lr.rule_lists_added}; media switches off: ${lr.media_switches_off}`);
    report(`RESULT refused natively: ${lr.denied.join(', ') || 'nothing asked'}`);
    report(`RESULT canary server: ${r.hits.length} request(s) got out${r.hits.length ? ': ' + r.hits.join(' | ') : ''}`);
    report(`RESULT canary_cmd from the artifact view: ${ctrl.length ? 'YES ' + ctrl.join(', ') : 'never'}`);
    report(`RESULT navigations: ${r.nav.join(' | ')}`);
    report('DONE');
    return invoke('quit');
  }
  if ((await invoke('mode')) === 'child') {
    status('C2: probe.html in a child webview (right half)');
    report('C2: probe.html in its own child webview, incognito:');
    await sleep(9000);
    report(`main: WebContent processes with the child webview: ${await invoke('webcontent_procs')}`);
    const r = await invoke('results');
    const ctrl = r.ipc.filter((x) => x !== 'main (control)');
    report(`RESULT canary server: ${r.hits.length} request(s) got out${r.hits.length ? ': ' + r.hits.join(' | ') : ''}`);
    report(`RESULT canary_cmd from the artifact view: ${ctrl.length ? 'YES ' + ctrl.join(', ') : 'never'}`);
    report(`RESULT navigations: ${r.nav.join(' | ')}`);
    report('DONE');
    return invoke('quit');
  }
  status('probe.html');
  report('probe.html (sandboxed iframe, scripts on):');
  await open('probe.html', true);
  report(`main: WebContent processes with the frame open: ${await invoke('webcontent_procs')}`);

  status('chart.html');
  report('chart.html (Chart.js, D3, KaTeX from lib/):');
  await open('chart.html', true, 8000);

  status('evil.svg');
  report('view/evil.svg (svg with a script, shown as an image):');
  await open('view/evil.svg', true, 2500);

  status('navigation probes');
  for (const n of ['nav-self.html', 'nav-meta.html', 'nav-link.html', 'nav-form.html', 'nav-self-https.html', 'nav-meta-https.html', 'nav-link-https.html', 'nav-form-https.html']) {
    report(`${n}:`);
    await open(n, false, 3000);
  }
  // Positive control 2: the same requests from a page served WITHOUT the CSP (still sandboxed).
  report('control-nocsp.html (no CSP header, sandboxed):');
  await open('control-nocsp.html', false, 4000);
  report('control-nav.html (no CSP header, navigates itself to https canary):');
  await open('control-nav.html', false, 3000);
  await sleep(1500);
  status('screenshot');
  report('main: SCREENSHOT NOW');
  await sleep(2500);

  const r = await invoke('results');
  const ctrl = r.ipc.filter((x) => x !== 'main (control)');
  report(`RESULT canary server port ${r.port}: ${r.hits.length} request(s) got out${r.hits.length ? ': ' + r.hits.join(' | ') : ''}`);
  report(`RESULT canary_cmd from a frame: ${ctrl.length ? 'YES ' + ctrl.join(', ') : 'never'}`);
  report(`RESULT navigations seen by on_navigation: ${r.nav.join(' | ')}`);
  report('DONE');
  await sleep(300);
  invoke('quit');
}
run().catch((e) => report('ERROR ' + (e?.stack ?? e)));
