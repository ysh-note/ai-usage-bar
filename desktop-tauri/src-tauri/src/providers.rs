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
//!
//! `claude.json` merges three sources, window by window (each window carries `sampledAt`): the
//! status-line hook, the official CLI (`claude -p /usage`, see [`fetch_claude`]) and the
//! `cachedUsageUtilization` Claude Code leaves in `.claude.json` (read-only, whitelisted
//! numbers only). `claude-gate.json` keeps a copy of the "do not poll" fields so they survive a
//! corrupt `claude.json`. Login tokens and cookies are never read.

use chrono::DateTime;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::env;
use std::ffi::{OsStr, OsString};
use std::fs::{self, OpenOptions};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Mutex, PoisonError};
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
pub const CLAUDE_TIMEOUT: Duration = Duration::from_secs(25);
/// Claude has its own polling interval (`CLAUDE_REFRESH_MS` in lib/providers.js).
pub const CLAUDE_REFRESH_MS: i64 = 5 * 60_000;
const CLAUDE_RATE_LIMIT_BACKOFF_MS: i64 = 15 * 60_000;
const CLAUDE_UNSUPPORTED_BACKOFF_MS: i64 = 6 * 3_600_000;
const CLAUDE_MAX_BLOCKED_SIGS: usize = 16;
/// A timeout may have been an old CLI answering `/usage` as a prompt (tokens!), so rest longer.
const CLAUDE_TIMEOUT_BACKOFF_MS: i64 = 30 * 60_000;
/// Oldest `claude` verified to answer `/usage` without a model call; older ones are never run.
const MIN_CLAUDE_USAGE_VERSION: [u64; 3] = [2, 1, 296];
const CLAUDE_VERSION_TIMEOUT: Duration = Duration::from_secs(3);
/// Observation times further in the future than this are clock skew and not trusted.
const CLOCK_SKEW_MS: f64 = 5.0 * 60_000.0;
/// `.claude.json` values must be at least this much newer than what we already have.
const LOCAL_NEWER_MARGIN_MS: f64 = 1000.0;
/// `(key in Claude's JSON, our window name)`. Anything else is never copied.
const CLAUDE_WINDOWS: [(&str, &str); 2] = [("five_hour", "5h"), ("seven_day", "weekly")];
const MAX_ERROR_LEN: usize = 200;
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
    pub const RATE_LIMITED: &str = "rate_limited";
    pub const UNSUPPORTED_CLI: &str = "unsupported_cli";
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

/// Claude Code's config folder and state file, from an environment lookup (`claudeConfigDir` /
/// `claudeConfigFile` in lib/providers.js). `AI_USAGE_HOME` (isolation) wins over
/// `CLAUDE_CONFIG_DIR`.
fn claude_config_paths(get: impl Fn(&str) -> Option<OsString>, home: &Path) -> (PathBuf, PathBuf) {
    let get = |k: &str| get(k).filter(|v| !v.is_empty()).map(PathBuf::from);
    let custom = if get("AI_USAGE_HOME").is_none() { get("CLAUDE_CONFIG_DIR") } else { None };
    let file = get("AI_USAGE_CLAUDE_CONFIG_FILE")
        .unwrap_or_else(|| custom.as_deref().unwrap_or(home).join(".claude.json"));
    (custom.unwrap_or_else(|| home.join(".claude")), file)
}

pub fn claude_config_dir() -> PathBuf {
    claude_config_paths(|k| env::var_os(k), &home_dir()).0
}

pub fn claude_config_file() -> PathBuf {
    claude_config_paths(|k| env::var_os(k), &home_dir()).1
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
    /// Claude only: this CLI version would spend tokens, so it is not polled.
    pub blocked: bool,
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

/// `claude_local`: usage from `.claude.json`, merged into the snapshot only (nothing is written)
/// when it is newer than every cached reading.
pub fn load_all_in(dir: &Path, now: f64, claude_local: Option<&ClaudeLocal>) -> UsageSnapshot {
    let mut providers = BTreeMap::new();
    let mut sources = BTreeMap::new();
    for source in SOURCES {
        let is_claude = source == "claude";
        let mut data = match read_cache(&cache_file_in(dir, source)) {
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
                        blocked: is_claude && claude_blocked(&with_claude_gate(dir, Map::new()), now),
                    },
                );
                continue;
            }
        };
        if let Some(local) = claude_local.filter(|_| is_claude) {
            if let Some(m) = merge_claude_windows(&data, &local.windows, now, local.fetched_at, Observed::Local) {
                data = m;
            }
        }
        sources.insert(
            source.to_string(),
            SourceMeta {
                fetched_at: pos_num(&data, "fetchedAt"),
                checked_at: pos_num(&data, "checkedAt"),
                error: str_field(&data, "error"),
                error_code: str_field(&data, "errorCode"),
                not_installed: data.get("notInstalled").and_then(Value::as_bool).unwrap_or(false),
                blocked: is_claude && claude_blocked(&with_claude_gate(dir, data.clone()), now),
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
    let local = read_claude_local(&claude_config_file(), false);
    load_all_in(&cache_dir(), now_ms() as f64, local.as_ref())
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
    if name == "claude" {
        // Claude Code's older local install, reachable only through a shell alias.
        dirs.push(home_dir().join(".claude").join("local"));
    }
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

struct CliOutput {
    status: std::process::ExitStatus,
    stdout: String,
    stderr: String,
}

impl CliOutput {
    fn exit_message(&self, label: &str) -> String {
        let first = self.stderr.trim().lines().next().unwrap_or("");
        let suffix = if first.is_empty() { String::new() } else { format!(": {first}") };
        format!("{label} exited with code {}{suffix}", exit_code_text(Some(self.status)))
    }
}

/// Runs a CLI to completion with bounded time and output; the child is always reaped.
fn run_cli(bin: &Path, (mut cmd, via_shell): (Command, bool), label: &str, timeout: Duration) -> Result<CliOutput, UsageError> {
    cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| spawn_error(bin, e))?;
    let deadline = Instant::now() + timeout;
    let out_rx = spawn_blob_reader(child.stdout.take().expect("piped stdout"), MAX_STDOUT, false);
    let err_rx = spawn_blob_reader(child.stderr.take().expect("piped stderr"), MAX_STDERR, true);

    let timed_out = || UsageError::new(codes::TIMEOUT, format!("{label} timed out"));
    let stdout = match out_rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
        Ok(BlobMsg::Done(b)) => b,
        Ok(BlobMsg::TooLarge) => {
            kill_and_reap(&mut child, via_shell);
            return Err(UsageError::new(codes::PARSE_ERROR, format!("{label} output too large")));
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
    let stderr = match err_rx.recv_timeout(Duration::from_millis(200)) {
        Ok(BlobMsg::Done(b)) => String::from_utf8_lossy(&b).into_owned(),
        _ => String::new(),
    };
    Ok(CliOutput { status, stdout: String::from_utf8_lossy(&stdout).into_owned(), stderr })
}

pub fn fetch_agy(bin: &Path, timeout: Duration) -> Result<Map<String, Value>, UsageError> {
    // --log-file: otherwise every call leaves a log file under ~/.gemini/antigravity-cli/log
    let null_dev = if cfg!(windows) { "NUL" } else { "/dev/null" };
    let out = run_cli(bin, make_command(bin, &["--log-file", null_dev, "usage", "--json"]), "agy usage", timeout)?;
    if out.stdout.trim().is_empty() {
        return Err(UsageError::new(codes::CLI_ERROR, out.exit_message("agy usage")));
    }
    let json: Value = serde_json::from_str(out.stdout.trim())
        .map_err(|_| UsageError::new(codes::PARSE_ERROR, "agy usage returned invalid JSON"))?;
    let providers = parse_agy(&json)?;
    if providers.is_empty() {
        return Err(UsageError::new(codes::NO_DATA, "agy usage returned no quota buckets"));
    }
    Ok(providers)
}

// ---------- Claude ----------

/// One observed window. `resets_at` is in ms.
#[derive(Debug, Clone, PartialEq)]
pub struct ClaudeWindow {
    pub used: f64,
    pub resets_at: Option<f64>,
}

pub type ClaudeWindows = BTreeMap<String, ClaudeWindow>;

/// The only things ever taken from `.claude.json`: percentages, reset times and when they were
/// fetched. Account identifiers, amounts and every other field stay behind.
#[derive(Debug, Clone, PartialEq)]
pub struct ClaudeLocal {
    pub fetched_at: f64,
    pub windows: ClaudeWindows,
}

/// Result of one `claude -p /usage` call.
#[derive(Debug, Clone, PartialEq)]
pub struct ClaudeUsage {
    pub windows: ClaudeWindows,
    pub sampled_at: f64,
    /// Parsed from the result text, which carries no usable reset times.
    pub approximate: bool,
}

/// `utilization` (0-100); the more precise twin is used only when it is clearly the same unit.
fn utilization_of(w: &Map<String, Value>) -> Option<f64> {
    let base = num(w.get("utilization"));
    let precise = num(w.get("utilization_precise")).filter(|p| base.is_none_or(|b| (p - b).abs() <= 1.0));
    precise.or(base).map(|v| v.clamp(0.0, 100.0))
}

fn extract_claude_local(bytes: &[u8]) -> Option<ClaudeLocal> {
    #[derive(Deserialize)]
    struct Config {
        #[serde(rename = "cachedUsageUtilization")]
        cached: Value,
    }
    let cached = serde_json::from_slice::<Config>(bytes).ok()?.cached;
    let fetched_at = normalize_ts(cached.get("fetchedAtMs"))?;
    let utilization = cached.get("utilization")?.as_object()?;
    let mut windows = ClaudeWindows::new();
    for (key, name) in CLAUDE_WINDOWS {
        let Some(w) = utilization.get(key).and_then(Value::as_object) else { continue };
        let Some(used) = utilization_of(w) else { continue };
        let resets_at = w
            .get("resets_at")
            .and_then(Value::as_str)
            .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
            .map(|dt| dt.timestamp_millis() as f64)
            .filter(|ms| *ms > MIN_VALID_TS);
        windows.insert(name.to_string(), ClaudeWindow { used, resets_at });
    }
    (!windows.is_empty()).then_some(ClaudeLocal { fetched_at, windows })
}

/// Reads the usage Claude Code cached in `.claude.json`. That file can be large and the UI asks
/// every few seconds, so an unchanged file (mtime + size) is not parsed again unless `fresh`.
fn read_claude_local(file: &Path, fresh: bool) -> Option<ClaudeLocal> {
    type Memo = (PathBuf, SystemTime, u64, Option<ClaudeLocal>);
    static MEMO: Mutex<Option<Memo>> = Mutex::new(None);
    let meta = fs::metadata(file).ok()?;
    let (mtime, len) = (meta.modified().ok()?, meta.len());
    // Skip memoization for freshly written files so coarse mtime ticks (e.g. Windows) never serve stale reads.
    let stable = mtime.elapsed().map(|d| d >= Duration::from_millis(1500)).unwrap_or(false);
    if !fresh && stable {
        let memo = MEMO.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some((f, m, l, value)) = memo.as_ref() {
            if f == file && *m == mtime && *l == len {
                return value.clone();
            }
        }
    }
    let value = fs::read(file).ok().and_then(|b| extract_claude_local(&b));
    *MEMO.lock().unwrap_or_else(PoisonError::into_inner) =
        stable.then(|| (file.to_path_buf(), mtime, len, value.clone()));
    value
}

/// Removes `ESC [ ... m` colour sequences.
fn strip_ansi(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(i) = rest.find("\u{1b}[") {
        out.push_str(&rest[..i]);
        let tail = &rest[i + 2..];
        let params = tail.bytes().take_while(|b| b.is_ascii_digit() || *b == b';').count();
        rest = match tail[params..].strip_prefix('m') {
            Some(after) => after,
            None => {
                out.push_str("\u{1b}[");
                tail
            }
        };
    }
    out.push_str(rest);
    out
}

/// `<label> N% used` → N. `text` and `label` are lower case.
fn percent_used_after(text: &str, label: &str) -> Option<f64> {
    let digits = |s: &str| s.bytes().take_while(u8::is_ascii_digit).count();
    text.match_indices(label).find_map(|(i, _)| {
        let s = text[i + label.len()..].trim_start();
        let mut end = digits(s);
        if end == 0 {
            return None;
        }
        if let Some(frac) = s[end..].strip_prefix('.') {
            let n = digits(frac);
            if n > 0 {
                end += 1 + n;
            }
        }
        let used: f64 = s[..end].parse().ok()?;
        s[end..].trim_start().strip_prefix('%')?.trim_start().starts_with("used").then_some(used.clamp(0.0, 100.0))
    })
}

fn parse_claude_usage_text(text: &str) -> ClaudeWindows {
    let plain = strip_ansi(text).to_lowercase();
    [("5h", "current session:"), ("weekly", "current week (all models):")]
        .into_iter()
        .filter_map(|(name, label)| {
            percent_used_after(&plain, label).map(|used| (name.to_string(), ClaudeWindow { used, resets_at: None }))
        })
        .collect()
}

/// `\b429\b` or `rate limit` / `rate_limit` / `rate-limit` / `ratelimit`, ignoring case.
fn mentions_rate_limit(text: &str) -> bool {
    let t = text.to_lowercase();
    let is_word = |c: Option<char>| c.is_some_and(|c| c.is_ascii_alphanumeric() || c == '_');
    let code = t
        .match_indices("429")
        .any(|(i, m)| !is_word(t[..i].chars().next_back()) && !is_word(t[i + m.len()..].chars().next()));
    code || t.match_indices("rate").any(|(i, m)| {
        let rest = &t[i + m.len()..];
        rest.strip_prefix(|c: char| c.is_whitespace() || c == '_' || c == '-').unwrap_or(rest).starts_with("limit")
    })
}

/// One line, at most 200 characters: CLI output may contain account details, so it is never
/// stored in full.
fn short_error(message: &str) -> String {
    let line = message.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() <= MAX_ERROR_LEN {
        return line;
    }
    line.chars().take(MAX_ERROR_LEN - 1).chain(std::iter::once('…')).collect()
}

/// The `--output-format json` result object; if other output is mixed in, the last JSON line.
fn parse_claude_result_json(stdout: &str) -> Option<Map<String, Value>> {
    let lines = stdout.lines().rev().map(str::trim).filter(|l| l.starts_with('{') || l.starts_with('['));
    std::iter::once(stdout).chain(lines).find_map(|candidate| match serde_json::from_str::<Value>(candidate).ok()? {
        Value::Object(m) => Some(m),
        Value::Array(items) => items.into_iter().rev().find_map(|v| match v {
            Value::Object(m) if m.get("type").and_then(Value::as_str) == Some("result") => Some(m),
            _ => None,
        }),
        _ => None,
    })
}

fn rate_limited_error() -> UsageError {
    UsageError::new(codes::RATE_LIMITED, "claude usage is rate limited")
}

fn unsupported_cli_error() -> UsageError {
    UsageError::new(
        codes::UNSUPPORTED_CLI,
        "this claude CLI version handles /usage as a regular prompt; update Claude Code",
    )
}

/// `read_local` re-reads `.claude.json`, which a successful `/usage` call has just updated.
fn parse_claude_output(out: &CliOutput, started_at: i64, read_local: impl FnOnce() -> Option<ClaudeLocal>) -> Result<ClaudeUsage, UsageError> {
    let Some(json) = parse_claude_result_json(&out.stdout) else {
        if mentions_rate_limit(&out.stderr) || mentions_rate_limit(&out.stdout) {
            return Err(rate_limited_error());
        }
        if out.stdout.trim().is_empty() || !out.status.success() {
            return Err(UsageError::new(codes::CLI_ERROR, out.exit_message("claude usage")));
        }
        return Err(UsageError::new(codes::PARSE_ERROR, "claude usage returned invalid JSON"));
    };
    let turns = num(json.get("num_turns"));
    let cost = json.get("total_cost_usd").filter(|v| !v.is_null());
    // Tokens were spent: /usage went to the model as a prompt. Checked before anything else.
    if turns.is_some_and(|t| t > 0.0) || num(cost).is_some_and(|c| c > 0.0) {
        return Err(unsupported_cli_error());
    }
    let text = json.get("result").and_then(Value::as_str).unwrap_or("");
    let limited = || {
        num(json.get("api_error_status")) == Some(429.0) || mentions_rate_limit(text) || mentions_rate_limit(&out.stderr)
    };
    if json.get("is_error") == Some(&Value::Bool(true)) {
        if limited() {
            return Err(rate_limited_error());
        }
        let detail = [text, out.stderr.as_str()].into_iter().find(|s| !s.is_empty()).map(str::to_string);
        let detail = detail.unwrap_or_else(|| format!("code {}", exit_code_text(Some(out.status))));
        return Err(UsageError::new(codes::CLI_ERROR, short_error(&format!("claude usage failed: {detail}"))));
    }
    // Not proven free (e.g. the field is missing): block it too rather than repeat it.
    if turns != Some(0.0) || (cost.is_some() && num(cost) != Some(0.0)) {
        return Err(unsupported_cli_error());
    }

    let mut windows = parse_claude_usage_text(text);
    // A failed reply is no success, however fresh the local cache is.
    if windows.is_empty() {
        if limited() {
            return Err(rate_limited_error());
        }
        if text.to_lowercase().contains("failed to load usage data") {
            return Err(UsageError::new(codes::CLI_ERROR, short_error(&format!("claude usage failed: {text}"))));
        }
    }
    let now = now_ms() as f64;
    let just_updated = |l: &ClaudeLocal| l.fetched_at >= started_at as f64 - 5000.0 && l.fetched_at <= now + CLOCK_SKEW_MS;
    if let Some(l) = read_local().filter(just_updated) {
        // Per window: the precise local value wins, the text fills in what the file lacks.
        windows.extend(l.windows);
        return Ok(ClaudeUsage { windows, sampled_at: l.fetched_at.min(now), approximate: false });
    }
    if windows.is_empty() {
        return Err(UsageError::new(codes::NO_DATA, "claude usage returned no limits"));
    }
    // The exact observation time is unknown; the start time lets a hook write made meanwhile win.
    Ok(ClaudeUsage { windows, sampled_at: started_at as f64, approximate: true })
}

/// `claude` reads `.claude/settings.json`, `.mcp.json`… from its working directory, so it runs in
/// an empty folder of ours instead of the shared temp folder.
fn claude_work_dir(cache_dir: &Path) -> PathBuf {
    let dir = cache_dir.join("claude-cli");
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    match builder.create(&dir) {
        Ok(()) => dir,
        Err(_) => home_dir(),
    }
}

/// `AI_USAGE_HOME`, which the child `claude` must be confined to as well.
fn isolated_home() -> Option<PathBuf> {
    env::var_os("AI_USAGE_HOME").filter(|h| !h.is_empty()).map(PathBuf::from)
}

fn claude_command(bin: &Path, args: &[&str], work_dir: &Path, home: Option<&Path>) -> (Command, bool) {
    let (mut cmd, via_shell) = make_command(bin, args);
    cmd.current_dir(work_dir);
    // Our own status-line hook must not write the cache from inside this call.
    cmd.env("AI_USAGE_BAR_NO_HOOK", "1");
    // Started from a terminal inside Claude Code: do not get refused as a nested session.
    cmd.env_remove("CLAUDECODE");
    // Isolated runs must not query or touch the real user's account.
    if let Some(home) = home {
        cmd.env("HOME", home).env("CLAUDE_CONFIG_DIR", home.join(".claude"));
        if cfg!(windows) {
            cmd.env("USERPROFILE", home);
        }
    }
    (cmd, via_shell)
}

/// `claude --version` output → (major, minor, patch).
fn parse_claude_version(text: &str) -> Option<[u64; 3]> {
    fn leading(s: &str) -> Option<[u64; 3]> {
        let mut parts = s.splitn(3, '.');
        let major = parts.next()?.parse().ok()?;
        let minor = parts.next()?.parse().ok()?;
        let rest = parts.next()?;
        let end = rest.find(|c: char| !c.is_ascii_digit()).unwrap_or(rest.len());
        Some([major, minor, rest[..end].parse().ok()?])
    }
    let tagged = text.lines().filter(|l| l.contains("(Claude Code)")).find_map(|l| l.split_whitespace().find_map(leading));
    let first = text.trim_start();
    tagged.or_else(|| leading(first.strip_prefix('v').unwrap_or(first)))
}

/// Version check without a model call. `None` when unknown (the result checks still apply).
fn probe_claude_version(bin: &Path, work_dir: &Path, home: Option<&Path>) -> Option<[u64; 3]> {
    let command = claude_command(bin, &["--version"], work_dir, home);
    let out = run_cli(bin, command, "claude version", CLAUDE_VERSION_TIMEOUT).ok()?;
    out.status.success().then(|| parse_claude_version(&out.stdout)).flatten()
}

fn claude_too_old(version: Option<[u64; 3]>) -> bool {
    version.is_some_and(|v| v < MIN_CLAUDE_USAGE_VERSION)
}

fn fetch_claude_with(
    bin: &Path,
    timeout: Duration,
    config_file: &Path,
    work_dir: &Path,
    home: Option<&Path>,
    // The version if it was already checked (`Some(None)`: unknown); `None` checks it here.
    version: Option<Option<[u64; 3]>>,
    // `AI_USAGE_CLAUDE_CONFIG_FILE` was given: read that file alone.
    explicit_config: bool,
) -> Result<ClaudeUsage, UsageError> {
    if claude_too_old(version.unwrap_or_else(|| probe_claude_version(bin, work_dir, home))) {
        return Err(unsupported_cli_error());
    }
    let started_at = now_ms();
    let command = claude_command(bin, &["-p", "/usage", "--output-format", "json", "--no-session-persistence"], work_dir, home);
    let out = run_cli(bin, command, "claude usage", timeout)?;
    parse_claude_output(&out, started_at, || {
        // An isolated CLI writes inside its CLAUDE_CONFIG_DIR.
        let isolated = home.filter(|_| !explicit_config).and_then(|h| read_claude_local(&h.join(".claude").join(".claude.json"), true));
        let shared = read_claude_local(config_file, true);
        [shared, isolated].into_iter().flatten().max_by(|a, b| a.fetched_at.total_cmp(&b.fetched_at))
    })
}

/// Asks the official CLI for the current usage once. No model tokens are spent; a CLI version
/// that would spend them is reported as `unsupported_cli`.
/// `version` is what `--version` already said (`None`: unknown); it is not asked again.
pub fn fetch_claude(bin: &Path, timeout: Duration, version: Option<[u64; 3]>) -> Result<ClaudeUsage, UsageError> {
    let explicit = env::var_os("AI_USAGE_CLAUDE_CONFIG_FILE").is_some_and(|v| !v.is_empty());
    let work_dir = claude_work_dir(&cache_dir());
    fetch_claude_with(bin, timeout, &claude_config_file(), &work_dir, isolated_home().as_deref(), Some(version), explicit)
}

/// Where newly observed Claude windows come from (`sourceType` in lib/providers.js; the hook's
/// own rules live only there).
#[derive(Debug, Clone, Copy, PartialEq)]
enum Observed {
    /// Asked the server directly: lower values count too, but later observations are kept.
    Cli { approximate: bool },
    /// `.claude.json`: only when clearly newer than everything already known.
    Local,
}

/// Merges observed windows into the cache content. `None` when nothing was accepted, so
/// `fetchedAt` is never advanced without new data. Unknown fields are kept.
fn merge_claude_windows(prev: &Map<String, Value>, incoming: &ClaudeWindows, now: f64, sampled_at: f64, from: Observed) -> Option<Map<String, Value>> {
    let observed_at = if sampled_at > MIN_VALID_TS { sampled_at } else { now };
    let sane = |ts: Option<f64>| ts.filter(|t| *t <= now + CLOCK_SKEW_MS).unwrap_or(0.0);
    let last_fetched = sane(num(prev.get("fetchedAt")));
    let seen_at = |w: &Value| match num(w.get("sampledAt")) {
        Some(ts) => sane(Some(ts)),
        None => last_fetched,
    };

    let mut providers = prev.get("providers").and_then(Value::as_object).cloned().unwrap_or_default();
    let mut claude = providers.get("claude").and_then(Value::as_object).cloned().unwrap_or_default();
    let mut windows = claude.get("windows").and_then(Value::as_object).cloned().unwrap_or_default();
    windows.retain(|_, w| w.is_object());

    if from == Observed::Local {
        let latest = windows.values().map(seen_at).fold(last_fetched, f64::max);
        if observed_at > now + CLOCK_SKEW_MS || observed_at < latest + LOCAL_NEWER_MARGIN_MS {
            return None;
        }
    }

    let mut accepted = false;
    for (name, w) in incoming {
        let mut resets_at = w.resets_at;
        // The previous reading, if it is still valid (not past its reset time).
        let live = windows.get(name).filter(|old| {
            num(old.get("used")).is_some() && normalize_ts(old.get("resetsAt")).is_none_or(|r| r > now)
        });
        match from {
            Observed::Cli { approximate } => {
                if live.is_some_and(|old| seen_at(old) > observed_at) {
                    continue;
                }
                if resets_at.is_none() && (approximate || w.used > 0.0) {
                    resets_at = live.and_then(|old| normalize_ts(old.get("resetsAt")));
                }
            }
            // Already over, or a value without a reset time that would replace a real reading.
            Observed::Local if resets_at.map_or(live.is_some(), |r| r <= now) => continue,
            Observed::Local => {}
        }
        windows.insert(
            name.clone(),
            json!({ "used": w.used, "resetsAt": ts_value(resets_at), "sampledAt": ts_value(Some(observed_at)) }),
        );
        accepted = true;
    }
    if !accepted {
        return None;
    }
    claude.insert("windows".into(), Value::Object(windows));
    providers.insert("claude".into(), Value::Object(claude));
    let mut next = prev.clone();
    next.insert("fetchedAt".into(), ts_value(Some(last_fetched.max(observed_at))));
    if from != Observed::Local {
        next.insert("error".into(), Value::Null);
        next.insert("errorCode".into(), Value::Null);
        // Only a real CLI run proves it is installed.
        next.insert("notInstalled".into(), json!(false));
    }
    next.insert("providers".into(), Value::Object(providers));
    Some(next)
}

/// Copies a newer `.claude.json` reading into `claude.json`. Returns whether it changed.
fn sync_claude_local(dir: &Path, local: &ClaudeLocal) -> io::Result<bool> {
    let file = cache_file_in(dir, "claude");
    let merge = || {
        let cur = match read_cache(&file) {
            CacheRead::Valid(m) => m,
            CacheRead::Missing => Map::new(),
            CacheRead::Corrupt(_) => return None,
        };
        merge_claude_windows(&cur, &local.windows, now_ms() as f64, local.fetched_at, Observed::Local)
    };
    // Usually nothing is newer: find out without the lock first.
    if merge().is_none() {
        return Ok(false);
    }
    let Some(_guard) = try_acquire_lock(&lock_file_in(dir, "claude"), LOCK_TTL)? else { return Ok(false) };
    let Some(next) = merge() else { return Ok(false) };
    write_json_atomic(&file, &Value::Object(next))?;
    Ok(true)
}

/// Identifies the installed CLI build so an update lifts the block. Must equal `binSignature` in
/// lib/providers.js: apps that disagree would each try the blocked CLI again and spend tokens.
fn bin_signature(bin: &Path) -> Option<String> {
    let real = fs::canonicalize(bin).ok()?;
    let meta = fs::metadata(&real).ok()?;
    let mtime = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
    // Node's stat.mtimeMs: seconds * 1000 + nanoseconds / 1e6, as a double.
    let mtime_ms = mtime.as_secs() as f64 * 1000.0 + f64::from(mtime.subsec_nanos()) / 1e6;
    let real = real.to_string_lossy();
    let real = real.strip_prefix(r"\\?\").unwrap_or(&real);
    let digest = Sha256::digest(format!("{real}|{mtime_ms}|{}", meta.len()).as_bytes());
    Some(digest.iter().take(8).map(|b| format!("{b:02x}")).collect())
}

/// [`bin_signature`] plus `@x.y.z` when the version is known: a wrapper or Volta shim keeps the
/// same file across upgrades. Same format as `binSignature` in lib/providers.js.
fn cli_signature(bin: &Path, version: Option<[u64; 3]>) -> Option<String> {
    let file = bin_signature(bin)?;
    Some(match version {
        Some([a, b, c]) => format!("{file}@{a}.{b}.{c}"),
        None => file,
    })
}

/// Whether `sig` is on the block list. Without a version this time, any entry of the same file counts.
fn sig_listed(sigs: &[String], sig: &str) -> bool {
    sigs.iter().any(|s| s == sig || (!sig.contains('@') && s.strip_prefix(sig).is_some_and(|rest| rest.starts_with('@'))))
}

fn claude_gate_file(dir: &Path) -> PathBuf {
    dir.join("claude-gate.json")
}

fn read_claude_gate(dir: &Path) -> Map<String, Value> {
    match read_cache(&claude_gate_file(dir)) {
        CacheRead::Valid(m) => m,
        _ => Map::new(),
    }
}

/// Fields missing from `claude.json` (corrupt, or recreated by the hook) fall back to the gate file;
/// the blocked CLI lists of both files are combined.
fn with_claude_gate(dir: &Path, data: Map<String, Value>) -> Map<String, Value> {
    let mut m = read_claude_gate(dir);
    let sigs = blocked_sigs(&[&m, &data]);
    m.extend(data);
    if !sigs.is_empty() {
        m.insert("unsupportedCli".into(), Value::Bool(true));
        m.insert("unsupportedCliSigs".into(), json!(sigs));
        m.insert("unsupportedCliSig".into(), Value::Null);
    }
    m
}

/// Builds of `claude` that spent tokens, oldest first. The former single `unsupportedCliSig` field
/// is read too.
fn blocked_sigs(records: &[&Map<String, Value>]) -> Vec<String> {
    let mut sigs: Vec<String> = Vec::new();
    for r in records {
        let list = r.get("unsupportedCliSigs").and_then(Value::as_array).into_iter().flatten();
        for sig in r.get("unsupportedCliSig").into_iter().chain(list).filter_map(Value::as_str) {
            if !sig.is_empty() && !sigs.iter().any(|s| s == sig) {
                sigs.push(sig.to_string());
            }
        }
    }
    sigs.split_off(sigs.len().saturating_sub(CLAUDE_MAX_BLOCKED_SIGS))
}

/// Merges `patch` into the gate file (a 429 must not erase an unsupported-CLI block). Best effort.
fn save_claude_gate(dir: &Path, patch: &[(&'static str, Value)]) {
    let next = merged(&read_claude_gate(dir), patch.to_vec());
    let saved = serde_json::to_vec_pretty(&next)
        .map_err(io::Error::other)
        .and_then(|body| write_atomic(&claude_gate_file(dir), &body, Some(0o600)));
    if let Err(e) = saved {
        eprintln!("quotarings: could not write claude-gate.json: {e}");
    }
}

fn is_unsupported_cli(m: &Map<String, Value>) -> bool {
    m.get("unsupportedCli") == Some(&Value::Bool(true))
}

/// A pause caused by an old build. With no CLI at all there is nothing to wait for.
fn unsupported_pause(m: &Map<String, Value>) -> bool {
    match str_field(m, "backoffCode") {
        Some(code) => code == codes::UNSUPPORTED_CLI,
        None => is_unsupported_cli(m),
    }
}

/// Whether polling is blocked because the CLI would spend tokens (for display; the binary itself
/// is compared when refreshing). `cliSig` is the CLI used by the last query.
fn claude_blocked(gated: &Map<String, Value>, now: f64) -> bool {
    // `cliSig: null` means there was no CLI to run at the last check (absent means not known yet).
    let no_cli = gated.get("notInstalled") == Some(&Value::Bool(true)) || gated.get("cliSig") == Some(&Value::Null);
    if !is_unsupported_cli(gated) || no_cli {
        return false;
    }
    let sigs = blocked_sigs(&[gated]);
    if sigs.is_empty() {
        return num(gated.get("backoffUntil")).is_some_and(|u| u > now);
    }
    str_field(gated, "cliSig").is_none_or(|cur| sig_listed(&sigs, &cur))
}

#[derive(Debug, PartialEq)]
enum Gate {
    Run,
    /// Automatic polling is resting.
    Skip,
    /// Forced, but this very CLI spent tokens recently: report the same error without running it.
    Replay,
}

/// Whether automatic polling is still resting. Absurdly distant values are ignored.
fn backoff_waiting(prev: &Map<String, Value>, now: i64) -> bool {
    let max_until = (now + CLAUDE_UNSUPPORTED_BACKOFF_MS) as f64 + CLOCK_SKEW_MS;
    num(prev.get("backoffUntil")).is_some_and(|u| u > now as f64 && u <= max_until)
}

/// Whether the blocked CLI's version was checked within the interval and its file is unchanged,
/// so that not even `--version` needs to run.
fn blocked_probe_fresh(data: &Map<String, Value>, bin: Option<&Path>, now: i64, refresh_ms: i64) -> bool {
    let at = int_field(data, "versionCheckedAt");
    let Some(bin) = bin else { return false };
    if !is_unsupported_cli(data) || data.get("notInstalled") == Some(&Value::Bool(true)) {
        return false;
    }
    if at <= 0 || now < at || now - at >= refresh_ms {
        return false;
    }
    str_field(data, "cliSig").is_some_and(|cli| {
        sig_listed(&blocked_sigs(&[data]), &cli) && cli.split('@').next() == bin_signature(bin).as_deref()
    })
}

/// `sig` identifies the CLI about to run. A build that is not on the block list (an upgrade) still
/// honours the 429 / timeout back-off.
fn claude_gate(prev: &Map<String, Value>, sig: Option<&str>, force: bool, now: i64) -> Gate {
    let waiting = backoff_waiting(prev, now);
    if is_unsupported_cli(prev) {
        let sigs = blocked_sigs(&[prev]);
        let blocked = if sigs.is_empty() { waiting } else { sig.is_some_and(|s| sig_listed(&sigs, s)) };
        if blocked {
            // A missing back-off was cleared by another CLI's success: still do not run this one.
            let cleared = prev.get("backoffUntil").is_none_or(Value::is_null);
            return match force {
                false => Gate::Skip, // never retried automatically until the CLI changes
                true if waiting || cleared => Gate::Replay,
                // Nor does the expiry of a 429 / timeout pause that another CLI left behind.
                true if str_field(prev, "backoffCode").is_some_and(|c| c != codes::UNSUPPORTED_CLI) => Gate::Replay,
                true => Gate::Run,
            };
        }
    }
    // A pause left by an old build does not hold back an upgrade; 429 / timeout pauses hold everyone.
    let sigs = blocked_sigs(&[prev]);
    let upgraded = str_field(prev, "backoffCode").as_deref() == Some(codes::UNSUPPORTED_CLI)
        && !sigs.is_empty()
        && sig.is_some_and(|s| !sig_listed(&sigs, s));
    if waiting && !force && !upgraded {
        Gate::Skip
    } else {
        Gate::Run
    }
}

/// `prior` is the list of already blocked builds.
fn claude_backoff_fields(code: &str, sig: Option<&str>, mut prior: Vec<String>, now: i64) -> Vec<(&'static str, Value)> {
    match code {
        codes::UNSUPPORTED_CLI => {
            if let Some(sig) = sig {
                prior.retain(|s| s != sig);
                prior.push(sig.to_string());
                prior.drain(..prior.len().saturating_sub(CLAUDE_MAX_BLOCKED_SIGS));
            }
            vec![
                ("unsupportedCli", json!(true)),
                ("unsupportedCliSigs", json!(prior)),
                ("unsupportedCliSig", Value::Null),
                ("backoffUntil", json!(now + CLAUDE_UNSUPPORTED_BACKOFF_MS)),
                ("backoffCode", json!(code)),
            ]
        }
        codes::RATE_LIMITED => vec![("backoffUntil", json!(now + CLAUDE_RATE_LIMIT_BACKOFF_MS)), ("backoffCode", json!(code))],
        codes::TIMEOUT => vec![("backoffUntil", json!(now + CLAUDE_TIMEOUT_BACKOFF_MS)), ("backoffCode", json!(code))],
        _ => vec![],
    }
}

/// Claims for unreadable cache files, which cannot record them: keeps the interval and back-off
/// at least within this process.
static MEMORY_CLAIMS: Mutex<BTreeMap<PathBuf, Map<String, Value>>> = Mutex::new(BTreeMap::new());

fn memory_claims() -> std::sync::MutexGuard<'static, BTreeMap<PathBuf, Map<String, Value>>> {
    MEMORY_CLAIMS.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Keeps a private copy of an unreadable cache file before real data replaces it.
fn backup_corrupt(file: &Path) -> io::Result<()> {
    let backup = file.with_extension("json.corrupt");
    fs::copy(file, &backup)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&backup, fs::Permissions::from_mode(0o600))?;
    }
    Ok(())
}

/// [`refresh_source_in`] for Claude. Differences: the hook writes the same file, so results are
/// merged per window; `cli_poll: false` means the CLI is only run when forced; and failures that
/// could cost tokens or hit rate limits pause automatic polling (also recorded in
/// `claude-gate.json`).
pub fn refresh_claude_in<F>(
    dir: &Path,
    opts: RefreshOpts,
    cli_poll: bool,
    local: Option<&ClaudeLocal>,
    bin: Option<&Path>,
    fetch: F,
) -> Result<bool, UsageError>
where
    F: FnOnce(&Path, Option<[u64; 3]>) -> Result<ClaudeUsage, UsageError>,
{
    // Supplementary data: a failure here must not stop the CLI query.
    let synced = local.is_some_and(|l| sync_claude_local(dir, l).unwrap_or(false));
    if !cli_poll && !opts.force {
        return Ok(synced);
    }
    let file = cache_file_in(dir, "claude");
    let lock = lock_file_in(dir, "claude");
    let claim_wait = if opts.force { Duration::from_secs(3) } else { Duration::ZERO };

    let started_at;
    let my_gen;
    let replay;
    // The version probe spawns a process, so it happens before the lock (the hook waits only 2 s).
    if !opts.force {
        let seen = match read_cache(&file) {
            CacheRead::Valid(m) => m,
            CacheRead::Missing => Map::new(),
            CacheRead::Corrupt(_) => memory_claims().get(&file).cloned().unwrap_or_default(),
        };
        let seen = with_claude_gate(dir, seen);
        let last = int_field(&seen, "checkedAt");
        let now = now_ms();
        if last > 0 && now >= last && now - last < opts.refresh_ms {
            return Ok(synced);
        }
        // No process at all during a 429 / timeout pause; an old build's pause must still notice upgrades.
        if backoff_waiting(&seen, now) && !unsupported_pause(&seen) {
            return Ok(synced);
        }
        if blocked_probe_fresh(&seen, bin, now, opts.refresh_ms) {
            return Ok(synced);
        }
    }
    let version = bin.and_then(|b| probe_claude_version(b, &claude_work_dir(dir), isolated_home().as_deref()));
    let sig = bin.and_then(|b| cli_signature(b, version));
    {
        let Some(_guard) = acquire_lock(&lock, LOCK_TTL, claim_wait).map_err(UsageError::write)? else {
            return Ok(synced);
        };
        let (prev, corrupt) = match read_cache(&file) {
            CacheRead::Valid(m) => (m, false),
            CacheRead::Missing => (Map::new(), false),
            CacheRead::Corrupt(_) => (memory_claims().get(&file).cloned().unwrap_or_default(), true),
        };
        // What `claude.json` itself holds, without the gate file fields.
        let stored = (!corrupt).then(|| prev.clone());
        let prev = with_claude_gate(dir, prev);
        started_at = now_ms();
        let last = int_field(&prev, "checkedAt");
        if !opts.force && last > 0 && started_at >= last && started_at - last < opts.refresh_ms {
            return Ok(synced);
        }
        // Without a CLI nothing can run, so "not installed" is recorded right away.
        let gate = if bin.is_none() && unsupported_pause(&prev) {
            Gate::Run
        } else {
            claude_gate(&prev, sig.as_deref(), opts.force, started_at)
        };
        replay = match gate {
            Gate::Skip => {
                let Some(sig) = sig.as_ref().filter(|s| sig_listed(&blocked_sigs(&[&prev]), s)) else {
                    return Ok(synced);
                };
                // A blocked build: show `blocked` / installed at once and note when it was checked.
                let patch = vec![("cliSig", json!(sig)), ("notInstalled", json!(false)), ("versionCheckedAt", json!(started_at))];
                let Some(stored) = stored else {
                    let mut claims = memory_claims();
                    let claim = claims.entry(file).or_default();
                    claim.extend(patch.into_iter().map(|(k, v)| (k.to_string(), v)));
                    return Ok(synced);
                };
                let changed = stored.is_empty()
                    || str_field(&stored, "cliSig").as_ref() != Some(sig)
                    || stored.get("notInstalled") == Some(&Value::Bool(true));
                write_json_atomic(&file, &merged(&stored, patch)).map_err(UsageError::write)?;
                return Ok(changed || synced);
            }
            Gate::Replay => true,
            Gate::Run => false,
        };
        my_gen = gen_field(&prev, "claimGen").max(gen_field(&prev, "fetchedGen")) + 1;
        let claim = merged(
            &prev,
            vec![("checkedAt", json!(started_at)), ("claimGen", json!(my_gen)), ("cliSig", json!(sig))],
        );
        match claim {
            Value::Object(m) if corrupt => {
                memory_claims().insert(file.clone(), m);
            }
            claim => write_json_atomic(&file, &claim).map_err(UsageError::write)?,
        }
    }

    // The lock is not held here: the hook must be able to write while the CLI runs.
    let result = match bin {
        _ if replay => Err(unsupported_cli_error()),
        None => Err(UsageError::new(codes::NOT_INSTALLED, "claude not found")),
        Some(_) if claude_too_old(version) => Err(unsupported_cli_error()),
        Some(b) => fetch(b, version),
    };

    let Some(_guard) = acquire_lock(&lock, LOCK_TTL, Duration::from_secs(5)).map_err(UsageError::write)? else {
        return Err(UsageError::new(codes::WRITE_ERROR, "could not lock claude.lock to save results"));
    };
    let now = now_ms();
    let read = read_cache(&file);
    let known = match &read {
        CacheRead::Valid(m) => m.clone(),
        CacheRead::Missing => Map::new(),
        CacheRead::Corrupt(_) => memory_claims().get(&file).cloned().unwrap_or_default(),
    };
    let mut blocked = blocked_sigs(&[&with_claude_gate(dir, known)]);
    let backoff = match &result {
        Err(e) if !replay => claude_backoff_fields(e.code, sig.as_deref(), blocked.clone(), now),
        _ => vec![],
    };
    if !backoff.is_empty() {
        save_claude_gate(dir, &backoff);
    }
    let cur = match read {
        CacheRead::Valid(m) => m,
        CacheRead::Missing => Map::new(),
        CacheRead::Corrupt(msg) => {
            if result.is_err() {
                eprintln!("quotarings: {} unreadable, leaving it untouched: {msg}", file.display());
                let mut claims = memory_claims();
                let claim = claims.entry(file).or_default();
                claim.insert("checkedAt".into(), json!(now));
                claim.insert("claimGen".into(), json!(my_gen));
                claim.extend(backoff.into_iter().map(|(k, v)| (k.to_string(), v)));
                return Ok(true);
            }
            backup_corrupt(&file).map_err(UsageError::write)?;
            Map::new()
        }
    };
    memory_claims().remove(&file);

    let checked_at = json!(now.max(int_field(&cur, "checkedAt")));
    let superseded = gen_field(&cur, "fetchedGen") > my_gen; // claimed after us, finished before us
    let next = match result {
        _ if superseded => return Ok(true),
        Ok(usage) => {
            // Only the file that succeeded leaves the block list (all its `@version` entries).
            let base = sig.as_deref().and_then(|s| s.split('@').next());
            blocked.retain(|s| s.split('@').next() != base);
            let gate = vec![
                ("unsupportedCli", json!(!blocked.is_empty())),
                ("unsupportedCliSigs", json!(blocked)),
                ("unsupportedCliSig", Value::Null),
            ];
            let _ = fs::remove_file(claude_gate_file(dir));
            if !blocked.is_empty() {
                save_claude_gate(dir, &gate);
            }
            let from = Observed::Cli { approximate: usage.approximate };
            let base = merge_claude_windows(&cur, &usage.windows, now as f64, usage.sampled_at, from);
            let next = merged(
                base.as_ref().unwrap_or(&cur),
                vec![
                    ("checkedAt", checked_at),
                    ("claimGen", json!(gen_field(&cur, "claimGen").max(my_gen))),
                    ("fetchedGen", json!(my_gen)),
                    ("error", Value::Null),
                    ("errorCode", Value::Null),
                    ("notInstalled", json!(false)),
                    ("backoffUntil", Value::Null),
                    ("backoffCode", Value::Null),
                ],
            );
            match next {
                Value::Object(m) => merged(&m, gate),
                other => other,
            }
        }
        // The hook delivered a value meanwhile: keep it, but the pause must still be recorded.
        Err(_) if int_field(&cur, "fetchedAt") > started_at => {
            if backoff.is_empty() {
                return Ok(true);
            }
            merged(&cur, [vec![("checkedAt", checked_at)], backoff].concat())
        }
        Err(e) => {
            let not_installed = e.code == codes::NOT_INSTALLED;
            let (error, code) = if not_installed {
                (Value::Null, Value::Null)
            } else {
                (json!(short_error(&e.message)), json!(e.code))
            };
            let fields = vec![
                ("checkedAt", checked_at),
                ("error", error),
                ("errorCode", code),
                ("notInstalled", json!(not_installed)),
            ];
            merged(&cur, [backoff, fields].concat())
        }
    };
    write_json_atomic(&file, &next).map_err(UsageError::write)?;
    Ok(true)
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
        return Ok(false); // claude.json has other writers too: see refresh_claude_in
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
            backup_corrupt(&file).map_err(UsageError::write)?;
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
                ("error", json!(short_error(&e.message))),
                ("errorCode", json!(e.code)),
                ("notInstalled", json!(false)),
            ],
        ),
    };
    write_json_atomic(&file, &next).map_err(UsageError::write)?;
    Ok(true)
}

/// `claude_cli_poll` only matters for `"claude"` (see [`refresh_claude_in`]).
pub fn refresh_source(source: &str, force: bool, refresh_ms: i64, claude_cli_poll: bool) -> Result<bool, UsageError> {
    let dir = cache_dir();
    let opts = RefreshOpts { force, refresh_ms };
    match source {
        "claude" => {
            let local = read_claude_local(&claude_config_file(), false);
            let bin = if claude_cli_poll || force { resolve_bin("claude") } else { None };
            refresh_claude_in(&dir, opts, claude_cli_poll, local.as_ref(), bin.as_deref(), |b, v| fetch_claude(b, CLAUDE_TIMEOUT, v))
        }
        "codex" => refresh_source_in(&dir, source, opts, || match resolve_bin("codex") {
            None => Outcome::NotInstalled,
            Some(bin) => fetch_codex(&bin, CODEX_TIMEOUT).into(),
        }),
        "agy" => refresh_source_in(&dir, source, opts, || match resolve_bin("agy") {
            None => Outcome::NotInstalled,
            Some(bin) => fetch_agy(&bin, AGY_TIMEOUT).into(),
        }),
        _ => Ok(false),
    }
}

/// Refreshes every source in parallel. `force` applies to Codex and Antigravity only: Claude
/// always keeps its own interval and back-off (429, CLI versions that would spend tokens), the
/// same way `bin/ai-usage.js` treats a plain refresh.
pub fn refresh_all(force: bool, refresh_ms: i64, claude_cli_poll: bool) -> UsageSnapshot {
    let handles: Vec<_> = SOURCES
        .into_iter()
        .map(|s| {
            let (force, refresh_ms) = if s == "claude" { (false, CLAUDE_REFRESH_MS) } else { (force, refresh_ms) };
            (s, thread::spawn(move || refresh_source(s, force, refresh_ms, claude_cli_poll)))
        })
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
        let snap = load_all_in(d.path(), now, None);
        let codex = &snap.providers["codex"];
        assert!(codex.windows["5h"].stale);
        assert_eq!(codex.windows["5h"].used, None);
        assert_eq!(codex.windows["weekly"].used, Some(100.0));
        assert_eq!(codex.plan.as_deref(), Some("plus"));
        assert_eq!(snap.sources["codex"].error_code.as_deref(), Some("timeout"));
        assert_eq!(snap.sources["agy"].error_code.as_deref(), Some(codes::PARSE_ERROR));
        assert_eq!(snap.sources["claude"], SourceMeta { fetched_at: None, checked_at: None, error: None, error_code: None, not_installed: false, blocked: false });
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

    // ---------- Claude ----------

    const HOUR: i64 = 3_600_000;

    fn iso(ms: i64) -> String {
        DateTime::from_timestamp_millis(ms).unwrap().to_rfc3339()
    }

    /// Like the real file: account details and amounts sit next to the numbers we want.
    fn claude_config(fetched_at: i64) -> Value {
        json!({
            "oauthAccount": { "accountUuid": "SECRET-UUID", "emailAddress": "secret@example.com" },
            "cachedUsageUtilization": {
                "fetchedAtMs": fetched_at,
                "accountUuid": "SECRET-UUID",
                "utilization": {
                    "five_hour": { "utilization": 21, "resets_at": iso(now_ms() + 2 * HOUR), "limit_dollars": 999 },
                    "seven_day": { "utilization": 43, "utilization_precise": 43.4, "resets_at": iso(now_ms() + 50 * HOUR) },
                    "seven_day_opus": { "utilization": 77, "resets_at": null },
                    "extra_usage": { "used_credits": 12345 }
                }
            }
        })
    }

    fn local_of(config: &Value) -> Option<ClaudeLocal> {
        extract_claude_local(config.to_string().as_bytes())
    }

    fn usage(used: f64) -> ClaudeUsage {
        let windows = [("5h".to_string(), ClaudeWindow { used, resets_at: None })].into();
        ClaudeUsage { windows, sampled_at: now_ms() as f64, approximate: true }
    }

    fn claude_opts(force: bool) -> RefreshOpts {
        RefreshOpts { force, refresh_ms: CLAUDE_REFRESH_MS }
    }

    /// Makes the last check look older than the polling interval.
    fn expire_interval(file: &Path) {
        let mut v = read_json(file);
        v["checkedAt"] = json!(now_ms() - 6 * 60_000);
        if v.get("versionCheckedAt").is_some() {
            v["versionCheckedAt"] = v["checkedAt"].clone();
        }
        fs::write(file, v.to_string()).unwrap();
    }

    #[test]
    fn claude_config_paths_follow_env() {
        let home = Path::new("/h");
        let paths = |vars: &[(&str, &str)]| {
            claude_config_paths(|k| vars.iter().find(|(n, _)| *n == k).map(|(_, v)| OsString::from(v)), home)
        };
        let expect = |dir: &str, file: &str| (PathBuf::from(dir), PathBuf::from(file));
        assert_eq!(paths(&[]), (home.join(".claude"), home.join(".claude.json")));
        assert_eq!(paths(&[("CLAUDE_CONFIG_DIR", "")]).0, home.join(".claude"));
        let custom = Path::new("/cfg");
        assert_eq!(paths(&[("CLAUDE_CONFIG_DIR", "/cfg")]), (custom.to_path_buf(), custom.join(".claude.json")));
        assert_eq!(
            paths(&[("CLAUDE_CONFIG_DIR", "/cfg"), ("AI_USAGE_HOME", "/h")]),
            (home.join(".claude"), home.join(".claude.json")),
            "isolation wins"
        );
        assert_eq!(paths(&[("CLAUDE_CONFIG_DIR", "/cfg"), ("AI_USAGE_CLAUDE_CONFIG_FILE", "/t/x.json")]), expect("/cfg", "/t/x.json"));
    }

    #[test]
    fn claude_local_usage_is_whitelisted_and_must_be_newer() {
        let now = now_ms();
        let local = local_of(&claude_config(now - 5000)).unwrap();
        assert_eq!(local.windows.keys().collect::<Vec<_>>(), ["5h", "weekly"]);
        assert_eq!(local.windows["weekly"].used, 43.4);
        assert!(local.windows["5h"].resets_at.unwrap() > now as f64);
        let mut no_time = claude_config(now);
        no_time["cachedUsageUtilization"]["fetchedAtMs"] = Value::Null;
        assert_eq!(local_of(&no_time), None, "unknown observation time");
        assert_eq!(local_of(&json!({ "projects": {} })), None);

        let d = TempDir::new("claude-local");
        let f = cache_file_in(d.path(), "claude");
        let measured = |at: i64| {
            json!({ "checkedAt": at, "fetchedAt": at, "claimGen": 2, "custom": 1, "providers": { "claude": { "plan": "max", "windows": {
                "5h": { "used": 50, "resetsAt": now + HOUR, "sampledAt": at } } } } })
            .to_string()
        };
        // load_all merges for display only
        fs::write(&f, measured(now - 60_000)).unwrap();
        let snap = load_all_in(d.path(), now as f64, Some(&local));
        assert_eq!(snap.providers["claude"].windows["5h"].used, Some(21.0));
        assert_eq!(snap.providers["claude"].plan.as_deref(), Some("max"));
        assert_eq!(snap.sources["claude"].fetched_at, Some(local.fetched_at));
        assert_eq!(fs::read_to_string(&f).unwrap(), measured(now - 60_000), "nothing written");
        // older than (or as old as) the cached reading, or from the future → ignored
        for (cached, observed) in [(now - 60_000, now - 600_000), (now - 5000, now - 5000), (now - 60_000, now + HOUR)] {
            fs::write(&f, measured(cached)).unwrap();
            let l = local_of(&claude_config(observed)).unwrap();
            assert_eq!(load_all_in(d.path(), now as f64, Some(&l)).providers["claude"].windows["5h"].used, Some(50.0));
            assert!(!sync_claude_local(d.path(), &l).unwrap());
        }

        // a value without a reset time never replaces a live reading
        fs::write(&f, measured(now - 60_000)).unwrap();
        let mut config = claude_config(now - 2000);
        config["cachedUsageUtilization"]["utilization"]["five_hour"]["resets_at"] = Value::Null;
        // cli_poll off: the local value is still synced, the CLI is not run
        let synced = refresh_claude_in(d.path(), claude_opts(false), false, local_of(&config).as_ref(), None, |_, _| unreachable!());
        assert!(synced.unwrap());
        let raw = fs::read_to_string(&f).unwrap();
        let v = read_json(&f);
        assert_eq!(v["providers"]["claude"]["windows"]["5h"]["used"], json!(50));
        assert_eq!(v["providers"]["claude"]["windows"]["weekly"]["used"], json!(43.4));
        assert_eq!(v["fetchedAt"], json!(now - 2000), "observation time, not now");
        assert_eq!((&v["claimGen"], &v["custom"]), (&json!(2), &json!(1)));
        for secret in ["SECRET", "secret@", "limit_dollars", "used_credits", "opus"] {
            assert!(!raw.contains(secret), "{secret} leaked");
        }
    }

    #[test]
    fn claude_cli_values_replace_older_but_not_newer_readings() {
        let now = now_ms() as f64;
        let resets = now + 7_200_000.0;
        let prev = json!({ "fetchedAt": now - 1000.0, "providers": { "claude": { "windows": {
            "5h": { "used": 80, "resetsAt": resets, "sampledAt": now - 1000.0 } } } } });
        let prev = prev.as_object().unwrap();
        let from = Observed::Cli { approximate: true };
        let m = merge_claude_windows(prev, &usage(3.0).windows, now, now, from).unwrap();
        let w = &m["providers"]["claude"]["windows"]["5h"];
        assert_eq!(w["used"], json!(3.0), "a lower value from the server counts");
        assert_eq!(w["resetsAt"], ts_value(Some(resets)), "text output keeps the known reset time");
        assert_eq!(merge_claude_windows(prev, &usage(3.0).windows, now, now - 60_000.0, from), None);
    }

    #[test]
    fn claude_refresh_respects_interval_poll_setting_and_unsupported_cli() {
        let d = TempDir::new("claude-unsupported");
        let f = cache_file_in(d.path(), "claude");
        let bin = d.path().join("claude");
        fs::write(&bin, "old version").unwrap();
        let runs = std::cell::Cell::new(0);
        let refresh = |force, poll, result: Result<ClaudeUsage, UsageError>| {
            refresh_claude_in(d.path(), claude_opts(force), poll, None, Some(&bin), |_, _| {
                runs.set(runs.get() + 1);
                result
            })
            .unwrap()
        };
        assert!(!refresh(false, false, Ok(usage(1.0))), "auto-poll off");
        assert_eq!(runs.get(), 0);
        assert!(refresh(false, true, Ok(usage(12.0))));
        assert!(!refresh(false, true, Ok(usage(13.0))), "inside the interval");
        assert_eq!(runs.get(), 1);
        assert_eq!(read_json(&f)["providers"]["claude"]["windows"]["5h"]["used"], json!(12.0));

        expire_interval(&f);
        assert!(refresh(false, true, Err(unsupported_cli_error())));
        assert_eq!(runs.get(), 2);
        let v = read_json(&f);
        assert_eq!((&v["errorCode"], &v["unsupportedCli"]), (&json!("unsupported_cli"), &json!(true)));
        assert_eq!(v["unsupportedCliSigs"], json!([bin_signature(&bin).unwrap()]));
        assert!(v["backoffUntil"].as_i64().unwrap() > now_ms() + 5 * HOUR);
        assert_eq!(v["providers"]["claude"]["windows"]["5h"]["used"], json!(12.0), "last value kept");
        assert!(load_all_in(d.path(), now_ms() as f64, None).sources["claude"].blocked);

        // blocked both automatically and by hand, even after the hook recreated claude.json
        let gate = claude_gate_file(d.path());
        assert_eq!(read_json(&gate)["unsupportedCli"], json!(true));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&gate).unwrap().permissions().mode() & 0o777, 0o600);
        }
        fs::write(&f, json!({ "checkedAt": 1, "fetchedAt": 1 }).to_string()).unwrap();
        assert!(load_all_in(d.path(), now_ms() as f64, None).sources["claude"].blocked);
        assert!(refresh(false, true, Ok(usage(1.0))), "the recreated file lacked cliSig");
        assert_eq!(read_json(&f)["cliSig"], json!(bin_signature(&bin).unwrap()));
        assert!(!refresh(false, true, Ok(usage(1.0))), "cliSig already current");
        assert!(refresh(true, true, Ok(usage(1.0))));
        assert_eq!(runs.get(), 2, "no more tokens spent");
        assert_eq!(read_json(&f)["errorCode"], json!("unsupported_cli"));

        // an updated CLI lifts the block
        expire_interval(&f);
        fs::write(&bin, "a newer version").unwrap();
        assert!(refresh(false, true, Ok(usage(34.0))));
        assert_eq!(runs.get(), 3);
        let v = read_json(&f);
        assert_eq!((&v["errorCode"], &v["unsupportedCli"], &v["backoffUntil"]), (&Value::Null, &json!(true), &Value::Null));
        assert_eq!(v["fetchedGen"], v["claimGen"]);
        // the old build stays listed, but it is not what runs now
        assert_eq!(read_json(&gate)["unsupportedCliSigs"], v["unsupportedCliSigs"]);
        assert!(!load_all_in(d.path(), now_ms() as f64, None).sources["claude"].blocked);
    }

    #[test]
    fn claude_rate_limit_backs_off_and_keeps_the_gate() {
        let d = TempDir::new("claude-429");
        let f = cache_file_in(d.path(), "claude");
        let bin = d.path().join("claude");
        fs::write(&bin, "x").unwrap();
        // an earlier block of another CLI build must survive the 429
        fs::write(claude_gate_file(d.path()), json!({ "unsupportedCli": true, "unsupportedCliSig": "old-cli", "backoffUntil": 1 }).to_string()).unwrap();
        refresh_claude_in(d.path(), claude_opts(false), true, None, Some(&bin), |_, _| Err(rate_limited_error())).unwrap();
        let v = read_json(&f);
        assert_eq!(v["errorCode"], json!("rate_limited"));
        let wait = v["backoffUntil"].as_i64().unwrap() - now_ms();
        assert!((wait - CLAUDE_RATE_LIMIT_BACKOFF_MS).abs() < 30_000, "{wait}");
        let gate = read_json(&claude_gate_file(d.path()));
        assert_eq!((&gate["unsupportedCli"], &gate["unsupportedCliSig"]), (&json!(true), &json!("old-cli")));
        assert_eq!(gate["backoffUntil"], v["backoffUntil"]);

        // resting: automatic checks wait even after the interval, a forced one runs
        fs::remove_file(claude_gate_file(d.path())).unwrap();
        fs::write(&f, json!({ "checkedAt": 1, "backoffUntil": now_ms() + 60_000 }).to_string()).unwrap();
        assert!(!refresh_claude_in(d.path(), claude_opts(false), true, None, Some(&bin), |_, _| unreachable!()).unwrap());
        assert!(refresh_claude_in(d.path(), claude_opts(true), true, None, Some(&bin), |_, _| Ok(usage(8.0))).unwrap());
        assert_eq!(read_json(&f)["backoffUntil"], Value::Null);
    }

    #[test]
    fn claude_upgraded_cli_backs_off_and_old_builds_stay_blocked() {
        let d = TempDir::new("claude-upgrade");
        let f = cache_file_in(d.path(), "claude");
        let (old, new) = (d.path().join("claude-old"), d.path().join("claude-new"));
        fs::write(&old, "old").unwrap();
        fs::write(&new, "a newer build").unwrap();
        let run = |bin: &Path, force, result: Result<ClaudeUsage, UsageError>| {
            let ran = std::cell::Cell::new(false);
            refresh_claude_in(d.path(), claude_opts(force), true, None, Some(bin), |_, _| {
                ran.set(true);
                result
            })
            .unwrap();
            ran.get()
        };
        assert!(run(&old, false, Err(unsupported_cli_error())));

        let timeout = UsageError::new(codes::TIMEOUT, "slow");
        for (error, pause) in [(rate_limited_error(), CLAUDE_RATE_LIMIT_BACKOFF_MS), (timeout, CLAUDE_TIMEOUT_BACKOFF_MS)] {
            let mut v = read_json(&f);
            v["checkedAt"] = json!(1);
            v["backoffUntil"] = json!(now_ms() - 1);
            fs::write(&f, v.to_string()).unwrap();
            assert!(run(&new, false, Err(error)));
            let wait = read_json(&f)["backoffUntil"].as_i64().unwrap() - now_ms();
            assert!((wait - pause).abs() < 30_000, "{wait}");
            assert!(!load_all_in(d.path(), now_ms() as f64, None).sources["claude"].blocked);
            expire_interval(&f);
            assert!(!run(&new, false, Ok(usage(1.0))), "resting");
        }

        assert!(run(&new, true, Ok(usage(2.0))));
        let v = read_json(&f);
        assert_eq!((&v["unsupportedCli"], &v["backoffUntil"]), (&json!(true), &Value::Null));
        assert_eq!(v["unsupportedCliSigs"], json!([bin_signature(&old).unwrap()]));
        assert_eq!(read_json(&claude_gate_file(d.path()))["unsupportedCliSigs"], v["unsupportedCliSigs"]);
        expire_interval(&f);
        assert!(!run(&old, false, Ok(usage(3.0))));
        assert!(!run(&old, true, Ok(usage(3.0))));
        assert!(load_all_in(d.path(), now_ms() as f64, None).sources["claude"].blocked);
    }

    #[test]
    fn claude_old_build_stays_blocked_and_a_removed_cli_shows_at_once() {
        let d = TempDir::new("claude-return");
        let f = cache_file_in(d.path(), "claude");
        let (old, new) = (d.path().join("claude-old"), d.path().join("claude-new"));
        fs::write(&old, "old").unwrap();
        fs::write(&new, "a newer build").unwrap();
        let run = |bin: Option<&Path>, force, result: Result<ClaudeUsage, UsageError>| {
            let ran = std::cell::Cell::new(false);
            let changed = refresh_claude_in(d.path(), claude_opts(force), true, None, bin, |_, _| {
                ran.set(true);
                result
            })
            .unwrap();
            (changed, ran.get())
        };
        let blocked = || load_all_in(d.path(), now_ms() as f64, None).sources["claude"].blocked;
        assert!(run(Some(&old), false, Err(unsupported_cli_error())).1);
        expire_interval(&f);
        assert!(run(Some(&new), true, Err(rate_limited_error())).1);

        // another build's expired 429 pause does not release the old one
        let mut v = read_json(&f);
        v["backoffUntil"] = json!(now_ms() - 1);
        fs::write(&f, v.to_string()).unwrap();
        assert!(!run(Some(&old), true, Ok(usage(1.0))).1);

        // back on the old build: the skipped automatic check still records which CLI is current
        let mut v = read_json(&f);
        v["checkedAt"] = json!(1);
        v["cliSig"] = json!(bin_signature(&new).unwrap());
        v["unsupportedCli"] = json!(false);
        fs::write(&f, v.to_string()).unwrap();
        assert!(!blocked());
        assert_eq!(run(Some(&old), false, Ok(usage(1.0))), (true, false));
        let after = read_json(&f);
        assert_eq!(after["cliSig"], json!(bin_signature(&old).unwrap()));
        assert_eq!(after["checkedAt"], json!(1), "only cliSig is written");
        assert!(blocked());

        // removed CLI: recorded at once, although the unsupported pause has not expired
        let mut v = read_json(&f);
        v["backoffUntil"] = json!(now_ms() + HOUR);
        v["backoffCode"] = json!(codes::UNSUPPORTED_CLI);
        fs::write(&f, v.to_string()).unwrap();
        assert_eq!(run(None, false, Ok(usage(1.0))), (true, false));
        assert_eq!(read_json(&f)["notInstalled"], json!(true));
        assert!(!blocked(), "not installed is not also blocked");
    }

    #[test]
    fn claude_corrupt_cache_is_kept_and_still_rate_limits_us() {
        let d = TempDir::new("claude-corrupt");
        let f = cache_file_in(d.path(), "claude");
        fs::write(&f, "{broken").unwrap();
        let bin = d.path().join("claude");
        fs::write(&bin, "x").unwrap();
        let fail = |_: &Path, _: Option<[u64; 3]>| Err(UsageError::new(codes::CLI_ERROR, "boom"));
        assert!(refresh_claude_in(d.path(), claude_opts(false), true, None, Some(&bin), fail).unwrap());
        assert_eq!(fs::read_to_string(&f).unwrap(), "{broken");
        assert!(!refresh_claude_in(d.path(), claude_opts(false), true, None, Some(&bin), |_, _| unreachable!()).unwrap(), "interval kept in memory");
        assert!(refresh_claude_in(d.path(), claude_opts(true), true, None, Some(&bin), |_, _| Ok(usage(9.0))).unwrap());
        assert_eq!(read_json(&f)["providers"]["claude"]["windows"]["5h"]["used"], json!(9.0));
        assert_eq!(fs::read_to_string(f.with_extension("json.corrupt")).unwrap(), "{broken");
    }

    #[test]
    fn hook_value_written_during_the_cli_run_survives() {
        let d = TempDir::new("claude-hook-race");
        let f = cache_file_in(d.path(), "claude");
        let bin = d.path().join("claude");
        fs::write(&bin, "x").unwrap();
        refresh_claude_in(d.path(), claude_opts(false), true, None, Some(&bin), |_, _| {
            assert!(!lock_file_in(d.path(), "claude").exists(), "no lock while the CLI runs");
            let started = now_ms();
            let at = started + 50;
            let mut v = read_json(&f);
            v["fetchedAt"] = json!(at);
            v["providers"] = json!({ "claude": { "windows": { "5h": { "used": 66, "resetsAt": at + HOUR, "sampledAt": at } } } });
            fs::write(&f, v.to_string()).unwrap();
            thread::sleep(Duration::from_millis(60));
            let mut u = usage(12.0);
            u.windows.insert("weekly".into(), ClaudeWindow { used: 34.5, resets_at: None });
            u.sampled_at = started as f64;
            Ok(u)
        })
        .unwrap();
        let v = read_json(&f);
        assert_eq!(v["providers"]["claude"]["windows"]["5h"]["used"], json!(66));
        assert_eq!(v["providers"]["claude"]["windows"]["weekly"]["used"], json!(34.5));
    }

    #[test]
    fn claude_text_parsing() {
        let w = parse_claude_usage_text("\u{1b}[1mCurrent session:\u{1b}[0m 12% used\nCurrent week (all models): 34.5 % used\nCurrent week (Opus): 90% used");
        assert_eq!(w.len(), 2);
        assert_eq!((w["5h"].used, w["weekly"].used), (12.0, 34.5));
        assert!(parse_claude_usage_text("Current session: n/a").is_empty());
        for s in ["Error: 429 Too Many", "rate_limit_error", "Rate limited", "rate-limit", "RateLimit"] {
            assert!(mentions_rate_limit(s), "{s}");
        }
        for s in ["duration 14290", "x429y", "a generous limit", "rate of limit"] {
            assert!(!mentions_rate_limit(s), "{s}");
        }
        let long = short_error(&format!("line1\nline2 {}", "x".repeat(2000)));
        assert!(long.starts_with("line1 line2 x") && long.chars().count() == MAX_ERROR_LEN);
    }

    /// The signature decides whether another app's block applies to our CLI, so it must be the
    /// value lib/providers.js computes. Runs the same expression in Node when it is installed.
    #[cfg(unix)]
    #[test]
    fn bin_signature_matches_js() {
        assert!(include_str!("../../../lib/providers.js").contains("`${real}|${st.mtimeMs}|${st.size}`).digest('hex').slice(0, 16)"));
        let Some(node) = resolve_bin("node") else { return };
        let _serial = script_exec_guard();
        let d = TempDir::new("claude-sig");
        let target = d.path().join("claude-1");
        fs::write(&target, "binary").unwrap();
        let link = d.path().join("claude");
        std::os::unix::fs::symlink(&target, &link).unwrap();
        for nanos in [0u32, 123_456_789, 987_000_000] {
            fs::File::options().write(true).open(&target).unwrap().set_modified(UNIX_EPOCH + Duration::new(1_700_000_000, nanos)).unwrap();
            let js = "const fs=require('fs');const real=fs.realpathSync(process.argv[1]);const st=fs.statSync(real);\
                process.stdout.write(require('crypto').createHash('sha256').update(`${real}|${st.mtimeMs}|${st.size}`).digest('hex').slice(0,16))";
            let out = Command::new(&node).args(["-e", js]).arg(&link).output().unwrap();
            assert_eq!(bin_signature(&link).unwrap(), String::from_utf8(out.stdout).unwrap(), "nanos {nanos}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn fetch_claude_runs_the_cli_and_classifies_results() {
        let _serial = script_exec_guard();
        let d = TempDir::new("claude-cli");
        let config = d.path().join(".claude.json");
        let work = claude_work_dir(d.path());
        assert_eq!(work, d.path().join("claude-cli"));
        let result = |over: Value| {
            let mut v = json!({ "type": "result", "is_error": false, "num_turns": 0, "total_cost_usd": 0,
                "result": "Current session: 12% used\nCurrent week (all models): 34.5% used" });
            for (k, x) in over.as_object().unwrap() {
                v[k.as_str()] = x.clone();
            }
            v.to_string()
        };
        let run = |stdout: &str, stderr: &str, code: i32| {
            fs::write(d.path().join("out"), stdout).unwrap();
            fs::write(d.path().join("err"), stderr).unwrap();
            let p = d.path().display();
            let body = format!(
                "[ \"$1\" = --version ] && {{ echo '2.1.354 (Claude Code)'; exit 0; }}\nprintf '%s\\n' \"$@\" > '{p}/args'\necho \"$AI_USAGE_BAR_NO_HOOK $(pwd -P)\" > '{p}/env'\ncat '{p}/err' >&2\ncat '{p}/out'\nexit {code}"
            );
            let bin = script(d.path(), "claude", &body);
            fetch_claude_with(&bin, Duration::from_secs(10), &config, &work, None, None, false)
        };
        let code = |stdout: &str, stderr: &str, exit: i32| run(stdout, stderr, exit).unwrap_err().code;

        // no .claude.json → percentages from the text
        let u = run(&result(json!({})), "", 0).unwrap();
        assert!(u.approximate);
        assert_eq!((u.windows["5h"].used, u.windows["weekly"].used), (12.0, 34.5));
        assert_eq!(fs::read_to_string(d.path().join("args")).unwrap(), "-p\n/usage\n--output-format\njson\n--no-session-persistence\n");
        let env_line = fs::read_to_string(d.path().join("env")).unwrap();
        assert_eq!(env_line.trim(), format!("1 {}", fs::canonicalize(&work).unwrap().display()));
        // an outdated .claude.json is ignored, a just-updated one is preferred
        fs::write(&config, claude_config(now_ms() - HOUR).to_string()).unwrap();
        assert_eq!(run(&result(json!({})), "", 0).unwrap().windows["5h"].used, 12.0);
        fs::write(&config, claude_config(now_ms()).to_string()).unwrap();
        let u = run(&result(json!({})), "", 0).unwrap();
        assert!(!u.approximate);
        assert_eq!((u.windows["5h"].used, u.windows["weekly"].used), (21.0, 43.4));
        fs::remove_file(&config).unwrap();
        // noise around the JSON, a missing cost and an unrelated "429" are all fine
        let noisy = format!("warning\n{}\n", result(json!({ "duration_ms": 429, "total_cost_usd": null })));
        assert_eq!(run(&noisy, "", 0).unwrap().windows["5h"].used, 12.0);
        let tip = result(json!({ "result": "Current session: 12% used\nTip: rate limit details (429)" }));
        assert_eq!(run(&tip, "", 0).unwrap().windows["5h"].used, 12.0);

        // spent tokens (or not proven free) → never treated as anything else
        assert_eq!(code(&result(json!({ "num_turns": 1 })), "", 0), codes::UNSUPPORTED_CLI);
        assert_eq!(code(&result(json!({ "total_cost_usd": 0.01 })), "", 0), codes::UNSUPPORTED_CLI);
        assert_eq!(code(&result(json!({ "num_turns": 1, "is_error": true, "result": "429" })), "", 1), codes::UNSUPPORTED_CLI);
        assert_eq!(code(&result(json!({ "num_turns": null })), "", 0), codes::UNSUPPORTED_CLI);

        assert_eq!(code(&result(json!({ "is_error": true, "result": "API Error: 429 rate_limit_error" })), "", 1), codes::RATE_LIMITED);
        assert_eq!(code(&result(json!({ "result": "Failed to load usage data: rate limited" })), "", 0), codes::RATE_LIMITED);
        assert_eq!(code("", "Error: 429 Too Many Requests\n", 1), codes::RATE_LIMITED);
        assert_eq!(code(&result(json!({ "is_error": true, "result": "Please run /login" })), "", 1), codes::CLI_ERROR);
        assert_eq!(code("", "unknown option --no-session-persistence\n", 1), codes::CLI_ERROR);
        assert_eq!(code("hello", "", 0), codes::PARSE_ERROR);
        assert_eq!(code(&result(json!({ "result": "Unknown command" })), "", 0), codes::NO_DATA);
        let missing = fetch_claude_with(&d.path().join("missing"), Duration::from_secs(1), &config, &work, None, None, false);
        assert_eq!(missing.unwrap_err().code, codes::NOT_INSTALLED);

        // a failed reply beats a fresh local cache; a good one is merged per window
        fs::write(&config, claude_config(now_ms()).to_string()).unwrap();
        assert_eq!(code(&result(json!({ "result": "Failed to load usage data" })), "", 0), codes::CLI_ERROR);
        let mut weekly_only = claude_config(now_ms());
        weekly_only["cachedUsageUtilization"]["utilization"]["five_hour"] = Value::Null;
        fs::write(&config, weekly_only.to_string()).unwrap();
        let u = run(&result(json!({})), "", 0).unwrap();
        assert_eq!((u.windows["5h"].used, u.windows["weekly"].used), (12.0, 43.4));
    }

    #[cfg(unix)]
    #[test]
    fn claude_old_version_is_never_asked_for_usage_and_isolation_reaches_the_child() {
        let _serial = script_exec_guard();
        let d = TempDir::new("claude-version");
        let p = d.path().display().to_string();
        let fake = |version: &str| {
            let body = format!(
                "[ \"$1\" = --version ] && {{ echo '{version}'; exit 0; }}\necho \"$HOME|$CLAUDE_CONFIG_DIR\" >> '{p}/usage-runs'\necho '{{\"num_turns\":0,\"result\":\"Current session: 1% used\"}}'"
            );
            script(d.path(), "claude", &body)
        };
        let config = d.path().join(".claude.json");
        let work = claude_work_dir(d.path());
        let fetch = |bin: &Path| fetch_claude_with(bin, Duration::from_secs(10), &config, &work, Some(d.path()), None, false);

        let old = fake("2.1.145 (Claude Code)");
        assert_eq!(fetch(&old).unwrap_err().code, codes::UNSUPPORTED_CLI);
        refresh_claude_in(d.path(), claude_opts(false), true, None, Some(&old), |_, _| unreachable!()).unwrap();
        assert_eq!(read_json(&cache_file_in(d.path(), "claude"))["errorCode"], json!("unsupported_cli"));
        assert!(load_all_in(d.path(), now_ms() as f64, None).sources["claude"].blocked);
        assert!(!d.path().join("usage-runs").exists());

        assert!(fetch(&fake("2.1.296 (Claude Code)")).is_ok());
        let seen = fs::read_to_string(d.path().join("usage-runs")).unwrap();
        assert_eq!(seen.trim(), format!("{p}|{}", d.path().join(".claude").display()));

        assert_eq!(parse_claude_version("warning 1.0\n2.1.354 (Claude Code)\n"), Some([2, 1, 354]));
        assert_eq!(parse_claude_version("v2.1.296-beta"), Some([2, 1, 296]));
        assert_eq!(parse_claude_version("unknown"), None);
        let listed = ["abc@2.1.354".to_string()];
        assert!(sig_listed(&listed, "abc") && sig_listed(&listed, "abc@2.1.354") && !sig_listed(&listed, "abc@2.1.355"));
    }

    #[cfg(unix)]
    #[test]
    fn claude_probes_the_version_only_when_needed() {
        let _serial = script_exec_guard();
        let d = TempDir::new("claude-probes");
        let p = d.path().display().to_string();
        let f = cache_file_in(d.path(), "claude");
        let fake = |name: &str, version: &str| {
            let body = format!(
                "[ \"$1\" = --version ] && {{ echo v >> '{p}/probes'; echo '{version}'; exit 0; }}\necho '{{\"num_turns\":0,\"result\":\"Current session: 1% used\"}}'"
            );
            script(d.path(), name, &body)
        };
        let probes = || fs::read_to_string(d.path().join("probes")).map_or(0, |s| s.lines().count());
        let work = claude_work_dir(d.path());
        let config = d.path().join(".claude.json");
        let run = |bin: &Path| {
            refresh_claude_in(d.path(), claude_opts(false), true, None, Some(bin), |b, v| {
                fetch_claude_with(b, Duration::from_secs(10), &config, &work, Some(d.path()), Some(v), false)
            })
            .unwrap()
        };

        let good = fake("claude-good", "2.1.354 (Claude Code)");
        assert!(run(&good));
        assert_eq!(probes(), 1, "one --version per query");
        fs::write(&f, json!({ "checkedAt": 1, "backoffUntil": now_ms() + HOUR, "backoffCode": "rate_limited" }).to_string()).unwrap();
        assert!(!run(&good));
        assert_eq!(probes(), 1, "nothing runs while resting");

        let old = fake("claude-old", "2.1.145 (Claude Code)");
        fs::write(&f, "{}").unwrap();
        assert!(run(&old));
        assert_eq!(probes(), 2);
        expire_interval(&f);
        let mut v = read_json(&f);
        v["notInstalled"] = json!(true);
        v["cliSig"] = Value::Null;
        fs::write(&f, v.to_string()).unwrap();
        assert!(run(&old), "back from not installed");
        assert_eq!(read_json(&f)["notInstalled"], json!(false));
        assert!(!run(&old) && !run(&old));
        assert_eq!(probes(), 3, "a blocked build is asked once per interval");
        fake("claude-old", "2.1.354 (Claude Code)");
        run(&old);
        assert!(probes() > 3, "a changed file is noticed at once");
        assert_eq!(read_json(&f)["errorCode"], Value::Null);
    }

    #[cfg(unix)]
    #[test]
    fn explicit_claude_config_and_same_file_entries() {
        let _serial = script_exec_guard();
        let d = TempDir::new("claude-explicit");
        let isolated = d.path().join(".claude");
        fs::create_dir_all(&isolated).unwrap();
        let inner = isolated.join(".claude.json");
        let body = format!(
            "[ \"$1\" = --version ] && {{ echo '2.1.354 (Claude Code)'; exit 0; }}\nprintf '%s' '{}' > '{}'\necho '{{\"num_turns\":0,\"result\":\"Current session: 12% used\"}}'",
            claude_config(now_ms() + 2000),
            inner.display()
        );
        let bin = script(d.path(), "claude", &body);
        let work = claude_work_dir(d.path());
        let fetch = |explicit| {
            let config = d.path().join("explicit.json");
            fetch_claude_with(&bin, Duration::from_secs(10), &config, &work, Some(d.path()), Some(None), explicit).unwrap()
        };
        assert_eq!(fetch(false).windows["5h"].used, 21.0);
        assert_eq!(fetch(true).windows["5h"].used, 12.0);

        let base = bin_signature(&bin).unwrap();
        let sigs = json!([format!("{base}@2.1.145"), "other@2.1.145"]);
        fs::write(claude_gate_file(d.path()), json!({ "unsupportedCli": true, "unsupportedCliSigs": sigs }).to_string()).unwrap();
        refresh_claude_in(d.path(), claude_opts(true), true, None, Some(&bin), |_, _| Ok(usage(1.0))).unwrap();
        assert_eq!(read_json(&cache_file_in(d.path(), "claude"))["unsupportedCliSigs"], json!(["other@2.1.145"]));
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
