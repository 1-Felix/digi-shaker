#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, State, WebviewWindow, Wry,
    menu::{CheckMenuItem, Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    webview::{PermissionKind, PermissionResponse},
};
use tauri_plugin_window_state::{StateFlags, WindowExt};

const MARGIN: f64 = 16.0;

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            let _ = show(&main_window(app));
        }))
        .plugin(tauri_plugin_websocket::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri_plugin_window_state::Builder::new()
                // The plugin needs the size to see whether any corner of the window
                // is still on a monitor.
                .with_state_flags(StateFlags::POSITION | StateFlags::SIZE)
                .skip_initial_state("main")
                .build(),
        )
        // The page only asks after "Listen for battles" was turned on, and the overlay is
        // too small to show the browser's own question.
        .on_permission_request(|_, kind| match kind {
            PermissionKind::Microphone => PermissionResponse::Allow,
            _ => PermissionResponse::Default,
        })
        .invoke_handler(tauri::generate_handler![show_settings, reveal])
        .setup(|app| {
            let window = main_window(app.handle());
            move_to_corner(&window)?;
            window.restore_state(StateFlags::POSITION)?;
            show(&window)?;
            add_tray(app.handle())?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("failed to run the overlay");
}

struct SettingItems {
    listen: CheckMenuItem<Wry>,
    sound: CheckMenuItem<Wry>,
}

#[tauri::command]
fn show_settings(items: State<SettingItems>, listen: bool, sound: bool) -> tauri::Result<()> {
    items.listen.set_checked(listen)?;
    items.sound.set_checked(sound)
}

/// Shows a hidden overlay without taking the focus from what the user is doing.
#[tauri::command]
fn reveal(window: WebviewWindow) -> tauri::Result<()> {
    if window.is_visible()? { Ok(()) } else { window.show() }
}

fn main_window(app: &AppHandle) -> WebviewWindow {
    app.get_webview_window("main").expect("the main window is never closed while the app runs")
}

fn show(window: &WebviewWindow) -> tauri::Result<()> {
    keep_on_monitor(window)?;
    window.show()?;
    window.set_focus()
}

fn move_to_corner(window: &WebviewWindow) -> tauri::Result<()> {
    let Some(monitor) = window.primary_monitor()? else { return Ok(()) };
    let area = monitor.work_area();
    let size = window.inner_size()?;
    let margin = (MARGIN * monitor.scale_factor()) as i32;
    window.set_position(PhysicalPosition::new(
        area.position.x + area.size.width as i32 - size.width as i32 - margin,
        area.position.y + area.size.height as i32 - size.height as i32 - margin,
    ))
}

fn keep_on_monitor(window: &WebviewWindow) -> tauri::Result<()> {
    let Some(monitor) = window.current_monitor()? else { return Ok(()) };
    let (origin, area) = (monitor.position(), monitor.size());
    let (position, size) = (window.outer_position()?, window.inner_size()?);
    let x = position.x.clamp(origin.x, origin.x + area.width as i32 - size.width as i32);
    let y = position.y.clamp(origin.y, origin.y + area.height as i32 - size.height as i32);
    window.set_position(PhysicalPosition::new(x, y))
}

fn add_tray(app: &AppHandle) -> tauri::Result<()> {
    let listen = CheckMenuItem::with_id(app, "listen", "Listen for battles", true, false, None::<&str>)?;
    let sound = CheckMenuItem::with_id(app, "sound", "Play a sound when a battle starts", true, false, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &MenuItem::new(app, format!("Version {}", app.package_info().version), false, None::<&str>)?,
            &MenuItem::with_id(app, "update", "Check for updates", true, None::<&str>)?,
            &MenuItem::with_id(app, "toggle", "Show or hide", true, None::<&str>)?,
            &listen,
            &sound,
            &MenuItem::with_id(app, "address", "Change dashboard address", true, None::<&str>)?,
            &MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?,
        ],
    )?;
    app.manage(SettingItems { listen, sound });
    TrayIconBuilder::new()
        .icon(app.default_window_icon().expect("the bundle has an icon").clone())
        .tooltip("Digi-Shaker Overlay")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| {
            let _ = on_menu(app, event.id.as_ref());
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                let _ = show(&main_window(tray.app_handle()));
            }
        })
        .build(app)?;
    Ok(())
}

fn on_menu(app: &AppHandle, item: &str) -> tauri::Result<()> {
    let window = main_window(app);
    match item {
        "toggle" if window.is_visible()? => window.hide(),
        "toggle" => show(&window),
        "listen" => app.emit("toggle-listening", ()),
        "sound" => app.emit("toggle-sound", ()),
        "update" => {
            show(&window)?;
            app.emit("check-for-updates", ())
        }
        "address" => {
            show(&window)?;
            app.emit("change-address", ())
        }
        _ => {
            app.exit(0);
            Ok(())
        }
    }
}
