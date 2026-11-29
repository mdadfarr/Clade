// A stand-in so the new shell can run the real page before its own backend exists: this runs the current
// backend (main.ts, unchanged) under plain Node, with the few shell calls main.ts makes answered by the new
// shell over stdin/stdout. Development and comparison only; it is never part of a build users get, and it
// goes away piece by piece as the backend moves into the shell.
//
// Shell -> here (stdin), one JSON object per line:
//   hello {userData, dark}   send {ch, args}   invoke {id, ch, args}   nres {id, value}   menu {id}
//   page {ev: 'start'|'finish'}   theme {dark}   closed   quit
// Here -> shell (stdout), one line each, a tag letter then JSON:
//   E {ch, args}: to the page    R {id, ok, value|error}: an invoke's answer
//   N {op, ...}: a shell action  Q {id, op, ...}: a shell action with an answer (nres)
import { EventEmitter } from 'events';
import * as os from 'os';
import * as readline from 'readline';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const Module = require('module') as { _load: (request: string, parent: unknown, isMain: boolean) => unknown };

// stdout carries the protocol: everything main.ts prints goes to stderr.
console.log = console.info = (...a: unknown[]) => console.error(...a);

const out = (tag: string, o: unknown) => process.stdout.write(tag + JSON.stringify(o) + '\n');
const enc = (v: unknown): unknown => (v instanceof Uint8Array ? { __bytes: Buffer.from(v).toString('base64') } : v);
const dec = (v: unknown): unknown =>
  v && typeof v === 'object' && typeof (v as { __bytes?: unknown }).__bytes === 'string' ? new Uint8Array(Buffer.from((v as { __bytes: string }).__bytes, 'base64')) : v;

let asked = 0;
const answers = new Map<number, (v: unknown) => void>();
const ask = (op: string, o: Record<string, unknown>) =>
  new Promise<unknown>((resolve) => {
    const id = ++asked;
    answers.set(id, resolve);
    out('Q', { id, op, ...o });
  });

// ---- the parts of the shell API main.ts and artifact-host.ts use ----
let userData = os.tmpdir();
let systemDark = false;
let source: 'system' | 'light' | 'dark' = 'system';
let readyResolve: () => void = () => {};
const ready = new Promise<void>((r) => (readyResolve = r));

const app = Object.assign(new EventEmitter(), {
  isPackaged: false,
  setName: () => {},
  getPath: (name: string) => (name === 'userData' ? userData : os.tmpdir()),
  whenReady: () => ready,
  dock: { setIcon: () => {} },
  relaunch: (o?: { args?: string[] }) => out('N', { op: 'relaunch', args: o?.args ?? [] }),
  quit: () => quit(),
});
let quitting = false;
function quit(): void {
  if (quitting) return;
  quitting = true;
  app.emit('will-quit');
  process.stdout.write('N' + JSON.stringify({ op: 'quit' }) + '\n', () => process.exit(0));
}

// A class, not Object.assign: Object.assign would copy the getters' values once and drop the setter.
class NativeTheme extends EventEmitter {
  get shouldUseDarkColors(): boolean {
    return source === 'system' ? systemDark : source === 'dark';
  }
  get themeSource(): 'system' | 'light' | 'dark' {
    return source;
  }
  set themeSource(s: 'system' | 'light' | 'dark') {
    if (s === source) return;
    source = s;
    out('N', { op: 'theme', source: s });
  }
}
const nativeTheme = new NativeTheme();

const wc = Object.assign(new EventEmitter(), {
  send: (ch: string, ...args: unknown[]) => out('E', { ch, args: args.map(enc) }),
  setZoomFactor: (factor: number) => out('N', { op: 'zoom', factor }),
  setVisualZoomLevelLimits: () => Promise.resolve(), // the new shell never zooms the page on a pinch
  isDestroyed: () => closed,
});
let closed = false;
let winOpts: Record<string, unknown> = {};
class BrowserWindow extends EventEmitter {
  static all: BrowserWindow[] = [];
  static getAllWindows = () => BrowserWindow.all;
  webContents = wc;
  contentView = { addChildView: () => {}, removeChildView: () => {} };
  constructor(o: Record<string, unknown>) {
    super();
    const { webPreferences: _w, icon: _i, ...rest } = o;
    winOpts = rest;
    BrowserWindow.all.push(this);
  }
  isDestroyed = () => closed;
  loadFile = (file: string) => out('N', { op: 'load', file, ...winOpts });
  setTitle = (title: string) => out('N', { op: 'title', title });
}

// ipcMain: the page's calls, by channel.
const ons = new Map<string, ((e: unknown, ...a: unknown[]) => void)[]>();
const handles = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
const event = { sender: wc };
const ipcMain = {
  on: (ch: string, fn: (e: unknown, ...a: unknown[]) => void) => void ons.set(ch, [...(ons.get(ch) ?? []), fn]),
  handle: (ch: string, fn: (e: unknown, ...a: unknown[]) => unknown) => void handles.set(ch, fn),
};

// The menu goes to the shell as data; a click comes back as the item's number.
type Item = { label?: string; accelerator?: string; role?: string; type?: string; visible?: boolean; click?: () => void; submenu?: Item[] };
const clicks = new Map<number, () => void>();
const menuData = (items: Item[]): unknown[] =>
  items.map(({ click, submenu, ...rest }) => {
    const id = click ? clicks.size + 1 : 0;
    if (click) clicks.set(id, click);
    return { ...rest, id, submenu: submenu ? menuData(submenu) : undefined };
  });
const Menu = {
  buildFromTemplate: (items: Item[]) => ({ items }),
  setApplicationMenu: (m: { items: Item[] }) => out('N', { op: 'menu', items: menuData(m.items) }),
};

const dialog = {
  showOpenDialog: async (a: unknown, b?: unknown) => (await ask('dialogOpen', { opts: (b ?? a) as Record<string, unknown> })) as { canceled: boolean; filePaths: string[] },
  showSaveDialog: async (a: unknown, b?: unknown) => (await ask('dialogSave', { opts: (b ?? a) as Record<string, unknown> })) as { canceled: boolean; filePath?: string },
};
const clipboard = { writeText: (text: string) => out('N', { op: 'clipboard', text }) };
const shell = {
  openPath: async (path: string) => (out('N', { op: 'openPath', path }), ''),
  openExternal: async (url: string) => out('N', { op: 'openExternal', url }),
  showItemInFolder: (path: string) => out('N', { op: 'reveal', path }),
};

// Artifacts are not shown through this stand-in: the new shell's own sandboxed view replaces artifact-host's.
class WebContentsView {
  webContents = { loadURL: () => Promise.resolve(), setWindowOpenHandler: () => {}, on: () => {}, setZoomFactor: () => {}, close: () => {} };
  setBackgroundColor() {}
  setVisible() {}
  setBounds() {}
}
const stubSession = {
  webRequest: { onBeforeRequest: () => {} },
  enableNetworkEmulation: () => {},
  setPermissionRequestHandler: () => {},
  setPermissionCheckHandler: () => {},
  on: () => {},
  protocol: { handle: () => {} },
};
const shellApi = {
  app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, shell, WebContentsView,
  protocol: { registerSchemesAsPrivileged: () => {} },
  session: { fromPartition: () => stubSession },
};

const load = Module._load;
Module._load = function (this: unknown, request, parent, isMain) {
  return request === 'electron' ? shellApi : load.call(this, request, parent, isMain);
};

// ---- the shell's messages ----
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let m: Record<string, any>;
  try {
    m = JSON.parse(line);
  } catch {
    return;
  }
  if (m.t === 'send') {
    for (const fn of ons.get(m.ch) ?? []) fn(event, ...(m.args ?? []).map(dec));
  } else if (m.t === 'invoke') {
    const fn = handles.get(m.ch);
    if (!fn) return out('R', { id: m.id, ok: false, error: `no handler for ${m.ch}` });
    Promise.resolve()
      .then(() => fn(event, ...(m.args ?? []).map(dec)))
      .then(
        (value) => out('R', { id: m.id, ok: true, value: enc(value ?? null) }),
        (e: unknown) => out('R', { id: m.id, ok: false, error: String((e as Error)?.message ?? e) }),
      );
  } else if (m.t === 'nres') {
    answers.get(m.id)?.(m.value);
    answers.delete(m.id);
  } else if (m.t === 'menu') {
    clicks.get(m.id)?.();
  } else if (m.t === 'page') {
    wc.emit(m.ev === 'start' ? 'did-start-loading' : 'did-finish-load');
  } else if (m.t === 'theme') {
    systemDark = !!m.dark;
    nativeTheme.emit('updated');
  } else if (m.t === 'hello') {
    userData = String(m.userData);
    systemDark = !!m.dark;
    readyResolve();
  } else if (m.t === 'closed') {
    closed = true;
    for (const w of BrowserWindow.all) w.emit('closed');
    app.emit('window-all-closed');
  } else if (m.t === 'quit') quit();
}).on('close', () => {
  // the shell is gone: stop every claude (win 'closed' in main.ts) and leave
  if (!closed) {
    closed = true;
    for (const w of BrowserWindow.all) w.emit('closed');
  }
  quit();
});

require('./main');
