//! Window position persistence and platform capability detection (pure logic, unit-tested).
//!
//! The widget keeps its bottom-right corner fixed when it grows/shrinks, so the saved state
//! is that anchor (`right`, `bottom`) in physical desktop coordinates.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Anchor {
    pub right: i32,
    pub bottom: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Rect {
    fn contains(&self, px: i32, py: i32) -> bool {
        px >= self.x && py >= self.y && px < self.x + self.w && py < self.y + self.h
    }
}

#[derive(Debug, Serialize, Deserialize)]
struct StateFile {
    version: u32,
    anchor: Anchor,
}

pub fn load(file: &Path) -> Option<Anchor> {
    let raw = fs::read(file).ok()?;
    let s: StateFile = serde_json::from_slice(&raw).ok()?;
    (s.version == 1).then_some(s.anchor)
}

pub fn save(file: &Path, anchor: Anchor) -> std::io::Result<()> {
    let body = serde_json::to_vec_pretty(&StateFile { version: 1, anchor }).map_err(std::io::Error::other)?;
    crate::providers::write_atomic(file, &body, None)
}

/// Top-left position for a `w`×`h` window whose bottom-right should sit at `anchor`,
/// validated against every monitor's work area. The monitor containing the anchor wins,
/// then the one containing the window centre, then `primary`, then the first. The result
/// is clamped (with `pad`) so the window is fully visible on that monitor.
pub fn place(anchor: Anchor, w: i32, h: i32, work_areas: &[Rect], primary: Option<usize>, pad: i32) -> (i32, i32) {
    let x = anchor.right - w;
    let y = anchor.bottom - h;
    let target = work_areas
        .iter()
        .find(|r| r.contains(anchor.right - 1, anchor.bottom - 1))
        .or_else(|| work_areas.iter().find(|r| r.contains(x + w / 2, y + h / 2)))
        .or_else(|| primary.and_then(|i| work_areas.get(i)))
        .or_else(|| work_areas.first());
    let Some(wa) = target else { return (x, y) };
    let min_x = wa.x + pad;
    let min_y = wa.y + pad;
    let max_x = (wa.x + wa.w - w - pad).max(min_x);
    let max_y = (wa.y + wa.h - h - pad).max(min_y);
    (x.clamp(min_x, max_x), y.clamp(min_y, max_y))
}

/// Linux Wayland session where the app runs as a native Wayland client (window positioning
/// and always-on-top are controlled by the compositor). `GDK_BACKEND=x11` forces XWayland.
pub fn is_wayland_session(os: &str, get: impl Fn(&str) -> Option<String>) -> bool {
    if os != "linux" {
        return false;
    }
    let nonempty = |k: &str| get(k).filter(|v| !v.is_empty());
    if nonempty("GDK_BACKEND").is_some_and(|b| b.split(',').next() == Some("x11")) {
        return false;
    }
    if nonempty("XDG_SESSION_TYPE").is_some_and(|t| t.eq_ignore_ascii_case("wayland")) {
        return true;
    }
    nonempty("WAYLAND_DISPLAY").is_some() && nonempty("DISPLAY").is_none()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::tests::TempDir;
    use std::collections::HashMap;

    const LEFT: Rect = Rect { x: -1920, y: 0, w: 1920, h: 1050 };
    const MAIN: Rect = Rect { x: 0, y: 0, w: 2560, h: 1400 };

    #[test]
    fn keeps_position_inside_containing_monitor() {
        let a = Anchor { right: -100, bottom: 900 };
        assert_eq!(place(a, 98, 98, &[MAIN, LEFT], Some(0), 8), (-198, 802));
        let a = Anchor { right: 2500, bottom: 1300 };
        assert_eq!(place(a, 98, 98, &[MAIN, LEFT], Some(0), 8), (2402, 1202));
    }

    #[test]
    fn clamps_partially_offscreen_window() {
        // anchor on MAIN but window would extend above the top edge
        let a = Anchor { right: 300, bottom: 50 };
        assert_eq!(place(a, 326, 510, &[MAIN], Some(0), 8), (8, 8));
        // bottom-right beyond the right edge, centre still on MAIN
        let a = Anchor { right: 2600, bottom: 700 };
        assert_eq!(place(a, 98, 98, &[MAIN], None, 8), (2560 - 98 - 8, 602));
    }

    #[test]
    fn disconnected_monitor_falls_back_to_primary() {
        let a = Anchor { right: -100, bottom: 900 }; // was on LEFT, now unplugged
        assert_eq!(place(a, 98, 98, &[MAIN], Some(0), 8), (8, 802));
        let a = Anchor { right: 99_999, bottom: 99_999 };
        assert_eq!(place(a, 98, 98, &[LEFT, MAIN], Some(1), 8), (2560 - 98 - 8, 1400 - 98 - 8));
        assert_eq!(place(a, 98, 98, &[], None, 8), (99_999 - 98, 99_999 - 98));
    }

    #[test]
    fn save_and_load_roundtrip() {
        let d = TempDir::new("winstate");
        let f = d.path().join("cfg").join("window-state.json");
        assert_eq!(load(&f), None);
        save(&f, Anchor { right: 10, bottom: -20 }).unwrap();
        assert_eq!(load(&f), Some(Anchor { right: 10, bottom: -20 }));
        fs::write(&f, "garbage").unwrap();
        assert_eq!(load(&f), None);
    }

    #[test]
    fn wayland_detection() {
        let env = |pairs: &[(&str, &str)]| {
            let m: HashMap<String, String> = pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
            move |k: &str| m.get(k).cloned()
        };
        assert!(is_wayland_session("linux", env(&[("XDG_SESSION_TYPE", "wayland")])));
        assert!(is_wayland_session("linux", env(&[("WAYLAND_DISPLAY", "wayland-0")])));
        assert!(!is_wayland_session("linux", env(&[("WAYLAND_DISPLAY", "wayland-0"), ("DISPLAY", ":0")])));
        assert!(!is_wayland_session("linux", env(&[("XDG_SESSION_TYPE", "wayland"), ("GDK_BACKEND", "x11")])));
        assert!(!is_wayland_session("linux", env(&[("XDG_SESSION_TYPE", "x11")])));
        assert!(!is_wayland_session("macos", env(&[("XDG_SESSION_TYPE", "wayland")])));
    }
}
