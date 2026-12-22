mod claude_setup;
mod providers;
mod window_state;

use claude_setup::{HookPaths, HookStatus, InstallResult};
use providers::UsageSnapshot;
use serde::Serialize;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::Mutex;
use std::time::Duration;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, Runtime, WebviewWindow, WindowEvent};
use window_state::{Anchor, Rect};

const DEFAULT_COMPACT: f64 = 98.0;
/// Smallest usable size of the expanded card.
const EXPANDED_MIN: (f64, f64) = (280.0, 320.0);

/// Minimum window size per mode. Set at runtime because a static `minWidth` in tauri.conf.json
/// would also keep the compact orb from shrinking.
fn min_window_size(expanded: bool) -> Option<LogicalSize<f64>> {
    expanded.then(|| LogicalSize::new(EXPANDED_MIN.0, EXPANDED_MIN.1))
}

struct AppState {
    expanded: AtomicBool,
    wayland: bool,
    has_tray: AtomicBool,
    /// Debounced "window moved" notifications for the position saver thread.
    moved_tx: Mutex<Option<mpsc::Sender<()>>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PlatformInfo {
    platform: &'static str,
    is_wayland: bool,
    has_tray: bool,
    /// Whether "Hide" is safe: a tray icon the user can reliably click to bring it back.
    can_hide: bool,
    can_position: bool,
    version: &'static str,
}

fn os_name() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(windows) {
        "windows"
    } else {
        "linux"
    }
}

fn state_file<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("window-state.json"))
}

fn work_areas<R: Runtime>(win: &tauri::Window<R>) -> (Vec<Rect>, Option<usize>) {
    let monitors = win.available_monitors().unwrap_or_default();
    let primary = win.primary_monitor().ok().flatten();
    let rects: Vec<Rect> = monitors
        .iter()
        .map(|m| {
            let wa = m.work_area();
            Rect { x: wa.position.x, y: wa.position.y, w: wa.size.width as i32, h: wa.size.height as i32 }
        })
        .collect();
    let primary_idx = primary.and_then(|p| {
        monitors.iter().position(|m| m.position() == p.position() && m.size() == p.size())
    });
    (rects, primary_idx)
}

fn place_bottom_right<R: Runtime>(win: &tauri::Window<R>, logical_w: f64, logical_h: f64) {
    let mon = win.current_monitor().ok().flatten().or_else(|| win.primary_monitor().ok().flatten());
    if let Some(mon) = mon {
        let scale = mon.scale_factor();
        let wa = mon.work_area();
        let pw = (logical_w * scale).round() as i32;
        let ph = (logical_h * scale).round() as i32;
        let margin = (14.0 * scale).round() as i32;
        let x = wa.position.x + (wa.size.width as i32) - pw - margin;
        let y = wa.position.y + (wa.size.height as i32) - ph - margin;
        let _ = win.set_position(PhysicalPosition::new(x, y));
    }
}

/// Restores the saved bottom-right anchor for a `logical_w`×`logical_h` window, validated
/// against all monitors. Returns false (and places bottom-right) when nothing is saved.
fn restore_position<R: Runtime>(win: &tauri::Window<R>, logical_w: f64, logical_h: f64) -> bool {
    let saved = state_file(win.app_handle()).and_then(|f| window_state::load(&f));
    let Some(anchor) = saved else {
        place_bottom_right(win, logical_w, logical_h);
        return false;
    };
    let scale = win.scale_factor().unwrap_or(1.0);
    let (rects, primary) = work_areas(win);
    let w = (logical_w * scale).round() as i32;
    let h = (logical_h * scale).round() as i32;
    let pad = (8.0 * scale).round() as i32;
    let (x, y) = window_state::place(anchor, w, h, &rects, primary, pad);
    let _ = win.set_position(PhysicalPosition::new(x, y));
    true
}

fn save_position<R: Runtime>(win: &tauri::Window<R>) -> Result<(), String> {
    let pos = win.outer_position().map_err(|e| e.to_string())?;
    let size = win.outer_size().map_err(|e| e.to_string())?;
    let anchor = Anchor { right: pos.x + size.width as i32, bottom: pos.y + size.height as i32 };
    let file = state_file(win.app_handle()).ok_or("no config directory")?;
    window_state::save(&file, anchor).map_err(|e| e.to_string())
}

fn resize_keeping_bottom_right(win: &WebviewWindow, new_w: f64, new_h: f64, expanded: bool, can_position: bool) {
    let scale = win.scale_factor().unwrap_or(1.0);
    let old_pos = win.outer_position().ok();
    let old_size = win.outer_size().ok();

    let _ = win.set_resizable(expanded);
    // Lift the minimum before shrinking, and apply it only once the window is large enough.
    if !expanded {
        let _ = win.set_min_size(min_window_size(false));
    }
    let _ = win.set_size(LogicalSize::new(new_w, new_h));
    if expanded {
        let _ = win.set_min_size(min_window_size(true));
    }
    if !can_position {
        return;
    }
    if let (Some(op), Some(os)) = (old_pos, old_size) {
        let nw = (new_w * scale).round() as i32;
        let nh = (new_h * scale).round() as i32;
        let anchor = Anchor { right: op.x + os.width as i32, bottom: op.y + os.height as i32 };
        let (rects, primary) = work_areas(&win.as_ref().window());
        let pad = (8.0 * scale).round() as i32;
        let (nx, ny) = window_state::place(anchor, nw, nh, &rects, primary, pad);
        let _ = win.set_position(PhysicalPosition::new(nx, ny));
    }
}

/// One background thread saves the position 700 ms after the last move while compact.
fn start_position_saver(app: &AppHandle) -> mpsc::Sender<()> {
    let (tx, rx) = mpsc::channel::<()>();
    let app = app.clone();
    std::thread::spawn(move || {
        while rx.recv().is_ok() {
            while rx.recv_timeout(Duration::from_millis(700)).is_ok() {}
            let state = app.state::<AppState>();
            if state.expanded.load(Ordering::SeqCst) {
                continue;
            }
            if let Some(win) = app.get_webview_window("main") {
                if let Err(e) = save_position(&win.as_ref().window()) {
                    eprintln!("quotarings: could not save window position: {e}");
                }
            }
        }
    });
    tx
}

// ---------- commands ----------

#[tauri::command]
fn load_usage() -> UsageSnapshot {
    providers::load_all()
}

#[tauri::command]
async fn refresh_usage(force: bool, min_interval_ms: Option<f64>, claude_cli_poll: Option<bool>) -> UsageSnapshot {
    let interval = min_interval_ms.unwrap_or(50_000.0) as i64;
    let claude_cli_poll = claude_cli_poll.unwrap_or(true);
    tauri::async_runtime::spawn_blocking(move || providers::refresh_all(force, interval, claude_cli_poll))
        .await
        .unwrap_or_else(|_| providers::load_all())
}

#[tauri::command]
fn get_platform_info(state: tauri::State<'_, AppState>) -> PlatformInfo {
    let has_tray = state.has_tray.load(Ordering::SeqCst);
    PlatformInfo {
        platform: os_name(),
        is_wayland: state.wayland,
        has_tray,
        // Linux tray support depends on the desktop (GNOME hides it without an extension).
        can_hide: has_tray && os_name() != "linux",
        can_position: !state.wayland,
        version: env!("CARGO_PKG_VERSION"),
    }
}

#[tauri::command]
async fn get_claude_hook_status() -> HookStatus {
    tauri::async_runtime::spawn_blocking(|| claude_setup::get_status(&HookPaths::default_paths(), cfg!(windows)))
        .await
        .expect("hook status task")
}

#[tauri::command]
async fn install_claude_hook(overwrite: bool, expected_command: Option<String>) -> InstallResult {
    tauri::async_runtime::spawn_blocking(move || {
        claude_setup::install(
            &HookPaths::default_paths(),
            overwrite,
            expected_command.as_deref(),
            &claude_setup::default_node_bin(),
            cfg!(windows),
        )
    })
    .await
    .expect("hook install task")
}

#[tauri::command]
fn set_window_mode(window: WebviewWindow, state: tauri::State<'_, AppState>, expanded: bool, width: f64, height: f64) {
    state.expanded.store(expanded, Ordering::SeqCst);
    resize_keeping_bottom_right(&window, width, height, expanded, !state.wayland);
}

#[tauri::command]
fn resize_by_delta(window: WebviewWindow, width: f64, height: f64) {
    let w = width.clamp(EXPANDED_MIN.0, 560.0);
    let h = height.clamp(EXPANDED_MIN.1, 860.0);
    let _ = window.set_size(LogicalSize::new(w, h));
}

#[tauri::command]
fn reset_position(window: WebviewWindow, state: tauri::State<'_, AppState>, width: f64, height: f64) {
    state.expanded.store(false, Ordering::SeqCst);
    let _ = window.set_resizable(false);
    let _ = window.set_min_size(min_window_size(false));
    let _ = window.set_size(LogicalSize::new(width, height));
    if !state.wayland {
        let win = window.as_ref().window();
        place_bottom_right(&win, width, height);
        let _ = save_position(&win);
    }
    let _ = window.show();
}

#[tauri::command]
fn restore_window_position(window: WebviewWindow, state: tauri::State<'_, AppState>, width: f64, height: f64) -> bool {
    if state.wayland {
        return false;
    }
    restore_position(&window.as_ref().window(), width, height)
}

#[tauri::command]
fn save_window_position(window: WebviewWindow, state: tauri::State<'_, AppState>) -> Result<(), String> {
    if state.wayland {
        return Ok(());
    }
    save_position(&window.as_ref().window())
}

#[tauri::command]
fn set_always_on_top(window: WebviewWindow, enabled: bool) {
    let _ = window.set_always_on_top(enabled);
}

#[tauri::command]
fn start_drag(window: WebviewWindow) {
    let _ = window.start_dragging();
}

#[tauri::command]
fn hide_widget(window: WebviewWindow, state: tauri::State<'_, AppState>) -> bool {
    // Never hide without a way back (no tray, or an unreliable Linux tray).
    if !state.has_tray.load(Ordering::SeqCst) || os_name() == "linux" {
        return false;
    }
    window.hide().is_ok()
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

fn show_main(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let show_item = MenuItem::with_id(app, "toggle", "Show / Hide Floating Widget", true, None::<&str>)?;
    let details_item = MenuItem::with_id(app, "details", "Open Details", true, None::<&str>)?;
    let customize_item = MenuItem::with_id(app, "customize", "Customize Widget...", true, None::<&str>)?;
    let reset_item = MenuItem::with_id(app, "reset", "Reset Position (Bottom-Right)", true, None::<&str>)?;
    let refresh_item = MenuItem::with_id(app, "refresh", "Refresh Now", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit QuotaRings", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[&show_item, &details_item, &customize_item, &reset_item, &refresh_item, &sep, &quit_item],
    )?;

    let tray_icon = tauri::image::Image::from_bytes(include_bytes!("../icons/32x32.png"))?;
    TrayIconBuilder::new()
        .icon(tray_icon)
        .tooltip("QuotaRings")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| {
            let Some(win) = app.get_webview_window("main") else { return };
            match event.id.as_ref() {
                "toggle" => {
                    if win.is_visible().unwrap_or(false) {
                        let _ = win.hide();
                    } else {
                        show_main(app);
                    }
                }
                "details" | "customize" => {
                    show_main(app);
                    let _ = app.emit("qr-tray", event.id.as_ref());
                }
                "reset" => {
                    let _ = win.show();
                    let _ = app.emit("qr-tray", "reset");
                }
                "refresh" => {
                    let _ = app.emit("qr-tray", "refresh");
                }
                "quit" => app.exit(0),
                _ => {}
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                let app = tray.app_handle();
                if let Some(win) = app.get_webview_window("main") {
                    if win.is_visible().unwrap_or(false) {
                        let _ = win.hide();
                    } else {
                        show_main(app);
                    }
                }
            }
        })
        .build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let wayland = window_state::is_wayland_session(os_name(), |k| std::env::var(k).ok());
    tauri::Builder::default()
        // Must be registered first: a second launch just brings the existing widget back.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        .manage(AppState {
            expanded: AtomicBool::new(false),
            wayland,
            has_tray: AtomicBool::new(false),
            moved_tx: Mutex::new(None),
        })
        .setup(|app| {
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            let handle = app.handle().clone();
            let state = app.state::<AppState>();
            match build_tray(&handle) {
                Ok(()) => state.has_tray.store(true, Ordering::SeqCst),
                Err(e) => eprintln!("quotarings: tray icon unavailable: {e}"),
            }
            if !state.wayland {
                if let Ok(mut tx) = state.moved_tx.lock() {
                    *tx = Some(start_position_saver(&handle));
                }
                if let Some(win) = app.get_webview_window("main") {
                    restore_position(&win.as_ref().window(), DEFAULT_COMPACT, DEFAULT_COMPACT);
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::Moved(_) = event {
                let state = window.app_handle().state::<AppState>();
                let sender = state.moved_tx.lock().ok().and_then(|tx| tx.clone());
                if let Some(tx) = sender {
                    let _ = tx.send(());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            load_usage,
            refresh_usage,
            get_platform_info,
            get_claude_hook_status,
            install_claude_hook,
            set_window_mode,
            resize_by_delta,
            reset_position,
            restore_window_position,
            save_window_position,
            set_always_on_top,
            start_drag,
            hide_widget,
            quit_app
        ])
        .run(tauri::generate_context!())
        .expect("error while running QuotaRings");
}
