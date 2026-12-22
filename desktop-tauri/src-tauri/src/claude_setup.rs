//! Standalone Claude Code status-line hook setup — the Rust twin of `lib/claude-setup.js`.
//!
//! The hook scripts are embedded at compile time, so the desktop binary can install the
//! hook without the VS Code extension or any external files:
//!
//! * POSIX:   `$XDG_DATA_HOME/ai-usage-bar/hook` (default `~/.local/share/ai-usage-bar/hook`)
//! * Windows: `%LOCALAPPDATA%\ai-usage-bar\hook`
//! * Tests / overrides: `AI_USAGE_DATA_DIR`, `AI_USAGE_HOME`
//!
//! Claude Code's own settings folder is `$CLAUDE_CONFIG_DIR`, or `~/.claude` when unset.

use crate::providers::{acquire_lock, cache_dir, claude_config_dir, home_dir, resolve_bin, write_atomic, LOCK_TTL};
use serde::Serialize;
use serde_json::{Map, Value};
use std::env;
use std::fs;
use std::io::{self, Read};
use std::path::{Component, Path, PathBuf};
use std::time::Duration;

/// Must equal `HOOK_VERSION` in lib/claude-setup.js and the marker in the embedded script.
pub const HOOK_VERSION: u32 = 3;
const HOOK_MARKER: &str = "@ai-usage-bar-hook-version";

/// `(subdir, file name, contents)` — same set as `HOOK_FILES` in lib/claude-setup.js.
pub const HOOK_FILES: [(&str, &str, &str); 4] = [
    ("bin", "claude-statusline.js", include_str!("../../../bin/claude-statusline.js")),
    ("lib", "providers.js", include_str!("../../../lib/providers.js")),
    ("lib", "format.js", include_str!("../../../lib/format.js")),
    ("lib", "i18n.js", include_str!("../../../lib/i18n.js")),
];

#[derive(Debug, Clone, PartialEq)]
pub struct HookPaths {
    pub settings_file: PathBuf,
    pub backup_file: PathBuf,
    pub hook_dir: PathBuf,
    pub hook_script: PathBuf,
    pub legacy_hook_scripts: Vec<PathBuf>,
    /// Serializes settings.json read-modify-write between the VS Code extension and this app
    /// (same file as `settingsLock` in lib/claude-setup.js).
    pub settings_lock: PathBuf,
}

impl HookPaths {
    pub fn new(claude_dir: &Path, data_dir: &Path, legacy_cache_dir: &Path) -> Self {
        let hook_dir = data_dir.join("hook");
        Self {
            settings_file: claude_dir.join("settings.json"),
            backup_file: claude_dir.join("settings.json.ai-usage-bar.bak"),
            hook_script: hook_dir.join("bin").join("claude-statusline.js"),
            settings_lock: data_dir.join("claude-settings.lock"),
            hook_dir,
            legacy_hook_scripts: vec![
                legacy_cache_dir.join("hook").join("bin").join("claude-statusline.js"),
                legacy_cache_dir.join("claude-statusline.js"),
            ],
        }
    }

    pub fn default_paths() -> Self {
        Self::new(&claude_config_dir(), &data_dir(), &cache_dir())
    }
}

fn non_empty_env(k: &str) -> Option<PathBuf> {
    env::var_os(k).filter(|v| !v.is_empty()).map(PathBuf::from)
}

pub fn data_dir() -> PathBuf {
    if let Some(d) = non_empty_env("AI_USAGE_DATA_DIR") {
        return d;
    }
    let custom_home = non_empty_env("AI_USAGE_HOME");
    let home = custom_home.clone().unwrap_or_else(home_dir);
    if cfg!(windows) {
        let base = custom_home
            .is_none()
            .then(|| non_empty_env("LOCALAPPDATA"))
            .flatten()
            .unwrap_or_else(|| home.join("AppData").join("Local"));
        return base.join("ai-usage-bar");
    }
    let xdg = custom_home
        .is_none()
        .then(|| non_empty_env("XDG_DATA_HOME"))
        .flatten()
        .filter(|p| p.is_absolute());
    xdg.unwrap_or_else(|| home.join(".local").join("share")).join("ai-usage-bar")
}

// ---------- shell quoting ----------

pub fn quote_posix(arg: &str) -> String {
    let safe = !arg.is_empty()
        && arg.chars().all(|c| c.is_ascii_alphanumeric() || "_-./:@%+=,".contains(c));
    if safe {
        arg.to_string()
    } else {
        format!("'{}'", arg.replace('\'', "'\\''"))
    }
}

/// Claude Code runs the command through Git Bash (or cmd). Git Bash eats unquoted
/// backslashes (`C:\Users` → `C:Users`), so separators become `/` — Node, PowerShell and cmd
/// all accept forward-slash paths. Characters that either shell would interpret inside double
/// quotes are refused.
pub fn quote_windows(arg: &str) -> Result<String, String> {
    let arg = arg.replace('\\', "/");
    if arg.chars().any(|c| "\"%$`!".contains(c) || (c as u32) < 0x20) {
        return Err(format!("path contains characters that cannot be safely quoted: {arg}"));
    }
    let safe = !arg.is_empty() && arg.chars().all(|c| c.is_ascii_alphanumeric() || "_-.:/".contains(c));
    Ok(if safe { arg } else { format!("\"{arg}\"") })
}

pub fn quote_shell_arg(arg: &str, windows: bool) -> Result<String, String> {
    if windows {
        quote_windows(arg)
    } else {
        Ok(quote_posix(arg))
    }
}

pub fn build_hook_command(node_bin: &str, hook_script: &str, windows: bool) -> Result<String, String> {
    Ok(format!("{} {}", quote_shell_arg(node_bin, windows)?, quote_shell_arg(hook_script, windows)?))
}

/// Splits a statusLine command into words (only the simple quoting we generate).
/// Commands containing shell operators are never ours → `None`.
pub fn split_command(cmd: &str, windows: bool) -> Option<Vec<String>> {
    let chars: Vec<char> = cmd.chars().collect();
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut has = false;
    let mut quote: Option<char> = None;
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        match quote {
            Some('\'') => {
                if c == '\'' {
                    quote = None
                } else {
                    cur.push(c)
                }
            }
            Some(_) => {
                if c == '"' {
                    quote = None;
                } else if c == '\\' && !windows && i + 1 < chars.len() && "\"\\$`".contains(chars[i + 1]) {
                    i += 1;
                    cur.push(chars[i]);
                } else {
                    cur.push(c);
                }
            }
            None => {
                if c.is_whitespace() {
                    if has {
                        out.push(std::mem::take(&mut cur));
                    }
                    cur.clear();
                    has = false;
                } else if c == '"' || (c == '\'' && !windows) {
                    quote = Some(c);
                    has = true;
                } else if c == '\\' && !windows && i + 1 < chars.len() {
                    i += 1;
                    cur.push(chars[i]);
                    has = true;
                } else if ";&|<>`$()".contains(c) {
                    return None;
                } else {
                    cur.push(c);
                    has = true;
                }
            }
        }
        i += 1;
    }
    if quote.is_some() {
        return None;
    }
    if has {
        out.push(cur);
    }
    Some(out)
}

fn normalize_lexical(p: &Path) -> PathBuf {
    let abs = if p.is_absolute() {
        p.to_path_buf()
    } else {
        env::current_dir().unwrap_or_default().join(p)
    };
    let mut out = PathBuf::new();
    for c in abs.components() {
        match c {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// Windows paths compared as text: `\` and `/` are the same separator, case-insensitive.
/// (Also lets the Windows rules be unit-tested on POSIX hosts.)
fn windows_path_key(p: &str) -> String {
    let mut out: Vec<String> = Vec::new();
    for part in p.replace('\\', "/").split('/') {
        match part {
            "" | "." if !out.is_empty() => {}
            ".." => {
                out.pop();
            }
            other => out.push(other.to_lowercase()),
        }
    }
    out.join("/")
}

fn same_path(a: &Path, b: &Path, windows: bool) -> bool {
    if windows && windows_path_key(&a.to_string_lossy()) == windows_path_key(&b.to_string_lossy()) {
        return true;
    }
    let (na, nb) = (normalize_lexical(a), normalize_lexical(b));
    let equal = if cfg!(windows) {
        na.to_string_lossy().to_lowercase() == nb.to_string_lossy().to_lowercase()
    } else {
        na == nb
    };
    if equal {
        return true;
    }
    matches!((fs::canonicalize(a), fs::canonicalize(b)), (Ok(x), Ok(y)) if x == y)
}

#[derive(Debug, Clone, PartialEq)]
pub enum HookKind {
    Current(PathBuf),
    Legacy(PathBuf),
}

/// A statusLine command recognised as ours.
#[derive(Debug, Clone, PartialEq)]
pub struct HookMatch {
    pub kind: HookKind,
    /// First word of the command (the Node binary as written).
    pub node: String,
    /// Windows command in the old backslash form, which Git Bash mangles → must be rewritten.
    pub needs_rewrite: bool,
}

/// `node <our hook script>` → Some; a user script that merely shares the file name → None.
pub fn classify_hook_command(cmd: &str, paths: &HookPaths, windows: bool) -> Option<HookMatch> {
    let words = split_command(cmd.trim(), windows)?;
    if words.len() != 2 {
        return None;
    }
    let node = words[0].replace('\\', "/");
    let node_name = node.rsplit('/').next().unwrap_or("").to_lowercase();
    if node_name != "node" && node_name != "node.exe" {
        return None;
    }
    let script = Path::new(&words[1]);
    let kind = if same_path(script, &paths.hook_script, windows) {
        HookKind::Current(paths.hook_script.clone())
    } else {
        let legacy = paths.legacy_hook_scripts.iter().find(|l| same_path(script, l, windows))?;
        HookKind::Legacy(legacy.clone())
    };
    Some(HookMatch { kind, node: words[0].clone(), needs_rewrite: windows && cmd.contains('\\') })
}

/// Absolute path for the target platform (Windows rules are checked textually so they can be
/// tested on any host).
fn is_absolute_for(p: &str, windows: bool) -> bool {
    if !windows {
        return p.starts_with('/');
    }
    let b = p.as_bytes();
    (b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/'))
        || p.starts_with("\\\\")
        || p.starts_with("//")
}

/// The command's Node binary is an absolute path that no longer exists (nvm cleanup,
/// reinstall…). Bare names are handled by [`bare_node_missing`].
pub fn node_bin_missing(node: &str, windows: bool) -> bool {
    is_absolute_for(node, windows) && !Path::new(node).is_file()
}

/// The command just says `node`, but no such executable can be found anywhere we look.
fn bare_node_missing(node: &str, windows: bool) -> bool {
    windows == cfg!(windows) && !node.contains(['/', '\\']) && resolve_bin(node).is_none()
}

/// The entry script requires the other files, so the hook only works when all of them exist.
fn hook_files_missing(hook_dir: &Path) -> bool {
    HOOK_FILES.iter().any(|(sub, name, _)| !hook_dir.join(sub).join(name).exists())
}

/// A complete hook installed by a newer app. It is kept instead of being downgraded.
fn has_newer_hook(paths: &HookPaths) -> bool {
    read_hook_version(&paths.hook_script).is_some_and(|v| v > HOOK_VERSION) && !hook_files_missing(&paths.hook_dir)
}

pub fn parse_hook_version(text: &str) -> Option<u32> {
    let idx = text.find(HOOK_MARKER)?;
    let rest = &text[idx + HOOK_MARKER.len()..];
    let trimmed = rest.trim_start();
    if trimmed.len() == rest.len() {
        return None; // marker must be followed by whitespace
    }
    let digits: String = trimmed.chars().take_while(char::is_ascii_digit).collect();
    digits.parse().ok()
}

pub fn read_hook_version(script: &Path) -> Option<u32> {
    let mut buf = [0u8; 512];
    let mut f = fs::File::open(script).ok()?;
    let n = f.read(&mut buf).ok()?;
    parse_hook_version(&String::from_utf8_lossy(&buf[..n]))
}

#[derive(Debug)]
enum Settings {
    Missing,
    InvalidJson,
    InvalidShape,
    Ok { data: Map<String, Value>, raw: String },
}

fn read_settings(file: &Path) -> Settings {
    if !file.exists() {
        return Settings::Missing;
    }
    let raw = match fs::read_to_string(file) {
        Ok(r) => r,
        Err(_) => return Settings::InvalidJson,
    };
    if raw.trim().is_empty() {
        return Settings::Ok { data: Map::new(), raw };
    }
    match serde_json::from_str::<Value>(&raw) {
        Ok(Value::Object(data)) => Settings::Ok { data, raw },
        Ok(_) => Settings::InvalidShape,
        Err(_) => Settings::InvalidJson,
    }
}

fn status_line_command(data: &Map<String, Value>) -> Option<String> {
    match data.get("statusLine") {
        Some(Value::String(s)) => Some(s.clone()),
        Some(Value::Object(o)) => o.get("command").and_then(Value::as_str).map(str::to_string),
        _ => None,
    }
    .filter(|s| !s.trim().is_empty())
}

/// Same fields and status values as `getClaudeHookStatus` in lib/claude-setup.js:
/// `not_configured | invalid_json | invalid_shape | other | missing | outdated | connected`.
/// `outdated` also covers a command that must be rewritten (`needsRewrite`: old Windows
/// backslash form; `nodeMissing`: the command's Node cannot be found) and an incomplete install
/// (`filesMissing`). A hook installed by a newer app counts as `connected`.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HookStatus {
    pub status: &'static str,
    pub command: Option<String>,
    pub settings_file: String,
    pub hook_script: String,
    pub legacy: bool,
    pub installed_version: Option<u32>,
    pub hook_version: u32,
    pub needs_rewrite: bool,
    pub node_missing: bool,
    pub files_missing: bool,
}

pub fn get_status(paths: &HookPaths, windows: bool) -> HookStatus {
    classify_settings(&read_settings(&paths.settings_file), paths, windows)
}

/// Classifies already-read settings; the install transaction re-runs this on the copy it
/// re-reads under the lock.
fn classify_settings(settings: &Settings, paths: &HookPaths, windows: bool) -> HookStatus {
    let mut st = HookStatus {
        status: "not_configured",
        command: None,
        settings_file: paths.settings_file.to_string_lossy().into_owned(),
        hook_script: paths.hook_script.to_string_lossy().into_owned(),
        legacy: false,
        installed_version: None,
        hook_version: HOOK_VERSION,
        needs_rewrite: false,
        node_missing: false,
        files_missing: false,
    };
    let data = match settings {
        Settings::Missing => return st,
        Settings::InvalidJson => {
            st.status = "invalid_json";
            return st;
        }
        Settings::InvalidShape => {
            st.status = "invalid_shape";
            return st;
        }
        Settings::Ok { data, .. } => data,
    };
    let Some(cmd) = status_line_command(data) else { return st };
    st.command = Some(cmd.clone());
    let Some(m) = classify_hook_command(&cmd, paths, windows) else {
        st.status = "other";
        return st;
    };
    let (script, legacy) = match m.kind {
        HookKind::Current(p) => (p, false),
        HookKind::Legacy(p) => (p, true),
    };
    st.legacy = legacy;
    st.needs_rewrite = m.needs_rewrite;
    st.node_missing = node_bin_missing(&m.node, windows) || bare_node_missing(&m.node, windows);
    if !script.exists() {
        st.status = "missing";
        return st;
    }
    st.installed_version = read_hook_version(&script);
    st.files_missing = !legacy && hook_files_missing(&paths.hook_dir);
    let old = st.installed_version.is_none_or(|v| v < HOOK_VERSION);
    st.status = if legacy || st.needs_rewrite || st.node_missing || st.files_missing || old { "outdated" } else { "connected" };
    st
}

#[derive(Debug, Clone, Serialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct InstallResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub existing_command: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hook_script: Option<String>,
    pub settings_file: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backed_up: Option<String>,
}

fn copy_hook_files(hook_dir: &Path) -> io::Result<()> {
    for (sub, name, contents) in HOOK_FILES {
        let mode = if sub == "bin" { 0o755 } else { 0o644 };
        write_atomic(&hook_dir.join(sub).join(name), contents.as_bytes(), Some(mode))?;
    }
    Ok(())
}

/// Writes settings through a symlink (the link itself is kept) and keeps the file mode.
fn write_settings(file: &Path, data: &Map<String, Value>) -> io::Result<PathBuf> {
    let exists = file.exists();
    let target = if exists { fs::canonicalize(file)? } else { file.to_path_buf() };
    #[cfg(unix)]
    let mode = if exists {
        use std::os::unix::fs::PermissionsExt;
        fs::metadata(&target).ok().map(|m| m.permissions().mode() & 0o777)
    } else {
        None
    };
    #[cfg(not(unix))]
    let mode: Option<u32> = None;
    let mut body = serde_json::to_string_pretty(data).map_err(io::Error::other)?;
    body.push('\n');
    write_atomic(&target, body.as_bytes(), mode)?;
    Ok(target)
}

/// How long to wait for another process (VS Code window / this app) to finish its own
/// settings.json transaction.
const SETTINGS_LOCK_WAIT: Duration = if cfg!(test) { Duration::from_millis(200) } else { Duration::from_secs(3) };

/// Installs the hook and points `statusLine` at it.
///
/// * `overwrite` — the user approved replacing someone else's statusLine.
/// * `expected_command` — the exact command the user approved (`None`: the one seen at the
///   start of this call). If settings.json now holds a different foreign command, that one was
///   never approved → `has_other` again, nothing written.
///
/// Everything that writes runs under `settings_lock`: the hook files (so two apps never leave a
/// mix of versions) and settings.json, which is re-read and re-classified inside the lock so a
/// concurrent change is never overwritten without a backup.
pub fn install(paths: &HookPaths, overwrite: bool, expected_command: Option<&str>, node_bin: &str, windows: bool) -> InstallResult {
    let fail = |reason: &'static str, message: Option<String>| InstallResult {
        ok: false,
        reason: Some(reason),
        message,
        settings_file: paths.settings_file.to_string_lossy().into_owned(),
        ..Default::default()
    };
    let has_other = |st: &HookStatus| InstallResult { existing_command: st.command.clone(), ..fail("has_other", None) };
    let current = get_status(paths, windows);
    if current.status == "invalid_json" || current.status == "invalid_shape" {
        return fail(current.status, None);
    }
    let approved: Option<String> = expected_command.map(str::to_string).or_else(|| current.command.clone());
    let authorized = |st: &HookStatus| overwrite && st.command == approved;
    if current.status == "other" && !authorized(&current) {
        return has_other(&current);
    }
    let command = match build_hook_command(node_bin, &paths.hook_script.to_string_lossy(), windows) {
        Ok(c) => c,
        Err(e) => return fail("unsafe_path", Some(e)),
    };
    let run = || -> io::Result<InstallResult> {
        let Some(_lock) = acquire_lock(&paths.settings_lock, LOCK_TTL, SETTINGS_LOCK_WAIT)? else {
            return Ok(fail(
                "write_failed",
                Some(format!("settings are locked by another process: {}", paths.settings_lock.display())),
            ));
        };
        // Re-read and re-classify under the lock: the file may have changed since the check.
        let settings = read_settings(&paths.settings_file);
        let fresh = classify_settings(&settings, paths, windows);
        if fresh.status == "invalid_json" || fresh.status == "invalid_shape" {
            return Ok(fail(fresh.status, None));
        }
        if fresh.status == "other" && !authorized(&fresh) {
            return Ok(has_other(&fresh));
        }
        if !has_newer_hook(paths) {
            copy_hook_files(&paths.hook_dir)?;
        }
        let (mut data, raw, exists) = match settings {
            Settings::Ok { data, raw } => (data, raw, true),
            _ => (Map::new(), String::new(), false),
        };
        let mut backed_up = None;
        if fresh.status == "other" && exists {
            write_atomic(&paths.backup_file, raw.as_bytes(), Some(0o600))?;
            backed_up = Some(paths.backup_file.to_string_lossy().into_owned());
        }
        let mut sl = match data.get("statusLine") {
            Some(Value::Object(o)) if fresh.status != "other" => o.clone(),
            _ => Map::new(),
        };
        sl.insert("type".into(), Value::String("command".into()));
        sl.insert("command".into(), Value::String(command.clone()));
        data.insert("statusLine".into(), Value::Object(sl));
        write_settings(&paths.settings_file, &data)?;
        Ok(InstallResult {
            ok: true,
            command: Some(command.clone()),
            hook_script: Some(paths.hook_script.to_string_lossy().into_owned()),
            settings_file: paths.settings_file.to_string_lossy().into_owned(),
            backed_up,
            ..Default::default()
        })
    };
    run().unwrap_or_else(|e| fail("write_failed", Some(e.to_string())))
}

pub fn default_node_bin() -> String {
    resolve_bin("node").map(|p| p.to_string_lossy().into_owned()).unwrap_or_else(|| "node".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::tests::TempDir;
    use serde_json::json;

    fn paths(d: &TempDir) -> HookPaths {
        HookPaths::new(&d.path().join("home").join(".claude"),&d.path().join("data"), &d.path().join("cache"))
    }

    fn write_settings_json(p: &HookPaths, v: &str) {
        fs::create_dir_all(p.settings_file.parent().unwrap()).unwrap();
        fs::write(&p.settings_file, v).unwrap();
    }

    /// An existing absolute `node` path (a missing one would classify as outdated).
    fn fake_node(d: &TempDir) -> String {
        let p = d.path().join("nodebin").join(if cfg!(windows) { "node.exe" } else { "node" });
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(&p, "").unwrap();
        p.to_string_lossy().into_owned()
    }

    fn command_json(cmd: &str) -> String {
        json!({ "statusLine": { "type": "command", "command": cmd } }).to_string()
    }

    #[test]
    fn embedded_hook_version_matches() {
        assert_eq!(parse_hook_version(HOOK_FILES[0].2), Some(HOOK_VERSION));
        let js = include_str!("../../../lib/claude-setup.js");
        assert!(js.contains(&format!("const HOOK_VERSION = {HOOK_VERSION};")));
        assert_eq!(parse_hook_version("// @ai-usage-bar-hook-version 17\n"), Some(17));
        assert_eq!(parse_hook_version("@ai-usage-bar-hook-version17"), None);
    }

    #[test]
    fn quoting() {
        assert_eq!(quote_posix("/usr/bin/node"), "/usr/bin/node");
        assert_eq!(quote_posix("/a b/it's.js"), r"'/a b/it'\''s.js'");
        assert_eq!(quote_posix(""), "''");
        // backslashes become `/` (Git Bash would eat them) and are never left unquoted
        assert_eq!(quote_windows(r"C:\nodejs\node.exe").unwrap(), "C:/nodejs/node.exe");
        assert_eq!(quote_windows(r"C:\Program Files\node.exe").unwrap(), r#""C:/Program Files/node.exe""#);
        assert!(quote_windows(r"C:\100%\x").is_err());
        assert!(quote_windows("C:\\a\"b").is_err());
        let cmd = build_hook_command("/usr/bin/node", "/x y/it's.js", false).unwrap();
        assert_eq!(split_command(&cmd, false).unwrap(), vec!["/usr/bin/node", "/x y/it's.js"]);
        assert_eq!(split_command("node a.js && rm -rf /", false), None);
        assert_eq!(split_command(r#""C:\Program Files\node.exe" C:\h\s.js"#, true).unwrap(), vec![r"C:\Program Files\node.exe", r"C:\h\s.js"]);
        let win = build_hook_command(r"C:\Program Files\nodejs\node.exe", r"C:\Users\a b\hook\s.js", true).unwrap();
        assert_eq!(win, r#""C:/Program Files/nodejs/node.exe" "C:/Users/a b/hook/s.js""#);
        // Git Bash (POSIX rules) sees the same words
        assert_eq!(split_command(&win, false).unwrap(), vec!["C:/Program Files/nodejs/node.exe", "C:/Users/a b/hook/s.js"]);
    }

    #[test]
    fn data_dir_layout() {
        let p = HookPaths::new(Path::new("/h/.claude"),Path::new("/h/.local/share/ai-usage-bar"), Path::new("/h/.cache/ai-usage-bar"));
        assert_eq!(p.hook_script, PathBuf::from("/h/.local/share/ai-usage-bar/hook/bin/claude-statusline.js"));
        assert_eq!(p.settings_file, PathBuf::from("/h/.claude/settings.json"));
        assert_eq!(p.legacy_hook_scripts[0], PathBuf::from("/h/.cache/ai-usage-bar/hook/bin/claude-statusline.js"));
    }

    #[test]
    fn status_detection() {
        let d = TempDir::new("hookstatus");
        let p = paths(&d);
        assert_eq!(get_status(&p, false).status, "not_configured");

        write_settings_json(&p, "{ nope");
        assert_eq!(get_status(&p, false).status, "invalid_json");
        write_settings_json(&p, "[1,2]");
        assert_eq!(get_status(&p, false).status, "invalid_shape");
        write_settings_json(&p, "null");
        assert_eq!(get_status(&p, false).status, "invalid_shape");

        // a user's own script with the same file name is NOT ours
        let user = d.path().join("mine").join("claude-statusline.js");
        write_settings_json(&p, &command_json(&format!("node {}", quote_posix(&user.to_string_lossy()))));
        assert_eq!(get_status(&p, false).status, "other");

        // our exact path, file missing
        let ours = format!("{} {}", quote_posix(&fake_node(&d)), quote_posix(&p.hook_script.to_string_lossy()));
        write_settings_json(&p, &json!({ "statusLine": { "type": "command", "command": ours } }).to_string());
        assert_eq!(get_status(&p, false).status, "missing");

        // present but old version
        fs::create_dir_all(p.hook_script.parent().unwrap()).unwrap();
        fs::write(&p.hook_script, "// @ai-usage-bar-hook-version 1\n").unwrap();
        let st = get_status(&p, false);
        assert_eq!((st.status, st.installed_version), ("outdated", Some(1)));

        // current
        copy_hook_files(&p.hook_dir).unwrap();
        assert_eq!(get_status(&p, false).status, "connected");

        // legacy location counts as outdated
        let legacy = &p.legacy_hook_scripts[0];
        fs::create_dir_all(legacy.parent().unwrap()).unwrap();
        fs::write(legacy, HOOK_FILES[0].2).unwrap();
        // POSIX-quoted so Windows backslashes survive the POSIX word splitting
        write_settings_json(&p, &json!({ "statusLine": format!("node {}", quote_posix(&legacy.to_string_lossy())) }).to_string());
        let st = get_status(&p, false);
        assert_eq!((st.status, st.legacy), ("outdated", true));
    }

    #[test]
    fn install_fresh_and_preserve_fields() {
        let d = TempDir::new("hookinstall");
        let p = paths(&d);
        let node = fake_node(&d);
        let r = install(&p, false, None, &node, false);
        assert!(r.ok, "{r:?}");
        for (sub, name, contents) in HOOK_FILES {
            assert_eq!(fs::read_to_string(p.hook_dir.join(sub).join(name)).unwrap(), contents);
        }
        assert_eq!(get_status(&p, false).status, "connected");

        write_settings_json(&p, &json!({ "model": "opus", "statusLine": { "type": "command", "command": "node /old/x.js", "padding": 2 }, "zeta": 1 }).to_string());
        // another statusLine → refuse unless overwrite
        let r = install(&p, false, None, &node, false);
        assert_eq!((r.ok, r.reason), (false, Some("has_other")));
        assert_eq!(r.existing_command.as_deref(), Some("node /old/x.js"));
        let r = install(&p, true, None, &node, false);
        assert!(r.ok);
        assert_eq!(fs::read_to_string(&p.backup_file).unwrap(), json!({ "model": "opus", "statusLine": { "type": "command", "command": "node /old/x.js", "padding": 2 }, "zeta": 1 }).to_string());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&p.backup_file).unwrap().permissions().mode() & 0o777, 0o600);
        }
        let v: Value = serde_json::from_str(&fs::read_to_string(&p.settings_file).unwrap()).unwrap();
        assert_eq!(v["model"], json!("opus"));
        assert_eq!(v["zeta"], json!(1));
        assert_eq!(v["statusLine"].get("padding"), None, "other's extras dropped on overwrite");
        // key order preserved
        let keys: Vec<_> = v.as_object().unwrap().keys().cloned().collect();
        assert_eq!(keys, vec!["model", "statusLine", "zeta"]);

        // reinstall over our own hook keeps statusLine extras
        let mut obj = v.as_object().unwrap().clone();
        obj["statusLine"].as_object_mut().unwrap().insert("padding".into(), json!(3));
        write_settings_json(&p, &Value::Object(obj).to_string());
        assert!(install(&p, false, None, &node, false).ok);
        let v: Value = serde_json::from_str(&fs::read_to_string(&p.settings_file).unwrap()).unwrap();
        assert_eq!(v["statusLine"]["padding"], json!(3));
    }

    #[test]
    fn install_refuses_invalid_settings() {
        let d = TempDir::new("hookinvalid");
        let p = paths(&d);
        let node = fake_node(&d);
        for (raw, reason) in [("{ broken", "invalid_json"), ("[]", "invalid_shape"), ("\"str\"", "invalid_shape")] {
            write_settings_json(&p, raw);
            let r = install(&p, true, None, &node, false);
            assert_eq!((r.ok, r.reason), (false, Some(reason)));
            assert_eq!(fs::read_to_string(&p.settings_file).unwrap(), raw, "untouched");
        }
        fs::remove_file(&p.settings_file).unwrap();
        let r = install(&HookPaths { hook_script: PathBuf::from(r"C:\100%\h.js"), ..p.clone() }, true, None, "node", true);
        assert_eq!(r.reason, Some("unsafe_path"));
        assert!(!p.settings_file.exists());
    }

    #[cfg(unix)]
    #[test]
    fn install_through_symlink_keeps_link_and_mode() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let d = TempDir::new("hooklink");
        let p = paths(&d);
        let node = fake_node(&d);
        let real = d.path().join("dotfiles").join("claude-settings.json");
        fs::create_dir_all(real.parent().unwrap()).unwrap();
        fs::write(&real, r#"{"theme":"dark"}"#).unwrap();
        fs::set_permissions(&real, fs::Permissions::from_mode(0o640)).unwrap();
        fs::create_dir_all(p.settings_file.parent().unwrap()).unwrap();
        symlink(&real, &p.settings_file).unwrap();

        let r = install(&p, false, None, &node, false);
        assert!(r.ok, "{r:?}");
        assert!(fs::symlink_metadata(&p.settings_file).unwrap().file_type().is_symlink());
        let v: Value = serde_json::from_str(&fs::read_to_string(&real).unwrap()).unwrap();
        assert_eq!(v["theme"], json!("dark"));
        assert!(v["statusLine"]["command"].as_str().unwrap().contains("claude-statusline.js"));
        assert_eq!(fs::metadata(&real).unwrap().permissions().mode() & 0o777, 0o640);
        assert_eq!(get_status(&p, false).status, "connected");
    }
    #[test]
    fn windows_paths_new_form_current_old_backslash_form_rewritten() {
        let p = HookPaths::new(
            Path::new(r"C:\Users\ys\.claude"),
            Path::new(r"C:\Users\ys\AppData\Local\ai-usage-bar"),
            Path::new(r"C:\Users\ys\.cache\ai-usage-bar"),
        );
        let script = p.hook_script.to_string_lossy().into_owned();
        let node = r"C:\Program Files\nodejs\node.exe";

        let fresh = build_hook_command(node, &script, true).unwrap();
        assert_eq!(fresh, r#""C:/Program Files/nodejs/node.exe" C:/Users/ys/AppData/Local/ai-usage-bar/hook/bin/claude-statusline.js"#);
        let m = classify_hook_command(&fresh, &p, true).unwrap();
        assert_eq!(m.kind, HookKind::Current(p.hook_script.clone()));
        assert!(!m.needs_rewrite);
        assert_eq!(m.node, "C:/Program Files/nodejs/node.exe");

        // commands written by older versions (backslashes, quoted or not) are still ours,
        // but flagged for rewriting
        let bs = r"C:\Users\ys\AppData\Local\ai-usage-bar\hook\bin\claude-statusline.js";
        for old in [format!(r#""{node}" {bs}"#), format!(r"C:\nodejs\node.exe {bs}"), format!(r#""{node}" "{bs}""#)] {
            let m = classify_hook_command(&old, &p, true).unwrap_or_else(|| panic!("{old}"));
            assert!(matches!(m.kind, HookKind::Current(_)), "{old}");
            assert!(m.needs_rewrite, "{old}");
        }
        // case / separator insensitive; legacy location; foreign script
        let lower = "node c:/users/YS/appdata/local/ai-usage-bar/hook/bin/claude-statusline.js";
        assert!(matches!(classify_hook_command(lower, &p, true).unwrap().kind, HookKind::Current(_)));
        let legacy = "node C:/Users/ys/.cache/ai-usage-bar/hook/bin/claude-statusline.js";
        assert!(matches!(classify_hook_command(legacy, &p, true).unwrap().kind, HookKind::Legacy(_)));
        assert!(classify_hook_command("node C:/Users/ys/other/claude-statusline.js", &p, true).is_none());

        assert!(node_bin_missing("C:/definitely/missing/node.exe", true));
        assert!(node_bin_missing(r"C:\definitely\missing\node.exe", true));
        assert!(!node_bin_missing("node", true));
        assert!(!node_bin_missing("node.exe", true));
        assert!(!node_bin_missing("node", false));
        assert!(node_bin_missing("/definitely/missing/node", false));
    }

    #[test]
    fn missing_node_binary_is_outdated() {
        let d = TempDir::new("hooknode");
        let p = paths(&d);
        let node = fake_node(&d);
        assert!(install(&p, false, None, &node, false).ok);
        assert_eq!(get_status(&p, false).status, "connected");

        let gone = d.path().join("nvm").join("v18.0.0").join("bin").join("node");
        let script = quote_posix(&p.hook_script.to_string_lossy());
        if !cfg!(windows) {
            write_settings_json(&p, &command_json(&format!("{} {script}", quote_posix(&gone.to_string_lossy()))));
            let st = get_status(&p, false);
            assert_eq!((st.status, st.node_missing, st.legacy), ("outdated", true, false));
        }
        // a bare name counts only if it can actually be found (POSIX rules on a POSIX host)
        write_settings_json(&p, &command_json(&format!("node {script}")));
        let st = get_status(&p, false);
        let missing = !cfg!(windows) && resolve_bin("node").is_none();
        assert_eq!((st.status, st.node_missing), (if missing { "outdated" } else { "connected" }, missing));
        assert!(bare_node_missing("no-such-node-binary", cfg!(windows)));
        assert!(!bare_node_missing("/no/such/node", cfg!(windows)), "absolute paths are checked elsewhere");
        // reinstalling with a real node fixes it
        assert!(install(&p, false, None, &node, false).ok);
        assert_eq!(get_status(&p, false).status, "connected");
    }

    #[test]
    fn missing_dependency_files_are_outdated_and_newer_hooks_are_kept() {
        let d = TempDir::new("hookfiles");
        let p = paths(&d);
        let node = fake_node(&d);
        assert!(install(&p, false, None, &node, false).ok);
        for (sub, name, contents) in HOOK_FILES.iter().skip(1) {
            let f = p.hook_dir.join(sub).join(name);
            fs::remove_file(&f).unwrap();
            let st = get_status(&p, false);
            assert_eq!((st.status, st.files_missing), ("outdated", true), "{name}");
            assert!(install(&p, false, None, &node, false).ok);
            assert_eq!(fs::read_to_string(&f).unwrap(), *contents);
        }

        // a complete hook from a newer app is connected and never downgraded
        let newer = format!("// {HOOK_MARKER} {}\n", HOOK_VERSION + 1);
        fs::write(&p.hook_script, &newer).unwrap();
        let st = get_status(&p, false);
        assert_eq!((st.status, st.installed_version), ("connected", Some(HOOK_VERSION + 1)));
        assert!(install(&p, false, None, &node, false).ok);
        assert_eq!(fs::read_to_string(&p.hook_script).unwrap(), newer);
        // …unless it is broken
        fs::remove_file(p.hook_dir.join("lib").join("format.js")).unwrap();
        assert!(install(&p, false, None, &node, false).ok);
        assert_eq!(get_status(&p, false).installed_version, Some(HOOK_VERSION));
    }

    #[test]
    fn hook_files_are_not_copied_without_the_lock() {
        let d = TempDir::new("hooklock");
        let p = paths(&d);
        let held = crate::providers::try_acquire_lock(&p.settings_lock, LOCK_TTL).unwrap().expect("lock");
        let r = install(&p, false, None, &fake_node(&d), false);
        assert_eq!((r.ok, r.reason), (false, Some("write_failed")));
        assert!(!p.hook_dir.exists());
        drop(held);
    }

    #[test]
    fn install_reclassifies_under_lock() {
        let d = TempDir::new("hooktxn");
        let p = paths(&d);
        let node = fake_node(&d);
        write_settings_json(&p, &command_json("echo first"));
        let r = install(&p, false, None, &node, false);
        assert_eq!((r.reason, r.existing_command.as_deref()), (Some("has_other"), Some("echo first")));

        // the user approved "echo first", but another tool switched to "echo second" meanwhile
        write_settings_json(&p, &command_json("echo second"));
        let r = install(&p, true, Some("echo first"), &node, false);
        assert_eq!((r.ok, r.reason), (false, Some("has_other")));
        assert_eq!(r.existing_command.as_deref(), Some("echo second"));
        assert!(fs::read_to_string(&p.settings_file).unwrap().contains("echo second"));
        assert!(!p.backup_file.exists(), "unapproved settings are neither backed up nor replaced");

        // another process holds the settings lock → give up, change nothing
        let held = crate::providers::try_acquire_lock(&p.settings_lock, LOCK_TTL).unwrap().expect("lock");
        let r = install(&p, true, Some("echo second"), &node, false);
        assert_eq!((r.ok, r.reason), (false, Some("write_failed")));
        assert!(fs::read_to_string(&p.settings_file).unwrap().contains("echo second"));
        drop(held);

        // the approved command is still there → backed up and replaced, lock released
        let r = install(&p, true, Some("echo second"), &node, false);
        assert!(r.ok, "{r:?}");
        assert!(fs::read_to_string(&p.backup_file).unwrap().contains("echo second"));
        assert!(!p.settings_lock.exists());
        assert_eq!(get_status(&p, false).status, "connected");
    }
}
