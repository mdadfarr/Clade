// The app's own commands get a permission list (an "app manifest"), so a webview reaches only what its
// capability names. Without it, every local page could call every command.
fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&["listen", "ipc", "ipc_call", "gate_report", "gate_cmd"])),
    )
    .expect("tauri build");
}
