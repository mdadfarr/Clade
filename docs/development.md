# Development

## Run from source

```sh
npm ci
npm start -- /path/to/folder   # Electron, from this checkout; the folder is optional
npm test
```

`npm start` compiles `src/` into `dist/` and opens Clade on the folder.
`out/Clade.app` is a copy: run `npm run package` again to get your changes into it.

## Debug switches

| Variable | What it does |
|---|---|
| `CLADE_WINDOW=900x640` | Start size of the window (to check layouts) |
| `CLADE_ARTIFACT_LOG=1` | Print side-panel requests that the sandbox blocked |
| `CLADE_WHEEL_LOG=1` | Print every wheel event the page gets (to check a trackpad pinch) |

## Where things are in the source

| File | What |
|---|---|
| `src/main.ts` | Main process: `claude` in a pty, sessions, branches, cards, wiring |
| `src/renderer.ts`, `src/workspace.ts`, `src/layout.ts`, `index.html`, `app.css`, `tokens.css` | The page, panes and their split layout |
| `src/session.ts`, `src/branches.ts`, `src/graph.ts`, `src/chats.ts`, `src/names.ts` | Session parsing, branch files, reply graph, chat list, chat names |
| `src/cards.ts`, `src/hook.ts`, `src/timeleft.ts` | Permission cards, the Claude Code hook, the card time bar |
| `src/md.ts`, `src/markup.ts`, `src/highlight.ts`, `src/diagrams.ts`, `src/draw.ts` | Replies, maps and blocks, code coloring, drawings |
| `src/artifacts.ts`, `src/artifact-host.ts` | Side panel rules and the sandboxed view |
| `src/design*.ts`, `src/themes.ts`, `src/colorcount.ts` | `design.json`, contrast checks, accents |
| `src/settings.ts`, `src/composer.ts`, `src/skills.ts`, `src/stream.ts` | App settings, attachments, skills, live preview |
| `src/account.ts`, `src/usage.ts`, `src/shell-path.ts` | `claude auth status`, `/usage`, `PATH` from the login shell |
| `src/pinch.ts`, `src/jelly-edges.ts` | Pinch zoom between the graph and a chat; the new-chat jellyfish |
| `src/claude-md.ts`, `help.md` | The `CLAUDE.md` section and the in-app help |
| `src/bridge.ts`, `src/node-host.ts`, `src-tauri/` | The unfinished Tauri shell (below) |
| `scripts/package.mjs` | Builds `out/Clade.app` |
| `docs/` | Test findings and the Tauri move plans |

## Tauri version (unfinished)

`src-tauri/` holds a Tauri shell that is not finished. The app it builds needs
this repository and Node.js at run time, and its side panel is empty. Use the
Electron build. `npm run app:dev` and `npm run app:build` are for working on it
only.
