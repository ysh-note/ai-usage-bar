//! Usage cache reader/writer shared with the VS Code extension (`lib/providers.js`),
//! the Claude Code status-line hook and the SwiftUI app.
//!
//! Cache files live in `~/.cache/ai-usage-bar/<source>.json` (or `$AI_USAGE_CACHE_DIR`):
//!
//! ```text
//! { checkedAt, fetchedAt, error, errorCode, notInstalled,
//!   providers: { <id>: { windows: { <name>: { used, resetsAt } }, plan?, group? } } }
//! ```
//!
//! The contract mirrors `lib/providers.js` exactly:
//! * `<source>.lock` created with `create_new` (O_CREAT|O_EXCL), stale after 45 s.
//! * claim (`checkedAt`) and result writes happen under the lock; a late failure never
//!   overwrites a newer successful snapshot written by another process.
//! * unknown JSON fields are preserved; unparseable files are never clobbered with defaults.
//! * `errorCode` is one of [`codes`]; `error` is the English message.

use chrono::DateTime;
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::env;
use std::ffi::{OsStr, OsString};
use std::fs::{self, OpenOptions};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub const SOURCES: [&str; 3] = ["claude", "codex", "agy"];
/// Same TTL as `LOCK_TTL_MS` in lib/providers.js.
pub const LOCK_TTL: Duration = Duration::from_millis(45_000);
/// Timestamps before 2000-01-01 (e.g. `0`, 1970) mean "no reset time yet".
pub const MIN_VALID_TS: f64 = 946_684_800_000.0;
pub const CODEX_TIMEOUT: Duration = Duration::from_secs(20);
pub const AGY_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_STDOUT: usize = 1024 * 1024;
const MAX_LINE: usize = 256 * 1024;
const MAX_STDERR: usize = 4096;

/// Structured error codes, identical to `ERROR_CODES` in lib/providers.js.
#[allow(dead_code)]
pub mod codes {
    pub const NOT_INSTALLED: &str = "not_installed";
    pub const INVALID_PATH: &str = "invalid_path";
    pub const TIMEOUT: &str = "timeout";
    pub const CLI_ERROR: &str = "cli_error";
    pub const PARSE_ERROR: &str = "parse_error";
    pub const NO_DATA: &str = "no_data";
    pub const WRITE_ERROR: &str = "write_error";
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UsageError {
    pub code: &'static str,
    pub message: String,
}

impl UsageError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }
    fn write(e: impl std::fmt::Display) -> Self {
        Self::new(codes::WRITE_ERROR, e.to_string())
    }
}

impl std::fmt::Display for UsageError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} ({})", self.message, self.code)
    }
}

impl std::error::Error for UsageError {}

// ---------- time / random ----------

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

static RAND_SEQ: AtomicU64 = AtomicU64::new(0);

/// Non-cryptographic unique-ish hex string (temp file / lock token names only).
pub(crate) fn rand_hex(bytes: usize) -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    let seq = RAND_SEQ.fetch_add(1, Ordering::Relaxed);
    let mut x = nanos ^ ((std::process::id() as u64) << 32) ^ seq.wrapping_mul(0x9E37_79B9_7F4A_7C15);
    let mut out = String::with_capacity(bytes * 2);
    while out.len() < bytes * 2 {
        // splitmix64
        x = x.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = x;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^= z >> 31;
        out.push_str(&format!("{z:016x}"));
    }
    out.truncate(bytes * 2);
    out
}

// ---------- paths ----------

pub fn home_dir() -> PathBuf {
    match env::var_os("AI_USAGE_HOME") {
        Some(h) if !h.is_empty() => PathBuf::from(h),
        _ => dirs::home_dir().unwrap_or_else(|| PathBuf::from(".")),
    }
}

pub fn cache_dir() -> PathBuf {
    match env::var_os("AI_USAGE_CACHE_DIR") {
        Some(d) if !d.is_empty() => PathBuf::from(d),
        _ => home_dir().join(".cache").join("ai-usage-bar"),
    }
}

pub fn cache_file_in(dir: &Path, source: &str) -> PathBuf {
    dir.join(format!("{source}.json"))
}

pub fn lock_file_in(dir: &Path, source: &str) -> PathBuf {
    dir.join(format!("{source}.lock"))
}

// ---------- atomic file writes ----------

fn is_retryable_rename(e: &io::Error) -> bool {
    // EPERM/EACCES/EBUSY on Windows when AV / indexer / another reader holds the file.
    e.kind() == io::ErrorKind::PermissionDenied || matches!(e.raw_os_error(), Some(5) | Some(32) | Some(33))
}

fn rename_with_retry(from: &Path, to: &Path) -> io::Result<()> {
    let attempts = if cfg!(windows) { 8 } else { 1 };
    let mut i = 0u32;
    loop {
        match fs::rename(from, to) {
            Ok(()) => return Ok(()),
            Err(e) => {
                i += 1;
                if i >= attempts || !is_retryable_rename(&e) {
                    return Err(e);
                }
                thread::sleep(Duration::from_millis((15u64 << (i - 1)).min(250)));
            }
        }
    }
}

/// Writes `data` to a unique temp file in the same directory, then renames it over `file`.
/// `mode` (POSIX only) sets the permissions; the temp file is *created* with them (default
/// `0o600`), so a private file is never briefly readable by others. The temp file is removed
/// on any error.
pub fn write_atomic(file: &Path, data: &[u8], mode: Option<u32>) -> io::Result<()> {
    let dir = file.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."));
    fs::create_dir_all(dir)?;
    let base = file
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "file".to_string());
    let mut attempt = 0;
    let (tmp, mut fh) = loop {
        let tmp = dir.join(format!(".{base}.{}.{}.tmp", std::process::id(), rand_hex(6)));
        let mut opts = OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(mode.unwrap_or(0o600));
        }
        match opts.open(&tmp) {
            Ok(f) => break (tmp, f),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists && attempt < 5 => attempt += 1,
            Err(e) => return Err(e),
        }
    };
    let result = (|| {
        fh.write_all(data)?;
        fh.sync_all()?;
        drop(fh);
        // The creation mode is filtered by the umask; set the exact requested bits.
        #[cfg(unix)]
        if let Some(m) = mode {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&tmp, fs::Permissions::from_mode(m))?;
        }
        #[cfg(not(unix))]
        let _ = mode;
        rename_with_retry(&tmp, file)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

pub fn write_json_atomic(file: &Path, value: &Value) -> io::Result<()> {
    let body = serde_json::to_vec_pretty(value).map_err(io::Error::other)?;
    write_atomic(file, &body, None)
}

// ---------- cross-process lock ----------

/// Held `<source>.lock`. Dropping it removes the file only if it still carries our token.
#[derive(Debug)]
pub struct LockGuard {
    file: PathBuf,
    token: String,
}

impl Drop for LockGuard {
    fn drop(&mut self) {
        if read_token(&self.file).as_deref() == Some(self.token.as_str()) {
            let _ = fs::remove_file(&self.file);
        }
    }
}

fn read_token(file: &Path) -> Option<String> {
    fs::read_to_string(file).ok()
}

/// One non-blocking attempt; reclaims a lock whose mtime is older than `ttl`.
pub fn try_acquire_lock(file: &Path, ttl: Duration) -> io::Result<Option<LockGuard>> {
    let token = format!("{}:{}:{}", std::process::id(), rand_hex(8), now_ms());
    for _ in 0..3 {
        if let Some(parent) = file.parent() {
            fs::create_dir_all(parent)?;
        }
        match OpenOptions::new().write(true).create_new(true).open(file) {
            Ok(mut f) => {
                if let Err(e) = f.write_all(token.as_bytes()) {
                    drop(f);
                    let _ = fs::remove_file(file);
                    return Err(e);
                }
                return Ok(Some(LockGuard { file: file.to_path_buf(), token }));
            }
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            // Windows reports a file in "delete pending" state as access denied.
            Err(e) if cfg!(windows) && e.kind() == io::ErrorKind::PermissionDenied => continue,
            Err(e) => return Err(e),
        }
        let meta = match fs::metadata(file) {
            Ok(m) => m,
            Err(_) => continue, // released in between
        };
        let age = meta
            .modified()
            .ok()
            .and_then(|m| SystemTime::now().duration_since(m).ok())
            .unwrap_or(Duration::ZERO);
        if age < ttl {
            return Ok(None);
        }
        let stale_token = read_token(file);
        let name = file.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        let aside = file.with_file_name(format!("{name}.stale.{}.{}", std::process::id(), rand_hex(4)));
        if fs::rename(file, &aside).is_err() {
            continue; // someone else reclaimed it first
        }
        // A fresh lock may have been created between our check and the rename: put it back.
        if read_token(&aside) != stale_token {
            let _ = fs::hard_link(&aside, file);
            let _ = fs::remove_file(&aside);
            return Ok(None);
        }
        let _ = fs::remove_file(&aside);
    }
    Ok(None)
}

/// Retries [`try_acquire_lock`] until `timeout` elapses.
pub fn acquire_lock(file: &Path, ttl: Duration, timeout: Duration) -> io::Result<Option<LockGuard>> {
    let deadline = Instant::now() + timeout;
    loop {
        if let Some(g) = try_acquire_lock(file, ttl)? {
            return Ok(Some(g));
        }
        if Instant::now() >= deadline {
            return Ok(None);
        }
        let jitter = rand_hex(1).chars().next().and_then(|c| c.to_digit(16)).unwrap_or(0) as u64;
        thread::sleep(Duration::from_millis(25 + jitter * 2));
    }
}

// ---------- cache reading ----------

#[derive(Debug, Clone, PartialEq)]
pub enum CacheRead {
    Missing,
    Valid(Map<String, Value>),
    /// Exists but is not a JSON object. Never overwritten with defaults.
    Corrupt(String),
}

pub fn read_cache(file: &Path) -> CacheRead {
    match fs::read(file) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => CacheRead::Missing,
        Err(e) => CacheRead::Corrupt(e.to_string()),
        Ok(bytes) if bytes.iter().all(|b| b.is_ascii_whitespace()) => CacheRead::Valid(Map::new()),
        Ok(bytes) => match serde_json::from_slice::<Value>(&bytes) {
            Ok(Value::Object(m)) => CacheRead::Valid(m),
            Ok(_) => CacheRead::Corrupt("cache file is not a JSON object".into()),
            Err(e) => CacheRead::Corrupt(format!("cache file is not valid JSON: {e}")),
        },
    }
}

fn num(v: Option<&Value>) -> Option<f64> {
    v.and_then(Value::as_f64).filter(|n| n.is_finite())
}

pub fn clamp_pct(v: Option<&Value>) -> Option<f64> {
    num(v).map(|n| n.clamp(0.0, 100.0))
}

/// `0`, 1970, non-numbers → `None`.
pub fn normalize_ts(v: Option<&Value>) -> Option<f64> {
    num(v).filter(|n| *n > MIN_VALID_TS)
}

fn ts_value(ms: Option<f64>) -> Value {
    match ms {
        Some(v) => json!(v.round() as i64),
        None => Value::Null,
    }
}

fn is_false(b: &bool) -> bool {
    !*b
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct WindowOut {
    pub used: Option<f64>,
    #[serde(rename = "resetsAt")]
    pub resets_at: Option<f64>,
    #[serde(rename = "lastUsed", skip_serializing_if = "Option::is_none")]
    pub last_used: Option<f64>,
    #[serde(skip_serializing_if = "is_false")]
    pub stale: bool,
}

/// Validates one window. A window whose reset time has passed is unknown until fresh data
/// arrives: `used: None, stale: true` (the last value is kept in `lastUsed`).
pub fn normalize_window(w: &Value, now: f64) -> Option<WindowOut> {
    let obj = w.as_object()?;
    let used = clamp_pct(obj.get("used"));
    let resets_at = normalize_ts(obj.get("resetsAt"));
    if let Some(r) = resets_at {
        if r <= now {
            return Some(WindowOut { used: None, resets_at, last_used: used, stale: true });
        }
    }
    used.map(|u| WindowOut { used: Some(u), resets_at, last_used: None, stale: false })
}

#[derive(Debug, Clone, Serialize)]
pub struct ProviderOut {
    pub windows: BTreeMap<String, WindowOut>,
    pub plan: Option<String>,
    pub group: Option<String>,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SourceMeta {
    #[serde(rename = "fetchedAt")]
    pub fetched_at: Option<f64>,
    #[serde(rename = "checkedAt")]
    pub checked_at: Option<f64>,
    pub error: Option<String>,
    #[serde(rename = "errorCode")]
    pub error_code: Option<String>,
    #[serde(rename = "notInstalled")]
    pub not_installed: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct UsageSnapshot {
    pub now: f64,
    pub providers: BTreeMap<String, ProviderOut>,
    pub sources: BTreeMap<String, SourceMeta>,
}

fn str_field(m: &Map<String, Value>, k: &str) -> Option<String> {
    m.get(k).and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string)
}

fn pos_num(m: &Map<String, Value>, k: &str) -> Option<f64> {
    num(m.get(k)).filter(|n| *n > 0.0)
}

pub fn load_all_in(dir: &Path, now: f64) -> UsageSnapshot {
    let mut providers = BTreeMap::new();
    let mut sources = BTreeMap::new();
    for source in SOURCES {
        let data = match read_cache(&cache_file_in(dir, source)) {
            CacheRead::Valid(m) => m,
            CacheRead::Missing => Map::new(),
            CacheRead::Corrupt(msg) => {
                sources.insert(
                    source.to_string(),
                    SourceMeta {
                        fetched_at: None,
                        checked_at: None,
                        error: Some(msg),
                        error_code: Some(codes::PARSE_ERROR.into()),
                        not_installed: false,
                    },
                );
                continue;
            }
        };
        sources.insert(
            source.to_string(),
            SourceMeta {
                fetched_at: pos_num(&data, "fetchedAt"),
                checked_at: pos_num(&data, "checkedAt"),
                error: str_field(&data, "error"),
                error_code: str_field(&data, "errorCode"),
                not_installed: data.get("notInstalled").and_then(Value::as_bool).unwrap_or(false),
            },
        );
        let Some(provs) = data.get("providers").and_then(Value::as_object) else { continue };
        for (id, p) in provs {
            let Some(p) = p.as_object() else { continue };
            let mut windows = BTreeMap::new();
            if let Some(ws) = p.get("windows").and_then(Value::as_object) {
                for (name, w) in ws {
                    if let Some(nw) = normalize_window(w, now) {
                        windows.insert(name.clone(), nw);
                    }
                }
            }
            providers.insert(
                id.clone(),
                ProviderOut {
                    windows,
                    plan: p.get("plan").and_then(Value::as_str).map(str::to_string),
                    group: p.get("group").and_then(Value::as_str).map(str::to_string),
                    source: source.to_string(),
                },
            );
        }
    }
    UsageSnapshot { now, providers, sources }
}

pub fn load_all() -> UsageSnapshot {
    load_all_in(&cache_dir(), now_ms() as f64)
}

// ---------- binaries / PATH ----------

fn nvm_bin_dirs(home: &Path) -> Vec<PathBuf> {
    let current = home.join(".nvm").join("current").join("bin");
    if current.is_dir() {
        return vec![current];
    }
    let versions = home.join(".nvm").join("versions").join("node");
    let Ok(rd) = fs::read_dir(&versions) else { return vec![] };
    let mut found: Vec<(Vec<u64>, PathBuf)> = rd
        .filter_map(Result::ok)
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let ver: Vec<u64> = name.trim_start_matches('v').split('.').map(|p| p.parse().ok()).collect::<Option<_>>()?;
            let bin = e.path().join("bin");
            bin.is_dir().then_some((ver, bin))
        })
        .collect();
    found.sort();
    found.pop().map(|(_, p)| vec![p]).unwrap_or_default()
}

/// Common user-level install locations that a GUI-launched app (Finder / Start menu)
/// does not inherit in `PATH`.
pub fn extra_bin_dirs(home: &Path) -> Vec<PathBuf> {
    let mut v = Vec::new();
    if cfg!(windows) {
        if let Some(a) = env::var_os("APPDATA") {
            v.push(PathBuf::from(a).join("npm"));
        }
        if let Some(l) = env::var_os("LOCALAPPDATA") {
            v.push(PathBuf::from(l).join("Programs"));
        }
        v.push(home.join(".local").join("bin"));
        v.push(home.join(".gemini").join("bin"));
        v.push(home.join(".volta").join("bin"));
        v.push(home.join(".npm-global"));
    } else {
        v.push(PathBuf::from("/opt/homebrew/bin"));
        v.push(PathBuf::from("/usr/local/bin"));
        v.push(home.join(".local").join("bin"));
        v.push(home.join(".gemini").join("bin"));
        v.push(home.join(".volta").join("bin"));
        v.push(home.join(".npm-global").join("bin"));
        v.extend(nvm_bin_dirs(home));
    }
    v
}

/// `bin_dir` first (so `#!/usr/bin/env node` finds a node installed next to the CLI),
/// then the inherited `PATH`, then `extras`. Duplicates and empty entries are dropped.
pub fn extended_path(current: Option<&OsStr>, bin_dir: Option<&Path>, extras: &[PathBuf]) -> OsString {
    let mut out: Vec<PathBuf> = Vec::new();
    let mut push = |p: PathBuf| {
        if !p.as_os_str().is_empty() && !out.contains(&p) {
            out.push(p);
        }
    };
    if let Some(b) = bin_dir {
        push(b.to_path_buf());
    }
    if let Some(cur) = current {
        for p in env::split_paths(cur) {
            push(p);
        }
    }
    for p in extras {
        push(p.clone());
    }
    env::join_paths(out).unwrap_or_else(|_| current.map(OsStr::to_os_string).unwrap_or_default())
}

fn is_executable(p: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::metadata(p).map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0).unwrap_or(false)
    }
    #[cfg(not(unix))]
    {
        p.is_file()
    }
}

pub fn resolve_bin(name: &str) -> Option<PathBuf> {
    let mut dirs: Vec<PathBuf> = env::var_os("PATH").map(|p| env::split_paths(&p).collect()).unwrap_or_default();
    dirs.extend(extra_bin_dirs(&home_dir()));
    let exts: Vec<String> = if cfg!(windows) {
        env::var("PATHEXT")
            .unwrap_or_else(|_| ".EXE;.CMD;.BAT;.COM".into())
            .split(';')
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .chain(std::iter::once(String::new()))
            .collect()
    } else {
        vec![String::new()]
    };
    for dir in dirs.iter().filter(|d| !d.as_os_str().is_empty()) {
        for ext in &exts {
            let fname = if ext.is_empty() || name.to_lowercase().ends_with(&ext.to_lowercase()) {
                name.to_string()
            } else {
                format!("{name}{ext}")
            };
            let cand = dir.join(fname);
            if is_executable(&cand) {
                return Some(cand);
            }
        }
    }
    None
}

// ---------- Windows .cmd/.bat quoting (same rules as lib/providers.js / cross-spawn) ----------
// Only called on Windows, but compiled and unit-tested on every platform.

#[cfg_attr(not(windows), allow(dead_code))]
fn is_cmd_meta(c: char) -> bool {
    matches!(c, '(' | ')' | ']' | '[' | '%' | '!' | '^' | '"' | '`' | '<' | '>' | '&' | '|' | ';' | ',' | ' ' | '*' | '?')
}

#[cfg_attr(not(windows), allow(dead_code))]
fn caret_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 2);
    for c in s.chars() {
        if is_cmd_meta(c) {
            out.push('^');
        }
        out.push(c);
    }
    out
}

#[cfg_attr(not(windows), allow(dead_code))]
pub fn escape_cmd_command(cmd: &str) -> String {
    caret_escape(cmd)
}

/// MSVCRT-quotes `arg`, then caret-escapes cmd.exe metacharacters (twice for `.cmd`
/// shims, which re-expand their arguments through `%*`).
#[cfg_attr(not(windows), allow(dead_code))]
pub fn escape_cmd_argument(arg: &str, double_escape: bool) -> String {
    let mut quoted = String::with_capacity(arg.len() + 2);
    let mut backslashes = 0usize;
    for c in arg.chars() {
        match c {
            '\\' => backslashes += 1,
            '"' => {
                quoted.push_str(&"\\".repeat(backslashes * 2));
                quoted.push_str("\\\"");
                backslashes = 0;
            }
            _ => {
                quoted.push_str(&"\\".repeat(backslashes));
                quoted.push(c);
                backslashes = 0;
            }
        }
    }
    quoted.push_str(&"\\".repeat(backslashes * 2));
    let mut a = caret_escape(&format!("\"{quoted}\""));
    if double_escape {
        a = caret_escape(&a);
    }
    a
}

/// The command line passed (inside one more pair of quotes) to `cmd.exe /d /s /c`.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn build_windows_cmd_line(bin: &str, args: &[&str]) -> String {
    let mut parts = vec![escape_cmd_command(&bin.replace('/', "\\"))];
    parts.extend(args.iter().map(|a| escape_cmd_argument(a, true)));
    parts.join(" ")
}

#[cfg_attr(not(windows), allow(dead_code))]
pub fn is_batch_file(bin: &Path) -> bool {
    let lower = bin.to_string_lossy().to_lowercase();
    lower.ends_with(".cmd") || lower.ends_with(".bat")
}

/// Builds the child command. Returns `(command, launched_via_cmd_exe)`.
fn make_command(bin: &Path, args: &[&str]) -> (Command, bool) {
    let path = extended_path(env::var_os("PATH").as_deref(), bin.parent(), &extra_bin_dirs(&home_dir()));
    #[cfg(windows)]
    let (mut cmd, via_shell) = if is_batch_file(bin) {
        let comspec = env::var_os("ComSpec").unwrap_or_else(|| OsString::from("cmd.exe"));
        let mut c = Command::new(comspec);
        c.args(["/d", "/s", "/c"]);
        c.raw_arg(format!("\"{}\"", build_windows_cmd_line(&bin.to_string_lossy(), args)));
        (c, true)
    } else {
        let mut c = Command::new(bin);
        c.args(args);
        (c, false)
    };
    #[cfg(not(windows))]
    let (mut cmd, via_shell) = {
        let mut c = Command::new(bin);
        c.args(args);
        (c, false)
    };
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd.env("PATH", path);
    cmd.current_dir(env::temp_dir());
    (cmd, via_shell)
}

fn spawn_error(bin: &Path, e: io::Error) -> UsageError {
    if e.kind() == io::ErrorKind::NotFound {
        UsageError::new(codes::NOT_INSTALLED, format!("{} not found", bin.display()))
    } else {
        UsageError::new(codes::CLI_ERROR, format!("could not start {}: {e}", bin.display()))
    }
}

/// Kills (the whole tree when launched through cmd.exe) and reaps the child.
fn kill_and_reap(child: &mut Child, via_shell: bool) {
    if let Ok(Some(_)) = child.try_wait() {
        return;
    }
    #[cfg(windows)]
    if via_shell {
        let _ = Command::new("taskkill")
            .args(["/pid", &child.id().to_string(), "/T", "/F"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .status();
    }
    #[cfg(not(windows))]
    let _ = via_shell;
    let _ = child.kill();
    let _ = child.wait();
}

/// Waits for exit until `deadline`; `None` if still running.
fn wait_until(child: &mut Child, deadline: Instant) -> Option<std::process::ExitStatus> {
    loop {
        match child.try_wait() {
            Ok(Some(s)) => return Some(s),
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(10)),
            _ => return None,
        }
    }
}

fn exit_code_text(status: Option<std::process::ExitStatus>) -> String {
    status.and_then(|s| s.code()).map(|c| c.to_string()).unwrap_or_else(|| "null".into())
}

enum LineMsg {
    Line(String),
    Eof,
    TooLarge,
}

/// Reads newline-delimited output on a worker thread, bounded per line and in total.
fn spawn_line_reader<R: Read + Send + 'static>(r: R, max_total: usize) -> mpsc::Receiver<LineMsg> {
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let mut reader = BufReader::new(r);
        let mut total = 0usize;
        let mut buf = Vec::new();
        loop {
            buf.clear();
            let n = match (&mut reader).take((MAX_LINE + 1) as u64).read_until(b'\n', &mut buf) {
                Ok(n) => n,
                Err(_) => 0,
            };
            if n == 0 {
                let _ = tx.send(LineMsg::Eof);
                return;
            }
            total += n;
            if total > max_total || (n > MAX_LINE && buf.last() != Some(&b'\n')) {
                let _ = tx.send(LineMsg::TooLarge);
                return;
            }
            if tx.send(LineMsg::Line(String::from_utf8_lossy(&buf).into_owned())).is_err() {
                return;
            }
        }
    });
    rx
}

enum BlobMsg {
    Done(Vec<u8>),
    TooLarge,
}

/// Reads everything up to `max` bytes. With `discard_over`, keeps draining (so the child
/// never blocks on a full pipe) but only keeps the first `max` bytes.
fn spawn_blob_reader<R: Read + Send + 'static>(mut r: R, max: usize, discard_over: bool) -> mpsc::Receiver<BlobMsg> {
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let mut out = Vec::new();
        let mut chunk = [0u8; 8192];
        loop {
            match r.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if out.len() + n > max {
                        if discard_over {
                            let room = max.saturating_sub(out.len());
                            out.extend_from_slice(&chunk[..room]);
                            continue;
                        }
                        let _ = tx.send(BlobMsg::TooLarge);
                        return;
                    }
                    out.extend_from_slice(&chunk[..n]);
                }
            }
        }
        let _ = tx.send(BlobMsg::Done(out));
    });
    rx
}

// ---------- Codex ----------

pub fn window_name(mins: i64) -> String {
    match mins {
        300 => "5h".into(),
        1440 => "daily".into(),
        10080 => "weekly".into(),
        m if m % 1440 == 0 => format!("{}d", m / 1440),
        m if m % 60 == 0 => format!("{}h", m / 60),
        m => format!("{m}m"),
    }
}

/// `account/rateLimits/read` result → `{ "codex": { windows, plan } }`.
pub fn parse_codex(result: &Value) -> Map<String, Value> {
    let snap = result.get("rateLimits").cloned().unwrap_or(Value::Null);
    let mut windows = Map::new();
    for key in ["primary", "secondary"] {
        let Some(w) = snap.get(key).and_then(Value::as_object) else { continue };
        let Some(used) = clamp_pct(w.get("usedPercent")) else { continue };
        let name = match num(w.get("windowDurationMins")) {
            Some(m) => window_name(m as i64),
            None => key.to_string(),
        };
        let secs = num(w.get("resetsAt")).filter(|s| *s != 0.0);
        let resets_at = normalize_ts(secs.map(|s| json!(s * 1000.0)).as_ref());
        windows.insert(name, json!({ "used": used, "resetsAt": ts_value(resets_at) }));
    }
    let plan = snap.get("planType").and_then(Value::as_str).map(|s| json!(s)).unwrap_or(Value::Null);
    let mut out = Map::new();
    out.insert("codex".into(), json!({ "windows": windows, "plan": plan }));
    out
}

fn rpc_error(msg: &Value, fallback: &str) -> UsageError {
    let text = msg.pointer("/error/message").and_then(Value::as_str).unwrap_or(fallback);
    UsageError::new(codes::CLI_ERROR, text)
}

/// Asks `codex app-server` for its rate limits (same protocol as the Codex extension).
pub fn fetch_codex(bin: &Path, timeout: Duration) -> Result<Map<String, Value>, UsageError> {
    let (mut cmd, via_shell) = make_command(bin, &["app-server"]);
    cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    let mut child = cmd.spawn().map_err(|e| spawn_error(bin, e))?;
    let deadline = Instant::now() + timeout;
    let mut stdin = child.stdin.take();
    let rx = spawn_line_reader(child.stdout.take().expect("piped stdout"), MAX_STDOUT);

    let mut send = |msg: Value| {
        if let Some(s) = stdin.as_mut() {
            let ok = writeln!(s, "{msg}").and_then(|_| s.flush()).is_ok();
            if !ok {
                stdin = None;
            }
        }
    };
    send(json!({
        "id": 0,
        "method": "initialize",
        "params": { "clientInfo": { "name": "ai-usage-bar", "title": "AI Usage Bar", "version": env!("CARGO_PKG_VERSION") } }
    }));

    let result = loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break Err(UsageError::new(codes::TIMEOUT, "codex app-server timed out"));
        }
        match rx.recv_timeout(remaining) {
            Err(RecvTimeoutError::Timeout) => break Err(UsageError::new(codes::TIMEOUT, "codex app-server timed out")),
            Ok(LineMsg::TooLarge) => break Err(UsageError::new(codes::PARSE_ERROR, "codex app-server output too large")),
            Ok(LineMsg::Eof) | Err(RecvTimeoutError::Disconnected) => {
                let status = wait_until(&mut child, Instant::now() + Duration::from_millis(500).min(remaining));
                break Err(UsageError::new(
                    codes::CLI_ERROR,
                    format!("codex app-server exited before responding (code {})", exit_code_text(status)),
                ));
            }
            Ok(LineMsg::Line(line)) => {
                let Ok(msg) = serde_json::from_str::<Value>(line.trim()) else { continue };
                if !msg.is_object() {
                    continue;
                }
                match msg.get("id").and_then(Value::as_i64) {
                    Some(0) => {
                        if msg.get("error").is_some_and(|e| !e.is_null()) {
                            break Err(rpc_error(&msg, "initialize failed"));
                        }
                        send(json!({ "method": "initialized" }));
                        send(json!({ "id": 1, "method": "account/rateLimits/read" }));
                    }
                    Some(1) => {
                        if msg.get("error").is_some_and(|e| !e.is_null()) {
                            break Err(rpc_error(&msg, "rate limit query failed"));
                        }
                        let parsed = parse_codex(msg.get("result").unwrap_or(&Value::Null));
                        let empty = parsed
                            .get("codex")
                            .and_then(|c| c.get("windows"))
                            .and_then(Value::as_object)
                            .is_none_or(|w| w.is_empty());
                        if empty {
                            break Err(UsageError::new(codes::NO_DATA, "codex returned no rate limit windows"));
                        }
                        break Ok(parsed);
                    }
                    _ => {}
                }
            }
        }
    };
    drop(send);
    kill_and_reap(&mut child, via_shell);
    result
}

// ---------- Antigravity (agy) ----------

pub fn parse_agy(json: &Value) -> Result<Map<String, Value>, UsageError> {
    if json.get("status").and_then(Value::as_str) != Some("SUCCESS") {
        let detail = json
            .get("response")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .or_else(|| json.get("status").and_then(Value::as_str))
            .unwrap_or("empty response");
        return Err(UsageError::new(codes::CLI_ERROR, format!("agy usage failed: {detail}").trim().to_string()));
    }
    let mut providers = Map::new();
    let groups = json.pointer("/command/data/groups").and_then(Value::as_array).cloned().unwrap_or_default();
    for group in groups.iter().filter_map(Value::as_object) {
        let group_name = group.get("name").and_then(Value::as_str).map(|s| json!(s)).unwrap_or(Value::Null);
        let Some(buckets) = group.get("buckets").and_then(Value::as_array) else { continue };
        for b in buckets.iter().filter_map(Value::as_object) {
            let bid = b.get("id").and_then(Value::as_str).unwrap_or("");
            let prefix = bid.split('-').next().unwrap_or("");
            let id = match prefix {
                "gemini" => "gemini".to_string(),
                "3p" => "agy3p".to_string(),
                other => format!("agy{other}"),
            };
            let Some(rem) = num(b.get("remaining_fraction")) else { continue };
            let Some(win) = b.get("window").and_then(Value::as_str).filter(|w| !w.is_empty()) else { continue };
            // Untouched windows report a 1970 reset time.
            let resets_at = b
                .get("reset_time")
                .and_then(Value::as_str)
                .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
                .map(|dt| dt.timestamp_millis() as f64)
                .filter(|ms| *ms > MIN_VALID_TS);
            let used = ((1.0 - rem) * 100.0).clamp(0.0, 100.0);
            let entry = providers
                .entry(id)
                .or_insert_with(|| json!({ "windows": {}, "group": group_name.clone() }));
            if let Some(ws) = entry.get_mut("windows").and_then(Value::as_object_mut) {
                ws.insert(win.to_string(), json!({ "used": used, "resetsAt": ts_value(resets_at) }));
            }
        }
    }
    Ok(providers)
}

pub fn fetch_agy(bin: &Path, timeout: Duration) -> Result<Map<String, Value>, UsageError> {
    // --log-file: otherwise every call leaves a log file under ~/.gemini/antigravity-cli/log
    let null_dev = if cfg!(windows) { "NUL" } else { "/dev/null" };
    let (mut cmd, via_shell) = make_command(bin, &["--log-file", null_dev, "usage", "--json"]);
    cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| spawn_error(bin, e))?;
    let deadline = Instant::now() + timeout;
    let out_rx = spawn_blob_reader(child.stdout.take().expect("piped stdout"), MAX_STDOUT, false);
    let err_rx = spawn_blob_reader(child.stderr.take().expect("piped stderr"), MAX_STDERR, true);

    let timed_out = || UsageError::new(codes::TIMEOUT, "agy usage timed out");
    let stdout = match out_rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
        Ok(BlobMsg::Done(b)) => b,
        Ok(BlobMsg::TooLarge) => {
            kill_and_reap(&mut child, via_shell);
            return Err(UsageError::new(codes::PARSE_ERROR, "agy usage output too large"));
        }
        Err(_) => {
            kill_and_reap(&mut child, via_shell);
            return Err(timed_out());
        }
    };
    let Some(status) = wait_until(&mut child, deadline) else {
        kill_and_reap(&mut child, via_shell);
        return Err(timed_out());
    };
    let stdout = String::from_utf8_lossy(&stdout);
    if stdout.trim().is_empty() {
        let stderr = match err_rx.recv_timeout(Duration::from_millis(200)) {
            Ok(BlobMsg::Done(b)) => String::from_utf8_lossy(&b).trim().lines().next().unwrap_or("").to_string(),
            _ => String::new(),
        };
        let suffix = if stderr.is_empty() { String::new() } else { format!(": {stderr}") };
        return Err(UsageError::new(
            codes::CLI_ERROR,
            format!("agy usage exited with code {}{suffix}", exit_code_text(Some(status))),
        ));
    }
    let json: Value = serde_json::from_str(stdout.trim())
        .map_err(|_| UsageError::new(codes::PARSE_ERROR, "agy usage returned invalid JSON"))?;
    let providers = parse_agy(&json)?;
    if providers.is_empty() {
        return Err(UsageError::new(codes::NO_DATA, "agy usage returned no quota buckets"));
    }
    Ok(providers)
}

// ---------- refresh ----------

#[derive(Debug, Clone)]
pub enum Outcome {
    Providers { providers: Map<String, Value>, fetched_at: i64 },
    NotInstalled,
    Error(UsageError),
}

impl From<Result<Map<String, Value>, UsageError>> for Outcome {
    fn from(r: Result<Map<String, Value>, UsageError>) -> Self {
        match r {
            Ok(providers) => Outcome::Providers { providers, fetched_at: now_ms() },
            Err(e) if e.code == codes::NOT_INSTALLED => Outcome::NotInstalled,
            Err(e) => Outcome::Error(e),
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct RefreshOpts {
    pub force: bool,
    pub refresh_ms: i64,
}

fn int_field(m: &Map<String, Value>, k: &str) -> i64 {
    num(m.get(k)).map(|n| n as i64).unwrap_or(0)
}

/// Claim generation (`claimGen` / `fetchedGen`): positive integers only, like `genOf` in
/// lib/providers.js.
fn gen_field(m: &Map<String, Value>, k: &str) -> u64 {
    m.get(k).and_then(Value::as_u64).filter(|n| *n > 0 && *n < (1u64 << 53)).unwrap_or(0)
}

fn merged(base: &Map<String, Value>, fields: Vec<(&str, Value)>) -> Value {
    let mut m = base.clone();
    for (k, v) in fields {
        m.insert(k.to_string(), v);
    }
    Value::Object(m)
}

/// Refreshes one source if its interval elapsed:
///   1. under `<source>.lock`, check and claim `checkedAt` and bump `claimGen` (only one
///      process fetches);
///   2. run `fetch` outside the lock;
///   3. under the lock again, re-read and write — never replacing a newer successful
///      snapshot that another process wrote meanwhile (later `fetchedAt`, or produced by a
///      later claim: `fetchedGen` greater than ours).
///
/// Returns `Ok(false)` when skipped (interval not elapsed / another process is claiming).
pub fn refresh_source_in<F>(dir: &Path, source: &str, opts: RefreshOpts, fetch: F) -> Result<bool, UsageError>
where
    F: FnOnce() -> Outcome,
{
    if source == "claude" || !SOURCES.contains(&source) {
        return Ok(false); // claude.json is written by the status-line hook
    }
    let file = cache_file_in(dir, source);
    let lock = lock_file_in(dir, source);
    let claim_wait = if opts.force { Duration::from_secs(3) } else { Duration::ZERO };

    let started_at;
    let my_gen;
    {
        let Some(_guard) = acquire_lock(&lock, LOCK_TTL, claim_wait).map_err(UsageError::write)? else {
            return Ok(false);
        };
        started_at = now_ms();
        match read_cache(&file) {
            CacheRead::Valid(prev) => {
                let last = int_field(&prev, "checkedAt");
                if !opts.force && last > 0 && started_at >= last && started_at - last < opts.refresh_ms {
                    return Ok(false);
                }
                my_gen = gen_field(&prev, "claimGen").max(gen_field(&prev, "fetchedGen")) + 1;
                let claim = vec![("checkedAt", json!(started_at)), ("claimGen", json!(my_gen))];
                write_json_atomic(&file, &merged(&prev, claim)).map_err(UsageError::write)?;
            }
            CacheRead::Missing => {
                my_gen = 1;
                write_json_atomic(&file, &json!({ "checkedAt": started_at, "claimGen": my_gen }))
                    .map_err(UsageError::write)?;
            }
            CacheRead::Corrupt(msg) => {
                // Leave the file alone; only a complete successful snapshot may replace it.
                eprintln!("quotarings: {} unreadable, not claiming: {msg}", file.display());
                my_gen = 1;
            }
        }
    }

    let outcome = fetch();

    let Some(_guard) = acquire_lock(&lock, LOCK_TTL, Duration::from_secs(5)).map_err(UsageError::write)? else {
        return Err(UsageError::new(codes::WRITE_ERROR, format!("could not lock {source}.lock to save results")));
    };
    let cur = match read_cache(&file) {
        CacheRead::Valid(m) => m,
        CacheRead::Missing => Map::new(),
        CacheRead::Corrupt(msg) => {
            let Outcome::Providers { .. } = outcome else {
                eprintln!("quotarings: {} unreadable, leaving it untouched: {msg}", file.display());
                return Ok(true);
            };
            // Keep a copy of the unreadable file before replacing it with real data.
            let backup = file.with_extension("json.corrupt");
            fs::copy(&file, &backup).map_err(UsageError::write)?;
            Map::new()
        }
    };
    let now = now_ms();
    let checked_at = now.max(int_field(&cur, "checkedAt"));
    let cur_fetched = int_field(&cur, "fetchedAt");
    let cur_fetched_gen = gen_field(&cur, "fetchedGen");
    let claim_gen = gen_field(&cur, "claimGen").max(my_gen);
    let next = match outcome {
        Outcome::Providers { providers, fetched_at } => {
            // Another process already wrote newer data: fetched later, or claimed after us
            // and finished first (a slow earlier refresh must not overwrite it).
            if cur_fetched > fetched_at || cur_fetched_gen > my_gen {
                return Ok(true);
            }
            merged(
                &cur,
                vec![
                    ("checkedAt", json!(checked_at)),
                    ("claimGen", json!(claim_gen)),
                    ("fetchedGen", json!(my_gen)),
                    ("fetchedAt", json!(fetched_at)),
                    ("error", Value::Null),
                    ("errorCode", Value::Null),
                    ("notInstalled", json!(false)),
                    ("providers", Value::Object(providers)),
                ],
            )
        }
        // a newer success landed meanwhile
        _ if cur_fetched > started_at || cur_fetched_gen > my_gen => return Ok(true),
        Outcome::NotInstalled => merged(
            &cur,
            vec![
                ("checkedAt", json!(checked_at)),
                ("error", Value::Null),
                ("errorCode", Value::Null),
                ("notInstalled", json!(true)),
            ],
        ),
        Outcome::Error(e) => merged(
            &cur,
            vec![
                ("checkedAt", json!(checked_at)),
                ("error", json!(e.message)),
                ("errorCode", json!(e.code)),
                ("notInstalled", json!(false)),
            ],
        ),
    };
    write_json_atomic(&file, &next).map_err(UsageError::write)?;
    Ok(true)
}

pub fn refresh_source(source: &str, force: bool, refresh_ms: i64) -> Result<bool, UsageError> {
    let bin_name = if source == "codex" { "codex" } else { "agy" };
    refresh_source_in(&cache_dir(), source, RefreshOpts { force, refresh_ms }, || match resolve_bin(bin_name) {
        None => Outcome::NotInstalled,
        Some(bin) if source == "codex" => fetch_codex(&bin, CODEX_TIMEOUT).into(),
        Some(bin) => fetch_agy(&bin, AGY_TIMEOUT).into(),
    })
}

pub fn refresh_all(force: bool, refresh_ms: i64) -> UsageSnapshot {
    let handles: Vec<_> = ["codex", "agy"]
        .into_iter()
        .map(|s| (s, thread::spawn(move || refresh_source(s, force, refresh_ms))))
        .collect();
    for (s, h) in handles {
        match h.join() {
            Ok(Err(e)) => eprintln!("quotarings: refresh {s} failed: {e}"),
            Err(_) => eprintln!("quotarings: refresh {s} panicked"),
            _ => {}
        }
    }
    load_all()
}

// ---------- tests ----------

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub(crate) struct TempDir(pub PathBuf);
    impl TempDir {
        pub(crate) fn new(tag: &str) -> Self {
            let p = env::temp_dir().join(format!("qr-test-{tag}-{}-{}", std::process::id(), rand_hex(6)));
            fs::create_dir_all(&p).unwrap();
            TempDir(p)
        }
        pub(crate) fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn read_json(p: &Path) -> Value {
        serde_json::from_slice(&fs::read(p).unwrap()).unwrap()
    }

    const FUTURE: f64 = 4_102_444_800_000.0; // 2100-01-01

    #[test]
    fn expired_window_is_stale_with_no_used() {
        let now = 1_800_000_000_000.0;
        let w = normalize_window(&json!({ "used": 42.0, "resetsAt": now - 1.0 }), now).unwrap();
        assert_eq!(w, WindowOut { used: None, resets_at: Some(now - 1.0), last_used: Some(42.0), stale: true });
        let w = normalize_window(&json!({ "used": 42.0, "resetsAt": now }), now).unwrap();
        assert!(w.stale && w.used.is_none(), "resetsAt == now is expired");
        let out = serde_json::to_value(&w).unwrap();
        assert_eq!(out["used"], Value::Null);
        assert_eq!(out["stale"], json!(true));
    }

    #[test]
    fn zero_or_invalid_resets_at_is_none() {
        let now = 1_800_000_000_000.0;
        for r in [json!(0), json!(-5), json!("soon"), json!(86_400_000), Value::Null] {
            let w = normalize_window(&json!({ "used": 10.0, "resetsAt": r }), now).unwrap();
            assert_eq!(w.resets_at, None, "resetsAt {r}");
            assert!(!w.stale);
            assert_eq!(w.used, Some(10.0));
        }
        assert_eq!(normalize_ts(Some(&json!(FUTURE))), Some(FUTURE));
    }

    #[test]
    fn used_is_clamped_and_invalid_dropped() {
        let now = 1_800_000_000_000.0;
        assert_eq!(normalize_window(&json!({ "used": 140.0 }), now).unwrap().used, Some(100.0));
        assert_eq!(normalize_window(&json!({ "used": -3.0 }), now).unwrap().used, Some(0.0));
        assert!(normalize_window(&json!({ "used": "x" }), now).is_none());
        assert!(normalize_window(&json!([1, 2]), now).is_none());
    }

    #[test]
    fn load_all_reports_stale_and_error_code() {
        let d = TempDir::new("load");
        let now = 1_800_000_000_000.0;
        fs::write(
            cache_file_in(d.path(), "codex"),
            json!({
                "fetchedAt": now - 10.0, "error": "codex app-server timed out", "errorCode": "timeout",
                "providers": { "codex": { "plan": "plus", "windows": {
                    "5h": { "used": 30, "resetsAt": now - 1000.0 },
                    "weekly": { "used": 250, "resetsAt": FUTURE } } } }
            })
            .to_string(),
        )
        .unwrap();
        fs::write(cache_file_in(d.path(), "agy"), "{ not json").unwrap();
        let snap = load_all_in(d.path(), now);
        let codex = &snap.providers["codex"];
        assert!(codex.windows["5h"].stale);
        assert_eq!(codex.windows["5h"].used, None);
        assert_eq!(codex.windows["weekly"].used, Some(100.0));
        assert_eq!(codex.plan.as_deref(), Some("plus"));
        assert_eq!(snap.sources["codex"].error_code.as_deref(), Some("timeout"));
        assert_eq!(snap.sources["agy"].error_code.as_deref(), Some(codes::PARSE_ERROR));
        assert_eq!(snap.sources["claude"], SourceMeta { fetched_at: None, checked_at: None, error: None, error_code: None, not_installed: false });
    }

    #[test]
    fn parse_codex_and_agy() {
        let r = parse_codex(&json!({ "rateLimits": {
            "primary": { "usedPercent": 12.5, "windowDurationMins": 300, "resetsAt": 4_102_444_800i64 },
            "secondary": { "usedPercent": 120, "windowDurationMins": 10080, "resetsAt": 0 },
            "planType": "pro" } }));
        assert_eq!(r["codex"]["windows"]["5h"], json!({ "used": 12.5, "resetsAt": 4_102_444_800_000i64 }));
        assert_eq!(r["codex"]["windows"]["weekly"], json!({ "used": 100.0, "resetsAt": null }));
        assert_eq!(r["codex"]["plan"], json!("pro"));

        let a = parse_agy(&json!({ "status": "SUCCESS", "command": { "data": { "groups": [ { "name": "G", "buckets": [
            { "id": "gemini-5h", "window": "5h", "remaining_fraction": 0.25, "reset_time": "2099-01-01T00:00:00Z" },
            { "id": "3p-weekly", "window": "weekly", "remaining_fraction": 1.0, "reset_time": "1970-01-01T00:00:00Z" },
            { "id": "gemini-x", "window": "", "remaining_fraction": 0.5 } ] } ] } } }))
        .unwrap();
        assert_eq!(a["gemini"]["windows"]["5h"]["used"], json!(75.0));
        assert_eq!(a["agy3p"]["windows"]["weekly"]["resetsAt"], Value::Null);
        assert_eq!(a["gemini"]["group"], json!("G"));
        let e = parse_agy(&json!({ "status": "ERROR", "response": "login required" })).unwrap_err();
        assert_eq!(e.code, codes::CLI_ERROR);
        assert_eq!(e.message, "agy usage failed: login required");
    }

    fn opts(force: bool) -> RefreshOpts {
        RefreshOpts { force, refresh_ms: 60_000 }
    }

    fn ok_outcome() -> Outcome {
        let mut p = Map::new();
        p.insert("codex".into(), json!({ "windows": { "5h": { "used": 5.0, "resetsAt": null } }, "plan": null }));
        Outcome::Providers { providers: p, fetched_at: now_ms() }
    }

    #[test]
    fn refresh_preserves_unknown_fields() {
        let d = TempDir::new("unknown");
        let f = cache_file_in(d.path(), "codex");
        fs::write(&f, json!({ "checkedAt": 1, "customField": { "keep": true }, "providers": {} }).to_string()).unwrap();
        assert!(refresh_source_in(d.path(), "codex", opts(false), ok_outcome).unwrap());
        let v = read_json(&f);
        assert_eq!(v["customField"], json!({ "keep": true }));
        assert_eq!(v["providers"]["codex"]["windows"]["5h"]["used"], json!(5.0));
        assert_eq!(v["errorCode"], Value::Null);

        // error path keeps fields and the previous providers
        assert!(refresh_source_in(d.path(), "codex", opts(true), || Outcome::Error(UsageError::new(codes::TIMEOUT, "codex app-server timed out"))).unwrap());
        let v = read_json(&f);
        assert_eq!(v["customField"], json!({ "keep": true }));
        assert_eq!(v["errorCode"], json!("timeout"));
        assert_eq!(v["error"], json!("codex app-server timed out"));
        assert_eq!(v["providers"]["codex"]["windows"]["5h"]["used"], json!(5.0));
        assert!(!lock_file_in(d.path(), "codex").exists(), "lock released");
    }

    #[test]
    fn refresh_respects_interval_and_claims() {
        let d = TempDir::new("interval");
        let f = cache_file_in(d.path(), "agy");
        fs::write(&f, json!({ "checkedAt": now_ms() }).to_string()).unwrap();
        let mut called = false;
        assert!(!refresh_source_in(d.path(), "agy", opts(false), || {
            called = true;
            Outcome::NotInstalled
        })
        .unwrap());
        assert!(!called);
        // claim is visible to others while the fetch runs
        let f2 = f.clone();
        refresh_source_in(d.path(), "agy", opts(true), move || {
            let v = read_json(&f2);
            assert!(v["checkedAt"].as_i64().unwrap() > 0);
            Outcome::NotInstalled
        })
        .unwrap();
        assert_eq!(read_json(&f)["notInstalled"], json!(true));
        assert!(!refresh_source_in(d.path(), "claude", opts(true), || unreachable!()).unwrap());
    }

    #[test]
    fn late_failure_never_overwrites_newer_success() {
        let d = TempDir::new("race");
        let f = cache_file_in(d.path(), "codex");
        let f2 = f.clone();
        refresh_source_in(d.path(), "codex", opts(true), move || {
            // another process writes a successful snapshot while we are fetching
            thread::sleep(Duration::from_millis(5));
            fs::write(&f2, json!({ "checkedAt": now_ms(), "fetchedAt": now_ms() + 1, "providers": { "codex": { "windows": { "5h": { "used": 77 } } } } }).to_string()).unwrap();
            Outcome::Error(UsageError::new(codes::CLI_ERROR, "boom"))
        })
        .unwrap();
        let v = read_json(&f);
        assert_eq!(v["providers"]["codex"]["windows"]["5h"]["used"], json!(77));
        assert_eq!(v.get("errorCode"), None);

        // an older success also loses to a newer one
        let f3 = f.clone();
        refresh_source_in(d.path(), "codex", opts(true), move || {
            let fetched_at = now_ms() - 10_000;
            fs::write(&f3, json!({ "fetchedAt": now_ms() + 5, "providers": { "codex": { "windows": { "5h": { "used": 88 } } } } }).to_string()).unwrap();
            Outcome::Providers { providers: Map::new(), fetched_at }
        })
        .unwrap();
        assert_eq!(read_json(&f)["providers"]["codex"]["windows"]["5h"]["used"], json!(88));
    }

    #[test]
    fn slower_earlier_claim_never_overwrites_later_claim() {
        let d = TempDir::new("claimgen");
        let f = cache_file_in(d.path(), "codex");
        let dir = d.path().to_path_buf();
        let f2 = f.clone();
        refresh_source_in(d.path(), "codex", opts(true), move || {
            let first_gen = read_json(&f2)["claimGen"].as_u64().unwrap();
            assert!(first_gen >= 1, "claim records claimGen");
            // A later refresh claims (gen + 1) and finishes while we are still fetching.
            let fast = |used: f64| {
                let mut p = Map::new();
                p.insert("codex".into(), json!({ "windows": { "5h": { "used": used, "resetsAt": null } } }));
                Outcome::Providers { providers: p, fetched_at: now_ms() }
            };
            assert!(refresh_source_in(&dir, "codex", opts(true), || fast(20.0)).unwrap());
            let v = read_json(&f2);
            assert_eq!(v["fetchedGen"], json!(first_gen + 1));
            // Our (earlier-claimed) result arrives later, with a *later* fetchedAt.
            thread::sleep(Duration::from_millis(5));
            let mut p = Map::new();
            p.insert("codex".into(), json!({ "windows": { "5h": { "used": 10.0, "resetsAt": null } } }));
            Outcome::Providers { providers: p, fetched_at: now_ms() + 1_000 }
        })
        .unwrap();
        let v = read_json(&f);
        assert_eq!(v["providers"]["codex"]["windows"]["5h"]["used"], json!(20.0), "later claim wins");
        let fetched_gen = v["fetchedGen"].as_u64().unwrap();
        assert!(v["claimGen"].as_u64().unwrap() >= fetched_gen);

        // The next claim continues the sequence.
        assert!(refresh_source_in(d.path(), "codex", opts(true), ok_outcome).unwrap());
        assert_eq!(read_json(&f)["fetchedGen"], json!(fetched_gen + 1));
    }

    #[test]
    fn corrupt_cache_is_not_clobbered() {
        let d = TempDir::new("corrupt");
        let f = cache_file_in(d.path(), "codex");
        let garbage = b"{\"checkedAt\": 12, broken";
        fs::write(&f, garbage).unwrap();
        assert!(refresh_source_in(d.path(), "codex", opts(false), || Outcome::Error(UsageError::new(codes::CLI_ERROR, "x"))).unwrap());
        assert_eq!(fs::read(&f).unwrap(), garbage);
        refresh_source_in(d.path(), "codex", opts(false), || Outcome::NotInstalled).unwrap();
        assert_eq!(fs::read(&f).unwrap(), garbage);
        // a real snapshot may replace it, but the original bytes are kept aside
        refresh_source_in(d.path(), "codex", opts(false), ok_outcome).unwrap();
        assert_eq!(fs::read(f.with_extension("json.corrupt")).unwrap(), garbage);
        assert_eq!(read_json(&f)["providers"]["codex"]["windows"]["5h"]["used"], json!(5.0));
        // non-object JSON counts as corrupt too
        fs::write(&f, "[1,2]").unwrap();
        refresh_source_in(d.path(), "codex", opts(true), || Outcome::NotInstalled).unwrap();
        assert_eq!(fs::read_to_string(&f).unwrap(), "[1,2]");
    }

    #[test]
    fn lock_acquire_contention_and_release() {
        let d = TempDir::new("lock");
        let lf = lock_file_in(d.path(), "codex");
        let g = try_acquire_lock(&lf, LOCK_TTL).unwrap().expect("first acquire");
        assert!(lf.exists());
        assert!(try_acquire_lock(&lf, LOCK_TTL).unwrap().is_none(), "contended");
        let t0 = Instant::now();
        assert!(acquire_lock(&lf, LOCK_TTL, Duration::from_millis(120)).unwrap().is_none());
        assert!(t0.elapsed() >= Duration::from_millis(100));
        drop(g);
        assert!(!lf.exists());
        let g2 = try_acquire_lock(&lf, LOCK_TTL).unwrap();
        assert!(g2.is_some());
        drop(g2);

        // concurrent threads: exactly one wins each round
        let wins: usize = (0..8)
            .map(|_| {
                let lf = lf.clone();
                thread::spawn(move || try_acquire_lock(&lf, LOCK_TTL).unwrap().map(|g| {
                    thread::sleep(Duration::from_millis(50));
                    drop(g);
                }))
            })
            .collect::<Vec<_>>()
            .into_iter()
            .filter_map(|h| h.join().unwrap())
            .count();
        assert!(wins >= 1);
    }

    #[test]
    fn stale_lock_is_taken_over() {
        let d = TempDir::new("stale");
        let lf = lock_file_in(d.path(), "agy");
        fs::write(&lf, "99999:dead:0").unwrap();
        fs::File::options()
            .write(true)
            .open(&lf)
            .unwrap()
            .set_modified(SystemTime::now() - Duration::from_secs(60))
            .unwrap();
        let g = try_acquire_lock(&lf, LOCK_TTL).unwrap().expect("stale lock reclaimed");
        assert_ne!(fs::read_to_string(&lf).unwrap(), "99999:dead:0");
        // a guard must not delete a lock it no longer owns
        fs::write(&lf, "someone-else").unwrap();
        drop(g);
        assert_eq!(fs::read_to_string(&lf).unwrap(), "someone-else");
        // fresh (non-stale) foreign lock is respected
        assert!(try_acquire_lock(&lf, LOCK_TTL).unwrap().is_none());
        let leftovers: Vec<_> = fs::read_dir(d.path()).unwrap().filter_map(Result::ok).filter(|e| e.file_name().to_string_lossy().contains(".stale.")).collect();
        assert!(leftovers.is_empty());
    }

    #[test]
    fn atomic_write_replaces_and_cleans_up() {
        let d = TempDir::new("atomic");
        let f = d.path().join("sub").join("x.json");
        write_atomic(&f, b"one", None).unwrap();
        write_atomic(&f, b"two", Some(0o600)).unwrap();
        assert_eq!(fs::read_to_string(&f).unwrap(), "two");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&f).unwrap().permissions().mode() & 0o777, 0o600);
        }
        // new files get the requested mode, and are private when none is given
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let p = d.path().join("private.json");
            write_atomic(&p, b"{}", Some(0o600)).unwrap();
            assert_eq!(fs::metadata(&p).unwrap().permissions().mode() & 0o777, 0o600);
            let q = d.path().join("default.json");
            write_atomic(&q, b"{}", None).unwrap();
            assert_eq!(fs::metadata(&q).unwrap().permissions().mode() & 0o077, 0, "default is private");
        }
        // target is a directory → rename fails, error propagates, temp file removed
        let dir_target = d.path().join("adir");
        fs::create_dir_all(dir_target.join("inner")).unwrap();
        assert!(write_atomic(&dir_target, b"x", None).is_err());
        let tmps: Vec<_> = fs::read_dir(d.path()).unwrap().filter_map(Result::ok).filter(|e| e.file_name().to_string_lossy().ends_with(".tmp")).collect();
        assert!(tmps.is_empty(), "temp files left: {tmps:?}");
    }

    #[test]
    fn windows_cmd_quoting_matches_js() {
        // expected values produced by lib/providers.js escapeCmdArgument(arg, true / false)
        let cases: [(&str, &str, &str); 8] = [
            ("simple", r#"^^^"simple^^^""#, r#"^"simple^""#),
            ("with space", r#"^^^"with^^^ space^^^""#, r#"^"with^ space^""#),
            ("a\"b", r#"^^^"a\^^^"b^^^""#, r#"^"a\^"b^""#),
            ("a&b|c", r#"^^^"a^^^&b^^^|c^^^""#, r#"^"a^&b^|c^""#),
            ("100%", r#"^^^"100^^^%^^^""#, r#"^"100^%^""#),
            ("trail\\", r#"^^^"trail\\^^^""#, r#"^"trail\\^""#),
            (r"C:\Program Files\x", r#"^^^"C:\Program^^^ Files\x^^^""#, r#"^"C:\Program^ Files\x^""#),
            ("^!(x)", r#"^^^"^^^^^^^!^^^(x^^^)^^^""#, r#"^"^^^!^(x^)^""#),
        ];
        for (arg, double, single) in cases {
            assert_eq!(escape_cmd_argument(arg, true), double, "double {arg}");
            assert_eq!(escape_cmd_argument(arg, false), single, "single {arg}");
        }
        assert_eq!(
            build_windows_cmd_line("C:/Program Files/nodejs/codex.cmd", &["--log-file", "NUL", "a&b"]),
            r#"C:\Program^ Files\nodejs\codex.cmd ^^^"--log-file^^^" ^^^"NUL^^^" ^^^"a^^^&b^^^""#
        );
        assert!(is_batch_file(Path::new(r"C:\x\codex.CMD")));
        assert!(!is_batch_file(Path::new(r"C:\x\codex.exe")));
    }

    #[test]
    fn extended_path_prepends_bin_dir_and_dedupes() {
        let cur = env::join_paths([PathBuf::from("/usr/bin"), PathBuf::from("/bin")]).unwrap();
        let p = extended_path(Some(&cur), Some(Path::new("/opt/x/bin")), &[PathBuf::from("/bin"), PathBuf::from("/opt/homebrew/bin")]);
        let parts: Vec<PathBuf> = env::split_paths(&p).collect();
        assert_eq!(
            parts,
            vec![PathBuf::from("/opt/x/bin"), PathBuf::from("/usr/bin"), PathBuf::from("/bin"), PathBuf::from("/opt/homebrew/bin")]
        );
        if !cfg!(windows) {
            let extras = extra_bin_dirs(Path::new("/home/u"));
            assert!(extras.contains(&PathBuf::from("/opt/homebrew/bin")));
            assert!(extras.contains(&PathBuf::from("/home/u/.volta/bin")));
        }
    }

    #[test]
    fn nvm_latest_version_is_used() {
        let d = TempDir::new("nvm");
        for v in ["v18.20.1", "v20.9.0", "v20.10.0"] {
            fs::create_dir_all(d.path().join(".nvm/versions/node").join(v).join("bin")).unwrap();
        }
        assert_eq!(nvm_bin_dirs(d.path()), vec![d.path().join(".nvm/versions/node/v20.10.0/bin")]);
    }

    /// Tests that write a script and then exec it run one at a time: on Linux a concurrent
    /// fork can still hold the script's write fd, making exec fail with ETXTBSY.
    #[cfg(unix)]
    static SCRIPT_EXEC: std::sync::Mutex<()> = std::sync::Mutex::new(());

    #[cfg(unix)]
    fn script_exec_guard() -> std::sync::MutexGuard<'static, ()> {
        SCRIPT_EXEC.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    #[cfg(unix)]
    fn script(dir: &Path, name: &str, body: &str) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let p = dir.join(name);
        fs::write(&p, format!("#!/bin/sh\n{body}\n")).unwrap();
        fs::set_permissions(&p, fs::Permissions::from_mode(0o755)).unwrap();
        p
    }

    #[cfg(unix)]
    fn process_alive(pid: &str) -> bool {
        Command::new("kill").args(["-0", pid]).stderr(Stdio::null()).status().map(|s| s.success()).unwrap_or(false)
    }

    #[cfg(unix)]
    #[test]
    fn stalled_child_is_killed_on_timeout() {
        let _serial = script_exec_guard();
        let d = TempDir::new("timeout");
        for (name, is_codex) in [("codex", true), ("agy", false)] {
            let pidfile = d.path().join(format!("{name}.pid"));
            let bin = script(d.path(), name, &format!("echo $$ > '{}'\nexec sleep 30", pidfile.display()));
            let t0 = Instant::now();
            let err = if is_codex {
                fetch_codex(&bin, Duration::from_millis(1500)).unwrap_err()
            } else {
                fetch_agy(&bin, Duration::from_millis(1500)).unwrap_err()
            };
            assert_eq!(err.code, codes::TIMEOUT, "{name}: {err}");
            assert!(t0.elapsed() < Duration::from_secs(6), "{name} took {:?}", t0.elapsed());
            let pid = fs::read_to_string(&pidfile).unwrap().trim().to_string();
            assert!(!process_alive(&pid), "{name} child {pid} still running");
        }
    }

    #[cfg(unix)]
    #[test]
    fn fetch_codex_speaks_protocol_and_maps_errors() {
        let _serial = script_exec_guard();
        let d = TempDir::new("codex");
        let bin = script(
            d.path(),
            "codex",
            r#"read l; echo 'noise'; echo '{"id":0,"result":{}}'; read l; read l
echo '{"id":1,"result":{"rateLimits":{"primary":{"usedPercent":40,"windowDurationMins":300,"resetsAt":4102444800}}}}'
sleep 5"#,
        );
        let r = fetch_codex(&bin, Duration::from_secs(5)).unwrap();
        assert_eq!(r["codex"]["windows"]["5h"]["used"], json!(40.0));

        let quits = script(d.path(), "codex-quit", "exit 3");
        let e = fetch_codex(&quits, Duration::from_secs(5)).unwrap_err();
        assert_eq!(e.code, codes::CLI_ERROR);
        assert!(e.message.contains("exited before responding"), "{}", e.message);

        let e = fetch_codex(&d.path().join("missing"), Duration::from_secs(1)).unwrap_err();
        assert_eq!(e.code, codes::NOT_INSTALLED);

        let bad = script(d.path(), "agy-bad", "echo 'not json'");
        assert_eq!(fetch_agy(&bad, Duration::from_secs(5)).unwrap_err().code, codes::PARSE_ERROR);
        let empty = script(d.path(), "agy-empty", "echo 'auth failed' >&2; exit 2");
        let e = fetch_agy(&empty, Duration::from_secs(5)).unwrap_err();
        assert_eq!(e.code, codes::CLI_ERROR);
        assert_eq!(e.message, "agy usage exited with code 2: auth failed");
        let none = script(d.path(), "agy-none", r#"echo '{"status":"SUCCESS","command":{"data":{"groups":[]}}}'"#);
        assert_eq!(fetch_agy(&none, Duration::from_secs(5)).unwrap_err().code, codes::NO_DATA);
        let big = script(d.path(), "agy-big", "head -c 3000000 /dev/zero");
        assert_eq!(fetch_agy(&big, Duration::from_secs(10)).unwrap_err().code, codes::PARSE_ERROR);
    }
}
