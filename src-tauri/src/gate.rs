// Measurement hooks for comparing this shell with the current one (scripts/gate). Off unless the
// CLADE_GATE environment variable names the driver script; then the script runs in the page, its
// results go to stdout as "GATE <json>" lines, and it may hide or show the app.
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, Runtime, WebviewWindowBuilder};

fn on() -> Option<String> {
    std::env::var("CLADE_GATE").ok().filter(|s| !s.is_empty())
}

pub fn prepare<'a, R: Runtime, M: Manager<R>>(b: WebviewWindowBuilder<'a, R, M>) -> WebviewWindowBuilder<'a, R, M> {
    match on().and_then(|p| std::fs::read_to_string(p).ok()) {
        Some(script) => b.initialization_script(script).position(40.0, 60.0),
        None => b,
    }
}

#[tauri::command]
pub fn gate_report(line: String) -> Result<(), String> {
    on().ok_or("off")?;
    println!("GATE {line}");
    Ok(())
}

#[tauri::command]
pub async fn gate_cmd(app: AppHandle, name: String) -> Result<Value, String> {
    on().ok_or("off")?;
    let w = app.get_webview_window("main").ok_or("no window")?;
    match name.as_str() {
        "top" => w.set_always_on_top(true).map_err(|e| e.to_string())?,
        "untop" => w.set_always_on_top(false).map_err(|e| e.to_string())?,
        #[cfg(target_os = "macos")]
        "hide" => app.hide().map_err(|e| e.to_string())?,
        #[cfg(target_os = "macos")]
        "show" => {
            app.show().map_err(|e| e.to_string())?;
            w.set_focus().map_err(|e| e.to_string())?;
        }
        "quit" => app.exit(0),
        "pids" => {
            let host = app.state::<std::sync::Arc<crate::host::Host>>();
            return Ok(json!({ "app": std::process::id(), "helper": host.pid, "webcontent": webcontent_pid(&w) }));
        }
        _ => return Err("unknown".into()),
    }
    Ok(Value::Null)
}

/// The WebKit content process that draws the page (an internal WebKit property; Mac-only, measuring only).
#[cfg(target_os = "macos")]
fn webcontent_pid<R: Runtime>(w: &tauri::WebviewWindow<R>) -> i32 {
    let (tx, rx) = std::sync::mpsc::channel();
    let _ = w.with_webview(move |v| {
        let wk = v.inner() as *mut objc2::runtime::AnyObject;
        let pid: i32 = unsafe { objc2::msg_send![&*wk, _webProcessIdentifier] };
        let _ = tx.send(pid);
    });
    rx.recv_timeout(std::time::Duration::from_secs(2)).unwrap_or(0)
}
#[cfg(not(target_os = "macos"))]
fn webcontent_pid<R: Runtime>(_w: &tauri::WebviewWindow<R>) -> i32 {
    0
}
