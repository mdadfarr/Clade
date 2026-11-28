// Spike A + B: Rust opens a pty, runs `claude`, the page shows it in xterm.js and reads its screen.
// Throwaway test code. Not the app.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use regex::Regex;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Instant;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{LogicalSize, Manager, State};

struct Pty {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn Child + Send + Sync>,
}

#[derive(Default, Clone, serde::Serialize)]
struct Modes {
    mode: Option<String>,
    effort: Option<String>,
    bytes: u64,
    chunks: u64,
}

struct AppState {
    pty: Mutex<Option<Pty>>,
    modes: Arc<Mutex<Modes>>,
    started: Instant,
    log: Mutex<std::fs::File>,
}

/// The same env clean-up main.ts does: markers a parent Claude Code passes on.
const DROP_ENV: [&str; 6] = [
    "CLAUDECODE",
    "CLAUDE_CODE_CHILD_SESSION",
    "CLAUDE_CODE_ENTRYPOINT",
    "CLAUDE_CODE_SESSION_ID",
    "CLAUDE_CODE_SSE_PORT",
    "CLAUDE_PID",
];

fn spikes_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..")
}

/// Port of main.ts `plain()` and settings.ts `modeInText` / `effortInText`: read on the Rust side from raw pty text.
struct Readers {
    csi: Regex,
    osc: Regex,
    modes: Vec<(Regex, &'static str)>,
    effort: Regex,
}
impl Readers {
    fn new() -> Self {
        Readers {
            csi: Regex::new(r"\x1b\[[0-9;?]*[ -/]*[@-~]").unwrap(),
            osc: Regex::new(r"\x1b\][^\x07\x1b]*(\x07|\x1b\\)").unwrap(),
            modes: vec![
                (Regex::new("manual mode on").unwrap(), "manual"),
                (Regex::new("accept edits on").unwrap(), "acceptEdits"),
                (Regex::new("plan mode on").unwrap(), "plan"),
                (Regex::new("auto mode on").unwrap(), "auto"),
                (Regex::new(r"(?i)bypass permissions on|don'?t ask on").unwrap(), "other"),
            ],
            effort: Regex::new(r"(low|medium|high|xhigh|max) · /effort").unwrap(),
        }
    }
    fn plain(&self, s: &str) -> String {
        let s = self.csi.replace_all(s, " ");
        self.osc.replace_all(&s, "").into_owned()
    }
    fn mode(&self, t: &str) -> Option<&'static str> {
        let mut best: Option<(usize, &'static str)> = None;
        for (re, m) in &self.modes {
            for x in re.find_iter(t) {
                if best.map_or(true, |(at, _)| x.start() > at) {
                    best = Some((x.start(), m));
                }
            }
        }
        best.map(|b| b.1)
    }
    fn effort(&self, t: &str) -> Option<String> {
        self.effort.captures_iter(t).last().map(|c| c[1].to_string())
    }
}

#[tauri::command]
fn pty_spawn(state: State<AppState>, cols: u16, rows: u16, args: Vec<String>, on_data: Channel<InvokeResponseBody>) -> Result<String, String> {
    let system = native_pty_system();
    let pair = system
        .openpty(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 })
        .map_err(|e| e.to_string())?;
    let mut cmd = CommandBuilder::new("claude");
    cmd.args(&args);
    let work = spikes_dir().join("work");
    std::fs::create_dir_all(&work).map_err(|e| e.to_string())?;
    cmd.cwd(&work);
    cmd.env("TERM", "xterm-256color");
    for k in DROP_ENV {
        cmd.env_remove(k);
    }
    let child = pair.slave.spawn_command(cmd).map_err(|e| format!("Could not start \"claude\": {e}"))?;
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    let modes = state.modes.clone();
    std::thread::spawn(move || {
        let r = Readers::new();
        let mut buf = vec![0u8; 64 * 1024];
        let mut pending: Vec<u8> = Vec::new(); // an incomplete UTF-8 sequence at the end of a read
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    // The page gets the raw bytes (xterm.js decodes UTF-8 itself, also across chunks).
                    let _ = on_data.send(InvokeResponseBody::Raw(buf[..n].to_vec()));
                    // Rust reads the same bytes as text, for the mode and effort.
                    pending.extend_from_slice(&buf[..n]);
                    let ok = match std::str::from_utf8(&pending) {
                        Ok(_) => pending.len(),
                        Err(e) if e.error_len().is_none() => e.valid_up_to(),
                        Err(_) => pending.len(), // bad bytes: give them up
                    };
                    let text = String::from_utf8_lossy(&pending[..ok]).into_owned();
                    pending.drain(..ok);
                    let t = r.plain(&text);
                    let mut m = modes.lock().unwrap();
                    m.bytes += n as u64;
                    m.chunks += 1;
                    if let Some(x) = r.mode(&t) {
                        m.mode = Some(x.to_string());
                    }
                    if let Some(x) = r.effort(&t) {
                        m.effort = Some(x);
                    }
                }
            }
        }
        let _ = on_data.send(InvokeResponseBody::Raw(b"\r\n[claude exited]\r\n".to_vec()));
    });
    let pid = child.process_id().map(|p| p.to_string()).unwrap_or_default();
    *state.pty.lock().unwrap() = Some(Pty { master: pair.master, writer, child });
    Ok(pid)
}

#[tauri::command]
fn pty_write(state: State<AppState>, data: String) -> Result<(), String> {
    let mut g = state.pty.lock().unwrap();
    let p = g.as_mut().ok_or("no pty")?;
    p.writer.write_all(data.as_bytes()).map_err(|e| e.to_string())?;
    p.writer.flush().map_err(|e| e.to_string())
}

#[tauri::command]
fn pty_resize(state: State<AppState>, cols: u16, rows: u16) -> Result<String, String> {
    let g = state.pty.lock().unwrap();
    let p = g.as_ref().ok_or("no pty")?;
    p.master.resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 }).map_err(|e| e.to_string())?;
    let s = p.master.get_size().map_err(|e| e.to_string())?;
    Ok(format!("{}x{}", s.cols, s.rows))
}

#[tauri::command]
fn get_modes(state: State<AppState>) -> Modes {
    state.modes.lock().unwrap().clone()
}

#[tauri::command]
fn set_window_size(window: tauri::Window, width: f64, height: f64) -> Result<(), String> {
    window.set_size(LogicalSize::new(width, height)).map_err(|e| e.to_string())
}

#[tauri::command]
fn report(state: State<AppState>, line: String) {
    let at = state.started.elapsed().as_secs_f64();
    let l = format!("[{at:7.2}s] {line}");
    println!("{l}");
    let _ = writeln!(state.log.lock().unwrap(), "{l}");
}

#[tauri::command]
fn quit(app: tauri::AppHandle, state: State<AppState>) {
    if let Some(mut p) = state.pty.lock().unwrap().take() {
        let _ = p.child.kill();
    }
    app.exit(0);
}

fn main() {
    let results = spikes_dir().join("results");
    std::fs::create_dir_all(&results).unwrap();
    let log = std::fs::File::create(results.join("spike-pty.log")).unwrap();
    tauri::Builder::default()
        .manage(AppState { pty: Mutex::new(None), modes: Arc::new(Mutex::new(Modes::default())), started: Instant::now(), log: Mutex::new(log) })
        .invoke_handler(tauri::generate_handler![pty_spawn, pty_write, pty_resize, get_modes, set_window_size, report, quit])
        .setup(|app| {
            // Same rule as today: a pinch never zooms the page itself (WKWebView: magnification is off by default).
            // For the screenshot only: the window in a known place, on top.
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.set_position(tauri::LogicalPosition::new(40.0, 60.0));
                let _ = w.set_always_on_top(true);
                let _ = w.set_focus();
            }
            Ok(())
        })
        .on_window_event(|w, e| {
            if let tauri::WindowEvent::Destroyed = e {
                if let Some(s) = w.try_state::<AppState>() {
                    if let Some(mut p) = s.pty.lock().unwrap().take() {
                        let _ = p.child.kill(); // the child dies with the window
                    }
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("could not start");
}
