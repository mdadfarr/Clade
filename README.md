<p align="center">
  <img src="./assets/readme/hero.svg" width="100%" alt="Clade: a desktop chat window for Claude Code on macOS. A chat drawn as a reply tree with one branch.">
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/readme/chat-dark.png">
    <img src="./assets/readme/chat-light.png" width="100%" alt="Clade showing a chat: a question about a box on a ramp, and Claude's reply with a free-body diagram drawn in the chat and the three forces written as math.">
  </picture>
</p>

Clade is a Mac app that puts a chat window on top of
[Claude Code](https://code.claude.com/docs/en/overview). It runs your own
`claude` in a hidden terminal, types what you type, and draws the chat from
Claude Code's session file. Clade has no AI, account or API of its own: Claude
Code does the work, with your login.

> [!NOTE]
> Early version (0.0.1). macOS on Apple silicon only. You build the app
> yourself from this repository; there is no download.

## What you need

- A Mac with Apple silicon (M1 or later). Tested on macOS 27.
- [Claude Code](https://code.claude.com/docs/en/overview), installed and
  signed in: open Terminal, run `claude`, and finish its login once.
- [Node.js](https://nodejs.org) 22 or later.
- Git. The first time you run `git`, macOS offers to install the Command Line
  Tools; accept. (Or download this repository as a ZIP from GitHub.)

## Build and open

```sh
git clone https://github.com/mdadfarr/Clade.git
cd Clade
npm ci
npm test
npm run package
```

`npm ci` downloads Electron (about 100 MB). `npm run package` builds
`out/Clade.app` (about 290 MB).

1. Drag `out/Clade.app` into **Applications**.
2. Open **Clade** from Applications, Launchpad or Spotlight.
3. Pick a folder to work in. Clade opens that folder next time; **Clade ›
   Change Folder…** (`Cmd+O`) picks another one.
4. The first time you use a folder, Claude Code asks whether you trust it.
   Clade shows Claude Code's terminal for that question: choose **Yes, I trust
   this folder**. Its warning lists the permission hook and the `artifacts/`
   rule that Clade added (see [Files Clade adds](#files-clade-adds-to-your-project)).

The app is signed only for the Mac that built it (ad hoc, not notarized), so
it opens there without a warning. A copy sent to another Mac is blocked by
macOS; each person should build their own.

To get a newer version: `git pull`, `npm ci`, `npm run package`, then replace
the app in Applications.

### If something is wrong

- **The sidebar says "Claude Code not found".** Install Claude Code, check that
  `claude` works in a new Terminal window, then quit and reopen Clade. Clade
  finds `claude` through your login shell's `PATH`, like Terminal does.
- **The sidebar says "Not signed in".** Clade opens Claude Code's terminal:
  finish its setup and login there, or run `claude` in Terminal. Then send your
  message.
- **Nothing happens after you send.** Press `Cmd+J` to see Claude Code's
  terminal. It may be asking something there.

## What it does

<p align="center">
  <img src="./assets/readme/side-panel.png" width="100%" alt="The side panel showing ramp.html, a page Claude wrote with a slider for the ramp angle and the forces drawn on a ramp.">
  <br><em>A page Claude wrote, open in the sandboxed side panel</em>
</p>

<p align="center">
  <img src="./assets/readme/permission-card.png" width="100%" alt="A permission card: Claude wants to create forces.md, with the file's text, Allow once and Deny buttons, and a time bar.">
  <br><em>Claude Code's permission question as a card</em>
</p>

<details>
<summary>More screenshots: split panes and the reply graph</summary>
<br>
<p align="center">
  <img src="./assets/readme/split-panes.png" width="100%" alt="Two chats side by side: a branch of the ramp chat with a new diagram, and a second chat.">
  <br><em>Two chats side by side, each with its own <code>claude</code></em>
</p>
<p align="center">
  <img src="./assets/readme/reply-graph.png" width="100%" alt="The reply graph: one chat as a tree of replies with a dashed branch, and a second chat.">
  <br><em>The reply graph: every branch of every open chat</em>
</p>
</details>

- **Chat.** Replies in a reading font, your messages in a bubble, tool steps
  folded into one line, code with Copy, math (KaTeX), tables, and named colors.
  A reply shows as plain text while Claude writes it.
- **Drawings.** Claude draws diagrams in the reply (forces, memory, graphs,
  flows). Clade reads them with its own strict parser: only shapes and text
  are kept, in the app's colors, so they follow light and dark mode. Copy and
  Save on hover.
- **Side panel.** For a calculator, a chart with controls or a long document,
  Claude writes one `.html` or `.md` file into `artifacts/`. The panel opens
  when the file is written. The page runs in a sandbox with no network; Chart.js,
  D3 and KaTeX are bundled. Every save is kept as a version.
- **Permission cards.** Claude Code's questions as cards with Allow once and
  Deny (with a reason). Clade never answers for you.
- **Message box.** Attach files (paperclip, drop, or paste an image; Claude Code
  gets the paths), and pick Claude Code's permission mode, thinking level,
  skills and model.
- **Branches.** Copy, Retry and Branch under every reply; edit a sent message;
  a version switcher where a reply has siblings; the reply graph (`Cmd+G`).
- **Panes.** Several chats side by side (`Cmd+D`), each running its own `claude`.
- **Look.** Light, dark or system, and an accent color. Settings with `Cmd+,`.
- **Terminal.** `Cmd+J` shows Claude Code's own terminal at any time.
- **Account menu** (bottom of the sidebar): your plan, usage bars, settings and
  help.

| Keys | |
|---|---|
| `Cmd+O` | change folder |
| `Cmd+T`, `Cmd+D`, `Cmd+W` | new chat pane, split right, close pane |
| `Cmd+U` | attach files |
| `Cmd+Shift+P` / `E` / `M` / `K` | mode, thinking, model, skills |
| `Shift+Tab` (in the message box) | next permission mode |
| `Esc` | stop Claude |
| `Cmd+G`, `Cmd+J` | reply graph, terminal |
| `Cmd+,` | settings |

## Privacy and network

- **Claude Code goes online; Clade does not.** Every message you send goes to
  Anthropic through Claude Code, the same as using `claude` in Terminal. Clade's
  own code makes no internet connections and has no analytics. In our test, the
  app's processes opened no outside connections.
- **One local server.** Clade listens on `127.0.0.1` only (random port, new
  token at each launch) so that Claude Code's permission hook can show its
  questions as cards.
- **Account row.** Clade runs `claude auth status` with network access blocked
  (`sandbox-exec`) and keeps only your email and plan. A Settings switch hides
  the email.
- **Usage bars.** When you open the account menu, Clade types `/usage` into
  Claude Code and reads the screen. Claude Code fetches those numbers from
  Anthropic.
- **One link.** "Source on GitHub" in the account menu opens this repository in
  your browser when you click it.
- **Side panel pages** run in their own sandbox with every network request
  blocked. They cannot reach the app or Claude Code.
- **Claude Code's Artifact tool** (pages published on claude.ai) is turned off
  for the sessions Clade starts (`--disallowedTools=Artifact`). Your own Claude
  Code settings are not changed.

## Files Clade adds to your project

In the folder you pick:

| File | What |
|---|---|
| `CLAUDE.md` | One section between `<!-- design-app:start -->` and `<!-- design-app:end -->` that tells Claude how to write replies, draw and make pages. The rest of the file is kept. |
| `design.json` | The look (theme, fonts, sizes). Created with defaults. |
| `.claude/settings.local.json` | The permission-card hook (its command starts with `CLAUDE_DESIGN_TERMINAL_HOOK=1` and points into Clade.app), an allow rule for `Write` and `Edit` inside `artifacts/` only, and `skillOverrides` for skills you switch off. Other settings in the file are kept. |
| `artifacts/` | Pages Claude writes, and `artifacts/.versions/` with older versions. |
| `attachments/` | Pictures you paste into the message box. |
| `branches.json`, `chat-names.json` | Which chat was branched from which, and names you give chats. |
| `backgrounds/` | A background picture, if you pick one. |
| `.claude/skills/<name>/` | A skill you add from a folder. |

Outside the folder:

- `~/.claude/projects/…`: Claude Code's session files. Clade reads them. Branch,
  Retry and Edit write a new session file there; existing files are never
  changed.
- `~/Library/Application Support/Clade`: Clade's own settings and the last folder.
- `~/Library/Caches/com.clade.app` and `~/Library/Preferences/com.clade.app.plist`:
  made by macOS and Electron.

If you move Clade.app after using it, open each folder in Clade once so the hook
points at the new place.

## Uninstall

1. Quit Clade and drag **Clade** from Applications to the Trash.
2. Delete `~/Library/Application Support/Clade`,
   `~/Library/Caches/com.clade.app` and
   `~/Library/Preferences/com.clade.app.plist`.
3. In each folder you used with Clade:
   - In `CLAUDE.md`, delete the section from `<!-- design-app:start -->` to
     `<!-- design-app:end -->`.
   - In `.claude/settings.local.json`, delete the `PermissionRequest` hook whose
     command starts with `CLAUDE_DESIGN_TERMINAL_HOOK=1`, and the two allow
     rules `Write(/artifacts/**)` and `Edit(/artifacts/**)`.
   - Delete `design.json`, `branches.json` and `chat-names.json`. Keep or delete
     `artifacts/`, `attachments/` and `backgrounds/`: they hold your content.

Your Claude Code login, settings and chats are not touched.

## Development

```sh
npm start -- /path/to/folder   # run from source with Electron (the folder is optional)
npm test
```

`out/Clade.app` is a copy: run `npm run package` again to get changes into it.
Debug switches: `CLADE_WINDOW=900x640` (start size), `CLADE_ARTIFACT_LOG=1`
(print blocked side-panel requests), `CLADE_WHEEL_LOG=1` (print wheel events).

<details>
<summary>Where things are in the source</summary>

| File | What |
|---|---|
| `src/main.ts` | main process: claude in a pty, sessions, branches, cards, wiring |
| `src/renderer.ts`, `index.html`, `app.css`, `tokens.css` | the page |
| `src/session.ts`, `branches.ts`, `graph.ts`, `chats.ts` | session parsing, branch files, reply graph, chat list |
| `src/cards.ts`, `hook.ts` | permission cards and the Claude Code hook |
| `src/md.ts`, `markup.ts`, `highlight.ts`, `diagrams.ts`, `draw.ts` | replies, blocks, code coloring, drawings |
| `src/artifacts.ts`, `artifact-host.ts` | side panel rules and the sandboxed view |
| `src/design*.ts`, `themes.ts` | design.json, contrast checks, accents |
| `src/settings.ts`, `composer.ts`, `skills.ts`, `stream.ts` | app settings, attachments, skills, live preview |
| `src/account.ts`, `usage.ts`, `shell-path.ts` | `auth status`, `/usage`, `PATH` from the login shell |
| `src/claude-md.ts`, `help.md` | the CLAUDE.md section and the in-app help |
| `scripts/package.mjs` | builds `out/Clade.app` |
| `docs/` | test findings and the Tauri move plans |

</details>

### Tauri version (unfinished)

`src-tauri/` holds a Tauri shell that is not finished: the app it builds needs
this repository and Node.js at run time, and its side panel is empty. Use the
Electron build above. `npm run app:dev` and `npm run app:build` are for working
on it only.

## License

[MIT](LICENSE). Bundled in the app: Electron (MIT), xterm.js (MIT), node-pty
(MIT), Chart.js (MIT), D3 (ISC), KaTeX (MIT), and the fonts Geist, Geist Mono
and Source Serif 4 (SIL Open Font License 1.1).
