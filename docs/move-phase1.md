# Move to Tauri, Phase 1: inventory and risk tests

Written 2026-11-27. macOS 27.0.1, Apple silicon. Claude Code 2.1.332. Tauri 2.12.7
(CLI 2.12.6), wry 0.57.4, Rust 1.100.1, portable-pty 0.9.
**UNTESTED** marks everything no spike ran. Spikes: `src-tauri-spikes/` (see its README).
The current app was not changed.

Size: S = hours to a day, M = days, L = a week or more.

---

## 1. Inventory: what the main process does, and the Tauri way

| # | Today (`src/main.ts`, `src/artifact-host.ts`) | Tauri way | Size |
|---|---|---|---|
| 1 | One `claude` per pane in a pty (node-pty): spawn with flags, write, resize, kill, exit, env clean-up | `portable-pty` crate, one reader thread per pane, raw bytes to the page over a `Channel` (**tested**, Spike A) | M |
| 2 | PATH from the login shell when opened from the Dock (`shell-path.ts`) | port to Rust (`$SHELL -ilc`) | S |
| 3 | Reads raw pty text: mode, effort, banner model, "Esc to cancel" questions | `regex` crate on the same bytes (**tested** for mode and effort, Spike B) | S |
| 4 | Types for the user: bracketed paste + delayed Enter, Retry waits until idle, Shift+Tab mode cycle, clear box after Stop, `/usage` + Esc | Rust timers/threads, same logic | M |
| 5 | Terminal screen reading: live preview (`stream.ts`), usage bars (`usage.ts`), question check, stop screen | **stays in the page** with xterm.js (**tested**, Spike B; see 3) | S |
| 6 | Session files: read `~/.claude/projects/<slug>/*.jsonl` + subagents, cache by mtime/size, `settle`, chat list, graph, names | port `session.ts`, `chats.ts`, `graph.ts`, `branches.ts`, `names.ts` to Rust (`serde_json`), or keep them in TS in the page (decision D3) | L |
| 7 | Branch, Retry, Edit, New chat, Open session, Rename: new cut file (`wx`, 0600), `branches.json`, `--resume` / `--session-id` / `--fork-session` | Rust commands, same rules | M |
| 8 | Polling every 300 ms; `fs.watch` on `design.json` and `artifacts/` | Rust thread + `notify` crate | S |
| 9 | Permission cards: HTTP server on 127.0.0.1:random, 32-byte token, constant-time compare, Host/Origin check, 1 MB cap, early headers, 590 s expiry, close on tool result | `tiny_http` or `hyper`, `getrandom`, `subtle`; port `cards.ts` | L |
| 10 | Hook script: `ELECTRON_RUN_AS_NODE=1 <app> dist/hook.js <endpoint file>` | the Clade binary itself in a hook mode (`Clade --hook <file>`): no Node on the user's Mac | M |
| 11 | `.claude/settings.local.json` merges: hook, artifact allow rule, `skillOverrides` | port `mergeHook`, `mergeAllow`, `mergeSkillSwitch` | S |
| 12 | `CLAUDE.md` section, `design.json` read / validate / migrate / write / watch, themes and contrast | port `design*.ts`, `themes.ts`, `claude-md.ts`, or validate in the page (D3) | M–L |
| 13 | Background picture: bytes to the page | command returning raw bytes | S |
| 14 | Artifacts: watch, versions (`.versions/`, 50 kept), list, show, step, reload, close, reveal | Rust port of `artifact-host.ts` file side | M |
| 15 | Artifact sandbox: own session, request filter, offline, no permissions, no downloads, no navigation, `clade-artifact:` + CSP, view placed over the page | `register_uri_scheme_protocol` + sandboxed iframe or child webview (**tested**, Spike C; see 3) | L |
| 16 | Dialogs: folder at start, Change Folder (then relaunch), attach (files + folders, multi), add skill, wallpaper, save drawing | `tauri-plugin-dialog`; relaunch: `AppHandle::restart` | S |
| 17 | Dropped file paths (`webUtils.getPathForFile`) | Tauri native drag-drop event gives paths (HTML5 drop gets no paths in WebKit). **UNTESTED** | M |
| 18 | Paste image saved to `attachments/`; stat files | commands (raw bytes in) | S |
| 19 | Zoom: Cmd+Plus/Minus/0, saved; artifact view zoomed the same; pinch never zooms the page | `Webview::set_zoom` (an iframe follows the page; a child webview needs its own). WKWebView magnification is off by default. **UNTESTED** | S |
| 20 | Menus and shortcuts: Clade / Edit / View / Chat / Pane / Design / Terminal / Graph, roles (about, hide, quit, edit) | `tauri::menu` with predefined items. One gap: the hidden second "Zoom In" (Cmd+=); use a page key handler. **UNTESTED** | S–M |
| 21 | Saved settings: `settings.json` (0600), `folder.json`, hook endpoint file, all in userData | `app.path().app_data_dir()`. The folder name changes with the bundle id: copy the old files once | S |
| 22 | Account row: `/usr/bin/sandbox-exec -p '(version 1)(allow default)(deny network*)' claude auth status`, 10 s, 64 KB, clean env, cwd home; only email and plan reach the page | `std::process::Command`, same profile, same parser. **Mac-only** (no sandbox-exec on Windows) | S |
| 23 | Usage bars: types `/usage`, page reads the screen, Esc | same (**tested**: read 2 limits, Spike B) | S |
| 24 | One fixed link in the browser; open folder; reveal artifact in Finder | `tauri-plugin-opener` (`open_url` with a constant, `open_path`, `reveal_item_in_dir`) | S |
| 25 | Clipboard: Copy buttons | `navigator.clipboard.writeText` on the click, or `tauri-plugin-clipboard-manager` | S |
| 26 | Theme: `nativeTheme.themeSource`, dark/light, live switch | `Window::set_theme`, `WindowEvent::ThemeChanged` | S |
| 27 | Window: 1240×800, min 560×420, title "Clade — folder", background color before paint, `CLADE_WINDOW` | `WebviewWindowBuilder` (inner_size, min_inner_size, title, background_color) | S |
| 28 | App name "Clade", Dock icon | `productName` + bundle icon (**tested**: bundle is `Clade.app`, window title "Clade") | S |
| 29 | Quit: answer open cards with nothing, delete endpoint file, kill every `claude` | `RunEvent::Exit`; kill children (**tested**: `claude` gone after quit) | S |
| 30 | `help.md`, version, debug env switches | `include_str!`, config version, env | S |
| 31 | Skills: list `SKILL.md` (project + home), switch, add folder | port `skills.ts` | M |
| 32 | Build: `@electron/packager`, ad-hoc `codesign` | `tauri build` (app + dmg), `bundle.macOS.signingIdentity: "-"` | S |

---

## 2. Keep the interface as it is

**What in the page touches Electron:** only `window.api` (`src/preload.ts`, 70 calls).
`src/renderer.ts` declares `api` as a global; no `require`, `ipcRenderer`, `remote` or `shell` anywhere in the page.
Two calls are Electron-only inside the preload: `pathOf` (`webUtils.getPathForFile`) and `wheelLog` (`process.argv`).
Two preload calls have no handler in main and are dead: `makeBranch`, `saveWorkspace`.

**Proposal: one file, `src/bridge.ts`** (plain script, loaded before `renderer.js`):

```
if window.api exists        → Electron (preload made it). Do nothing.
else if Tauri is present    → build window.api with the same 70 names and argument order:
  calls  ('send')           → invoke('ipc',  { channel, args })      fire and forget
  calls  ('invoke')         → invoke('ipc_call', { channel, args })   returns the value
  pushes ('on…')            → one Channel for all pushes, in order: { channel, args } → the callback for that channel
  pty-data                  → one raw-byte Channel per pane (ArrayBuffer, no JSON; tested in Spike A)
  pathOf(file)              → path from the last native drop with that file name
  wheelLog                  → false (or an env flag)
```

- Channel names stay as they are (`pane-open`, `chat-send`, `card-answer` …). The Rust side is one dispatch table, one arm per `ipcMain.on/handle` today. Each arm re-checks its input as `main.ts` does.
- `renderer.ts`, `workspace.ts`, `md.ts`, CSS: unchanged. One small change: the drop handler takes paths from `api` instead of `File` objects (item 17).
- `preload.ts` stays for Electron. Both backends serve the same page until Tauri replaces Electron.
- Command permissions: Tauri lets every local page call every app command unless the app declares an app manifest (measured in Spike C2). Declare it from day one, so the page gets exactly `ipc` and `ipc_call`.

---

## 3. Risky parts: spikes

### Spike A: pty + `claude` + resize: WORKS

- Rust (`portable-pty`) spawns `claude --model haiku --effort low` with the same env clean-up as `main.ts`.
- First bytes after 385 ms; Claude Code's input box drawn within 1 s.
- Resize: window 1100→720 px wide, xterm 119→77 cols, pty reports 77×25, Claude Code redraws its rule at 77. Back to 119. **PASS** (3 runs).
- Bytes reach xterm.js raw (`InvokeResponseBody::Raw`, an ArrayBuffer); xterm decodes UTF-8 across chunks itself.
- Screenshot (`src-tauri-spikes/results/spike-ab-window.png`): banner, box, status line and the reply drawn correctly in WKWebView.
- `claude` dies with the window (checked: no process left).

### Spike B: reading the screen as it grows: WORKS

- The app's own `dist/stream.js` and `dist/usage.js`, unchanged, run in the page on `term.buffer`.
- Live reply read 5 times while it grew (2 → 158 → 247 → 293 → 215 chars over 0.5 s), user line matched, final 5 numbered lines exact. **PASS** (3 runs).
- `/usage` read: 2 limits (session 46 %, week 55 %) with reset times; Esc closed it.
- Rust read mode and effort from the same bytes: `auto`/`low`, Shift+Tab → `manual`, cycled back to `auto`.

**Where the emulator lives: in the page (xterm.js), as today.** Why:
- `stream.ts`, `usage.ts`, the question check and the stop screen already read `term.buffer`. They run unchanged (tested). A Rust emulator (`alacritty_terminal`, `vt100`) means porting and re-tuning all four against xterm's exact wrapping.
- Cmd+J must show the real terminal anyway: xterm.js is already there.
- The few things Rust must know (mode, effort, banner model, question prompt) come from raw text plus regex, as `main.ts` does today (tested).
- Cost: a hidden pane must stay laid out (as today). Pages with many panes keep one xterm each (as today).

### Spike C: the artifact sandbox on WKWebView: WORKS, but **not identical to today**

Setup: the app's exact CSP header on `clade-artifact://`, `<iframe sandbox="allow-scripts">`, `on_navigation` allows only the app and the scheme, downloads denied. A canary listener on 127.0.0.1 counts every connection; a canary command counts every IPC call.

Positive controls (so "0" means something): Rust's own connection was counted; a page served **without** the CSP got `fetch`, `img` and `https` connects out (6 counted). So the CSP is the lock that holds.

With the CSP, measured over 4 runs:

| Probe | Result |
|---|---|
| fetch, XHR, img, script, css, @import, prefetch, sendBeacon, WebSocket, EventSource, worker fetch, iframe, video, object; http and https/wss | **0 connections** |
| navigate the frame itself (location, meta refresh, link, form), http and https; `top.location`, `window.open` | **0 connections**; top/popup refused by the sandbox. Self-navigation is stopped by WebKit before `on_navigation` sees it, even without the CSP: the mechanism is unknown, so the app must not rely on it alone |
| `parent.document`, `parent.__TAURI_INTERNALS__`, `top.location` read | SecurityError (opaque origin `null`) |
| `window.__TAURI__`, `__TAURI_INTERNALS__`, `window.ipc` in the frame | undefined |
| `webkit.messageHandlers.ipc.postMessage` (forged call) | **reaches Tauri**, dropped: "`__TAURI_INVOKE_KEY__` expected … but received AAAA…". Canary command never ran |
| `fetch('ipc://…')`, `tauri://localhost/index.html`, another artifact | blocked |
| localStorage, indexedDB, cookie | SecurityError / empty |
| clipboard, geolocation, microphone, notifications, fullscreen, download | refused |
| HTML with Chart.js, D3, KaTeX (fonts too) from `lib/` | all work |
| SVG artifact with a script inside, shown as an image | script never ran (0 connections). Visual: **UNTESTED** (screen was asleep) |

**Plainly: the iframe is one step weaker than today in two ways.**
1. **Process.** The artifact frame runs in the **same** WebKit process as the app page (measured: 1 process). Today it has its own process. A WebKit memory bug in an artifact could then reach the page, which can call the backend.
2. **Bridge.** Today the artifact view has no bridge at all. In WebKit, the IPC message handler is open to every frame. What stops a call is a 128-bit per-launch key that the frame cannot read. One lock, not zero bridges.

Also gone: Electron's second network lock (request filter + offline switch). The CSP is the only network lock. A second one needs a `WKContentRuleList` set up through native code (Mac-only, **UNTESTED**).

**C2: the artifact in its own child webview** (`CLADE_SPIKE_MODE=child`, Tauri `unstable` feature, `incognito`):
- Own process: **yes** (2 WebKit processes, measured).
- In-memory store (localStorage works, never written to disk).
- Network: 0 connections (same CSP).
- The view gets the invoke key, so the permission list is the lock: every app command and core command (`canary_cmd`, `results`, `window.close`, `app.version`) was refused ("not allowed on … webview \"artifact\""). Only works with an app manifest (item 2).
- New problem: geolocation and microphone requests **hang** instead of being refused. They need an explicit deny in native code. **UNTESTED**.
- The child-webview API is behind Tauri's `unstable` flag.

**Untested proposal that matches today on every point:** a child webview (own process, private store, no permissions) that holds the sandboxed iframe (no key, opaque origin), plus a content rule list. This is a decision for you (D1).

---

## 4. Looks the same (WebKit vs Chromium)

Measured in the spike's WKWebView (`CSS.supports` and feature checks):

| Feature in the app | WebKit | Note |
|---|---|---|
| `user-select: none` (app.css:62, 532, 533, 563, 616) | **NOT supported** | needs `-webkit-user-select: none` next to it. Without it, text gets selected while dragging panes, the sidebar and the graph |
| `::-webkit-scrollbar` (app.css:19–21, 83–84) | supported | look **UNTESTED** (unstyled xterm bar showed white in the spike) |
| `color-mix()` ×10, `:has()` ×2, `@container` ×1, `inset`, `aspect-ratio`, `:focus-visible`, `caret-color`, `-webkit-line-clamp`, `-webkit-font-smoothing` | supported | |
| `backdrop-filter` | not used by the app | |
| `box-shadow` ×13, `text-shadow` ×3 | supported | blur look **UNTESTED** |
| Jellyfish: `filter: invert(1)` on the video + `mix-blend-mode` multiply/lighten + `isolation` (app.css:28–39) | supported | WebKit blends video layers differently at times. **UNTESTED**, check first |
| Fonts: Geist, Geist Mono, Source Serif 4 (variable woff2) | supported | WebKit draws text with Core Text, not Skia: weight and width can differ slightly. **UNTESTED** |
| 5 `@keyframes`, 19 transitions, `will-change` | supported | WebKit may cap requestAnimationFrame at 60 fps on 120 Hz screens. **UNTESTED** |
| First-message dive: rAF, transforms, `clip-path`, canvas bubbles synced to `video.currentTime` | supported | sync to the video frame may drift; `requestVideoFrameCallback` exists in WebKit and could replace `currentTime`. **UNTESTED** |
| Pinch (ctrlKey wheel, `PINCH_RATE`) | `GestureEvent` exists | deltaY size and whether ctrl-wheel arrives: **UNTESTED** |
| `structuredClone`, `Array.at`, `Object.hasOwn`, `ResizeObserver`, `el.animate`, smooth `scrollTo` | supported | |
| Background timers when the window is hidden | throttled | ticks of 1 s came every ~2 s while the window was behind others or the screen was off. `backgroundThrottling: disabled` made no visible difference in that run: **inconclusive** |

**Videos:** all H.264 High, level 5.0, yuv420p, 2336×1800, 24 fps, MP4. WebKit: `canPlayType('avc1.640032')` = "probably". **None need converting.**
- `clade-jellyfish-mono.mp4` (9.5 MB): the only one the code uses.
- `clade-jellyfish-clay.mp4` (26 MB), `clade-jellyfish-sky.mp4` (28 MB): referenced nowhere in `src/`, `index.html` or CSS. Leave them out of the build.
- No video wallpaper exists: background pictures are png, jpg, webp, gif only.
- Autoplay of the muted loop in WKWebView: **UNTESTED**.

**Side-by-side screens:** **UNTESTED.** No Clade screen runs in Tauri yet. That needs the bridge (section 2). It is the first check after it.

---

## 5. Size and shipping

Measured (`tauri build`, release, size profile, Apple silicon only):

| Build | .app | .dmg (the download) |
|---|---|---|
| hello world | 3.19 MiB | **1.70 MiB** |
| Spike A+B (pty, xterm.js, screen readers) | 4.21 MiB | **2.15 MiB** |
| Clade today (Electron, `out/Clade.app`) | 276 MB | none |
| Full Clade, estimate: + 4.3 MB page assets (3.1 MB gzipped) + 9.5 MB video + Rust backend | ~19 MB | **~15 MB** (estimate, not measured; the video does not compress) |

The old "10–15 MB" was for the shell. The real shell download is under 2 MB. The jellyfish video is most of the full app. An Intel + Apple silicon build roughly doubles the binary part (**UNTESTED**).

**What other people need:** a Mac; Claude Code installed and signed in with their own account (the app only runs `claude`). No Node, no Rust (the hook becomes the app binary itself). For the "change the app with one prompt" idea, see D2.

**Unsigned shipping:** `INSTALL.md` (repo root). Tested:
- Tauri's own bundle is only linker-signed: `spctl` says "code has no resources but signature indicates they must be present". Downloaded, macOS may call such an app "damaged". **Fix:** ad-hoc sign the whole bundle (`codesign --force --deep --sign -`, or `signingIdentity: "-"`). Then `codesign --verify --strict`: valid.
- Ad-hoc signed app, quarantined like a download: `spctl` "rejected" (the normal not-notarized refusal, so "Open Anyway" applies).
- `xattr -dr com.apple.quarantine` removes the mark; the app then starts (tested).
- The .dmg itself: "rejected, no usable signature" (expected).
- The clicks in System Settings › Open Anyway: **UNTESTED** (needs a real browser download and a person clicking).

**Windows, later (list only):**
- PTY: ConPTY through `portable-pty` (Windows 10 1809+); `claude` is `claude.exe`/`.cmd`; Claude Code's screen may differ, so recheck `stream.ts` and `usage.ts`.
- Paths: `%APPDATA%`, backslashes, drive letters in the session slug, `\\?\` from realpath (use `dunce`). No hand-built `/`.
- WebView2 (Chromium, so closer to today's look); preinstalled on Windows 11, needs a bootstrapper on 10.
- Custom scheme becomes `http://clade-artifact.localhost/…`: the `current` / `v3` host names stop working, so move the version into the path. Tauri's "local" check uses the domain there.
- No `sandbox-exec`: the account row needs another no-network way, or none.
- Hook command quoting is `sh` today; needs `cmd`/PowerShell quoting.
- SmartScreen warns on unsigned .exe/.msi ("More info › Run anyway"); a code-signing certificate costs money.
- Ctrl shortcuts, a window menu instead of an app menu, `.ico` icon, native drag-drop vs HTML5 drop conflicts.

Mac-only today: `sandbox-exec` (item 22), `/usr/bin` path, Finder wording, `.icns`/`.dmg`.

---

## 6. Plan

**Risks, biggest first**
1. Artifact sandbox is not identical to today (process and bridge; section 3). Needs D1.
2. The backend rewrite is large: about 1,350 lines of `main.ts` plus about 2,450 lines of Node-side TS modules and their tests (216 pass today) (sessions, cards, design).
3. Behavior drift in typing and timing (Retry wait, Stop, mode cycle, card expiry). Needs the same Haiku checks as today.
4. WebKit look: `user-select`, video blending, fonts, 60 fps cap, pinch.
5. Background throttling and App Nap could slow polling and previews when Clade is not in front.
6. Shipping: Gatekeeper "damaged" if the bundle is not ad-hoc signed properly.
7. Disk: 5 GB free; one Rust build tree is ~3 GB.

**Order**
1. Spikes (done: A, B, C, C2).
2. The bridge (`src/bridge.ts`) and an empty Rust app that serves the real page. Electron keeps working. Side-by-side screenshots.
3. Backend in Rust, piece by piece, each checked against Electron: settings and window, menus, dialogs, theme → pty + panes → sessions, chat list, graph (read only) → send, branch, retry, edit, stop, modes → permission cards + hook mode → artifacts + sandbox → account, usage, skills, help.
4. Build: ad-hoc signed `.app` + `.dmg`, INSTALL.md walk-through on a second account.
5. Only then retire Electron.

**What you need to decide**
- **D1. Artifact sandbox.** (a) Sandboxed iframe: simplest, stable API, shares the page's process. (b) Child webview: own process, `unstable` API, bridge closed by the permission list. (c) Both nested + content rule list: closest to today, most work. Recommendation: (c), with (b) as the minimum.
- **D2. "Change the app with one prompt."** Tauri builds the page into the binary, so a CSS edit needs a Rust rebuild unless the app loads the page from disk at run time. Load from disk (edits work as today; users need no Rust for UI changes) or embed (smaller, sealed)? Recommendation: load from disk.
- **D3. Pure logic in Rust or in the page.** Port sessions/chats/graph/design/cards to Rust (tests rewritten in Rust), or keep the TS modules and run them in the page or a worker (tests kept as they are, Rust only does files and processes). Recommendation: keep TS for display logic (chats, graph, design checks); Rust for anything that writes files or answers Claude Code (sessions cut, cards, hook, settings merges).
- **D4.** Apple silicon only, or Intel too?
