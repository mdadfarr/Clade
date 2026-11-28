# Spikes (Phase 1, throwaway)

Small test apps for the riskiest parts of the move. Not the app. Nothing here
is loaded by the current app, and nothing in `src/` was changed for them.

| Folder | What it tests |
|---|---|
| `hello/` | the smallest window, for the base download size |
| `spike-pty/` | Spike A (Rust pty runs `claude`, xterm.js in the page, resize) and Spike B (screen reading with the app's own `stream.js` and `usage.js`, mode and effort read in Rust) |
| `spike-sandbox/` | Spike C (artifact sandbox): `<iframe sandbox="allow-scripts">` on the `clade-artifact:` scheme with the app's CSP; C2 (`CLADE_SPIKE_MODE=child`): the artifact in its own child webview, private store, per-webview command permissions |

## Run

Needs Rust (`rustup`, in `~/.cargo/bin`) and the app's `npm run build` (for `dist/stream.js`, `dist/usage.js`).

```
cd src-tauri-spikes
npm install                      # local tauri CLI only
node prepare.mjs                 # copies xterm.js and the screen readers into spike-pty/web/vendor
PATH="$HOME/.cargo/bin:$PATH" cargo build -p clade-spike-pty -p clade-spike-sandbox
./target/debug/clade-spike-pty                         # A + B: runs claude --model haiku --effort low, one short message
./target/debug/clade-spike-sandbox                     # C: iframe
CLADE_SPIKE_MODE=child ./target/debug/clade-spike-sandbox   # C2: child webview
cd hello && npx tauri build      # size: target/release/bundle/{macos,dmg}
```

Each spike prints its results and writes them to `results/` (ignored by git).
Spike A/B creates a session in `~/.claude/projects/...-src-tauri-spikes-work/`.
`spike-sandbox` starts a listener on 127.0.0.1 (a canary: every request that
gets out of the artifact is counted). Nothing goes online.

All build output goes to one shared `target/` (about 3 GB).

Results: `../docs/move-phase1.md`.
