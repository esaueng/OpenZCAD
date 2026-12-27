use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::Manager;
use tauri::{
    menu::{MenuBuilder, MenuItem, MenuItemBuilder, SubmenuBuilder},
    Emitter, Wry,
};

mod desktop_auth;
mod device_keys;
mod external_links;
mod native_files;
mod navigation;
mod slicer_handoff;
#[cfg(target_os = "macos")]
mod spacemouse;

use desktop_auth::{
    cancel_desktop_sign_in, desktop_api_request, desktop_collaboration_url, poll_desktop_sign_in,
    start_desktop_sign_in, DesktopAuthState,
};

use native_files::{read_cad_bytes, write_export, MAX_NATIVE_FILE_BYTES};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct NativeCadFile {
    name: String,
    bytes: Vec<u8>,
}

fn supported_import(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .map(|extension| {
            matches!(
                extension.to_ascii_lowercase().as_str(),
                "step" | "stp" | "igs" | "iges" | "stl" | "dxf"
            )
        })
        .unwrap_or(false)
}

#[tauri::command]
async fn open_cad_file() -> Result<Option<NativeCadFile>, String> {
    let handle = rfd::AsyncFileDialog::new()
        .set_title("Open CAD model")
        .add_filter("CAD models", &["step", "stp", "igs", "iges", "stl", "dxf"])
        .pick_file()
        .await;
    let Some(handle) = handle else {
        return Ok(None);
    };
    let path = handle.path();
    if !supported_import(path) {
        return Err("Choose a STEP, STP, IGES, IGS, STL, or DXF file.".to_string());
    }
    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .ok_or_else(|| "The selected file name is not valid UTF-8.".to_string())?
        .to_string();
    let bytes = read_cad_bytes(path)?;
    Ok(Some(NativeCadFile { name, bytes }))
}

fn export_path(path: &Path, format: &str) -> Result<PathBuf, String> {
    let expected = match format {
        "step" => &["step", "stp"][..],
        "igs" => &["igs", "iges"][..],
        "dxf" => &["dxf"][..],
        "3mf" => &["3mf"][..],
        "obj" => &["obj"][..],
        "glb" => &["glb"][..],
        "ply" => &["ply"][..],
        "svg" => &["svg"][..],
        "png" => &["png"][..],
        "pdf" => &["pdf"][..],
        _ => &["stl"][..],
    };
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase);
    if extension
        .as_deref()
        .map(|value| expected.contains(&value))
        .unwrap_or(false)
    {
        return Ok(path.to_path_buf());
    }
    if extension.is_none() {
        return Ok(path.with_extension(format));
    }
    Err(format!("Use a .{format} file extension."))
}

#[tauri::command]
async fn save_cad_file(
    suggested_name: String,
    format: String,
    contents: String,
) -> Result<bool, String> {
    if !matches!(format.as_str(), "step" | "igs" | "stl" | "dxf" | "svg") {
        return Err("Unsupported export format.".to_string());
    }
    if suggested_name.is_empty()
        || suggested_name.len() > 160
        || suggested_name.contains(['/', '\\', '\0'])
    {
        return Err("The suggested export name is invalid.".to_string());
    }
    if contents.len() as u64 > MAX_NATIVE_FILE_BYTES {
        return Err("The export exceeds the 50 MB desktop safety limit.".to_string());
    }
    let handle = rfd::AsyncFileDialog::new()
        .set_title(match format.as_str() {
            "step" => "Export STEP",
            "igs" => "Export IGES",
            "dxf" => "Export DXF",
            "svg" => "Export SVG",
            _ => "Export STL",
        })
        .set_file_name(&suggested_name)
        .add_filter(format.to_ascii_uppercase(), &[format.as_str()])
        .save_file()
        .await;
    let Some(handle) = handle else {
        return Ok(false);
    };
    let path = export_path(handle.path(), &format)?;
    write_export(&path, contents.as_bytes())?;
    Ok(true)
}

/// L09 "Open in slicer": writes the exported 3MF to a private hand-off folder
/// and opens it with the chosen slicer through Launch Services. The renderer
/// names a slicer from a fixed list; see `slicer_handoff`.
#[tauri::command]
async fn open_in_slicer(
    slicer: String,
    suggested_name: String,
    contents: Vec<u8>,
) -> Result<(), String> {
    let target = slicer_handoff::slicer(&slicer)?;
    let root = std::env::temp_dir();
    slicer_handoff::prune_handoffs(
        &root,
        slicer_handoff::HANDOFF_RETENTION,
        std::time::SystemTime::now(),
    );
    let path =
        slicer_handoff::write_handoff(&root, &suggested_name, &contents, MAX_NATIVE_FILE_BYTES)?;
    slicer_handoff::open_in(target, &path)
}

#[tauri::command]
async fn save_cad_binary_file(
    suggested_name: String,
    format: String,
    contents: Vec<u8>,
) -> Result<bool, String> {
    if !matches!(
        format.as_str(),
        "stl" | "3mf" | "obj" | "glb" | "ply" | "png" | "pdf"
    ) {
        return Err("Unsupported export format.".to_string());
    }
    if suggested_name.is_empty()
        || suggested_name.len() > 160
        || suggested_name.contains(['/', '\\', '\0'])
    {
        return Err("The suggested export name is invalid.".to_string());
    }
    if contents.len() as u64 > MAX_NATIVE_FILE_BYTES {
        return Err("The export exceeds the 50 MB desktop safety limit.".to_string());
    }
    let title = match format.as_str() {
        "3mf" => "Export 3MF",
        "obj" => "Export OBJ",
        "glb" => "Export glTF",
        "ply" => "Export PLY",
        "png" => "Export PNG",
        "pdf" => "Export PDF",
        _ => "Export STL",
    };
    let handle = rfd::AsyncFileDialog::new()
        .set_title(title)
        .set_file_name(&suggested_name)
        .add_filter(format.to_ascii_uppercase(), &[format.as_str()])
        .save_file()
        .await;
    let Some(handle) = handle else {
        return Ok(false);
    };
    let path = export_path(handle.path(), &format)?;
    write_export(&path, &contents)?;
    Ok(true)
}

/// #2459: the native menu items the workspace turns on and off as its
/// state changes, by id. Export STEP… is off while the scope on screen has
/// no exact solid to write (a mesh reference alone), as the web File menu's
/// STEP and IGES rows are; every other item is fixed.
const WORKSPACE_TOGGLED_MENU_ITEMS: [&str; 1] = ["export-step"];

fn workspace_toggles_menu_item(id: &str) -> bool {
    WORKSPACE_TOGGLED_MENU_ITEMS.contains(&id)
}

/// The built items of `WORKSPACE_TOGGLED_MENU_ITEMS`.
struct ToggledMenuItems(Vec<MenuItem<Wry>>);

/// #2459: turns one of `WORKSPACE_TOGGLED_MENU_ITEMS` on or off; any other
/// id is refused, so the page cannot disable Quit or the edit commands.
#[tauri::command]
fn set_menu_item_enabled(
    items: tauri::State<'_, ToggledMenuItems>,
    id: String,
    enabled: bool,
) -> Result<(), String> {
    if !workspace_toggles_menu_item(&id) {
        return Err("That menu item cannot be changed.".to_string());
    }
    let item = items
        .0
        .iter()
        .find(|item| item.id().0 == id)
        .ok_or_else(|| "That menu item is not installed.".to_string())?;
    item.set_enabled(enabled).map_err(|error| error.to_string())
}

fn install_menu(app: &mut tauri::App) -> tauri::Result<()> {
    let open_model = MenuItemBuilder::with_id("open-model", "Open Model…")
        .accelerator("CmdOrCtrl+O")
        .build(app)?;
    let save_project = MenuItemBuilder::with_id("save-project", "Save Project")
        .accelerator("CmdOrCtrl+S")
        .build(app)?;
    let export_step = MenuItemBuilder::with_id("export-step", "Export STEP…").build(app)?;
    let undo = MenuItemBuilder::with_id("undo", "Undo")
        .accelerator("CmdOrCtrl+Z")
        .build(app)?;
    let redo = MenuItemBuilder::with_id("redo", "Redo")
        .accelerator("CmdOrCtrl+Shift+Z")
        .build(app)?;
    let settings = MenuItemBuilder::with_id("settings", "Settings…")
        .accelerator("CmdOrCtrl+Comma")
        .build(app)?;
    let quit_app = MenuItemBuilder::with_id("quit-app", "Quit OpenZCAD")
        .accelerator("CmdOrCtrl+Q")
        .build(app)?;
    let app_menu = SubmenuBuilder::new(app, "OpenZCAD")
        .about(None)
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .item(&quit_app)
        .build()?;
    let file_menu = SubmenuBuilder::new(app, "File")
        .item(&open_model)
        .separator()
        .item(&save_project)
        .item(&export_step)
        .text("export-mesh", "Export Mesh…")
        .separator()
        .close_window()
        .build()?;
    let edit_menu = SubmenuBuilder::new(app, "Edit")
        .item(&undo)
        .item(&redo)
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;
    let view_menu = SubmenuBuilder::new(app, "View")
        .item(&settings)
        .separator()
        .fullscreen()
        .build()?;
    let window_menu = SubmenuBuilder::new(app, "Window")
        .minimize()
        .maximize()
        .separator()
        .close_window()
        .build()?;
    let menu = MenuBuilder::new(app)
        .items(&[&app_menu, &file_menu, &edit_menu, &view_menu, &window_menu])
        .build()?;
    app.set_menu(menu)?;
    app.manage(ToggledMenuItems(vec![export_step]));
    Ok(())
}

#[tauri::command]
async fn set_wired_space_mouse(
    window: tauri::WebviewWindow,
    enabled: bool,
    page: u64,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        spacemouse::set_enabled(window, enabled, page).await
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (window, enabled, page);
        Err("Wired SpaceMouse input is only available on macOS.".into())
    }
}

/// The main webview's page-load count, which tags this page's Connect.
#[tauri::command]
fn wired_space_mouse_page() -> u64 {
    #[cfg(target_os = "macos")]
    {
        spacemouse::page()
    }
    #[cfg(not(target_os = "macos"))]
    {
        0
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default().manage(DesktopAuthState::new());
    #[cfg(all(debug_assertions, feature = "webdriver"))]
    let builder = builder.plugin(tauri_plugin_wdio_webdriver::init());
    let app = builder
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(navigation::guard())
        .on_page_load(|_webview, _payload| {
            #[cfg(target_os = "macos")]
            if _webview.label() == "main"
                && _payload.event() == tauri::webview::PageLoadEvent::Started
            {
                spacemouse::page_started();
                let app = _webview.app_handle().clone();
                let owner = app.clone();
                let _ = app.run_on_main_thread(move || spacemouse::close(&owner));
            }
        })
        .setup(|app| {
            install_menu(app)?;
            if let Some(window) = app.get_webview_window("main") {
                window.show()?;
            }
            #[cfg(all(debug_assertions, feature = "webdriver"))]
            if std::env::var_os("TAURI_WEBDRIVER_PORT").is_some() {
                if let Some(window) = app.get_webview_window("main") {
                    window.set_title("OpenZCAD")?;
                    window.set_focus()?;
                }
            }
            Ok(())
        })
        .on_menu_event(|app, event| {
            let id = event.id().0.as_str();
            if id == "quit-app" {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.close();
                }
                return;
            }
            if matches!(
                id,
                "open-model"
                    | "save-project"
                    | "export-step"
                    | "export-mesh"
                    | "undo"
                    | "redo"
                    | "settings"
            ) {
                let _ = app.emit("openzcad://menu", id);
            }
        })
        .invoke_handler(tauri::generate_handler![
            open_cad_file,
            set_menu_item_enabled,
            set_wired_space_mouse,
            wired_space_mouse_page,
            save_cad_file,
            save_cad_binary_file,
            open_in_slicer,
            start_desktop_sign_in,
            poll_desktop_sign_in,
            cancel_desktop_sign_in,
            desktop_api_request,
            desktop_auth::desktop_prepare_access,
            desktop_auth::desktop_blob_stream_open,
            desktop_auth::desktop_blob_stream_read,
            desktop_auth::desktop_blob_stream_cancel,
            desktop_collaboration_url,
            external_links::open_external_url,
            device_keys::create_device_keys,
            device_keys::sign_with_device_key,
            device_keys::derive_with_device_key,
            device_keys::delete_device_keys,
            device_keys::create_device_pq_keys,
            device_keys::device_pq_public_keys,
            device_keys::decapsulate_with_device_key,
            device_keys::sign_pq_with_device_key
        ])
        .build(tauri::generate_context!())
        .expect("error while building OpenZCAD");
    app.run(|_app, _event| {
        #[cfg(target_os = "macos")]
        match _event {
            tauri::RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::Focused(focused),
                ..
            } if label == "main" => spacemouse::focus_changed(_app, focused),
            tauri::RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::Destroyed,
                ..
            } if label == "main" => spacemouse::close(_app),
            tauri::RunEvent::Exit => spacemouse::close(_app),
            _ => {}
        }
    });
}

#[cfg(test)]
mod tests {
    use super::{export_path, supported_import, workspace_toggles_menu_item};
    use std::path::Path;

    #[test]
    fn lets_the_workspace_toggle_only_export_step() {
        // #2459: the page may turn Export STEP… off for a mesh-only scope,
        // but never Quit, Save or the edit commands.
        assert!(workspace_toggles_menu_item("export-step"));
        for id in [
            "export-mesh",
            "open-model",
            "save-project",
            "undo",
            "redo",
            "settings",
            "quit-app",
            "EXPORT-STEP",
            "",
        ] {
            assert!(!workspace_toggles_menu_item(id), "{id}");
        }
    }

    #[test]
    fn accepts_only_supported_import_extensions() {
        assert!(supported_import(Path::new("part.step")));
        assert!(supported_import(Path::new("part.STP")));
        // #2430: the workspace picker, Library import and viewport drop
        // take IGES, so the native Open Model picker does too.
        assert!(supported_import(Path::new("plate.igs")));
        assert!(supported_import(Path::new("plate.IGES")));
        assert!(supported_import(Path::new("part.stl")));
        assert!(supported_import(Path::new("plate.DXF")));
        assert!(!supported_import(Path::new("part.obj")));
    }

    #[test]
    fn appends_missing_export_extension_without_replacing_another_one() {
        assert_eq!(
            export_path(Path::new("part"), "step").unwrap(),
            Path::new("part.step")
        );
        assert!(export_path(Path::new("part.txt"), "step").is_err());
    }

    #[test]
    fn keeps_binary_export_formats_apart() {
        assert_eq!(
            export_path(Path::new("part"), "3mf").unwrap(),
            Path::new("part.3mf")
        );
        assert_eq!(
            export_path(Path::new("part.3MF"), "3mf").unwrap(),
            Path::new("part.3MF")
        );
        assert_eq!(
            export_path(Path::new("part"), "obj").unwrap(),
            Path::new("part.obj")
        );
        assert_eq!(
            export_path(Path::new("part"), "glb").unwrap(),
            Path::new("part.glb")
        );
        assert_eq!(
            export_path(Path::new("part"), "ply").unwrap(),
            Path::new("part.ply")
        );
        assert_eq!(
            export_path(Path::new("part.PLY"), "ply").unwrap(),
            Path::new("part.PLY")
        );
        // One format's export must not silently claim another's name.
        assert!(export_path(Path::new("part.3mf"), "stl").is_err());
        assert!(export_path(Path::new("part.stl"), "3mf").is_err());
        assert!(export_path(Path::new("part.obj"), "glb").is_err());
        assert!(export_path(Path::new("part.glb"), "obj").is_err());
        assert!(export_path(Path::new("part.ply"), "stl").is_err());
        assert!(export_path(Path::new("part.stl"), "ply").is_err());
    }

    #[test]
    fn accepts_dxf_face_export_names() {
        // The face-DXF handoff suggests `*-face.dxf`; without a dxf arm the
        // save rejects the very extension it suggests.
        assert_eq!(
            export_path(Path::new("plate-face.dxf"), "dxf").unwrap(),
            Path::new("plate-face.dxf")
        );
        assert_eq!(
            export_path(Path::new("plate-face.DXF"), "dxf").unwrap(),
            Path::new("plate-face.DXF")
        );
        assert_eq!(
            export_path(Path::new("plate-face"), "dxf").unwrap(),
            Path::new("plate-face.dxf")
        );
        assert!(export_path(Path::new("plate-face.stl"), "dxf").is_err());
        assert!(export_path(Path::new("plate-face.dxf"), "stl").is_err());
    }

    #[test]
    fn accepts_image_export_names() {
        assert_eq!(
            export_path(Path::new("part-sketch.svg"), "svg").unwrap(),
            Path::new("part-sketch.svg")
        );
        assert_eq!(
            export_path(Path::new("part"), "svg").unwrap(),
            Path::new("part.svg")
        );
        assert_eq!(
            export_path(Path::new("part.PNG"), "png").unwrap(),
            Path::new("part.PNG")
        );
        assert_eq!(
            export_path(Path::new("part"), "png").unwrap(),
            Path::new("part.png")
        );
        assert!(export_path(Path::new("part.png"), "svg").is_err());
        assert!(export_path(Path::new("part.svg"), "png").is_err());
        assert_eq!(
            export_path(Path::new("part-sheet-1"), "pdf").unwrap(),
            Path::new("part-sheet-1.pdf")
        );
        assert!(export_path(Path::new("part.svg"), "pdf").is_err());
    }
}
