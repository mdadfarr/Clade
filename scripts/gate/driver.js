// The performance gate's page script. The same file runs inside both shells: injected over the DevTools
// protocol in the current one, as an init script in the new one. It acts like a user (types, clicks) and
// measures in the page. window.__gatePlan: 'launch' (only time to a usable window) or 'full'.
// window.__gate: { report(obj), cmd(name) -> Promise } is made by run.mjs for the current shell; the new
// shell gets it from its gate_report / gate_cmd commands.
(() => {
  if (window.__gateRunning) return;
  window.__gateRunning = true;
  const T = window.__TAURI__?.core;
  if (T) window.__gate = { report: (o) => T.invoke('gate_report', { line: JSON.stringify(o) }), cmd: (name) => T.invoke('gate_cmd', { name }) };
  const G = () => window.__gate;
  const rep = (o) => G().report(o);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const now = () => Date.now();
  const errs = [];
  window.addEventListener('error', (e) => errs.push(String(e.message).slice(0, 200)));
  window.addEventListener('unhandledrejection', (e) => errs.push('promise: ' + String(e.reason?.message ?? e.reason).slice(0, 200)));
  const until = async (fn, ms, step = 25) => {
    const end = now() + ms;
    while (now() < end) {
      const v = fn();
      if (v) return v;
      await sleep(step);
    }
    return null;
  };

  // ---- launch: first moment the message box of the new chat is there, and when claude answered ----
  const q = (s, r = document) => r.querySelector(s);
  const usable = () => !!q('.pane.empty textarea');
  const modeLabel = (pane) => q('.modebtn span', pane)?.textContent ?? '';
  const claudeUp = (pane = q('.pane')) => !!pane && modeLabel(pane) !== '' && modeLabel(pane) !== 'Mode';
  const launch = { injectedAt: now(), alreadyUsable: usable(), usableAt: 0, claudeAt: 0, visible: '' };
  // On every DOM change (timers slow down in a hidden page; DOM events do not), and on a timer as well.
  const check = () => {
    if (!launch.usableAt && usable()) (launch.usableAt = now()), (launch.visible = document.visibilityState);
    if (!launch.claudeAt && claudeUp()) launch.claudeAt = now();
    if (launch.usableAt && launch.claudeAt) clearInterval(watch), mo.disconnect();
  };
  const watch = setInterval(check, 5);
  const mo = new MutationObserver(check);
  mo.observe(document, { childList: true, subtree: true, characterData: true });

  // ---- frames ----
  function frames(ms, keepGoing = () => true) {
    return new Promise((resolve) => {
      const t = [];
      const end = performance.now() + ms;
      const f = (ts) => {
        t.push(ts);
        if (ts < end && keepGoing()) requestAnimationFrame(f);
        else resolve(stats(t));
      };
      requestAnimationFrame(f);
    });
  }
  function stats(t) {
    const d = [];
    for (let i = 1; i < t.length; i++) d.push(t[i] - t[i - 1]);
    const s = [...d].sort((a, b) => a - b);
    const pct = (p) => (s.length ? +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(1) : 0);
    const span = t.length > 1 ? t[t.length - 1] - t[0] : 0;
    return { frames: t.length, ms: Math.round(span), fps: span ? +((d.length * 1000) / span).toFixed(1) : 0, p50: pct(0.5), p95: pct(0.95), max: pct(1), over25ms: d.filter((x) => x > 25).length };
  }
  async function videoFrames(ms) {
    const v = q('#jelly video');
    if (!v || v.paused) return { playing: false };
    const q0 = v.getVideoPlaybackQuality?.();
    let n = 0;
    let first = 0;
    let last = 0;
    let stop = false;
    const cb = (ts) => {
      if (!first) first = ts;
      last = ts;
      n++;
      if (!stop) v.requestVideoFrameCallback(cb);
    };
    if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(cb);
    const page = await frames(ms);
    stop = true;
    const q1 = v.getVideoPlaybackQuality?.();
    return {
      playing: true,
      presentedFps: last > first ? +(((n - 1) * 1000) / (last - first)).toFixed(1) : null,
      dropped: q1 && q0 ? q1.droppedVideoFrames - q0.droppedVideoFrames : null,
      decoded: q1 && q0 ? q1.totalVideoFrames - q0.totalVideoFrames : null,
      page,
    };
  }

  // ---- acting like a user in one pane ----
  const panesEls = () => [...document.querySelectorAll('#workspace .pane')];
  const sendBtn = (p) => q('.send', p);
  const busy = (p) => sendBtn(p)?.getAttribute('aria-label') === 'Stop';
  const replies = (p) => p.querySelectorAll('.items > .reply').length;
  function type(p, text) {
    const input = q('textarea', p);
    input.focus();
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    sendBtn(p).click();
  }
  // Everything in the pane, timed by DOM events (not by polling, which the page slows down when hidden):
  // the live preview's changes, when the pane turns busy and idle, and when pty output reaches it.
  const paneId = (p) => [...panes.entries()].find(([, v]) => v.el === p)?.[0] ?? focusId;
  function watchTurn(p, before, cut) {
    const items = q('.items', p);
    const w = { previews: [], data: [], busyAt: 0, idleAt: 0 };
    let lastLen = -1;
    const look = () => {
      const pv = q(':scope > .preview', items);
      const len = pv ? pv.textContent.length : -1;
      if (len !== lastLen && len >= 0) w.previews.push([now(), len]);
      lastLen = len;
      if (!w.busyAt && busy(p)) w.busyAt = now();
      if (w.busyAt && !w.idleAt && !busy(p) && (cut() || replies(p) > before)) w.idleAt = now();
    };
    const mo = new MutationObserver(look);
    mo.observe(p, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['aria-label'] });
    const v = panes.get(paneId(p));
    const orig = v.onData;
    v.onData = (d) => {
      w.data.push([now(), d.length]);
      orig(d);
    };
    w.stop = () => {
      mo.disconnect();
      v.onData = orig;
    };
    return w;
  }
  const med = (a) => (a.length ? [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] : null);

  async function turn(p, text, { hide = false, stopAfterChars = 0 } = {}) {
    const before = replies(p);
    let stopAt = 0;
    const w = watchTurn(p, before, () => !!stopAt);
    const t0 = now();
    type(p, text);
    if (hide) await G().cmd('hide');
    await until(() => w.busyAt, 15000);
    if (stopAfterChars) {
      await until(() => (w.previews.at(-1)?.[1] ?? 0) >= stopAfterChars, 60000, 5);
      stopAt = now();
      sendBtn(p).click(); // the send button is Stop while Claude works
    }
    await until(() => w.idleAt, 120000, 50);
    if (hide) await G().cmd('show');
    w.stop();
    const ups = w.previews.map((x) => x[0]);
    // preview lag: from the first terminal output after the previous preview to the preview showing it
    const lags = [];
    let prev = t0;
    for (const u of ups) {
      const first = w.data.find(([t]) => t > prev && t <= u);
      if (first) lags.push(u - first[0]);
      prev = u;
    }
    const lastByte = w.data.filter(([t]) => t <= w.idleAt).at(-1)?.[0];
    return {
      toWorkingMs: w.busyAt ? w.busyAt - t0 : null,
      totalMs: w.idleAt ? w.idleAt - t0 : null,
      stopToIdleMs: stopAt && w.idleAt ? w.idleAt - stopAt : undefined,
      prefill: stopAfterChars ? q('textarea', p).value.slice(0, 60) : undefined,
      firstByteMs: w.data.length ? w.data[0][0] - t0 : null,
      previewUpdates: ups.length,
      previewLagMedianMs: med(lags),
      previewLagMaxMs: lags.length ? Math.max(...lags) : null,
      replyAfterLastByteMs: lastByte && w.idleAt ? w.idleAt - lastByte : null,
      maxPreviewChars: Math.max(0, ...w.previews.map((x) => x[1])),
      ptyChunks: w.data.length,
      replies: replies(p) - before,
      lastReplyChars: [...p.querySelectorAll('.items > .reply')].at(-1)?.textContent.length ?? 0,
      hidden: hide,
    };
  }

  async function pickMode(p, label) {
    const t0 = now();
    q('.modebtn', p).click();
    await sleep(50);
    const item = [...p.querySelectorAll('.popover .popitem')].find((b) => b.querySelector('.popmain div')?.textContent === label);
    if (!item) return { label, error: 'no item' };
    item.click();
    const ok = await until(() => modeLabel(p) === label, 15000);
    return { label, ms: ok ? now() - t0 : null };
  }

  async function full() {
    await G().cmd('top');
    const p = panesEls()[0];
    await until(() => claudeUp(p), 30000);
    await sleep(1500);
    rep({ step: 'video', ...(await videoFrames(5000)) });
    rep({ step: 'mem-video', pids: window.__TAURI__ ? await G().cmd('pids') : null });
    await sleep(5000);
    rep({ step: 'idle-frames', ...(await frames(3000)) });

    // first message: the dive (rAF while body.diving), then the reply
    const before = replies(p);
    type(p, 'Say hello in three words.');
    await until(() => document.body.classList.contains('diving'), 2000, 5);
    const dive = await frames(10000, () => document.body.classList.contains('diving'));
    rep({ step: 'dive', ...dive });
    await until(() => !busy(p) && replies(p) > before, 120000, 50);

    const count = 'Count from 1 to 80, one number per line, nothing else.';
    rep({ step: 'preview-front', ...(await turn(p, count)) });
    await sleep(1500);
    rep({ step: 'preview-back', ...(await turn(p, count, { hide: true })) });
    await sleep(1500);

    const start = modeLabel(p);
    rep({ step: 'mode', from: start, to: await pickMode(p, 'Plan'), back: await pickMode(p, start) });
    await sleep(1000);

    // Retry the newest reply: a new branch, its message typed once
    const retryBtn = q('.items .actions.newest button[aria-label="retry"]', p);
    const r0 = now();
    const beforeR = replies(p);
    retryBtn?.click();
    const rBusy = await until(() => busy(p), 30000);
    const rBusyMs = rBusy ? now() - r0 : null;
    await until(() => !busy(p) && q('.items .actions.newest', p), 120000, 50);
    rep({ step: 'retry', found: !!retryBtn, toWorkingMs: rBusyMs, totalMs: now() - r0, repliesBefore: beforeR, repliesAfter: replies(p) });
    await sleep(1500);

    rep({ step: 'stop', ...(await turn(p, 'Write a 1500-word story about a lighthouse keeper. Plain paragraphs, no headings.', { stopAfterChars: 1 })) });
    await sleep(2000);

    // three chats open: two more panes, each with its own claude
    splitPane(fp(), 'right');
    await sleep(300);
    splitPane(fp(), 'right');
    const all = await until(() => panesEls().length >= 3 && panesEls().every((x) => claudeUp(x)) && panesEls(), 40000, 100);
    await sleep(8000); // settle
    rep({ step: 'mem', panes: panesEls().length, allUp: !!all, pids: window.__TAURI__ ? await G().cmd('pids') : null });
    await sleep(6000);
  }

  // The jellyfish video frame by frame over two loops: every gap between shown frames, and where in the
  // file it was (a gap at the loop point is a hitch each time the 6 s loop starts again).
  async function videoDetail() {
    await G().cmd('top');
    await until(() => claudeUp(q('.pane')), 30000);
    await sleep(1500);
    const v = q('#jelly video');
    const cbs = [];
    let stop = false;
    const cb = (ts, m) => {
      cbs.push([ts, m.mediaTime, m.presentedFrames]);
      if (!stop) v.requestVideoFrameCallback(cb);
    };
    v.requestVideoFrameCallback(cb);
    const page = await frames(13000);
    stop = true;
    const gaps = [];
    for (let i = 1; i < cbs.length; i++) {
      const dt = cbs[i][0] - cbs[i - 1][0];
      const dm = cbs[i][1] - cbs[i - 1][1];
      if (dt > 60 || dm > 0.06 || dm < 0) gaps.push({ at: +cbs[i - 1][1].toFixed(3), next: +cbs[i][1].toFixed(3), ms: Math.round(dt), presented: cbs[i][2] - cbs[i - 1][2] });
    }
    const span = (cbs.at(-1)[0] - cbs[0][0]) / 1000;
    rep({ step: 'video-detail', seconds: +span.toFixed(2), callbacks: cbs.length, callbacksPerS: +((cbs.length - 1) / span).toFixed(2), presentedPerS: +((cbs.at(-1)[2] - cbs[0][2]) / span).toFixed(2), gaps, page });
  }

  // A test of one fix for the loop seam: no loop attribute; a second copy of the video waits at its first
  // frame and takes over when the first reaches its last frame (and back). Gaps measured as above.
  async function videoPingPong() {
    await G().cmd('top');
    await until(() => claudeUp(q('.pane')), 30000);
    await sleep(1500);
    const a = q('#jelly video');
    const b = a.cloneNode();
    b.removeAttribute('preload');
    b.style.cssText = 'position:absolute;inset:0;opacity:0';
    a.style.position = 'absolute';
    a.style.inset = '0';
    a.after(b);
    a.loop = b.loop = false;
    b.src = a.currentSrc;
    await new Promise((r) => (b.readyState >= 2 ? r() : b.addEventListener('loadeddata', r, { once: true })));
    const shown = [];
    let stop = false;
    const run = (cur, next) => {
      const cb = (ts, m) => {
        if (cur.style.opacity !== '0') shown.push([ts, m.mediaTime]);
        if (stop) return;
        if (m.mediaTime >= cur.duration - 0.05) {
          next.currentTime = 0;
          void next.play();
          next.requestVideoFrameCallback(() => {
            next.style.opacity = '';
            cur.style.opacity = '0';
            cur.pause();
            run(next, cur);
          });
        } else cur.requestVideoFrameCallback(cb);
      };
      cur.requestVideoFrameCallback(cb);
    };
    run(a, b);
    const page = await frames(13000);
    stop = true;
    const gaps = [];
    for (let i = 1; i < shown.length; i++) {
      const dt = shown[i][0] - shown[i - 1][0];
      if (dt > 60 || shown[i][1] < shown[i - 1][1]) gaps.push({ at: +shown[i - 1][1].toFixed(3), next: +shown[i][1].toFixed(3), ms: Math.round(dt) });
    }
    const span = (shown.at(-1)[0] - shown[0][0]) / 1000;
    rep({ step: 'video-pingpong', frames: shown.length, perS: +((shown.length - 1) / span).toFixed(2), gaps, page });
  }

  // A test of another fix: the video as one endless stream (MediaSource): the same 6 s appended again
  // and again at 6 s, 12 s, ... so playback never jumps back. Needs a fragmented copy of the file.
  async function videoStream() {
    await G().cmd('top');
    await until(() => claudeUp(q('.pane')), 30000);
    await sleep(1500);
    const v = q('#jelly video');
    v.pause();
    v.loop = false;
    let how = '';
    try {
      const buf = await (await fetch('assets/jellyfish/jelly-frag.mp4')).arrayBuffer();
      const M = window.ManagedMediaSource ?? window.MediaSource;
      const ms = new M();
      try {
        v.disableRemotePlayback = true;
        v.srcObject = ms;
        how = 'srcObject';
      } catch {
        v.src = URL.createObjectURL(ms);
        how = 'blob url';
      }
      await new Promise((r, j) => { ms.addEventListener('sourceopen', r, { once: true }); setTimeout(() => j(new Error('no sourceopen')), 5000); });
      const sb = ms.addSourceBuffer('video/mp4; codecs="avc1.640032"');
      let n = 0;
      const append = () => new Promise((r) => { sb.timestampOffset = 6 * n++; sb.addEventListener('updateend', r, { once: true }); sb.appendBuffer(buf); });
      await append();
      await append();
      setInterval(async () => {
        if (sb.updating) return;
        const end = sb.buffered.length ? sb.buffered.end(sb.buffered.length - 1) : 0;
        if (end - v.currentTime < 7) await append();
        else if (v.currentTime > 9 && sb.buffered.start(0) < v.currentTime - 8) sb.remove(0, v.currentTime - 6);
      }, 500);
      await v.play();
    } catch (e) {
      return rep({ step: 'video-stream', how, error: String(e) });
    }
    const cbs = [];
    let stop = false;
    const cb = (ts, m) => { cbs.push([ts, m.mediaTime]); if (!stop) v.requestVideoFrameCallback(cb); };
    v.requestVideoFrameCallback(cb);
    const page = await frames(13000);
    stop = true;
    const gaps = [];
    for (let i = 1; i < cbs.length; i++) {
      const dt = cbs[i][0] - cbs[i - 1][0];
      if (dt > 60) gaps.push({ at: +cbs[i - 1][1].toFixed(3), ms: Math.round(dt) });
    }
    const span = (cbs.at(-1)[0] - cbs[0][0]) / 1000;
    const seams = gaps.filter((g) => Math.abs(g.at - Math.round(g.at / 6) * 6) < 0.1);
    rep({ step: 'video-stream', how, perS: +((cbs.length - 1) / span).toFixed(2), from: +cbs[0][1].toFixed(2), to: +cbs.at(-1)[1].toFixed(2), seams, otherGaps: gaps.length - seams.length, page });
  }

  async function main() {
    if (document.readyState !== 'complete') await new Promise((r) => addEventListener('load', r, { once: true }));
    await until(() => launch.usableAt && launch.claudeAt, 45000);
    rep({ step: 'launch', ...launch, nav: performance.timeOrigin, fcp: performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? null });
    if (window.__gatePlan === 'full') await full();
    if (window.__gatePlan === 'video') await videoDetail();
    if (window.__gatePlan === 'video') rep({ step: 'video-how', streamed: !!q('#jelly video').srcObject, loop: q('#jelly video').loop });
    if (window.__gatePlan === 'video2') await videoPingPong();
    if (window.__gatePlan === 'video3') await videoStream();
    if (window.__gatePlan === 'memvideo') {
      await G().cmd('top');
      await until(() => claudeUp(q('.pane')), 30000);
      await sleep(20000); // three loops
      rep({ step: 'mem-video', pids: window.__TAURI__ ? await G().cmd('pids') : null });
      await sleep(5000);
    }
    rep({ step: 'done', errs });
  }
  main()
    .catch((e) => rep({ step: 'done', error: String(e?.stack ?? e).slice(0, 500), errs }))
    .then(() => sleep(500))
    .then(() => G().cmd('quit'));
})();
