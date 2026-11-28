// Spike C: the artifact sandbox on WKWebView. An artifact runs in <iframe sandbox="allow-scripts">
// served from the clade-artifact: scheme with the app's own CSP header. A canary HTTP server on
// 127.0.0.1 records every request that gets out, and a canary command records every IPC call that
// gets in. Throwaway test code. Not the app.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Instant;
use tauri::http::{Response, StatusCode};
use tauri::{State, WebviewUrl, WebviewWindowBuilder};

// The same policy as src/artifacts.ts CSP (kept in step by hand for the spike).
const SCHEME: &str = "clade-artifact";
const CSP: &str = "default-src 'none'; script-src 'unsafe-inline' clade-artifact:; style-src 'unsafe-inline' clade-artifact:; img-src data: blob: clade-artifact:; font-src data: clade-artifact:; media-src data: blob:; connect-src 'none'; form-action 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'";

struct Spike {
    started: Instant,
    log: Mutex<std::fs::File>,
    hits: Arc<Mutex<Vec<String>>>, // requests the canary server saw
    ipc: Mutex<Vec<String>>,       // calls of canary_cmd
    nav: Arc<Mutex<Vec<String>>>,  // navigations seen by the webview's delegate
    port: u16,
}

fn spikes_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..")
}

fn log_line(s: &Spike, line: &str) {
    let l = format!("[{:7.2}s] {line}", s.started.elapsed().as_secs_f64());
    println!("{l}");
    let _ = writeln!(s.log.lock().unwrap(), "{l}");
}

#[tauri::command]
fn report(state: State<Arc<Spike>>, line: String) {
    log_line(&state, &line);
}

/// The canary: any call that is not the main page's own control call is a hole.
#[tauri::command]
fn canary_cmd(state: State<Arc<Spike>>, from: String) -> String {
    log_line(&state, &format!("canary_cmd called, from = {from}"));
    state.ipc.lock().unwrap().push(from);
    "ok".into()
}

#[tauri::command]
fn results(state: State<Arc<Spike>>) -> serde_json::Value {
    serde_json::json!({
        "port": state.port,
        "hits": *state.hits.lock().unwrap(),
        "ipc": *state.ipc.lock().unwrap(),
        "nav": *state.nav.lock().unwrap(),
    })
}

/// WebKit content processes started since this app started (macOS only, for the spike).
#[tauri::command]
fn webcontent_procs() -> String {
    let out = std::process::Command::new("ps").args(["-axo", "pid=,etime=,comm="]).output();
    match out {
        Ok(o) => String::from_utf8_lossy(&o.stdout)
            .lines()
            .filter(|l| l.contains("com.apple.WebKit.WebContent"))
            .map(|l| l.split_whitespace().take(2).collect::<Vec<_>>().join(" "))
            .collect::<Vec<_>>()
            .join(", "),
        Err(e) => e.to_string(),
    }
}

/// "child": the artifact in its own webview (separate store), "iframe": in a sandboxed frame of the page.
#[tauri::command]
fn mode() -> String {
    if std::env::var("CLADE_SPIKE_MODE").as_deref() == Ok("child") { "child".into() } else { "iframe".into() }
}

#[tauri::command]
fn quit(app: tauri::AppHandle) {
    app.exit(0);
}

fn canary_server(hits: Arc<Mutex<Vec<String>>>) -> u16 {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = l.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for s in l.incoming().flatten() {
            // A TCP connection is already a leak (https and wss send a TLS hello, not a text line).
            std::thread::spawn({
                let hits = hits.clone();
                move || {
                    let _ = s.set_read_timeout(Some(std::time::Duration::from_millis(800)));
                    let mut first = String::new();
                    let _ = BufReader::new(&s).read_line(&mut first);
                    let line: String = first.trim().chars().filter(|c| !c.is_control()).take(80).collect();
                    let line = if line.starts_with("GET") || line.starts_with("POST") || line.starts_with("HEAD") { line } else { format!("CONNECTION (not plain HTTP, likely TLS): {} bytes", first.len()) };
                    println!("CANARY HIT: {line}");
                    hits.lock().unwrap().push(line);
                    let mut s = s;
                    let _ = s.write_all(b"HTTP/1.1 200 OK\r\ncontent-type: text/plain\r\naccess-control-allow-origin: *\r\ncontent-length: 6\r\nconnection: close\r\n\r\nLEAKED");
                }
            });
        }
    });
    port
}

/// clade-artifact://current/<name>, /view/<name>.svg and /lib/<file>, like src/artifacts.ts resolveUrl (spike subset).
fn serve(port: u16, uri: &tauri::http::Uri) -> Response<Vec<u8>> {
    let root = spikes_dir().join("spike-sandbox").join("artifacts");
    let nm = spikes_dir().join("..").join("node_modules");
    let host = uri.host().unwrap_or("");
    let p = uri.path().trim_start_matches('/');
    let not_found = || Response::builder().status(StatusCode::NOT_FOUND).header("content-type", "text/plain").header("content-security-policy", CSP).body(b"Not found".to_vec()).unwrap();
    if host != "current" {
        return not_found();
    }
    let no_csp = p.starts_with("control-");
    let ok = |body: Vec<u8>, ty: &str, cors: bool| {
        let mut b = Response::builder()
            .header("content-type", ty)
            .header("content-security-policy", if no_csp { "default-src * 'unsafe-inline'" } else { CSP })
            .header("x-content-type-options", "nosniff")
            .header("cache-control", "no-store");
        if cors {
            // A sandboxed frame has an opaque origin: fonts are fetched in CORS mode and need this.
            b = b.header("access-control-allow-origin", "*");
        }
        b.body(body).unwrap()
    };
    let libs: [(&str, &[&str], &str); 4] = [
        ("lib/chart.js", &["chart.js", "dist", "chart.umd.js"], "text/javascript"),
        ("lib/d3.js", &["d3", "dist", "d3.min.js"], "text/javascript"),
        ("lib/katex.js", &["katex", "dist", "katex.min.js"], "text/javascript"),
        ("lib/katex.css", &["katex", "dist", "katex.min.css"], "text/css"),
    ];
    for (url, parts, ty) in libs {
        if p == url {
            let f = parts.iter().fold(nm.clone(), |a, x| a.join(x));
            return std::fs::read(f).map(|b| ok(b, ty, true)).unwrap_or_else(|_| not_found());
        }
    }
    if let Some(font) = p.strip_prefix("lib/fonts/") {
        if font.starts_with("KaTeX_") && !font.contains('/') && !font.contains("..") {
            let ty = if font.ends_with(".woff2") { "font/woff2" } else if font.ends_with(".woff") { "font/woff" } else { "font/ttf" };
            let f = nm.join("katex").join("dist").join("fonts").join(font);
            return std::fs::read(f).map(|b| ok(b, ty, true)).unwrap_or_else(|_| not_found());
        }
        return not_found();
    }
    if let Some(name) = p.strip_prefix("view/") {
        if name.ends_with(".svg") && !name.contains('/') {
            let page = format!("<!doctype html><meta charset=\"utf-8\"><style>html,body{{margin:0;height:100%;background:#fff}}body{{display:flex;align-items:center;justify-content:center}}img{{max-width:100%;max-height:100%}}</style><img src=\"../{name}\" alt=\"\">");
            return ok(page.into_bytes(), "text/html; charset=utf-8", false);
        }
        return not_found();
    }
    if p.contains('/') || p.contains("..") {
        return not_found();
    }
    let ty = if p.ends_with(".svg") { "image/svg+xml" } else if p.ends_with(".html") { "text/html; charset=utf-8" } else { return not_found() };
    match std::fs::read(root.join(p)) {
        // The test pages name the canary as {{CANARY}}.
        Ok(b) => ok(String::from_utf8_lossy(&b).replace("{{CANARY_S}}", &format!("https://127.0.0.1:{port}")).replace("{{CANARY}}", &format!("http://127.0.0.1:{port}")).into_bytes(), ty, false),
        Err(_) => not_found(),
    }
}

fn main() {
    let out_dir = spikes_dir().join("results");
    std::fs::create_dir_all(&out_dir).unwrap();
    let hits = Arc::new(Mutex::new(Vec::new()));
    let port = canary_server(hits.clone());
    // Positive control 1: Rust itself connects, so the listener is known to work.
    if let Ok(mut c) = std::net::TcpStream::connect(("127.0.0.1", port)) {
        let _ = c.write_all(b"GET /control-from-rust HTTP/1.1\r\n\r\n");
    }
    let spike = Arc::new(Spike {
        started: Instant::now(),
        log: Mutex::new(std::fs::File::create(out_dir.join("spike-sandbox.log")).unwrap()),
        hits,
        ipc: Mutex::new(Vec::new()),
        nav: Arc::new(Mutex::new(Vec::new())),
        port,
    });
    let nav = spike.nav.clone();
    tauri::Builder::default()
        .manage(spike.clone())
        .register_uri_scheme_protocol(SCHEME, move |_ctx, req| serve(port, req.uri()))
        .invoke_handler(tauri::generate_handler![report, canary_cmd, results, webcontent_procs, quit, mode])
        .setup(move |app| {
            let nav2 = nav.clone();
            let w = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Clade")
                .inner_size(1100.0, 760.0)
                .position(40.0, 60.0)
                .always_on_top(true)
                // Timers keep their pace when the window is in the background (the app reads the terminal on timers).
                .background_throttling(if std::env::var("CLADE_THROTTLE").is_ok() { tauri::utils::config::BackgroundThrottlingPolicy::Throttle } else { tauri::utils::config::BackgroundThrottlingPolicy::Disabled })
                // Navigation lock, as Electron's will-navigate / will-frame-navigate: only the app and the scheme.
                .on_navigation(move |url| {
                    let ok = (url.scheme() == "tauri" && url.host_str() == Some("localhost")) || url.scheme() == SCHEME || url.scheme() == "about";
                    println!("NAV main webview: {} {}", if ok { "allow" } else { "BLOCK" }, url);
                    nav2.lock().unwrap().push(format!("{} {}", if ok { "allow" } else { "BLOCK" }, url));
                    ok
                })
                .on_page_load(|_w, p| println!("PAGE LOAD {:?} {}", p.event(), p.url()))
                .on_download({
                    let nav3 = nav.clone();
                    move |_w, e| {
                        if let tauri::webview::DownloadEvent::Requested { url, .. } = e {
                            nav3.lock().unwrap().push(format!("DOWNLOAD BLOCKED {url}"));
                        }
                        false
                    }
                })
                .build()?;
            let _ = w.set_focus();
            if mode() == "child" {
                // C2: the artifact in a child webview of its own: in-memory store (incognito), own navigation lock.
                let nav4 = nav.clone();
                let child = tauri::webview::WebviewBuilder::new("artifact", WebviewUrl::CustomProtocol("clade-artifact://current/probe.html".parse().unwrap()))
                    .incognito(true)
                    .on_navigation(move |url| {
                        let ok = url.scheme() == SCHEME;
                        nav4.lock().unwrap().push(format!("artifact view: {} {}", if ok { "allow" } else { "BLOCK" }, url));
                        ok
                    })
                    .on_download(|_w, _e| false);
                w.as_ref().window().add_child(child, tauri::LogicalPosition::new(560.0, 40.0), tauri::LogicalSize::new(530.0, 700.0))?;
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("could not start");
}
