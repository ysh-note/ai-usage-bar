use chrono::DateTime;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::env;
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WindowData {
    pub used: f64,
    #[serde(rename = "resetsAt")]
    pub resets_at: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProviderCache {
    pub windows: BTreeMap<String, WindowData>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plan: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct SourceFile {
    #[serde(rename = "checkedAt")]
    pub checked_at: Option<f64>,
    #[serde(rename = "fetchedAt")]
    pub fetched_at: Option<f64>,
    pub error: Option<String>,
    #[serde(rename = "notInstalled", default)]
    pub not_installed: bool,
    #[serde(default)]
    pub providers: BTreeMap<String, ProviderCache>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ProviderOut {
    pub windows: BTreeMap<String, WindowData>,
    pub plan: Option<String>,
    pub group: Option<String>,
    pub source: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct SourceMeta {
    #[serde(rename = "fetchedAt")]
    pub fetched_at: Option<f64>,
    pub error: Option<String>,
    #[serde(rename = "notInstalled")]
    pub not_installed: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct UsageSnapshot {
    pub now: f64,
    pub providers: BTreeMap<String, ProviderOut>,
    pub sources: BTreeMap<String, SourceMeta>,
}

pub fn now_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_else(|_| Duration::from_secs(0))
        .as_secs_f64()
        * 1000.0
}

pub fn cache_dir() -> PathBuf {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    home.join(".cache").join("ai-usage-bar")
}

fn cache_file(source: &str) -> PathBuf {
    cache_dir().join(format!("{source}.json"))
}

fn read_source_file(source: &str) -> Option<SourceFile> {
    let raw = fs::read_to_string(cache_file(source)).ok()?;
    serde_json::from_str::<SourceFile>(&raw).ok()
}

fn write_json_atomic(path: &Path, value: &SourceFile) {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = path.with_extension(format!("json.{}.{}.tmp", std::process::id(), seq));
    if let Ok(body) = serde_json::to_string_pretty(value) {
        if fs::write(&tmp, body).is_ok() {
            let _ = fs::rename(&tmp, path);
        }
    }
}

pub fn load_all() -> UsageSnapshot {
    let now = now_ms();
    let mut providers = BTreeMap::new();
    let mut sources = BTreeMap::new();

    for src in ["claude", "codex", "agy"] {
        let data = read_source_file(src);
        let meta = match &data {
            Some(d) => SourceMeta {
                fetched_at: d.fetched_at,
                error: d.error.clone(),
                not_installed: d.not_installed,
            },
            None => SourceMeta {
                fetched_at: None,
                error: None,
                not_installed: false,
            },
        };
        sources.insert(src.to_string(), meta);

        if let Some(d) = data {
            for (id, p) in d.providers {
                let mut wins = BTreeMap::new();
                for (wname, w) in p.windows {
                    if let Some(reset) = w.resets_at {
                        if reset <= now {
                            wins.insert(wname, WindowData { used: 0.0, resets_at: None });
                            continue;
                        }
                    }
                    wins.insert(wname, w);
                }
                providers.insert(
                    id,
                    ProviderOut {
                        windows: wins,
                        plan: p.plan,
                        group: p.group,
                        source: src.to_string(),
                    },
                );
            }
        }
    }

    UsageSnapshot {
        now,
        providers,
        sources,
    }
}

fn resolve_bin(name: &str) -> Option<PathBuf> {
    let mut dirs_to_check: Vec<PathBuf> = Vec::new();
    if let Some(path_var) = env::var_os("PATH") {
        dirs_to_check.extend(env::split_paths(&path_var));
    }
    if let Some(home) = dirs::home_dir() {
        #[cfg(target_os = "windows")]
        {
            if let Ok(appdata) = env::var("APPDATA") {
                dirs_to_check.push(PathBuf::from(appdata).join("npm"));
            }
            if let Ok(local) = env::var("LOCALAPPDATA") {
                dirs_to_check.push(PathBuf::from(local).join("Programs"));
            }
            dirs_to_check.push(home.join(".local").join("bin"));
            dirs_to_check.push(home.join(".gemini").join("bin"));
            dirs_to_check.push(home.join(".volta").join("bin"));
            dirs_to_check.push(home.join(".npm-global"));
        }
        #[cfg(not(target_os = "windows"))]
        {
            dirs_to_check.push(PathBuf::from("/opt/homebrew/bin"));
            dirs_to_check.push(PathBuf::from("/usr/local/bin"));
            dirs_to_check.push(home.join(".local").join("bin"));
            dirs_to_check.push(home.join(".gemini").join("bin"));
            dirs_to_check.push(home.join(".volta").join("bin"));
            dirs_to_check.push(home.join(".npm-global").join("bin"));
        }
    }

    #[cfg(target_os = "windows")]
    let exts: Vec<String> = env::var("PATHEXT")
        .unwrap_or_else(|_| ".EXE;.CMD;.BAT;.COM".to_string())
        .split(';')
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .chain(std::iter::once(String::new()))
        .collect();

    #[cfg(not(target_os = "windows"))]
    let exts: Vec<String> = vec![String::new()];

    for dir in dirs_to_check {
        for ext in &exts {
            let fname = if ext.is_empty() || name.to_lowercase().ends_with(&ext.to_lowercase()) {
                name.to_string()
            } else {
                format!("{name}{ext}")
            };
            let cand = dir.join(fname);
            if cand.is_file() {
                return Some(cand);
            }
        }
    }
    None
}

fn make_command(bin: &Path, args: &[&str]) -> Command {
    #[cfg(target_os = "windows")]
    {
        let lower = bin.to_string_lossy().to_lowercase();
        let mut cmd = if lower.ends_with(".cmd") || lower.ends_with(".bat") {
            let mut c = Command::new("cmd");
            c.arg("/C").arg(bin);
            c.args(args);
            c
        } else {
            let mut c = Command::new(bin);
            c.args(args);
            c
        };
        cmd.creation_flags(CREATE_NO_WINDOW);
        cmd.current_dir(env::temp_dir());
        cmd
    }
    #[cfg(not(target_os = "windows"))]
    {
        let mut cmd = Command::new(bin);
        cmd.args(args);
        cmd.current_dir(env::temp_dir());
        cmd
    }
}

fn window_name(mins: i64) -> String {
    match mins {
        300 => "5h".to_string(),
        1440 => "daily".to_string(),
        10080 => "weekly".to_string(),
        m if m > 0 && m % 1440 == 0 => format!("{}d", m / 1440),
        m if m > 0 && m % 60 == 0 => format!("{}h", m / 60),
        m => format!("{m}m"),
    }
}

fn fetch_codex(bin: &Path) -> Result<BTreeMap<String, ProviderCache>, String> {
    let mut cmd = make_command(bin, &["app-server"]);
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());

    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    let mut stdin = child.stdin.take().ok_or("stdin unavailable")?;
    let stdout = child.stdout.take().ok_or("stdout unavailable")?;

    let init_msg = json!({
        "id": 0,
        "method": "initialize",
        "params": { "clientInfo": { "name": "quotarings-desktop", "title": "QuotaRings", "version": "1.1.0" } }
    });
    writeln!(stdin, "{init_msg}").map_err(|e| e.to_string())?;
    let _ = stdin.flush();

    let reader = BufReader::new(stdout);
    let mut parsed_result: Option<Result<BTreeMap<String, ProviderCache>, String>> = None;

    for line_res in reader.lines() {
        let line = match line_res {
            Ok(l) => l,
            Err(e) => {
                parsed_result = Some(Err(e.to_string()));
                break;
            }
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let msg: Value = match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(_) => continue,
        };
        if msg.get("id").and_then(|v| v.as_i64()) == Some(0) {
            if let Some(err) = msg.get("error") {
                parsed_result = Some(Err(err
                    .get("message")
                    .and_then(|m| m.as_str())
                    .unwrap_or("initialize failed")
                    .to_string()));
                break;
            }
            let _ = writeln!(stdin, "{}", json!({ "method": "initialized" }));
            let _ = writeln!(stdin, "{}", json!({ "id": 1, "method": "account/rateLimits/read" }));
            let _ = stdin.flush();
        } else if msg.get("id").and_then(|v| v.as_i64()) == Some(1) {
            if let Some(err) = msg.get("error") {
                parsed_result = Some(Err(err
                    .get("message")
                    .and_then(|m| m.as_str())
                    .unwrap_or("rateLimits read failed")
                    .to_string()));
                break;
            }
            let snap = msg
                .get("result")
                .and_then(|r| r.get("rateLimits"))
                .cloned()
                .unwrap_or(Value::Null);
            let mut windows = BTreeMap::new();
            for key in ["primary", "secondary"] {
                if let Some(w) = snap.get(key) {
                    if let Some(used) = w.get("usedPercent").and_then(|v| v.as_f64()) {
                        let name = w
                            .get("windowDurationMins")
                            .and_then(|v| v.as_i64())
                            .map(window_name)
                            .unwrap_or_else(|| key.to_string());
                        let resets_at = w
                            .get("resetsAt")
                            .and_then(|v| v.as_f64())
                            .map(|s| s * 1000.0);
                        windows.insert(name, WindowData { used, resets_at });
                    }
                }
            }
            let plan = snap
                .get("planType")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let mut map = BTreeMap::new();
            map.insert(
                "codex".to_string(),
                ProviderCache {
                    windows,
                    plan,
                    group: None,
                },
            );
            parsed_result = Some(Ok(map));
            break;
        }
    }

    let _ = child.kill();
    let _ = child.wait();
    parsed_result.unwrap_or_else(|| Err("codex app-server exited before responding".to_string()))
}

fn fetch_agy(bin: &Path) -> Result<BTreeMap<String, ProviderCache>, String> {
    #[cfg(target_os = "windows")]
    let null_dev = "NUL";
    #[cfg(not(target_os = "windows"))]
    let null_dev = "/dev/null";

    let output = make_command(bin, &["--log-file", null_dev, "usage", "--json"])
        .output()
        .map_err(|e| e.to_string())?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    let json: Value = serde_json::from_str(stdout.trim()).map_err(|e| e.to_string())?;
    if json.get("status").and_then(|v| v.as_str()) != Some("SUCCESS") {
        let msg = json
            .get("response")
            .and_then(|v| v.as_str())
            .or_else(|| json.get("status").and_then(|v| v.as_str()))
            .unwrap_or("agy usage failed");
        return Err(msg.to_string());
    }

    let groups = json
        .pointer("/command/data/groups")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let mut providers: BTreeMap<String, ProviderCache> = BTreeMap::new();
    let min_valid_ms = 946_684_800_000.0; // 2000-01-01T00:00:00Z

    for group in groups {
        let group_name = group
            .get("name")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        if let Some(buckets) = group.get("buckets").and_then(|v| v.as_array()) {
            for b in buckets {
                let bid = b.get("id").and_then(|v| v.as_str()).unwrap_or("");
                let prefix = bid.split('-').next().unwrap_or("");
                let id = match prefix {
                    "gemini" => "gemini".to_string(),
                    "3p" => "agy3p".to_string(),
                    other => format!("agy{other}"),
                };
                let rem = match b.get("remaining_fraction").and_then(|v| v.as_f64()) {
                    Some(v) => v,
                    None => continue,
                };
                let win_name = match b.get("window").and_then(|v| v.as_str()) {
                    Some(w) if !w.is_empty() => w.to_string(),
                    _ => continue,
                };
                let resets_at = b
                    .get("reset_time")
                    .and_then(|v| v.as_str())
                    .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
                    .map(|dt| dt.timestamp_millis() as f64)
                    .filter(|ms| *ms > min_valid_ms);

                let entry = providers.entry(id).or_insert_with(|| ProviderCache {
                    windows: BTreeMap::new(),
                    plan: None,
                    group: group_name.clone(),
                });
                entry.windows.insert(
                    win_name,
                    WindowData {
                        used: (1.0 - rem) * 100.0,
                        resets_at,
                    },
                );
            }
        }
    }

    Ok(providers)
}

pub fn refresh_source(source: &str, force: bool, min_interval_ms: f64) -> bool {
    if source == "claude" {
        return false;
    }
    let file = cache_file(source);
    let prev = read_source_file(source).unwrap_or_default();
    let now = now_ms();
    if !force {
        if let Some(checked) = prev.checked_at {
            if now - checked < min_interval_ms {
                return false;
            }
        }
    }

    let mut lock_stub = prev.clone();
    lock_stub.checked_at = Some(now);
    write_json_atomic(&file, &lock_stub);

    let bin_name = if source == "codex" { "codex" } else { "agy" };
    let bin = match resolve_bin(bin_name) {
        Some(b) => b,
        None => {
            let mut next = prev;
            next.checked_at = Some(now_ms());
            next.error = None;
            next.not_installed = true;
            write_json_atomic(&file, &next);
            return true;
        }
    };

    let fetched = if source == "codex" {
        fetch_codex(&bin)
    } else {
        fetch_agy(&bin)
    };

    let next = match fetched {
        Ok(provs) => SourceFile {
            checked_at: Some(now_ms()),
            fetched_at: Some(now_ms()),
            error: None,
            not_installed: false,
            providers: provs,
        },
        Err(err) => {
            let mut keep = prev;
            keep.checked_at = Some(now_ms());
            keep.error = Some(err);
            keep.not_installed = false;
            keep
        }
    };
    write_json_atomic(&file, &next);
    true
}

pub fn refresh_all(force: bool, min_interval_ms: f64) -> UsageSnapshot {
    let h1 = std::thread::spawn(move || refresh_source("codex", force, min_interval_ms));
    let h2 = std::thread::spawn(move || refresh_source("agy", force, min_interval_ms));
    let _ = h1.join();
    let _ = h2.join();
    load_all()
}
