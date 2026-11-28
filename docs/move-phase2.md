# Move, phase 2: decisions applied, sandbox, bridge, performance gate

State 2026-11-27. Mac16,12 (M4), 16 GB, macOS 27, 60 Hz displays only.

## D1, artifact sandbox, option (c)

Test app: `src-tauri-spikes/spike-sandbox`, `CLADE_SPIKE_MODE=locked`. Native part:
`spike-sandbox/src/lockdown.rs` (moves into the app with the artifact backend).

| Point | Result |
|---|---|
| Own view, own process | page content process 70584, artifact view 70586 |
| No capability | every command refused by the permission list, called with Tauri's real key from the view's own page: 5 app commands (incl. quit), window close, app version, event emit, webview close, path. The artifact itself sits in a sandboxed frame inside (opaque origin, no Tauri object) |
| CSP + native block | content rule list blocks every load except `clade-artifact:`, `data:`, `blob:`, `about:`. 0 requests out over http, https, ws, wss, all navigation probes. A page served **without** the CSP: 0 out (Phase 1 iframe: 6). Chart.js, D3, KaTeX + fonts work |
| Permissions answered "no" natively | location error after 0 ms, popup null, alert/confirm/prompt return at once, download blocked. Camera and microphone: WebKit asks the system before the app and that never answers, so the view has no media devices at all (`navigator.mediaDevices` undefined, fails in 0 ms) |

Uses WebKit internals, each checked before use: the location delegate call, two
media preference switches, `_webProcessIdentifier` (test only).

## Performance gate

The real page in the new shell, its backend for now the current `src/main.ts` in a
helper process (`src/node-host.ts`, development only). Same driver script in both
(`scripts/gate/`), Haiku, effort low. Medians: launch 5 runs, the rest 3 runs.
Raw: `.scratch/gate/` (not in git). `node scripts/gate/summary.mjs` prints the table.

```
measure                                          today       new   runs
launch: usable window, ms                          428       360   5/5
launch: claude answered, ms                        778       719   5/5
video: page fps                                     60      60.1   3/3
video: page frame p95, ms                         17.2        18   3/3
video: frames shown/s                               24      24.1   3/3
video: dropped frames                                0         0   3/3
dive: fps                                           60      60.9   3/3
dive: frame p95, ms                                 17        18   3/3
dive: worst frame, ms                             17.6        22   3/3
dive: frames over 25 ms                              0         0   3/3
memory, 3 chats: footprint MB                    324.8     278.4   3/3
memory, 3 chats: rss MB                          403.8     201.6   3/3
memory, video playing: footprint MB              311.7     336.6   3/3
memory: processes                                    4         4   3/3
memory: page content processes                       1         1   3/3
preview, front: lag median ms                     1018       124   3/3
preview, front: lag max ms                        1509      1548   3/3
preview, front: reply after last byte ms           225       233   3/3
preview, hidden: lag median ms                     123       123   3/3
preview, hidden: lag max ms                       1041       900   3/3
preview, hidden: updates                             4         4   3/3
preview, hidden: reply after last byte ms          205       194   3/3
mode: to Plan ms                                   215       212   3/3
mode: back ms                                       79        78   3/3
retry: click to working ms                         235        60   3/3
retry: click to reply done ms                     5104      5209   3/3
stop: click to idle ms                             468       265   3/3
electron: retry branch message count {"retry: Count from 1 to 80, one …":2} {"retry: Count from 1 to 80, one …":2} {"retry: Count from 1 to 80, one …":2}; stop preview->reply chars 116->271 143->240 117->201; page errors 0
clade: retry branch message count {"retry: Count from 1 to 80, one …":2} {"retry: Count from 1 to 80, one …":2} {"retry: Count from 1 to 80, one …":2}; stop preview->reply chars 117->234 116->261 233->515; page errors 0
```

Notes:
- Jellyfish loop: WebKit held the first frame 133 to 150 ms at every loop start
  (today: none). Fixed in the page: where a video takes a MediaSource (WebKit), the
  file is streamed copy after copy (no loop point); elsewhere the plain loop as
  before. After the fix: 24.1 frames/s, no gap over 60 ms. The video file is the same
  frames repackaged as a fragmented MP4 (packet checksums identical).
- Memory excludes the helper (about 30 to 36 MB), which the Rust backend replaces.
- Frame times: WebKit gives whole milliseconds, so 17 to 18 is the floor there. No
  frame over 25 ms in either.
- Hidden = app hidden for the few seconds of one reply. Minutes in the background
  (App Nap) not tested; the helper is outside the app process, the Rust backend
  will be inside it, so this is checked again then.
- Today's app ran with its debugging ports open (needed to drive it).
