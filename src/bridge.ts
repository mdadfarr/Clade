// The page's one way to its backend is `window.api` (see preload.ts for the list). In the current shell
// preload.ts makes it and this file does nothing. In the new shell there is no preload: this file makes
// the same object over the shell's own calls, so no other page file changes.
//   - a call goes to the backend as (channel, args), with the same channel names as preload.ts
//   - everything the backend sends to the page comes back, in order, on one stream
// Plain script (no imports); loaded before every other page script.
(() => {
  type Cb = (...a: unknown[]) => void;
  const w = window as unknown as Record<string, any>;
  const core = w.__TAURI__?.core;
  if (w.api || !core) return;

  // Bytes (a pasted picture, the wallpaper) travel as base64 inside the JSON.
  const b64 = (u: Uint8Array) => {
    let s = '';
    for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
    return btoa(s);
  };
  const enc = (v: unknown) => (v instanceof Uint8Array ? { __bytes: b64(v) } : v);
  const dec = (v: unknown): unknown => {
    if (v && typeof v === 'object' && typeof (v as { __bytes?: unknown }).__bytes === 'string') {
      const s = atob((v as { __bytes: string }).__bytes);
      const u = new Uint8Array(s.length);
      for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
      return u;
    }
    return v;
  };

  const listeners = new Map<string, Cb[]>();
  const stream = new core.Channel();
  stream.onmessage = (m: { ch: string; args: unknown[] }) => {
    for (const cb of listeners.get(m.ch) ?? []) cb(...(m.args ?? []).map(dec));
  };
  void core.invoke('listen', { events: stream });

  const send = (ch: string) => (...a: unknown[]) => void core.invoke('ipc', { ch, args: a.map(enc) });
  const call = (ch: string) => (...a: unknown[]) => core.invoke('ipc_call', { ch, args: a.map(enc) }).then(dec);
  const on = (ch: string) => (cb: Cb) => {
    const l = listeners.get(ch) ?? [];
    l.push(cb);
    listeners.set(ch, l);
  };

  w.api = {
    appStart: call('app-start'),
    paneOpen: send('pane-open'),
    paneClose: send('pane-close'),
    paneFocus: send('pane-focus'),
    makeBranch: call('make-branch'),
    saveWorkspace: send('workspace-save'),
    onPaneTitles: on('pane-titles'),
    onPaneModes: on('pane-modes'),
    onFocusPane: on('focus-pane'),
    write: send('pty-write'),
    resize: send('pty-resize'),
    send: send('chat-send'),
    onChat: on('chat'),
    branch: send('branch'),
    retry: send('retry'),
    edit: send('edit'),
    copy: send('copy'),
    onNote: on('note'),
    onPrefill: on('prefill'),
    openSession: send('open-session'),
    onGraph: on('graph'),
    onToggleGraph: on('toggle-graph'),
    onTermReset: on('term-reset'),
    onToggleTerm: on('toggle-term'),
    onData: on('pty-data'),
    onCards: on('cards'),
    onShowTerm: on('show-term'),
    onCheckQuestion: on('check-question'),
    wheelLog: false,
    logWheel: send('wheel-log'),
    answerCard: send('card-answer'),
    onDesign: on('design'),
    onChats: on('chats'),
    newChat: send('new-chat'),
    renameChat: send('rename-chat'),
    deleteChat: send('delete-chat'),
    highlightAdd: send('highlight-add'),
    highlightRemove: send('highlight-remove'),
    onHighlights: on('highlights'),
    // A dropped file's path comes from the shell's own drop event (not wired yet): '' means unknown.
    pathOf: (file: File) => (file as File & { path?: string }).path ?? '',
    pickFiles: call('pick-files'),
    statFiles: call('stat-files'),
    savePaste: call('save-paste'),
    stop: send('stop'),
    stopScreen: send('stop-screen'),
    setOptions: send('set-options'),
    nextMode: send('next-mode'),
    zoom: send('zoom'),
    onSettings: on('settings'),
    onShortcut: on('shortcut'),
    skillsList: call('skills-list'),
    skillSwitch: call('skill-switch'),
    skillAdd: call('skill-add'),
    designSet: send('design-set'),
    onBgPicture: on('bg-picture'),
    onAccount: on('account'),
    accountRefresh: send('account-refresh'),
    showUsage: send('show-usage'),
    usageOpen: call('usage-open'),
    usageClose: send('usage-close'),
    saveDrawing: send('save-drawing'),
    openSource: send('open-source'),
    helpText: call('help-text'),
    appVersion: call('app-version'),
    resetDesign: send('reset-design'),
    openFolder: send('open-folder'),
    changeFolder: send('change-folder'),
    openArtifact: send('artifact-open'),
    stepArtifact: send('artifact-step'),
    reloadArtifact: send('artifact-reload'),
    closeArtifact: send('artifact-close'),
    revealArtifact: send('artifact-reveal'),
    artifactBounds: send('artifact-bounds'),
    onArtifacts: on('artifacts'),
    onArtifactShown: on('artifact-shown'),
  };
})();
