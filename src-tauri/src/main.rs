// Clade's window. The page (index.html and its scripts, built into the app) talks to the backend through
// window.api, which src/bridge.ts makes from three commands here: `listen` (one ordered stream to the
// page), `ipc` (a message) and `ipc_call` (a call with an answer), with the channel names of preload.ts.
//
// For now the backend is the current one (src/main.ts) run by src/node-host.ts in a helper process; see
// host.rs. It moves into this crate piece by piece, and the helper goes away.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod gate;
mod host;
mod menu;

use serde_json::Value;
use std::sync::Arc;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{Manager, State};

#[tauri::command]
async fn listen(host: State<'_, Arc<host::Host>>, events: Channel) -> Result<(), ()> {
    host.attach(events);
    Ok(())
}

#[tauri::command]
async fn ipc(host: State<'_, Arc<host::Host>>, ch: String, args: Value) -> Result<(), ()> {
    host.write(&serde_json::json!({ "t": "send", "ch": ch, "args": args }));
    Ok(())
}

#[tauri::command]
async fn ipc_call(host: State<'_, Arc<host::Host>>, ch: String, args: Value) -> Result<Value, String> {
    host.call(ch, args).await
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let host = host::Host::start(&args);
    let on_exit = host.clone();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(host.clone())
        .invoke_handler(tauri::generate_handler![listen, ipc, ipc_call, gate::gate_report, gate::gate_cmd])
        .on_menu_event(|app, e| {
            if let Some(n) = e.id().as_ref().strip_prefix('m').and_then(|s| s.parse::<u64>().ok()) {
                app.state::<Arc<host::Host>>().write(&serde_json::json!({ "t": "menu", "id": n }));
            }
        })
        .setup(move |app| {
            host.run(app.handle().clone());
            Ok(())
        })
        .on_window_event(|w, e| match e {
            tauri::WindowEvent::ThemeChanged(t) => w.state::<Arc<host::Host>>().system_theme(*t == tauri::Theme::Dark),
            tauri::WindowEvent::Destroyed if w.label() == "main" => w.state::<Arc<host::Host>>().write(&serde_json::json!({ "t": "closed" })),
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("Clade could not start")
        .run(move |_app, e| {
            if let tauri::RunEvent::Exit = e {
                on_exit.stop();
            }
        });
}

/// Sends a line to the page's stream (or keeps it until the page listens).
pub(crate) fn to_page(ch: &Channel, line: String) {
    let _ = ch.send(InvokeResponseBody::Json(line));
}
