// The app menu, from the same fixed list main.ts has always made (labels, shortcuts, roles). An item
// with a click handler gets the id "m<n>"; a click goes back to the backend as that number.
use serde_json::Value;
use tauri::menu::{AboutMetadata, IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Wry};

/// Today's shortcut text, as the menu library writes it ("CmdOrCtrl+Plus" is Cmd+= on the keyboard).
fn accelerator(a: &str) -> String {
    a.split('+')
        .map(|k| match k {
            "Cmd" => "CmdOrCtrl",
            "Plus" => "=",
            k => k,
        })
        .collect::<Vec<_>>()
        .join("+")
}

type Item = Box<dyn IsMenuItem<Wry>>;

fn items(app: &AppHandle, list: &Value) -> tauri::Result<Vec<Item>> {
    let mut out: Vec<Item> = Vec::new();
    for it in list.as_array().into_iter().flatten() {
        if it["visible"] == false {
            continue; // a hidden second shortcut (Cmd+=); the shown item already has it
        }
        let label = it["label"].as_str().unwrap_or("");
        match (it["role"].as_str(), it["type"].as_str()) {
            (_, Some("separator")) => out.push(Box::new(PredefinedMenuItem::separator(app)?)),
            (Some("about"), _) => {
                let meta = AboutMetadata { name: Some("Clade".into()), version: Some(app.package_info().version.to_string()), ..Default::default() };
                out.push(Box::new(PredefinedMenuItem::about(app, Some("About Clade"), Some(meta))?));
            }
            (Some("hide"), _) => out.push(Box::new(PredefinedMenuItem::hide(app, Some("Hide Clade"))?)),
            (Some("hideOthers"), _) => out.push(Box::new(PredefinedMenuItem::hide_others(app, None)?)),
            (Some("unhide"), _) => out.push(Box::new(PredefinedMenuItem::show_all(app, None)?)),
            (Some("quit"), _) => out.push(Box::new(PredefinedMenuItem::quit(app, Some("Quit Clade"))?)),
            (Some("editMenu"), _) => {
                let edit: Vec<Item> = vec![
                    Box::new(PredefinedMenuItem::undo(app, None)?),
                    Box::new(PredefinedMenuItem::redo(app, None)?),
                    Box::new(PredefinedMenuItem::separator(app)?),
                    Box::new(PredefinedMenuItem::cut(app, None)?),
                    Box::new(PredefinedMenuItem::copy(app, None)?),
                    Box::new(PredefinedMenuItem::paste(app, None)?),
                    Box::new(PredefinedMenuItem::select_all(app, None)?),
                ];
                let refs: Vec<&dyn IsMenuItem<Wry>> = edit.iter().map(|b| b.as_ref()).collect();
                out.push(Box::new(Submenu::with_items(app, "Edit", true, &refs)?));
            }
            _ if it["submenu"].is_array() => {
                let sub = items(app, &it["submenu"])?;
                let refs: Vec<&dyn IsMenuItem<Wry>> = sub.iter().map(|b| b.as_ref()).collect();
                out.push(Box::new(Submenu::with_items(app, label, true, &refs)?));
            }
            _ => {
                let id = format!("m{}", it["id"].as_u64().unwrap_or(0));
                let acc = it["accelerator"].as_str().map(accelerator);
                out.push(Box::new(MenuItem::with_id(app, id, label, true, acc.as_deref())?));
            }
        }
    }
    Ok(out)
}

pub fn build(app: &AppHandle, list: &Value) -> tauri::Result<Menu<Wry>> {
    let top = items(app, list)?;
    let refs: Vec<&dyn IsMenuItem<Wry>> = top.iter().map(|b| b.as_ref()).collect();
    Menu::with_items(app, &refs)
}
