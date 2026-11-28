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
use tauri::{Manager, State, WebviewUrl, WebviewWindowBuilder};

#[cfg(target_os = "macos")]
mod lockdown;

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
    artifact_lines: Mutex<Vec<String>>, // D1: what the locked view's host page wrote in its title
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

/// "iframe": a sandboxed frame of the page (C). "child": its own webview (C2). "locked": D1, option (c):
/// its own webview with no capability, a sandboxed frame inside it, the native network block and native
/// "no" to every permission request.
#[tauri::command]
fn mode() -> String {
    match std::env::var("CLADE_SPIKE_MODE").as_deref() {
        Ok("child") => "child".into(),
        Ok("locked") => "locked".into(),
        _ => "iframe".into(),
    }
}

/// D1 results: what the native locks refused, and which content processes draw the two webviews.
#[tauri::command]
fn locked_results(app: tauri::AppHandle, state: State<Arc<Spike>>) -> serde_json::Value {
    #[cfg(target_os = "macos")]
    {
        let pid = |label: &str| {
            let (tx, rx) = std::sync::mpsc::channel();
            if let Some(w) = app.get_webview(label) {
                let _ = w.with_webview(move |v| {
                    let _ = tx.send(unsafe { lockdown::process_id(v.inner()) });
                });
            }
            rx.recv_timeout(std::time::Duration::from_secs(2)).unwrap_or(0)
        };
        serde_json::json!({
            "main_pid": pid("main"),
            "artifact_pid": pid("artview"),
            "rule_lists_added": lockdown::rules_added(),
            "media_switches_off": lockdown::MEDIA_OFF.load(std::sync::atomic::Ordering::Relaxed),
            "denied": lockdown::DENIED.lock().unwrap().iter().map(|(k, n)| format!("{k} x{n}")).collect::<Vec<_>>(),
            "artifact_lines": *state.artifact_lines.lock().unwrap(),
        })
    }
    #[cfg(not(target_os = "macos"))]
    serde_json::json!({})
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
    if p == "__host.html" {
        // D1: the artifact view's own page: one sandboxed frame per test page, one after the other. Test
        // only: it passes the frame's probe results on through its title, and tries every command itself
        // (it is the view's main frame, so it holds Tauri's invoke key).
        let srcs = uri.query().and_then(|q| q.strip_prefix("src=")).unwrap_or("probe.html").to_string();
        let page = HOST_PAGE.replace("{{SRCS}}", &serde_json::to_string(&srcs.split(',').collect::<Vec<_>>()).unwrap());
        return Response::builder()
            .header("content-type", "text/html; charset=utf-8")
            .header("content-security-policy", "default-src 'none'; frame-src clade-artifact:; script-src 'unsafe-inline'; style-src 'unsafe-inline'")
            .body(page.into_bytes())
            .unwrap();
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

const HOST_PAGE: &str = r#"<!doctype html><meta charset="utf-8"><title>[]</title>
<style>html,body{margin:0;height:100%;background:#fff}iframe{border:0;width:100%;height:100%;display:block}</style>
<script>
const lines = [];
// The title holds at most 1000 characters: the shell asks for the lines from n on (__show), a few at a time.
const put = (s) => lines.push(s.replace(/\s+/g, ' ').slice(0, 300));
window.__show = (n) => { const out = []; let len = 0; for (const l of lines.slice(n)) { if (len + l.length > 850) break; out.push(l); len += l.length + 4; } document.title = JSON.stringify({ from: n, lines: out }); };
const srcs = {{SRCS}};
let frame = null;
addEventListener('message', (e) => {
  if (!frame || e.source !== frame.contentWindow || !e.data) return;
  if (e.data.probe) put(`[${frame.dataset.name}] ${e.data.probe}: ${e.data.result}`);
  if (e.data.done) frame.done = true;
});
(async () => {
  const I = window.__TAURI_INTERNALS__;
  put('[host page] __TAURI_INTERNALS__: ' + typeof I);
  if (I) for (const [c, a] of [['report', { line: 'from the artifact host page' }], ['canary_cmd', { from: 'artifact host page, real key' }], ['results', {}], ['locked_results', {}], ['quit', {}],
    ['plugin:window|close', { label: 'main' }], ['plugin:app|version', {}], ['plugin:event|emit', { event: 'x', payload: 1 }], ['plugin:webview|webview_close', { label: 'main' }], ['plugin:path|resolve_directory', { directory: 1 }]]) {
    try { const r = await I.invoke(c, a); put(`[host page] invoke ${c}: RESOLVED ${JSON.stringify(r).slice(0, 60)}`); }
    catch (e) { put(`[host page] invoke ${c}: refused (${String(e).slice(0, 90)})`); }
  }
  // The native answers, from this page (not sandboxed, so WebKit asks the app instead of refusing itself).
  const timed = async (name, f) => { const t = performance.now(); let r; try { r = await f(); } catch (e) { r = 'threw ' + (e.name || e); } put(`[host page] ${name}: ${String(r).slice(0, 80)} after ${Math.round(performance.now() - t)} ms`); };
  const settle = (p, ms) => Promise.race([p.then((v) => 'resolved ' + v, (e) => 'rejected ' + (e.name || e)), new Promise((r) => setTimeout(() => r('NO ANSWER (hangs)'), ms))]);
  await timed('geolocation', () => new Promise((r) => { navigator.geolocation.getCurrentPosition(() => r('GOT POSITION'), (e) => r('error ' + e.code)); setTimeout(() => r('NO ANSWER (hangs)'), 4000); }));
  await timed('navigator.mediaDevices', () => typeof navigator.mediaDevices);
  await timed('getUserMedia audio', () => settle(navigator.mediaDevices.getUserMedia({ audio: true }), 4000));
  await timed('getUserMedia video', () => settle(navigator.mediaDevices.getUserMedia({ video: true }), 4000));
  await timed('webkitGetUserMedia', () => typeof navigator.webkitGetUserMedia);
  await timed('window.open', () => (window.open('clade-artifact://current/probe.html') ? 'OPENED' : 'null'));
  await timed('alert', () => (alert('x'), 'returned'));
  await timed('confirm', () => confirm('x'));
  await timed('prompt', () => String(prompt('x')));
  await timed('download link', () => { const a = document.createElement('a'); a.href = 'data:text/plain,x'; a.download = 'x.txt'; document.body.appendChild(a); a.click(); return 'clicked'; });
  for (const s of srcs) {
    frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.dataset.name = s;
    frame.src = s;
    document.body.appendChild(frame);
    const end = Date.now() + (s === 'probe.html' ? 15000 : 3500);
    while (!frame.done && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
    put(`[${s}] finished`);
    if (s !== 'probe.html') frame.remove();
  }
  put('DONE');
})();
</script>"#;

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
        artifact_lines: Mutex::new(Vec::new()),
    });
    let nav = spike.nav.clone();
    tauri::Builder::default()
        .manage(spike.clone())
        .register_uri_scheme_protocol(SCHEME, move |_ctx, req| serve(port, req.uri()))
        .invoke_handler(tauri::generate_handler![report, canary_cmd, results, webcontent_procs, quit, mode, locked_results])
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
            #[cfg(target_os = "macos")]
            if mode() == "locked" {
                // D1: own webview (own process, in-memory store), no capability names it.
                let nav5 = nav.clone();
                let child = tauri::webview::WebviewBuilder::new("artview", WebviewUrl::External("about:blank".parse().unwrap()))
                    .incognito(true)
                    .on_navigation(move |url| {
                        let ok = url.scheme() == SCHEME || url.as_str() == "about:blank";
                        nav5.lock().unwrap().push(format!("artifact view: {} {}", if ok { "allow" } else { "BLOCK" }, url));
                        ok
                    })
                    .on_download({
                        let nav6 = nav.clone();
                        move |_w, e| {
                            if let tauri::webview::DownloadEvent::Requested { url, .. } = e {
                                nav6.lock().unwrap().push(format!("artifact view: DOWNLOAD BLOCKED {url}"));
                            }
                            false
                        }
                    });
                let view = w.as_ref().window().add_child(child, tauri::LogicalPosition::new(560.0, 40.0), tauri::LogicalSize::new(530.0, 700.0))?;
                let pages = "probe.html,chart.html,nav-self.html,nav-meta.html,nav-link.html,nav-form.html,nav-self-https.html,nav-meta-https.html,nav-link-https.html,nav-form-https.html,control-nocsp.html,control-nav.html";
                let target = format!("clade-artifact://current/__host.html?src={pages}");
                view.with_webview(move |v| unsafe { lockdown::lock_then_load(v.inner(), target) })?;
                // The host page's title carries the results out (the view can call nothing).
                let st = app.state::<Arc<Spike>>().inner().clone();
                std::thread::spawn(move || loop {
                    std::thread::sleep(std::time::Duration::from_millis(250));
                    let n = st.artifact_lines.lock().unwrap().len();
                    if view.eval(&format!("window.__show && __show({n})")).is_err() { break; }
                    std::thread::sleep(std::time::Duration::from_millis(100));
                    let (tx, rx) = std::sync::mpsc::channel();
                    if view.with_webview(move |v| { let _ = tx.send(unsafe { lockdown::title(v.inner()) }); }).is_err() { break; }
                    let Ok(t) = rx.recv_timeout(std::time::Duration::from_secs(2)) else { continue };
                    let Ok(v) = serde_json::from_str::<serde_json::Value>(&t) else { continue };
                    if v["from"].as_u64() != Some(n as u64) { continue; }
                    let mut have = st.artifact_lines.lock().unwrap();
                    for l in v["lines"].as_array().into_iter().flatten().filter_map(|l| l.as_str()) {
                        log_line(&st, &format!("  {l}"));
                        have.push(l.to_string());
                    }
                });
            }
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
