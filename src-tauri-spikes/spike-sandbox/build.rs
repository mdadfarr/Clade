// The app's own commands get a permission list (an "app manifest"), so each webview only reaches what its
// capability names. Without this, Tauri lets every local page call every app command.
fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&["report", "canary_cmd", "results", "webcontent_procs", "quit", "mode", "locked_results"])),
    )
    .expect("tauri build");
}
