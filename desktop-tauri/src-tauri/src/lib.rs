mod providers;

use providers::UsageSnapshot;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, WebviewWindow};

fn place_bottom_right(win: &WebviewWindow, logical_w: f64, logical_h: f64) {
    if let Ok(Some(mon)) = win.current_monitor() {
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

fn resize_keeping_bottom_right(win: &WebviewWindow, new_w: f64, new_h: f64, resizable: bool) {
    let scale = win.scale_factor().unwrap_or(1.0);
    let old_pos = win.outer_position().ok();
    let old_size = win.outer_size().ok();

    let _ = win.set_resizable(resizable);
    let _ = win.set_size(LogicalSize::new(new_w, new_h));

    if let (Some(op), Some(os)) = (old_pos, old_size) {
        let nw = (new_w * scale).round() as i32;
        let nh = (new_h * scale).round() as i32;
        let mut nx = op.x + (os.width as i32) - nw;
        let mut ny = op.y + (os.height as i32) - nh;
        if let Ok(Some(mon)) = win.current_monitor() {
            let wa = mon.work_area();
            let pad = (8.0 * scale).round() as i32;
            let min_x = wa.position.x + pad;
            let min_y = wa.position.y + pad;
            let max_x = wa.position.x + (wa.size.width as i32) - nw - pad;
            let max_y = wa.position.y + (wa.size.height as i32) - nh - pad;
            nx = nx.clamp(min_x, max_x.max(min_x));
            ny = ny.clamp(min_y, max_y.max(min_y));
        }
        let _ = win.set_position(PhysicalPosition::new(nx, ny));
    }
}

#[tauri::command]
fn load_usage() -> UsageSnapshot {
    providers::load_all()
}

#[tauri::command]
async fn refresh_usage(force: bool, min_interval_ms: Option<f64>) -> UsageSnapshot {
    let interval = min_interval_ms.unwrap_or(50_000.0);
    tauri::async_runtime::spawn_blocking(move || providers::refresh_all(force, interval))
        .await
        .unwrap_or_else(|_| providers::load_all())
}

#[tauri::command]
fn set_window_mode(window: WebviewWindow, expanded: bool, width: f64, height: f64) {
    resize_keeping_bottom_right(&window, width, height, expanded);
}

#[tauri::command]
fn resize_by_delta(window: WebviewWindow, width: f64, height: f64) {
    let w = width.clamp(280.0, 560.0);
    let h = height.clamp(320.0, 860.0);
    let _ = window.set_size(LogicalSize::new(w, h));
}

#[tauri::command]
fn reset_position(window: WebviewWindow, width: f64, height: f64) {
    let _ = window.set_resizable(false);
    let _ = window.set_size(LogicalSize::new(width, height));
    place_bottom_right(&window, width, height);
    let _ = window.show();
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
fn hide_widget(window: WebviewWindow) {
    let _ = window.hide();
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            if let Some(win) = app.get_webview_window("main") {
                place_bottom_right(&win, 98.0, 98.0);
            }

            let show_item = MenuItem::with_id(app, "toggle", "Show / Hide Floating Widget", true, None::<&str>)?;
            let details_item = MenuItem::with_id(app, "details", "Open Details", true, None::<&str>)?;
            let customize_item = MenuItem::with_id(app, "customize", "Customize Widget...", true, None::<&str>)?;
            let reset_item = MenuItem::with_id(app, "reset", "Reset Position (Bottom-Right)", true, None::<&str>)?;
            let refresh_item = MenuItem::with_id(app, "refresh", "Refresh Now", true, None::<&str>)?;
            let sep = PredefinedMenuItem::separator(app)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit QuotaRings", true, None::<&str>)?;
            let menu = Menu::with_items(
                app,
                &[
                    &show_item,
                    &details_item,
                    &customize_item,
                    &reset_item,
                    &refresh_item,
                    &sep,
                    &quit_item,
                ],
            )?;

            let tray_icon = tauri::image::Image::from_bytes(include_bytes!("../icons/32x32.png"))?;
            let _tray = TrayIconBuilder::new()
                .icon(tray_icon)
                .tooltip("QuotaRings")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| {
                    if let Some(win) = app.get_webview_window("main") {
                        match event.id.as_ref() {
                            "toggle" => {
                                if win.is_visible().unwrap_or(false) {
                                    let _ = win.hide();
                                } else {
                                    let _ = win.show();
                                    let _ = win.set_focus();
                                }
                            }
                            "details" => {
                                let _ = win.show();
                                let _ = win.set_focus();
                                let _ = app.emit("qr-tray", "details");
                            }
                            "customize" => {
                                let _ = win.show();
                                let _ = win.set_focus();
                                let _ = app.emit("qr-tray", "customize");
                            }
                            "reset" => {
                                let _ = win.show();
                                let _ = app.emit("qr-tray", "reset");
                            }
                            "refresh" => {
                                let _ = app.emit("qr-tray", "refresh");
                            }
                            "quit" => {
                                app.exit(0);
                            }
                            _ => {}
                        }
                    }
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if let Some(win) = app.get_webview_window("main") {
                            if win.is_visible().unwrap_or(false) {
                                let _ = win.hide();
                            } else {
                                let _ = win.show();
                                let _ = win.set_focus();
                            }
                        }
                    }
                })
                .build(app)?;

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            load_usage,
            refresh_usage,
            set_window_mode,
            resize_by_delta,
            reset_position,
            set_always_on_top,
            start_drag,
            hide_widget,
            quit_app
        ])
        .run(tauri::generate_context!())
        .expect("error while running QuotaRings");
}
