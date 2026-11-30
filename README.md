# Clade

Clade is a Mac app that puts a chat window on top of
[Claude Code](https://code.claude.com/docs/en/overview), with branching
replies, a reply graph, and a map and outline for long replies.

<p align="center">
  <img src="./assets/readme/hero.png" width="100%" alt="Clade in dark mode: the chat list on the left, a reply about avoiding double frees in C with a colored map of its sections, and the outline rail on the right listing the reply's headings.">
</p>

<details>
<summary><b>▶ Watch: the new-chat screen</b></summary>
<br>
<p align="center">
  <img src="./assets/readme/demo-new-chat.gif" width="100%" alt="Clade's new-chat screen: the heading What are we working on?, the message box, and jellyfish moving slowly behind it.">
</p>
</details>

Clade runs your own `claude` in a hidden terminal, types what you send, and
draws the chat from Claude Code's session file. It has no AI, account or API
of its own: Claude Code does the work, with your login.

> [!NOTE]
> Early version (0.0.1). macOS on Apple silicon only. You build the app
> yourself from this repository; there is no download.

## Features

### Branching and the reply graph

Hover a reply for **Copy**, **Retry** and **Branch**. Branch starts a new
version of the chat that ends at that reply. Where a reply has other versions,
the **‹ 2 / 2 ›** switcher under it steps between them.

<p align="center">
  <img src="./assets/readme/branching.png" width="620" alt="The end of a reply with the version switcher showing 2 / 2, the Copy, Retry and Branch buttons, and the pointer on Branch with its tooltip: Branch: new branch that ends at this reply, in this pane.">
</p>

<details>
<summary><b>▶ Watch: branch from the graph and send a new question</b></summary>
<br>
<p align="center">
  <img src="./assets/readme/demo-branching.gif" width="100%" alt="In the reply graph, the pointer hovers a reply and clicks Branch from here. A new empty branch opens; the user types explain graphs more and sends it. After Claude's reply, the graph shows the new reply as a new node.">
</p>
</details>

The reply graph (`Cmd+G`, or **Graph** at the top right) draws every open chat
as a tree, one node per reply. Click a node to open that reply, or hover it
and click **Branch from here** to start a new branch there.

<p align="center">
  <img src="./assets/readme/reply-graph.png" width="700" alt="The reply graph of a chat about C memory: one question, then four versions branching off it, with the current reply outlined.">
</p>

<details>
<summary><b>▶ Watch: open the graph and jump to a reply</b></summary>
<br>
<p align="center">
  <img src="./assets/readme/demo-reply-graph.gif" width="100%" alt="A chat about CPUs; the reply graph opens, the pointer hovers a node to preview the reply, clicks it, and the chat opens at that reply.">
</p>
</details>

### Map

A long reply can open with a map: a small tree of its sections. Click a node
and the chat scrolls to that section. The arrows fold a branch of the map.

**1. Click**

<p align="center">
  <img src="./assets/readme/map-1-click.png" width="600" alt="A reply titled Why GPUs Are Good at AI with a map of its sections; the pointer is on the map node Tensor cores.">
</p>

**2. Jump**

<p align="center">
  <img src="./assets/readme/map-2-jump.png" width="600" alt="The same chat scrolled to the Tensor cores section.">
</p>

<details>
<summary><b>▶ Watch: click a map node</b></summary>
<br>
<p align="center">
  <img src="./assets/readme/demo-map.gif" width="100%" alt="A reply titled How results get ranked with a map; the pointer clicks the node User behavior and the chat scrolls to that section.">
</p>
</details>

### Outline rail

When the window is wide and the reply in view has three or more headings, its
headings line up to the right of the chat, and the section you are reading is
highlighted. Click a heading to go to it.

**1. Click**

<p align="center">
  <img src="./assets/readme/outline-rail-1-click.png" width="720" alt="A reply about crawling JavaScript pages, at the section Two-wave indexing with its flowchart; the outline rail on the right lists the headings, and the pointer is on What the renderer won't do.">
</p>

**2. Jump**

<p align="center">
  <img src="./assets/readme/outline-rail-2-jump.png" width="720" alt="The chat scrolled to the section What the renderer won't do, now highlighted in the outline rail.">
</p>

### Visual blocks

Claude can write short blocks that Clade draws as pictures: timelines,
flowcharts, comparisons, memory diagrams with pointer arrows, and callouts.

<p align="center">
  <img src="./assets/readme/visual-blocks-timeline.png" width="700" alt="A timeline block in a reply about CPU pipelining, from EDSAC in 1949 to the Pentium in 1993.">
</p>

### Split panes

Open several chats side by side. `Cmd+D` splits the window, and each pane
shows its own chat.

<p align="center">
  <img src="./assets/readme/split-panes.png" width="100%" alt="Two panes side by side: a chat about DNS with a flowchart of the lookup, and a chat about octopuses with a drawing of a color sac relaxed and contracted.">
</p>

**Also includes:** drawings inside replies, colored text, math and code blocks,
a side panel for pages and documents Claude writes (with their saved
versions), quoting part of a reply into your next message, chat search, light
and dark themes, text size, model, mode and thinking pickers, Claude Code's
own terminal (`Cmd+J`) and an in-app help page with the keyboard shortcuts
([help.md](help.md)).

## Requirements

- A Mac with Apple silicon (M1 or later). Tested on macOS 27.
- [Claude Code](https://code.claude.com/docs/en/overview), installed and
  signed in: open Terminal, run `claude`, and finish its login once.
- [Node.js](https://nodejs.org) 22 or later.
- Git. The first time you run `git`, macOS offers to install the Command Line
  Tools; accept. (Or download this repository as a ZIP from GitHub.)

## Install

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
   rule that Clade added (see [Files Clade adds](#files-clade-adds)).

The app is signed only for the Mac that built it (ad hoc, not notarized), so
it opens there without a warning. A copy sent to another Mac is blocked by
macOS; each person should build their own.

**Updating:** `git pull`, `npm ci`, `npm run package`, then replace the app in
Applications.

## Troubleshooting

- **The sidebar says "Claude Code not found".** Install Claude Code, check that
  `claude` works in a new Terminal window, then quit and reopen Clade. Clade
  finds `claude` through your login shell's `PATH`, like Terminal does.
- **The sidebar says "Not signed in".** Clade opens Claude Code's terminal:
  finish its setup and login there, or run `claude` in Terminal. Then send your
  message.
- **Nothing happens after you send.** Press `Cmd+J` to see Claude Code's
  terminal. It may be asking something there.

## Privacy

- Your messages go to Anthropic through Claude Code, as with `claude` in
  Terminal. Clade's own code makes no internet connections and has no
  analytics.
- Clade listens on `127.0.0.1` only, so Claude Code's permission hook can show
  its questions in the app.
- The account row reads `claude auth status` with network access blocked; the
  usage bars come from Claude Code's own `/usage`.
- Pages in the side panel run in a sandbox with every network request blocked.
- Claude Code's Artifact tool (pages published on claude.ai) is turned off for
  the sessions Clade starts. Your own Claude Code settings are not changed.

Details: [docs/privacy.md](docs/privacy.md).

## Files Clade adds

In the folder you pick:

| File | What |
|---|---|
| `CLAUDE.md` | One section between `<!-- design-app:start -->` and `<!-- design-app:end -->` that tells Claude how to write replies, draw and make pages. The rest of the file is kept. |
| `design.json` | The look (theme, fonts, sizes). Created with defaults. |
| `.claude/settings.local.json` | The permission-card hook (its command starts with `CLAUDE_DESIGN_TERMINAL_HOOK=1` and points into Clade.app), an allow rule for `Write` and `Edit` inside `artifacts/` only, and `skillOverrides` for skills you switch off. Other settings in the file are kept. |
| `artifacts/` | Pages Claude writes, and `artifacts/.versions/` with up to 50 older versions of each. |
| `attachments/` | Pictures you paste into the message box. |
| `branches.json`, `chat-names.json` | Which chat was branched from which, and names you give chats. If `branches.json` cannot be read, Clade keeps a copy as `branches.json.broken` before writing a new one. |
| `backgrounds/` | A background picture, if you pick one. |
| `.claude/skills/<name>/` | A skill you add from a folder. |

Outside the folder:

- `~/.claude/projects/…`: Claude Code's session files. Clade reads them.
  Branch, Retry and Edit write a new session file there; existing files are
  never changed.
- `~/Library/Application Support/Clade`: Clade's own settings, the last folder,
  and the hook's port and token file.
- `~/Library/Caches/com.clade.app` and `~/Library/Preferences/com.clade.app.plist`:
  made by macOS and Electron.

If you move Clade.app after using it, open each folder in Clade once so the
hook points at the new place.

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
   - Delete `design.json`, `branches.json` (and `branches.json.broken`, if
     there is one) and `chat-names.json`. Keep or delete
     `artifacts/`, `attachments/` and `backgrounds/`: they hold your content.

Your Claude Code login, settings and chats are not touched.

## Development

```sh
npm start -- /path/to/folder   # run from source with Electron (the folder is optional)
npm test
```

`out/Clade.app` is a copy: run `npm run package` again to get changes into it.
Debug switches, a map of the source files and the unfinished Tauri version are
in [docs/development.md](docs/development.md).

## License

[MIT](LICENSE). Bundled in the app: Electron (MIT), xterm.js (MIT), node-pty
(MIT), Chart.js (MIT), D3 (ISC), KaTeX (MIT), and the fonts Geist, Geist Mono
and Source Serif 4 (SIL Open Font License 1.1).
