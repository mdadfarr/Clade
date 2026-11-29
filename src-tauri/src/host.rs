// The stand-in backend: src/node-host.ts runs the current backend (src/main.ts) in a helper process and
// asks this shell for the few things only a shell can do (window, menu, zoom, theme, dialogs, clipboard,
// opening a file or link). Protocol: see the top of src/node-host.ts. Development and comparison only;
// each piece moves into Rust and this file shrinks to nothing.
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;

pub struct Host {
    child: Mutex<Option<Child>>,
    stdin: Mutex<Option<ChildStdin>>,
    stdout: Mutex<Option<ChildStdout>>,
    next: AtomicU64,
    waiting: Mutex<HashMap<u64, tokio::sync::oneshot::Sender<Result<Value, String>>>>,
    page: Mutex<(Option<Channel>, Vec<String>)>, // the page's stream, and lines sent before it listened
    theme_source: Mutex<String>,
    pub pid: u32,
}

/// The current backend's entry, in the repository this app was built from (development only).
fn host_script() -> PathBuf {
    std::env::var_os("CLADE_HOST").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("dist").join("node-host.js"))
}

impl Host {
    /// Starts the helper at once, so it gets going while the window is made.
    pub fn start(args: &[String]) -> Arc<Host> {
        let mut child = Command::new("node")
            .arg(host_script())
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .expect("could not start the backend (node)");
        let pid = child.id();
        Arc::new(Host {
            stdin: Mutex::new(child.stdin.take()),
            stdout: Mutex::new(child.stdout.take()),
            child: Mutex::new(Some(child)),
            next: AtomicU64::new(1),
            waiting: Mutex::new(HashMap::new()),
            page: Mutex::new((None, Vec::new())),
            theme_source: Mutex::new("system".into()),
            pid,
        })
    }

    pub fn write(&self, v: &Value) {
        if let Some(s) = self.stdin.lock().unwrap().as_mut() {
            let _ = writeln!(s, "{v}");
            let _ = s.flush();
        }
    }

    pub async fn call(&self, ch: String, args: Value) -> Result<Value, String> {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = tokio::sync::oneshot::channel();
        self.waiting.lock().unwrap().insert(id, tx);
        self.write(&json!({ "t": "invoke", "id": id, "ch": ch, "args": args }));
        rx.await.unwrap_or_else(|_| Err("the backend stopped".into()))
    }

    /// The page listens (at load, and again after a reload): everything held back goes first, in order.
    pub fn attach(&self, ch: Channel) {
        let mut p = self.page.lock().unwrap();
        for line in p.1.drain(..) {
            crate::to_page(&ch, line);
        }
        p.0 = Some(ch);
    }

    fn emit(&self, line: String) {
        let mut p = self.page.lock().unwrap();
        match &p.0 {
            Some(ch) => crate::to_page(ch, line),
            None => p.1.push(line),
        }
    }

    pub fn system_theme(&self, dark: bool) {
        // While a theme is forced the window reports that one, not the system's.
        if *self.theme_source.lock().unwrap() == "system" {
            self.write(&json!({ "t": "theme", "dark": dark }));
        }
    }

    /// The app is quitting: let the backend stop its claude processes, then make sure it is gone.
    pub fn stop(&self) {
        self.write(&json!({ "t": "quit" }));
        *self.stdin.lock().unwrap() = None;
        if let Some(mut c) = self.child.lock().unwrap().take() {
            let end = Instant::now() + Duration::from_millis(1500);
            while Instant::now() < end {
                if let Ok(Some(_)) = c.try_wait() {
                    return;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            let _ = c.kill();
        }
    }

    pub fn run(self: &Arc<Self>, app: AppHandle) {
        let data = std::env::var_os("CLADE_DATA").map(PathBuf::from).unwrap_or_else(|| {
            // The same folder as before the move (settings, saved folder), so nothing needs copying.
            app.path().data_dir().map(|d| d.join("Clade")).unwrap_or_default()
        });
        self.write(&json!({ "t": "hello", "userData": data, "dark": system_dark() }));
        let stdout = self.stdout.lock().unwrap().take().expect("backend output");
        let me = self.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                if line.len() < 2 {
                    continue;
                }
                let (tag, rest) = line.split_at(1);
                match tag {
                    "E" => me.emit(rest.to_string()),
                    "R" => {
                        let v: Value = serde_json::from_str(rest).unwrap_or(Value::Null);
                        let id = v["id"].as_u64().unwrap_or(0);
                        if let Some(tx) = me.waiting.lock().unwrap().remove(&id) {
                            let _ = tx.send(if v["ok"] == true { Ok(v["value"].clone()) } else { Err(v["error"].as_str().unwrap_or("failed").to_string()) });
                        }
                    }
                    "N" | "Q" => {
                        let v: Value = serde_json::from_str(rest).unwrap_or(Value::Null);
                        me.native(&app, v);
                    }
                    _ => {}
                }
            }
            // The backend is gone: nothing works without it.
            app.exit(0);
        });
    }

    fn answer(&self, id: &Value, value: Value) {
        self.write(&json!({ "t": "nres", "id": id, "value": value }));
    }

    fn native(self: &Arc<Self>, app: &AppHandle, v: Value) {
        let s = |k: &str| v[k].as_str().unwrap_or("").to_string();
        let main = || app.get_webview_window("main");
        match v["op"].as_str().unwrap_or("") {
            "load" => self.open_window(app, &v),
            "menu" => match crate::menu::build(app, &v["items"]) {
                Ok(m) => {
                    let _ = app.set_menu(m);
                }
                Err(e) => eprintln!("menu: {e}"),
            },
            "zoom" => {
                if let Some(w) = main() {
                    let _ = w.set_zoom(v["factor"].as_f64().unwrap_or(1.0));
                }
            }
            "title" => {
                if let Some(w) = main() {
                    let _ = w.set_title(&s("title"));
                }
            }
            "theme" => {
                let src = s("source");
                *self.theme_source.lock().unwrap() = src.clone();
                app.set_theme(match src.as_str() {
                    "light" => Some(tauri::Theme::Light),
                    "dark" => Some(tauri::Theme::Dark),
                    _ => None,
                });
            }
            "clipboard" => {
                if let Ok(mut c) = arboard::Clipboard::new() {
                    let _ = c.set_text(s("text"));
                }
            }
            "openPath" => {
                let _ = tauri_plugin_opener::open_path(s("path"), None::<&str>);
            }
            "openExternal" => {
                let _ = tauri_plugin_opener::open_url(s("url"), None::<&str>);
            }
            "reveal" => {
                let _ = tauri_plugin_opener::reveal_item_in_dir(s("path"));
            }
            "dialogOpen" | "dialogSave" => self.dialog(app, &v),
            "relaunch" => app.restart(),
            "quit" => app.exit(0),
            other => eprintln!("backend asked for an unknown action: {other}"),
        }
    }

    fn open_window(self: &Arc<Self>, app: &AppHandle, v: &Value) {
        let n = |k: &str, d: f64| v[k].as_f64().unwrap_or(d);
        let me = self.clone();
        // `tauri dev` serves the page from a local dev server instead of the app's own scheme.
        let dev_origin = if tauri::is_dev() { app.config().build.dev_url.as_ref().map(|u| u.origin()) } else { None };
        let mut b = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
            .title(v["title"].as_str().unwrap_or("Clade"))
            .inner_size(n("width", 1240.0), n("height", 800.0))
            .min_inner_size(n("minWidth", 560.0), n("minHeight", 420.0))
            // HTML drag and drop stays with the page (chats are dragged onto panes).
            .disable_drag_drop_handler()
            // The page is the app's own; it never navigates anywhere else.
            .on_navigation(move |u| {
                let ok = (u.scheme() == "tauri" && u.host_str() == Some("localhost")) || dev_origin.as_ref() == Some(&u.origin());
                if !ok {
                    eprintln!("page navigation blocked: {u}");
                }
                ok
            })
            .on_page_load(move |_w, p| {
                let ev = match p.event() {
                    tauri::webview::PageLoadEvent::Started => "start",
                    tauri::webview::PageLoadEvent::Finished => "finish",
                };
                me.write(&json!({ "t": "page", "ev": ev }));
            });
        if let Some(c) = v["backgroundColor"].as_str().and_then(hex_color) {
            b = b.background_color(c);
        }
        b = crate::gate::prepare(b);
        match b.build() {
            // Comes to the front when it opens, as before the move (also when started from a terminal).
            Ok(w) => {
                standard_title_bar(&w);
                let _ = w.set_focus();
            }
            Err(e) => eprintln!("window: {e}"),
        }
    }

    fn dialog(self: &Arc<Self>, app: &AppHandle, v: &Value) {
        let o = &v["opts"];
        let id = v["id"].clone();
        let props: Vec<&str> = o["properties"].as_array().map(|a| a.iter().filter_map(|x| x.as_str()).collect()).unwrap_or_default();
        let mut d = app.dialog().file().set_title(o["title"].as_str().unwrap_or(""));
        if let Some(w) = app.get_webview_window("main") {
            d = d.set_parent(&w);
        }
        for f in o["filters"].as_array().into_iter().flatten() {
            let exts: Vec<&str> = f["extensions"].as_array().map(|a| a.iter().filter_map(|x| x.as_str()).collect()).unwrap_or_default();
            d = d.add_filter(f["name"].as_str().unwrap_or(""), &exts);
        }
        if let Some(p) = o["defaultPath"].as_str() {
            let p = PathBuf::from(p);
            if let (Some(dir), Some(name)) = (p.parent(), p.file_name()) {
                d = d.set_directory(dir).set_file_name(name.to_string_lossy());
            }
        }
        let me = self.clone();
        let paths = |f: Vec<tauri_plugin_dialog::FilePath>| f.into_iter().filter_map(|p| p.into_path().ok()).map(|p| p.to_string_lossy().into_owned()).collect::<Vec<_>>();
        if v["op"] == "dialogSave" {
            d.save_file(move |p| {
                let p = p.and_then(|p| p.into_path().ok());
                me.answer(&id, json!({ "canceled": p.is_none(), "filePath": p }));
            });
        } else if props.contains(&"openDirectory") && !props.contains(&"openFile") {
            d.set_can_create_directories(props.contains(&"createDirectory")).pick_folder(move |p| {
                let p = p.and_then(|p| p.into_path().ok());
                me.answer(&id, json!({ "canceled": p.is_none(), "filePaths": p.into_iter().collect::<Vec<_>>() }));
            });
        } else if props.contains(&"multiSelections") {
            // Untested: files only here (today's dialog also lets you pick folders).
            d.pick_files(move |f| {
                let f = f.map(paths).unwrap_or_default();
                me.answer(&id, json!({ "canceled": f.is_empty(), "filePaths": f }));
            });
        } else {
            d.pick_file(move |p| {
                let p = p.and_then(|p| p.into_path().ok());
                me.answer(&id, json!({ "canceled": p.is_none(), "filePaths": p.into_iter().collect::<Vec<_>>() }));
            });
        }
    }
}

fn hex_color(s: &str) -> Option<tauri::window::Color> {
    let h = s.strip_prefix('#')?;
    if h.len() != 6 {
        return None;
    }
    let b = |i: usize| u8::from_str_radix(&h[i..i + 2], 16).ok();
    Some(tauri::window::Color(b(0)?, b(2)?, b(4)?, 255))
}

/// The standard macOS title bar, as in Electron: light or dark with the app's theme, following it live.
/// Tauri gives every window a full-size content view (a workaround for its devtools), so the title bar
/// showed the web view under it, painted once in the page's launch colour. Without that flag the title
/// bar is the system's own. Mac-only (other systems draw their own title bars).
#[cfg(target_os = "macos")]
fn standard_title_bar(w: &tauri::WebviewWindow) {
    const FULL_SIZE_CONTENT_VIEW: usize = 1 << 15; // NSWindowStyleMaskFullSizeContentView
    let Ok(ns) = w.ns_window() else { return };
    let ns = ns as usize;
    let _ = w.run_on_main_thread(move || unsafe {
        let ns = ns as *mut objc2::runtime::AnyObject;
        // Same outer size as before (macOS would keep the content size and make the window taller).
        let frame: objc2_foundation::NSRect = objc2::msg_send![ns, frame];
        let mask: usize = objc2::msg_send![ns, styleMask];
        let _: () = objc2::msg_send![ns, setStyleMask: mask & !FULL_SIZE_CONTENT_VIEW];
        let _: () = objc2::msg_send![ns, setFrame: frame, display: true];
        // The builder also gave the window the page's launch colour, which an active title bar takes on;
        // the system colour follows the theme (the page still paints its own).
        let system: *mut objc2::runtime::AnyObject = objc2::msg_send![objc2::class!(NSColor), windowBackgroundColor];
        let _: () = objc2::msg_send![ns, setBackgroundColor: system];
    });
}
#[cfg(not(target_os = "macos"))]
fn standard_title_bar(_w: &tauri::WebviewWindow) {}

/// Whether the system is in dark mode, before any window exists to ask.
#[cfg(target_os = "macos")] // Mac-only; Windows reads the AppsUseLightTheme registry value (later)
fn system_dark() -> bool {
    use objc2_foundation::{ns_string, NSUserDefaults};
    let d = NSUserDefaults::standardUserDefaults();
    d.stringForKey(ns_string!("AppleInterfaceStyle")).is_some_and(|s| s.to_string() == "Dark")
}
#[cfg(not(target_os = "macos"))]
fn system_dark() -> bool {
    false
}
