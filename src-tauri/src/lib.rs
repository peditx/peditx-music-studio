//! PeDitX Music Studio — Tauri 2 backend.
//!
//! Owner-First Control: no process is started, no dependency installed and no
//! model downloaded unless the user explicitly invokes `ace_command`.

use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{Manager, State};

const DEFAULT_API_URL: &str = "http://127.0.0.1:8001";
const API_PORT: u16 = 8001;

/// Suppress the console window Windows would otherwise flash for every
/// console child process (python, pip, nvidia-smi, PowerShell, ...) spawned
/// from this GUI app, which has no console of its own. Apply to EVERY
/// `Command` before `spawn`/`output`/`status`; no-op on other platforms.
/// Note: `creation_flags` replaces the flag set, and nothing else in this
/// file sets creation flags, so this cannot clobber another flag.
fn no_window(cmd: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd
}

/// Strip Windows extended-length prefixes (\\?\E:\..., \\?\UNC\...) from
/// text shown in the UI/log. Display only; real paths are untouched.
fn display_text(text: &str) -> String {
    text.replace(r"\\?\UNC\", r"\\").replace(r"\\?\", "")
}

/// Catalog id -> name the bundled downloader accepts
/// (`acestep.model_downloader --list`). Turbo, VAE, text encoder and LM 1.7B
/// ship inside the "main" bundle and have no separate download name;
/// passing the catalog id fails with "Unknown model". Mirror of
/// src/lib/modelRegistry.ts.
fn engine_download_name(catalog_id: &str) -> &str {
    match catalog_id {
        "acestep-v15-turbo"
        | "acestep-5Hz-lm-1.7B"
        | "Qwen3-Embedding-0.6B"
        | "acestep-v15-vae" => "main",
        other => other,
    }
}

/// On-disk checkpoint directory for a catalog id (VAE lives in `vae`).
fn checkpoint_dir_name(catalog_id: &str) -> &str {
    match catalog_id {
        "acestep-v15-vae" => "vae",
        other => other,
    }
}

/// Component directories inside the main bundle (model_downloader.py
/// MAIN_MODEL_COMPONENTS).
const MAIN_COMPONENT_DIRS: [&str; 4] = [
    "acestep-v15-turbo",
    "vae",
    "Qwen3-Embedding-0.6B",
    "acestep-5Hz-lm-1.7B",
];

fn main_model_ready(root: &Path) -> bool {
    MAIN_COMPONENT_DIRS
        .iter()
        .all(|d| checkpoint_dir_ready(&root.join(d)))
}

struct EngineState {
    child: Mutex<Option<Child>>,
    started_by_app: AtomicBool,
    state: Mutex<String>,
    message: Mutex<String>,
    cancel: Arc<AtomicBool>,
    /// Exit code of the last service child that died on its own.
    last_exit_code: Mutex<Option<i32>>,
    /// One mutating backend operation at a time (venv/pip/download/
    /// start/init). A second one is refused instead of racing the first
    /// over the same .venv, port and checkpoints.
    op_running: AtomicBool,
    logs: Arc<Mutex<Vec<LogEntry>>>,
    checkpoints_dir: Mutex<Option<PathBuf>>,
    ace_root: Mutex<Option<PathBuf>>,
    /// Isolated PeDitX RVC Studio session (own process/folders/token).
    rvc: Mutex<Option<RvcSession>>,
    /// True while RVC owns the GPU: music backend stopped, GPU jobs refused.
    music_suspended: AtomicBool,
}

impl Default for EngineState {
    fn default() -> Self {
        Self {
            child: Mutex::new(None),
            started_by_app: AtomicBool::new(false),
            state: Mutex::new("stopped".into()),
            message: Mutex::new("Service not running (start it explicitly in Setup).".into()),
            cancel: Arc::new(AtomicBool::new(false)),
            last_exit_code: Mutex::new(None),
            op_running: AtomicBool::new(false),
            logs: Arc::new(Mutex::new(Vec::new())),
            checkpoints_dir: Mutex::new(load_saved_checkpoints_dir()),
            ace_root: Mutex::new(load_saved_ace_root()),
            rvc: Mutex::new(None),
            music_suspended: AtomicBool::new(false),
        }
    }
}

impl EngineState {
    /// User-selected ACE-Step install dir, or default sibling of the app.
    fn ace_dir(&self) -> PathBuf {
        self.ace_root
            .lock()
            .ok()
            .and_then(|r| r.clone())
            .unwrap_or_else(ace_dir_default)
    }
}

impl EngineState {
    fn log(&self, level: &str, message: &str) {
        push_log(&self.logs, level, message);
    }
    fn last_log_lines(&self, n: usize) -> String {
        self.logs
            .lock()
            .map(|l| {
                let start = l.len().saturating_sub(n);
                l[start..]
                    .iter()
                    .map(|e| e.message.clone())
                    .collect::<Vec<_>>()
                    .join(" | ")
            })
            .unwrap_or_default()
    }
}

fn push_log(logs: &Arc<Mutex<Vec<LogEntry>>>, level: &str, message: &str) {
    for line in message.lines() {
        if line.trim().is_empty() {
            continue;
        }
        let entry = LogEntry {
            time: chrono_like_now(),
            level: level.to_string(),
            message: display_text(line),
        };
        if let Ok(mut l) = logs.lock() {
            l.push(entry.clone());
            if l.len() > 500 {
                l.remove(0);
            }
        }
        if let Ok(mut file) = OpenOptions::new()
            .create(true)
            .append(true)
            .open(log_path())
        {
            let _ = writeln!(file, "[{}] [{}] {}", entry.time, entry.level, entry.message);
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
struct LogEntry {
    time: String,
    level: String,
    message: String,
}

#[derive(Serialize)]
struct EnvProbe {
    python: ToolInfo,
    uv: ToolInfo,
    git: ToolInfo,
    venv: VenvInfo,
    hardware: HardwareInfo,
    /// Legacy single figure, now defined as the checkpoints drive's free
    /// space (models download there). Prefer install_disk/checkpoints_disk.
    disk_free_gb: Option<f64>,
    /// Free space of the drive holding the install folder the user chose.
    install_disk: DiskSpace,
    /// Free space of the drive holding the checkpoints folder (may differ).
    checkpoints_disk: DiskSpace,
    ace_project_dir: String,
    api_default_url: String,
    install_dir: String,
    data_dir: String,
    checkpoints_dir: String,
    deps_installed: bool,
    downloaded_models: Vec<String>,
    /// Absolute path of engine-control.log, so the UI can show exactly
    /// where the live log lines it displays are also written on disk.
    log_file: String,
    /// Who holds the engine port right now (our orphan vs a foreign
    /// program vs free), so the UI can say exactly what blocks Start.
    engine_port: PortStatus,
}

#[derive(Serialize)]
struct ToolInfo {
    found: bool,
    version: Option<String>,
    path: Option<String>,
}

#[derive(Serialize)]
struct VenvInfo {
    exists: bool,
    python: Option<String>,
    version: Option<String>,
    /// Exact .venv folder this probe inspected.
    dir: String,
    /// "missing" | "healthy" | "broken" — healthy means the venv python
    /// actually ran and reported 3.11/3.12 with pyvenv.cfg present.
    /// A folder that merely exists is never reported healthy.
    state: String,
    /// Why the venv is broken, in plain English, when state == "broken".
    error: Option<String>,
}

#[derive(Clone, Serialize)]
struct PortOwner {
    pid: u32,
    process_name: Option<String>,
    executable_path: Option<String>,
    command_line: Option<String>,
    /// True when the listener is our own engine (this install's venv
    /// python running acestep.api_server) — safe for us to stop.
    ours: bool,
}

#[derive(Clone, Serialize)]
struct PortStatus {
    port: u16,
    listening: bool,
    owner: Option<PortOwner>,
}

#[derive(Serialize)]
struct HardwareInfo {
    platform: String,
    device: String,
    vram_gb: Option<f64>,
    tier: String,
    cuda_available: bool,
    mps_available: bool,
    rocm_available: bool,
}

#[derive(Serialize)]
struct ServiceStatus {
    running: bool,
    pid: Option<u32>,
    started_by_app: bool,
    state: String,
    message: String,
    /// Exit code when the service child died on its own.
    exit_code: Option<i32>,
    port: u16,
}

#[derive(Serialize)]
struct ActionResult {
    ok: bool,
    message: String,
    log: Option<String>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum AceCommand {
    StartService,
    StopService,
    RestartService,
    CreateVenv,
    DownloadModel {
        model: DownloadModelItem,
    },
    DownloadModels {
        models: Vec<DownloadModelItem>,
    },
    RemoveModel {
        model_id: String,
        category: String,
    },
    InitModel {
        model: Option<String>,
        slot: u32,
        init_llm: bool,
        lm_model_path: Option<String>,
    },
    TestDownloadSource {
        source: String,
    },
    TestPort,
}

#[derive(Deserialize)]
#[allow(dead_code)]
struct DownloadModelItem {
    id: String,
    size_gb: f64,
    source: String,
    vram_min_gb: u32,
    category: String,
}

fn chrono_like_now() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    // Simple HH:MM:SS from epoch UTC (no extra crate needed)
    let t = secs % 86400;
    format!("{:02}:{:02}:{:02}", t / 3600, (t % 3600) / 60, t % 60)
}

fn project_root() -> PathBuf {
    // src-tauri/ -> workspace root
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap_or_else(|| std::path::Path::new("."))
        .to_path_buf()
}

fn ace_dir_default() -> PathBuf {
    let inst = install_dir();
    if inst.join("ace-step").exists() {
        // Bundled engine inside the chosen install folder (E:\AI\ace-step)
        inst.join("ace-step")
    } else {
        // Dev checkout
        project_root().join("ACE-Step-1.5")
    }
}

/// Everything the app writes lives inside the folder the user chose at install
/// time (e.g. E:\AI). No %APPDATA%, no C: drive, no compile-time paths.
static INSTALL_DIR: OnceLock<PathBuf> = OnceLock::new();

fn install_dir() -> PathBuf {
    INSTALL_DIR
        .get()
        .cloned()
        .unwrap_or_else(|| project_root().join("src-tauri"))
}

fn log_path() -> PathBuf {
    install_dir().join("engine-control.log")
}

fn config_path() -> PathBuf {
    install_dir().join("studio-config.json")
}

fn load_config() -> Value {
    fs::read_to_string(config_path())
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .filter(|v: &Value| v.is_object())
        .unwrap_or_else(|| json!({}))
}

fn save_config_key(key: &str, value: Value) -> Result<(), String> {
    let mut cfg = load_config();
    cfg[key] = value;
    if let Some(parent) = config_path().parent() {
        let _ = fs::create_dir_all(parent);
    }
    fs::write(
        config_path(),
        serde_json::to_string_pretty(&cfg).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())
}

fn config_path_value(key: &str) -> Option<PathBuf> {
    load_config()
        .get(key)
        .and_then(|x| x.as_str())
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
}

fn load_saved_ace_root() -> Option<PathBuf> {
    config_path_value("ace_root")
}
fn load_saved_checkpoints_dir() -> Option<PathBuf> {
    config_path_value("checkpoints_dir")
}

fn save_ace_root(path: &PathBuf) -> Result<(), String> {
    save_config_key("ace_root", json!(path.to_string_lossy()))
}

fn ui_state_path() -> PathBuf {
    install_dir().join("studio-ui-state.json")
}

#[tauri::command]
fn load_ui_state() -> Option<String> {
    // Primary, then last-known-good backup: a torn write must never
    // make the app forget projects/tracks/settings/chat.
    for path in [ui_state_path(), ui_state_path().with_extension("json.bak")] {
        if let Ok(raw) = fs::read_to_string(&path) {
            if serde_json::from_str::<Value>(&raw).is_ok() { return Some(raw); }
        }
    }
    None
}

#[tauri::command]
fn save_ui_state(content: String) -> Result<(), String> {
    // Validate JSON so a corrupt write can never replace a good state file.
    let _: Value = serde_json::from_str(&content).map_err(|e| e.to_string())?;
    let path = ui_state_path();
    if let Some(parent) = path.parent() { let _ = fs::create_dir_all(parent); }
    // Atomic replace + backup: concurrent/rapid saves and reinstall-over
    // can no longer truncate the only copy of the user's memory.
    if path.exists() { let _ = fs::copy(&path, path.with_extension("json.bak")); }
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, &content).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

// ---- Phase 1: named projects, autosave, audio import ----
// Everything lives inside the user-chosen install folder:
//   projects/            named *.peditx.json project files
//   projects/.autosave/  rotating autosave backups + session marker
//   imports/             copied imported audio

fn projects_dir() -> PathBuf {
    install_dir().join("projects")
}

fn autosave_dir() -> PathBuf {
    projects_dir().join(".autosave")
}

fn imports_dir() -> PathBuf {
    install_dir().join("imports")
}

fn epoch_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn sanitize_file_name(name: &str) -> String {
    let base = name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("project")
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                ' '
            } else {
                c
            }
        })
        .collect::<String>();
    let trimmed = base.trim().trim_matches('.').trim().to_string();
    if trimmed.is_empty() {
        "project".to_string()
    } else {
        trimmed
    }
}

fn write_text_atomic(path: &Path, content: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("tmp-write");
    fs::write(&tmp, content).map_err(|e| e.to_string())?;
    fs::rename(&tmp, path).map_err(|e| e.to_string())
}

fn validate_json(content: &str) -> Result<(), String> {
    let _: Value = serde_json::from_str(content).map_err(|e| e.to_string())?;
    Ok(())
}

/// Save a named project. With no explicit path it lands in
/// <install>/projects/<filename>; an explicit path (from Save As / a
/// recent project) is written in place.
#[tauri::command]
fn write_project_file(
    path: Option<String>,
    filename: String,
    content: String,
) -> Result<String, String> {
    validate_json(&content)?;
    let target = match path {
        Some(p) if !p.trim().is_empty() => PathBuf::from(p),
        _ => projects_dir().join(sanitize_file_name(&filename)),
    };
    write_text_atomic(&target, &content)?;
    Ok(target.to_string_lossy().to_string())
}

/// Save As dialog defaulting to <install>/projects.
#[tauri::command]
fn save_project_as(
    app: tauri::AppHandle,
    filename: String,
    content: String,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    validate_json(&content)?;
    let dir = projects_dir();
    let _ = fs::create_dir_all(&dir);
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog()
        .file()
        .set_directory(dir)
        .set_file_name(sanitize_file_name(&filename))
        .save_file(move |path| {
            let _ = tx.send(path.map(|p| p.to_string()));
        });
    let chosen = rx.recv().map_err(|e| e.to_string())?;
    if let Some(p) = chosen {
        write_text_atomic(Path::new(&p), &content)?;
        return Ok(Some(p));
    }
    Ok(None)
}

/// Open dialog returning both path (for recents) and content.
#[tauri::command]
fn pick_project_file(app: tauri::AppHandle) -> Result<Option<Value>, String> {
    use tauri_plugin_dialog::DialogExt;
    let dir = projects_dir();
    let _ = fs::create_dir_all(&dir);
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog()
        .file()
        .set_directory(dir)
        .add_filter("PeDitX Project", &["json"])
        .pick_file(move |path| {
            let _ = tx.send(path.map(|p| p.to_string()));
        });
    let chosen = rx.recv().map_err(|e| e.to_string())?;
    match chosen {
        Some(p) => {
            let content = fs::read_to_string(&p).map_err(|e| e.to_string())?;
            Ok(Some(json!({ "path": p, "content": content })))
        }
        None => Ok(None),
    }
}

#[tauri::command]
fn read_project_file(path: String) -> Result<String, String> {
    if !path.to_lowercase().ends_with(".json") {
        return Err("Only .json project files can be opened.".into());
    }
    fs::read_to_string(&path).map_err(|e| e.to_string())
}

fn list_json_files(dir: &Path) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    if let Ok(entries) = fs::read_dir(dir) {
        for e in entries.flatten() {
            let path = e.path();
            let name = e.file_name().to_string_lossy().to_string();
            if !path.is_file() || !name.to_lowercase().ends_with(".json") {
                continue;
            }
            let meta = e.metadata().ok();
            let modified_ms = meta
                .as_ref()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            out.push(json!({
                "name": name,
                "path": path.to_string_lossy(),
                "modified_ms": modified_ms,
                "size": meta.map(|m| m.len()).unwrap_or(0),
            }));
        }
    }
    out.sort_by(|a, b| {
        b["modified_ms"]
            .as_u64()
            .unwrap_or(0)
            .cmp(&a["modified_ms"].as_u64().unwrap_or(0))
    });
    out
}

#[tauri::command]
fn list_project_files() -> Vec<Value> {
    list_json_files(&projects_dir())
}

/// Rotating autosave: autosave-<epoch-ms>.peditx.json, keep newest `keep`.
#[tauri::command]
fn save_autosave(content: String, keep: usize) -> Result<String, String> {
    validate_json(&content)?;
    let dir = autosave_dir();
    let target = dir.join(format!("autosave-{}.peditx.json", epoch_millis()));
    write_text_atomic(&target, &content)?;
    let mut names: Vec<String> = Vec::new();
    if let Ok(entries) = fs::read_dir(&dir) {
        for e in entries.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if name.starts_with("autosave-") && name.ends_with(".peditx.json") {
                names.push(name);
            }
        }
    }
    names.sort();
    let excess = names.len().saturating_sub(keep.max(1));
    for name in names.iter().take(excess) {
        let _ = fs::remove_file(dir.join(name));
    }
    Ok(target.to_string_lossy().to_string())
}

#[tauri::command]
fn list_autosaves() -> Vec<Value> {
    list_json_files(&autosave_dir())
        .into_iter()
        .filter(|v| {
            v["name"]
                .as_str()
                .map(|n| n.starts_with("autosave-"))
                .unwrap_or(false)
        })
        .collect()
}

#[tauri::command]
fn clear_autosaves() -> Result<(), String> {
    let dir = autosave_dir();
    if let Ok(entries) = fs::read_dir(&dir) {
        for e in entries.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if name.starts_with("autosave-") && name.ends_with(".peditx.json") {
                let _ = fs::remove_file(e.path());
            }
        }
    }
    Ok(())
}

/// Crash marker: written {cleanExit:false} at startup, {cleanExit:true}
/// on clean unload. A false marker + a fresh autosave = offer recovery.
#[tauri::command]
fn read_session_marker() -> Option<String> {
    fs::read_to_string(autosave_dir().join("session.json")).ok()
}

#[tauri::command]
fn write_session_marker(content: String) -> Result<(), String> {
    validate_json(&content)?;
    write_text_atomic(&autosave_dir().join("session.json"), &content)
}

/// Copy imported audio into <install>/imports with a unique name, so the
/// project keeps playing after the original file moves.
#[tauri::command]
fn import_audio_file(filename: String, data_base64: String) -> Result<Value, String> {
    let safe = sanitize_file_name(&filename);
    let ext = safe.rsplit('.').next().unwrap_or("").to_lowercase();
    if !matches!(ext.as_str(), "wav" | "mp3" | "flac" | "ogg" | "m4a") {
        return Err(format!("Unsupported audio format: .{}", ext));
    }
    if data_base64.len() > 700_000_000 {
        return Err("Audio file is too large to import (over ~512 MB).".into());
    }
    let bytes = base64_decode(&data_base64)?;
    let dir = imports_dir();
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let stem = safe
        .rsplit_once('.')
        .map(|(stem, _)| stem)
        .unwrap_or(&safe)
        .trim()
        .to_string();
    let stem = if stem.is_empty() {
        "audio".to_string()
    } else {
        stem
    };
    let mut candidate = format!("{}.{}", stem, ext);
    let mut n = 1;
    while dir.join(&candidate).exists() {
        candidate = format!("{}-{}.{}", stem, n, ext);
        n += 1;
    }
    let target = dir.join(&candidate);
    fs::write(&target, &bytes).map_err(|e| e.to_string())?;
    Ok(json!({
        "path": target.to_string_lossy(),
        "filename": candidate,
        "size": bytes.len(),
    }))
}

/// Read audio bytes for a `local-file:` reference. Restricted to the
/// install folder subtree so a crafted project file cannot read arbitrary
/// files off the machine.
#[tauri::command]
fn read_local_audio(path: String) -> Result<Value, String> {
    let ext = path.rsplit('.').next().unwrap_or("").to_lowercase();
    let content_type = match ext.as_str() {
        "wav" => "audio/wav",
        "mp3" => "audio/mpeg",
        "flac" => "audio/flac",
        "ogg" => "audio/ogg",
        "m4a" => "audio/mp4",
        _ => return Err(format!("Unsupported audio format: .{}", ext)),
    };
    let canonical = fs::canonicalize(&path).map_err(|e| e.to_string())?;
    let root = fs::canonicalize(install_dir()).map_err(|e| e.to_string())?;
    if !canonical.starts_with(&root) {
        return Err("Imported audio must live inside the install folder.".into());
    }
    let bytes = fs::read(&canonical).map_err(|e| e.to_string())?;
    Ok(json!({
        "ok": true,
        "status": 200,
        "data_base64": base64_encode(&bytes),
        "content_type": content_type,
    }))
}

// ---- Phase 2: microphone recordings + multi-file stem export ----
// Recordings live in <install>/recordings (referenced as local-file:,
// so project save/autosave include them); stem export writes every
// stem into one user-picked folder defaulting to <install>/outputs.

fn recordings_dir() -> PathBuf {
    install_dir().join("recordings")
}

fn unique_path(dir: &Path, filename: &str) -> PathBuf {
    let safe = sanitize_file_name(filename);
    let (stem, ext) = match safe.rsplit_once('.') {
        Some((stem, ext)) if !stem.trim().is_empty() => {
            (stem.trim().to_string(), ext.to_lowercase())
        }
        _ => (safe.clone(), String::new()),
    };
    let stem = if stem.is_empty() {
        "audio".to_string()
    } else {
        stem
    };
    let mut candidate = if ext.is_empty() {
        stem.clone()
    } else {
        format!("{}.{}", stem, ext)
    };
    let mut n = 1;
    while dir.join(&candidate).exists() {
        candidate = if ext.is_empty() {
            format!("{}-{}", stem, n)
        } else {
            format!("{}-{}.{}", stem, n, ext)
        };
        n += 1;
    }
    dir.join(candidate)
}

/// Save a microphone take / comp render as WAV in <install>/recordings
/// with a unique name. Returns the absolute path for local-file:.
#[tauri::command]
fn save_recording_file(filename: String, data_base64: String) -> Result<Value, String> {
    let safe = sanitize_file_name(&filename);
    if !safe.to_lowercase().ends_with(".wav") {
        return Err("Recordings are saved as .wav files.".into());
    }
    if data_base64.len() > 700_000_000 {
        return Err("Recording is too large (over ~512 MB).".into());
    }
    let bytes = base64_decode(&data_base64)?;
    let dir = recordings_dir();
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let target = unique_path(&dir, &safe);
    fs::write(&target, &bytes).map_err(|e| e.to_string())?;
    Ok(json!({
        "path": target.to_string_lossy(),
        "filename": target
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default(),
        "size": bytes.len(),
    }))
}

/// Export several files (all stems) into one folder picked by the
/// user, defaulting to <install>/outputs. Names are sanitized and
/// made unique; existing files are never overwritten silently.
/// Returns the written paths, or null when the dialog is cancelled.
#[tauri::command]
fn save_files_to_folder(
    app: tauri::AppHandle,
    files: Vec<Value>,
) -> Result<Option<Vec<String>>, String> {
    use tauri_plugin_dialog::DialogExt;
    if files.is_empty() {
        return Err("No files to export.".into());
    }
    if files.len() > 128 {
        return Err("Too many files in one export.".into());
    }
    let mut decoded: Vec<(String, Vec<u8>)> = Vec::new();
    for file in &files {
        let filename = file
            .get("filename")
            .and_then(|v| v.as_str())
            .ok_or("Export file is missing a filename.")?;
        let data = file
            .get("data_base64")
            .and_then(|v| v.as_str())
            .ok_or("Export file is missing data.")?;
        if data.len() > 700_000_000 {
            return Err("An export file is too large (over ~512 MB).".into());
        }
        decoded.push((sanitize_file_name(filename), base64_decode(data)?));
    }
    let outputs = install_dir().join("outputs");
    let _ = fs::create_dir_all(&outputs);
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog()
        .file()
        .set_directory(outputs)
        .pick_folder(move |path| {
            let _ = tx.send(path.map(|p| p.to_string()));
        });
    let chosen = rx.recv().map_err(|e| e.to_string())?;
    let dir = match chosen {
        Some(p) => PathBuf::from(p),
        None => return Ok(None),
    };
    let mut written: Vec<String> = Vec::new();
    for (filename, bytes) in &decoded {
        let target = unique_path(&dir, filename);
        fs::write(&target, bytes).map_err(|e| e.to_string())?;
        written.push(target.to_string_lossy().to_string());
    }
    Ok(Some(written))
}

/// Root for every cache/temp/home redirect handed to child processes.
/// Lives inside the user-chosen install folder, never on C: by default.
fn data_dir() -> PathBuf {
    install_dir()
}

fn contained_env_pairs(root: &Path) -> Vec<(&'static str, PathBuf)> {
    let cache = root.join(".cache");
    let home = root.join(".home");
    vec![
        ("PIP_CACHE_DIR", cache.join("pip")),
        ("UV_CACHE_DIR", cache.join("uv")),
        ("HF_HOME", cache.join("huggingface")),
        ("HF_HUB_CACHE", cache.join("huggingface").join("hub")),
        (
            "TRANSFORMERS_CACHE",
            cache.join("huggingface").join("transformers"),
        ),
        (
            "SENTENCE_TRANSFORMERS_HOME",
            cache.join("sentence-transformers"),
        ),
        ("TORCH_HOME", cache.join("torch")),
        ("TORCH_EXTENSIONS_DIR", cache.join("torch-extensions")),
        // Triton (triton-windows) JIT-compiles kernels on first use and
        // caches them under ~/.triton by default — pin it inside install.
        ("TRITON_CACHE_DIR", cache.join("triton")),
        ("TORCHINDUCTOR_CACHE_DIR", cache.join("torchinductor")),
        ("CUDA_CACHE_PATH", cache.join("cuda")),
        (
            "HF_DATASETS_CACHE",
            cache.join("huggingface").join("datasets"),
        ),
        ("VLLM_CACHE_ROOT", cache.join("vllm")),
        ("GRADIO_TEMP_DIR", root.join(".tmp").join("gradio")),
        // Bundled ACE-Step reads ACESTEP_TMPDIR for its temp root; without
        // it the lifespan code falls back to <ace-dir>/.cache (still inside
        // install when bundled, but outside if user picked an external
        // ACE folder) — pin it to the install folder explicitly.
        // Generated audio is written under ACESTEP_TMPDIR/api_audio and served
        // from there; pin it to <install>/outputs so library tracks are not
        // lost when .tmp is cleaned and do not grow a temp folder forever.
        ("ACESTEP_TMPDIR", root.join("outputs")),
        ("XDG_CACHE_HOME", cache.clone()),
        ("XDG_DATA_HOME", home.join(".local").join("share")),
        ("XDG_CONFIG_HOME", home.join(".config")),
        ("NUMBA_CACHE_DIR", cache.join("numba")),
        ("MPLCONFIGDIR", cache.join("matplotlib")),
        ("MODELSCOPE_CACHE", cache.join("modelscope")),
        ("PYTHONPYCACHEPREFIX", cache.join("pycache")),
        ("TEMP", root.join(".tmp")),
        ("TMP", root.join(".tmp")),
        ("TMPDIR", root.join(".tmp")),
        ("HOME", home.clone()),
        ("USERPROFILE", home.clone()),
        ("APPDATA", home.join("AppData").join("Roaming")),
        ("LOCALAPPDATA", home.join("AppData").join("Local")),
    ]
}

/// Pin every cache/temp/home location a child process might use to the
/// install folder, so pip/HF/Torch cannot silently spill onto C:.
fn apply_contained_env(cmd: &mut Command) {
    apply_contained_env_mode(cmd, true);
}

/// Same pins without creating the folders: read-only probes and process
/// management (taskkill, port-owner queries) get the contained
/// TEMP/HOME/cache locations too, but a probe must not mutate the disk.
fn apply_contained_env_mode(cmd: &mut Command, create_dirs: bool) {
    let root = data_dir();
    for (key, path) in contained_env_pairs(&root) {
        if create_dirs {
            let _ = fs::create_dir_all(&path);
        }
        cmd.env(key, path);
    }
    cmd.env("PYTHONNOUSERSITE", "1");
    cmd.env("PYTHONUSERBASE", root.join(".home").join("python-userbase"));
    cmd.env(
        "UV_PYTHON_INSTALL_DIR",
        root.join(".cache").join("uv-python"),
    );
    cmd.env("UV_TOOL_DIR", root.join(".cache").join("uv-tools"));
    if cfg!(windows) {
        // Native libs resolving home via HOMEDRIVE+HOMEPATH would otherwise
        // bypass the USERPROFILE pin and land on the real C: profile.
        let root_str = root.to_string_lossy().to_string();
        if root_str.len() >= 2 && root_str.as_bytes()[1] == b':' {
            cmd.env("HOMEDRIVE", &root_str[..2]);
            cmd.env("HOMEPATH", &root_str[2..]);
        }
    }
}

/// Run a short read-only command hidden-console with contained env pins
/// (no folder creation) and capture its output. Every quick spawn in
/// this file (tool probes, port-owner queries, taskkill) goes through
/// here or run_command_checked, so none can flash a console window or
/// spill temp/home onto C:.
fn run_capture(cmd: &mut Command) -> std::io::Result<std::process::Output> {
    no_window(cmd);
    apply_contained_env_mode(cmd, false);
    cmd.stdin(Stdio::null()).output()
}

fn find_in_path(name: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    let exts: Vec<String> = if cfg!(windows) {
        std::env::var("PATHEXT")
            .unwrap_or_else(|_| ".EXE;.CMD;.BAT".into())
            .split(';')
            .map(|e| e.to_lowercase())
            .collect()
    } else {
        vec![String::new()]
    };
    for dir in std::env::split_paths(&path_var) {
        let direct = dir.join(name);
        if direct.is_file() {
            return Some(direct);
        }
        if cfg!(windows) && Path::new(name).extension().is_none() {
            for ext in &exts {
                let cand = dir.join(format!("{}{}", name, ext));
                if cand.is_file() {
                    return Some(cand);
                }
            }
        }
    }
    None
}

fn is_store_stub(path: &Path) -> bool {
    path.to_string_lossy()
        .to_lowercase()
        .contains("\\windowsapps\\")
        || path
            .to_string_lossy()
            .to_lowercase()
            .contains("/windowsapps/")
}

fn check_tool(name: &str, args: &[&str]) -> ToolInfo {
    let resolved = find_in_path(name);
    if let Some(ref p) = resolved {
        if is_store_stub(p) {
            return ToolInfo {
                found: false,
                version: None,
                path: Some(p.to_string_lossy().to_string()),
            };
        }
    }
    match run_capture(Command::new(name).args(args)) {
        Ok(out) if out.status.success() => {
            let text = format!(
                "{}{}",
                String::from_utf8_lossy(&out.stdout),
                String::from_utf8_lossy(&out.stderr)
            );
            ToolInfo {
                found: true,
                version: Some(text.trim().lines().next().unwrap_or("").trim().to_string()),
                path: resolved.map(|p| p.to_string_lossy().to_string()),
            }
        }
        _ => ToolInfo {
            found: false,
            version: None,
            path: resolved.map(|p| p.to_string_lossy().to_string()),
        },
    }
}

#[derive(Clone, Debug)]
struct PythonCandidate {
    program: String,
    prefix_args: Vec<String>,
    version: (u32, u32),
    path: Option<String>,
}

fn parse_python_version(text: &str) -> Option<(u32, u32)> {
    // Accepts "Python 3.11.9" anywhere in the output.
    let idx = text.find("Python ")?;
    let rest = &text[idx + 7..];
    let mut parts = rest.split(|c: char| !c.is_ascii_digit() && c != '.');
    let ver = parts.next()?;
    let mut nums = ver.split('.');
    let major: u32 = nums.next()?.parse().ok()?;
    let minor: u32 = nums.next()?.parse().ok()?;
    Some((major, minor))
}

fn python_candidates() -> Vec<(String, Vec<String>)> {
    if cfg!(windows) {
        vec![
            // 3.11 first: the flash-attn Windows wheel is cp311-only,
            // 3.12 silently falls back to SDPA.
            ("py".into(), vec!["-3.11".into()]),
            ("py".into(), vec!["-3.12".into()]),
            ("py".into(), vec!["-3".into()]),
            ("python".into(), vec![]),
            ("python3".into(), vec![]),
        ]
    } else {
        vec![
            ("python3.11".into(), vec![]),
            ("python3.12".into(), vec![]),
            ("python3".into(), vec![]),
            ("python".into(), vec![]),
        ]
    }
}

/// Find a real Python 3.11/3.12. On Windows this tries the py launcher
/// first and rejects the Microsoft Store stub under WindowsApps.
fn find_python() -> Option<PythonCandidate> {
    for (program, prefix) in python_candidates() {
        let resolved = find_in_path(&program);
        if program != "py" {
            if let Some(ref p) = resolved {
                if is_store_stub(p) {
                    continue;
                }
            }
        }
        let out = match run_capture(Command::new(&program).args(&prefix).arg("--version")) {
            Ok(o) => o,
            Err(_) => continue,
        };
        if !out.status.success() {
            continue;
        }
        let text = format!(
            "{}{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        if let Some(version) = parse_python_version(&text) {
            if version == (3, 11) || version == (3, 12) {
                return Some(PythonCandidate {
                    program,
                    prefix_args: prefix,
                    version,
                    path: resolved.map(|p| p.to_string_lossy().to_string()),
                });
            }
        }
    }
    None
}

fn python_tool_info() -> ToolInfo {
    match find_python() {
        Some(py) => ToolInfo {
            found: true,
            version: Some(format!(
                "Python {}.{} ({}{})",
                py.version.0,
                py.version.1,
                py.program,
                if py.prefix_args.is_empty() {
                    String::new()
                } else {
                    format!(" {}", py.prefix_args.join(" "))
                }
            )),
            path: py.path,
        },
        None => ToolInfo {
            found: false,
            version: None,
            path: None,
        },
    }
}

fn detect_hardware() -> HardwareInfo {
    let platform = std::env::consts::OS.to_string();
    let mut vram_gb: Option<f64> = None;
    let mut device = "CPU".to_string();
    let mut cuda_available = false;
    let mut mps_available = false;
    let mut rocm_available = false;

    if let Ok(out) = run_capture(Command::new("nvidia-smi").args([
        "--query-gpu=name,memory.total",
        "--format=csv,noheader,nounits",
    ])) {
        if out.status.success() {
            // One line per GPU: "name, memory.total" with memory in MiB.
            // Report the largest card (the one generation should target),
            // not blindly GPU 0 which may be a small display adapter.
            let text = String::from_utf8_lossy(&out.stdout);
            for line in text.lines() {
                let parts: Vec<&str> = line.rsplitn(2, ',').collect();
                if parts.len() == 2 {
                    if let Ok(mib) = parts[0].trim().parse::<f64>() {
                        let gib = mib / 1024.0;
                        if vram_gb.map(|v| gib > v).unwrap_or(true) {
                            vram_gb = Some(gib);
                            device = parts[1].trim().to_string();
                            cuda_available = true;
                        }
                    }
                }
            }
        }
    }

    if !cuda_available && platform == "macos" && std::env::consts::ARCH == "aarch64" {
        // Apple Silicon only; Intel Macs have no MPS. Unified-memory size
        // is not probed here, so VRAM stays unknown rather than guessed.
        mps_available = true;
        device = "Apple Silicon (MPS, VRAM not probed)".to_string();
    }

    if !cuda_available && !mps_available {
        if let Ok(out) = run_capture(Command::new("rocm-smi").arg("--showmeminfo").arg("vram")) {
            if out.status.success() {
                rocm_available = true;
                device = "AMD ROCm".to_string();
                // Lines look like:
                // GPU[0] : VRAM Total Memory (B): 17163091968
                let text = String::from_utf8_lossy(&out.stdout);
                for line in text.lines() {
                    if line.contains("VRAM Total Memory") {
                        if let Some(bytes_str) = line.rsplit(':').next() {
                            if let Ok(bytes) = bytes_str.trim().parse::<f64>() {
                                let gib = bytes / 1_073_741_824.0;
                                if vram_gb.map(|v| gib > v).unwrap_or(true) {
                                    vram_gb = Some(gib);
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    let tier = match vram_gb {
        Some(v) if v <= 4.0 => "tier1 (≤4GB)",
        Some(v) if v <= 6.0 => "tier2 (4-6GB)",
        Some(v) if v <= 8.0 => "tier3 (6-8GB)",
        Some(v) if v <= 12.0 => "tier4 (8-12GB)",
        Some(v) if v <= 16.0 => "tier5 (12-16GB)",
        Some(v) if v <= 20.0 => "tier6a (16-20GB)",
        Some(v) if v <= 24.0 => "tier6b (20-24GB)",
        Some(_) => "unlimited (24GB+)",
        None => "unknown (CPU / VRAM not probed)",
    };

    HardwareInfo {
        platform,
        device,
        vram_gb,
        tier: tier.to_string(),
        cuda_available,
        mps_available,
        rocm_available,
    }
}

/// Free space of the drive holding one folder. `free_bytes` is the
/// authoritative figure; `free_gb` is derived from it (GiB, labelled GB).
/// Both are None when the drive cannot be identified or measured — the UI
/// shows "Unknown" rather than a guessed or defaulted (e.g. C:) number.
#[derive(Clone, Serialize)]
struct DiskSpace {
    /// "E:" on Windows, "\\server\share" for UNC, mount point on POSIX.
    drive: Option<String>,
    path: String,
    free_bytes: Option<u64>,
    free_gb: Option<f64>,
}

/// Sanity cap: no consumer drive has >1 PiB free; above this is a parse bug.
const MAX_FREE_BYTES: u64 = 1 << 50;

/// Strictly parse plain-integer byte output: bare decimal digits only, no
/// grouping commas, decimals, exponents or signs, and within the cap.
/// Mirrors parseFreeBytesOutput in src/lib/diskSpace.ts.
fn parse_free_bytes(text: &str) -> Option<u64> {
    let t = text.trim();
    if t.is_empty() || !t.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let bytes: u64 = t.parse().ok()?;
    if bytes > MAX_FREE_BYTES {
        None
    } else {
        Some(bytes)
    }
}

/// (root to measure, display label) for a Windows path, or None when the
/// path carries no drive (relative / drive-relative): never guess C:.
/// Handles "E:\AI", "e:/AI", "\\?\E:\AI" and "\\server\share\models".
fn disk_root(path: &Path) -> Option<(String, String)> {
    let mut s = path.to_string_lossy().replace('/', "\\");
    for prefix in ["\\\\?\\UNC\\", "\\\\.\\UNC\\"] {
        if let Some(stripped) = s.strip_prefix(prefix).map(|r| format!("\\\\{r}")) {
            s = stripped;
            break;
        }
    }
    for prefix in ["\\\\?\\", "\\\\.\\"] {
        if let Some(stripped) = s.strip_prefix(prefix).map(|r| r.to_string()) {
            s = stripped;
            break;
        }
    }
    let bytes = s.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        if bytes.len() == 2 || bytes[2] == b'\\' {
            let letter = (bytes[0] as char).to_ascii_uppercase();
            return Some((format!("{letter}:\\"), format!("{letter}:")));
        }
        return None; // drive-relative "E:models" — drive is ambiguous
    }
    if let Some(rest) = s.strip_prefix("\\\\") {
        let mut parts = rest.split('\\').filter(|p| !p.is_empty());
        if let (Some(server), Some(share)) = (parts.next(), parts.next()) {
            let label = format!("\\\\{server}\\{share}");
            return Some((format!("{label}\\"), label));
        }
    }
    None
}

/// Free bytes of a Windows drive root via [System.IO.DriveInfo] — unlike
/// Get-PSDrive it cannot resolve to a non-filesystem PSDrive, reports
/// AvailableFreeSpace (quota-aware, what a download can actually use),
/// and IsReady distinguishes "not ready" from a genuinely full drive.
/// Output is one plain invariant-culture integer; anything else is None.
fn windows_free_bytes(root: &str) -> Option<u64> {
    let escaped = root.replace('\'', "''");
    let script = format!(
        "try {{ $d = [System.IO.DriveInfo]::new('{escaped}'); \
         if (-not $d.IsReady) {{ exit 1 }}; \
         [Console]::Out.Write($d.AvailableFreeSpace.ToString(\
         [System.Globalization.CultureInfo]::InvariantCulture)) }} \
         catch {{ exit 1 }}"
    );
    let out = run_capture(Command::new("powershell").args([
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        &script,
    ]))
    .ok()?;
    if !out.status.success() {
        return None;
    }
    parse_free_bytes(&String::from_utf8_lossy(&out.stdout))
}

/// (mount point, free bytes) via df on the nearest existing ancestor —
/// the checkpoints folder may not exist yet before the first download.
fn posix_free_bytes(path: &Path) -> (Option<String>, Option<u64>) {
    let mut probe = path;
    while !probe.exists() {
        match probe.parent() {
            Some(parent) => probe = parent,
            None => return (None, None),
        }
    }
    let out = match run_capture(Command::new("df").args(["-Pk", probe.to_str().unwrap_or(".")])) {
        Ok(out) if out.status.success() => out,
        _ => return (None, None),
    };
    let text = String::from_utf8_lossy(&out.stdout);
    let cols: Vec<&str> = match text.lines().nth(1) {
        Some(line) => line.split_whitespace().collect(),
        None => return (None, None),
    };
    let free_bytes = cols
        .get(3)
        .and_then(|kb| kb.parse::<u64>().ok())
        .and_then(|kb| kb.checked_mul(1024))
        .filter(|bytes| *bytes <= MAX_FREE_BYTES);
    (cols.get(5).map(|mount| mount.to_string()), free_bytes)
}

/// Measure the drive holding `path` itself — callers pass the install
/// folder / checkpoints folder, never a derived or compile-time path.
fn disk_space(path: &Path) -> DiskSpace {
    let (drive, free_bytes) = if cfg!(windows) {
        match disk_root(path) {
            Some((root, label)) => (Some(label), windows_free_bytes(&root)),
            None => (None, None),
        }
    } else {
        posix_free_bytes(path)
    };
    DiskSpace {
        drive,
        path: path.to_string_lossy().to_string(),
        free_bytes,
        free_gb: free_bytes.map(|bytes| bytes as f64 / 1_073_741_824.0),
    }
}

fn venv_dir(state: &EngineState) -> PathBuf {
    state.ace_dir().join(".venv")
}

fn venv_python(state: &EngineState) -> PathBuf {
    let base = venv_dir(state);
    if cfg!(windows) {
        base.join("Scripts").join("python.exe")
    } else {
        base.join("bin").join("python")
    }
}

/// Facts about the .venv on disk. Healthy is earned, not assumed: the
/// folder exists, its python executable exists AND runs `--version`
/// (hidden console) reporting 3.11/3.12, and pyvenv.cfg is present.
/// Mirrors classifyVenv/decideVenvAction in src/lib/backendState.ts.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum VenvHealth {
    Missing,
    Healthy,
    Broken,
}

struct VenvFacts {
    health: VenvHealth,
    version: Option<String>,
    error: Option<String>,
}

fn classify_venv(
    dir_exists: bool,
    python_exists: bool,
    python_runs: bool,
    version: Option<&str>,
    pyvenv_cfg_exists: bool,
    probe_error: Option<&str>,
) -> (VenvHealth, Option<String>) {
    if !dir_exists {
        return (VenvHealth::Missing, None);
    }
    if !python_exists {
        return (
            VenvHealth::Broken,
            Some(
                "The .venv folder exists but its python executable is missing \
                 (half-created or half-deleted environment)."
                    .into(),
            ),
        );
    }
    if !python_runs {
        return (
            VenvHealth::Broken,
            Some(probe_error.map(|e| e.to_string()).unwrap_or_else(|| {
                "The .venv python executable exists but does not run \
                         (corrupt or locked environment)."
                    .into()
            })),
        );
    }
    let minor = version.and_then(parse_python_version);
    if minor != Some((3, 11)) && minor != Some((3, 12)) {
        return (
            VenvHealth::Broken,
            Some(format!(
                "The .venv python is {}; ACE-Step needs Python 3.11 or 3.12.",
                version.unwrap_or("an unknown version")
            )),
        );
    }
    if !pyvenv_cfg_exists {
        return (
            VenvHealth::Broken,
            Some(
                "pyvenv.cfg is missing, so this folder is not a working \
                 virtual environment."
                    .into(),
            ),
        );
    }
    (VenvHealth::Healthy, None)
}

fn venv_facts(state: &EngineState) -> VenvFacts {
    let dir = venv_dir(state);
    let py = venv_python(state);
    let dir_exists = dir.is_dir();
    let python_exists = py.is_file();
    let (python_runs, version, probe_error) = if python_exists {
        match run_capture(Command::new(&py).arg("--version")) {
            Ok(out) if out.status.success() => {
                let text = format!(
                    "{}{}",
                    String::from_utf8_lossy(&out.stdout),
                    String::from_utf8_lossy(&out.stderr)
                );
                (true, Some(text.trim().to_string()), None)
            }
            Ok(out) => {
                let text = format!(
                    "{}{}",
                    String::from_utf8_lossy(&out.stdout),
                    String::from_utf8_lossy(&out.stderr)
                );
                (
                    false,
                    None,
                    Some(format!(
                        "{} --version exited with {}: {}",
                        py.display(),
                        out.status,
                        text.trim()
                    )),
                )
            }
            Err(e) => (
                false,
                None,
                Some(format!("{} could not be started: {}", py.display(), e)),
            ),
        }
    } else {
        (false, None, None)
    };
    let (health, error) = classify_venv(
        dir_exists,
        python_exists,
        python_runs,
        version.as_deref(),
        dir.join("pyvenv.cfg").is_file(),
        probe_error.as_deref(),
    );
    VenvFacts {
        health,
        version,
        error,
    }
}

fn venv_info(state: &EngineState) -> VenvInfo {
    let facts = venv_facts(state);
    let py = venv_python(state);
    VenvInfo {
        exists: venv_dir(state).is_dir(),
        python: if py.is_file() {
            Some(py.to_string_lossy().to_string())
        } else {
            None
        },
        version: facts.version,
        dir: venv_dir(state).to_string_lossy().to_string(),
        state: match facts.health {
            VenvHealth::Missing => "missing",
            VenvHealth::Healthy => "healthy",
            VenvHealth::Broken => "broken",
        }
        .to_string(),
        error: facts.error,
    }
}

/// Is this listener our own engine? True when the executable is this
/// install's venv python, or the command line runs acestep.api_server
/// from this install's ACE folder. Anything else is foreign and must
/// never be killed by us.
fn is_our_engine_process(
    executable: Option<&str>,
    command_line: Option<&str>,
    venv: &Path,
    ace_dir: &Path,
) -> bool {
    let norm = |v: &str| v.replace('/', "\\").to_lowercase();
    let venv_norm = norm(&venv.to_string_lossy());
    if let Some(exe) = executable {
        let exe_norm = norm(exe);
        if exe_norm.starts_with(&format!("{}\\", venv_norm.trim_end_matches('\\'))) {
            return true;
        }
    }
    if let Some(cmd) = command_line {
        let cmd_norm = norm(cmd);
        let ace_norm = norm(&ace_dir.to_string_lossy());
        if cmd_norm.contains("acestep.api_server")
            && (cmd_norm.contains(&venv_norm) || cmd_norm.contains(&ace_norm))
        {
            return true;
        }
    }
    false
}

struct RawPortOwner {
    pid: u32,
    name: Option<String>,
    exe: Option<String>,
    cmd: Option<String>,
    parent_exe: Option<String>,
    parent_cmd: Option<String>,
}

fn parse_port_owner_json(text: &str) -> Option<RawPortOwner> {
    let v: Value = serde_json::from_str(text.trim()).ok()?;
    let pid = v.get("pid")?.as_u64()? as u32;
    let field = |key: &str| {
        v.get(key)
            .and_then(|x| x.as_str())
            .map(|x| x.trim().to_string())
            .filter(|x| !x.is_empty())
    };
    Some(RawPortOwner {
        pid,
        name: field("name"),
        exe: field("exe"),
        cmd: field("cmd"),
        parent_exe: field("pexe"),
        parent_cmd: field("pcmd"),
    })
}

/// Who is listening on the engine port? Windows: Get-NetTCPConnection +
/// Win32_Process (name/exe/command line). POSIX: lsof + ps. Read-only,
/// hidden-console, contained env. Owner None + listening true means
/// something holds the port but could not be identified.
fn engine_port_status(state: &EngineState) -> PortStatus {
    let mut owner: Option<PortOwner> = None;
    if cfg!(windows) {
        let script = format!(
            "$c = Get-NetTCPConnection -LocalPort {} -State Listen \
             -ErrorAction SilentlyContinue | Select-Object -First 1; \
             if (-not $c) {{ exit 0 }}; \
             $p = Get-CimInstance Win32_Process \
             -Filter ('ProcessId=' + $c.OwningProcess) \
             -ErrorAction SilentlyContinue; \
             $pp = $null; if ($p) {{ $pp = Get-CimInstance Win32_Process \
             -Filter ('ProcessId=' + $p.ParentProcessId) \
             -ErrorAction SilentlyContinue }}; \
             [pscustomobject]@{{pid=[int]$c.OwningProcess; name=$p.Name; \
             exe=$p.ExecutablePath; cmd=$p.CommandLine; \
             pexe=$pp.ExecutablePath; pcmd=$pp.CommandLine}} | \
             ConvertTo-Json -Compress",
            API_PORT
        );
        if let Ok(out) = run_capture(Command::new("powershell").args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            &script,
        ])) {
            if out.status.success() {
                if let Some(raw) = parse_port_owner_json(&String::from_utf8_lossy(&out.stdout)) {
                    // The listener may be the base-interpreter child of
                    // our venv launcher; the parent identifies it as ours.
                    let ours = is_our_engine_process(
                        raw.exe.as_deref(),
                        raw.cmd.as_deref(),
                        &venv_dir(state),
                        &state.ace_dir(),
                    ) || is_our_engine_process(
                        raw.parent_exe.as_deref(),
                        raw.parent_cmd.as_deref(),
                        &venv_dir(state),
                        &state.ace_dir(),
                    );
                    owner = Some(PortOwner {
                        pid: raw.pid,
                        process_name: raw.name,
                        executable_path: raw.exe,
                        command_line: raw.cmd,
                        ours,
                    });
                }
            }
        }
    } else if let Ok(out) = run_capture(Command::new("lsof").args([
        "-nP",
        &format!("-iTCP:{}", API_PORT),
        "-sTCP:LISTEN",
        "-t",
    ])) {
        if out.status.success() {
            if let Some(pid) = String::from_utf8_lossy(&out.stdout)
                .lines()
                .next()
                .and_then(|l| l.trim().parse::<u32>().ok())
            {
                let ps = run_capture(Command::new("ps").args([
                    "-p",
                    &pid.to_string(),
                    "-o",
                    "comm=,args=",
                ]))
                .ok()
                .filter(|o| o.status.success())
                .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
                .filter(|t| !t.is_empty());
                let (name, cmd) = match ps {
                    Some(text) => {
                        let mut parts = text.splitn(2, char::is_whitespace);
                        (
                            parts.next().map(|x| x.to_string()),
                            parts.next().map(|x| x.trim().to_string()),
                        )
                    }
                    None => (None, None),
                };
                let ours = is_our_engine_process(
                    name.as_deref(),
                    cmd.as_deref(),
                    &venv_dir(state),
                    &state.ace_dir(),
                );
                owner = Some(PortOwner {
                    pid,
                    process_name: name,
                    executable_path: None,
                    command_line: cmd,
                    ours,
                });
            }
        }
    }
    let listening =
        owner.is_some() || std::net::TcpListener::bind(("127.0.0.1", API_PORT)).is_err();
    PortStatus {
        port: API_PORT,
        listening,
        owner,
    }
}

fn probe_environment_inner(state: &EngineState) -> EnvProbe {
    let ace_dir = state.ace_dir();
    // Measure the drives the user actually chose: the install folder and
    // the checkpoints folder (models download there). The old probe used
    // ace_dir, which falls back to a compile-time builder path when the
    // bundled engine folder is absent — i.e. some other machine's drive.
    let install = install_dir();
    let checkpoints = checkpoints_root(state);
    let install_disk = disk_space(&install);
    let checkpoints_disk = match (disk_root(&install), disk_root(&checkpoints)) {
        (Some((a, _)), Some((b, _))) if a.eq_ignore_ascii_case(&b) => DiskSpace {
            path: display_text(&checkpoints.to_string_lossy()),
            ..install_disk.clone()
        },
        _ => disk_space(&checkpoints),
    };
    EnvProbe {
        python: python_tool_info(),
        uv: check_tool("uv", &["--version"]),
        git: check_tool("git", &["--version"]),
        venv: venv_info(state),
        hardware: detect_hardware(),
        disk_free_gb: checkpoints_disk.free_gb,
        install_disk,
        checkpoints_disk,
        ace_project_dir: display_text(&ace_dir.to_string_lossy()),
        api_default_url: DEFAULT_API_URL.to_string(),
        install_dir: display_text(&install.to_string_lossy()),
        data_dir: display_text(&data_dir().to_string_lossy()),
        checkpoints_dir: display_text(&checkpoints.to_string_lossy()),
        deps_installed: deps_installed(state),
        downloaded_models: downloaded_models(state),
        log_file: display_text(&log_path().to_string_lossy()),
        engine_port: engine_port_status(state),
    }
}

fn checkpoints_root(state: &EngineState) -> PathBuf {
    state
        .checkpoints_dir
        .lock()
        .ok()
        .and_then(|d| d.clone())
        .or_else(load_saved_checkpoints_dir)
        .unwrap_or_else(|| state.ace_dir().join("checkpoints"))
}

/// Honest deps check: a bare .venv without torch/fastapi is not "ready".
fn deps_installed(state: &EngineState) -> bool {
    let venv = state.ace_dir().join(".venv");
    let mut candidates = vec![venv.join("Lib").join("site-packages")];
    if let Ok(entries) = fs::read_dir(venv.join("lib")) {
        for e in entries.flatten() {
            candidates.push(e.path().join("site-packages"));
        }
    }
    candidates.iter().any(|sp| {
        sp.join("torch").join("__init__.py").is_file()
            && sp.join("fastapi").join("__init__.py").is_file()
    })
}

fn checkpoint_dir_ready(dir: &Path) -> bool {
    if dir.join("config.json").is_file() {
        return true;
    }
    fn has_weights(dir: &Path, depth: u8) -> bool {
        if depth > 3 { return false; }
        if let Ok(entries) = fs::read_dir(dir) {
            for e in entries.flatten() {
                let name = e.file_name().to_string_lossy().to_lowercase();
                if name.ends_with(".safetensors") || name.ends_with(".bin") || name.ends_with(".gguf") {
                    return true;
                }
                if e.path().is_dir() && has_weights(&e.path(), depth + 1) { return true; }
            }
        }
        false
    }
    has_weights(dir, 0)
}

/// Model ids actually present on disk (works while the service is stopped,
/// unlike /v1/models). A half-finished download without weights/config is
/// not reported as downloaded.
fn downloaded_models(state: &EngineState) -> Vec<String> {
    let root = checkpoints_root(state);
    let mut found: Vec<String> = Vec::new();
    let mut scan = |dir: &Path, found: &mut Vec<String>| {
        if let Ok(entries) = fs::read_dir(dir) {
            for e in entries.flatten() {
                let name = e.file_name().to_string_lossy().to_string();
                // Main-bundle components include `vae` and
                // `Qwen3-Embedding-0.6B`, which lack the acestep- prefix.
                // Report catalog ids (vae -> acestep-v15-vae).
                let catalog_id = if name == "vae" {
                    "acestep-v15-vae".to_string()
                } else {
                    name.clone()
                };
                if (name.starts_with("acestep-") || name.starts_with("poster-") || name == "vae" || name == "Qwen3-Embedding-0.6B")
                    && e.path().is_dir()
                    && checkpoint_dir_ready(&e.path())
                    && !found.contains(&catalog_id)
                {
                    found.push(catalog_id);
                }
            }
        }
    };
    scan(&root, &mut found);
    for category in ["dit", "dit-xl", "lm", "core", "poster"] {
        scan(&root.join(category), &mut found);
    }
    found.sort();
    found
}

#[tauri::command]
fn probe_environment(state: State<'_, EngineState>) -> EnvProbe {
    probe_environment_inner(&state)
}

fn reap_dead_child(state: &EngineState) {
    let mut guard = match state.child.lock() {
        Ok(g) => g,
        Err(_) => return,
    };
    if let Some(child) = guard.as_mut() {
        if let Ok(Some(status)) = child.try_wait() {
            let pid = child.id();
            *guard = None;
            drop(guard);
            state.started_by_app.store(false, Ordering::SeqCst);
            if let Ok(mut code) = state.last_exit_code.lock() {
                *code = status.code();
            }
            let tail = state.last_log_lines(5);
            let msg = match status.code() {
                Some(code) => format!(
                    "ACE-Step service exited with code {} (PID {}). Last log: {}",
                    code, pid, tail
                ),
                None => format!(
                    "ACE-Step service was terminated by a signal ({}) (PID {}). Last log: {}",
                    status, pid, tail
                ),
            };
            if let Ok(mut st) = state.state.lock() {
                if *st != "stopped" {
                    *st = "error".into();
                }
            }
            if let Ok(mut m) = state.message.lock() {
                *m = msg.clone();
            }
            state.log("error", &msg);
        }
    }
}

fn service_status_inner(state: &EngineState) -> ServiceStatus {
    reap_dead_child(state);
    let pid = state
        .child
        .lock()
        .ok()
        .and_then(|c| c.as_ref().map(|p| p.id()));
    let state_str = state
        .state
        .lock()
        .map(|s| s.clone())
        .unwrap_or_else(|_| "unknown".into());
    ServiceStatus {
        // "Running" was earned by /health answering at start; a dead
        // child is reaped above, so this never claims a corpse is up.
        running: pid.is_some() && state_str == "running",
        pid,
        started_by_app: state.started_by_app.load(Ordering::SeqCst),
        state: state_str,
        message: state.message.lock().map(|s| s.clone()).unwrap_or_default(),
        exit_code: state.last_exit_code.lock().ok().and_then(|c| *c),
        port: API_PORT,
    }
}

#[tauri::command]
fn ace_service_status(state: State<'_, EngineState>) -> ServiceStatus {
    service_status_inner(&state)
}

#[tauri::command]
fn read_ace_logs(state: State<'_, EngineState>, limit: usize) -> Vec<LogEntry> {
    state
        .logs
        .lock()
        .map(|l| {
            let start = l.len().saturating_sub(limit.min(500));
            l[start..].to_vec()
        })
        .unwrap_or_default()
}

fn cancel_active_operation_inner(state: &EngineState) -> ActionResult {
    state.cancel.store(true, Ordering::SeqCst);
    state.log("warn", "Cancellation requested by user.");
    ActionResult {
        ok: true,
        message: "Cancel requested. Active download/start will stop at the next checkpoint.".into(),
        log: None,
    }
}

#[tauri::command]
fn cancel_active_operation(state: State<'_, EngineState>) -> ActionResult {
    cancel_active_operation_inner(&state)
}

#[tauri::command]
fn pick_ace_root(
    app: tauri::AppHandle,
    state: State<'_, EngineState>,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog().file().pick_folder(move |path| {
        let _ = tx.send(path.map(|p| p.to_string()));
    });
    let chosen = rx.recv().map_err(|e| e.to_string())?;
    if let Some(ref dir) = chosen {
        let root = PathBuf::from(dir);
        save_ace_root(&root)?;
        if let Ok(mut slot) = state.ace_root.lock() {
            *slot = Some(root);
        }
        state.log("info", &format!("User selected ACE-Step root: {}", dir));
    }
    Ok(chosen)
}

#[tauri::command]
fn pick_directory(
    app: tauri::AppHandle,
    state: State<'_, EngineState>,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog().file().pick_folder(move |path| {
        let _ = tx.send(path.map(|p| p.to_string()));
    });
    let chosen = rx.recv().map_err(|e| e.to_string())?;
    if let Some(ref dir) = chosen {
        save_config_key("checkpoints_dir", json!(dir))?;
        if let Ok(mut slot) = state.checkpoints_dir.lock() {
            *slot = Some(PathBuf::from(dir));
        }
        state.log(
            "info",
            &format!("User selected checkpoints directory: {}", dir),
        );
    }
    Ok(chosen)
}

/// Generic folder picker that does NOT persist anything. TrainingView must
/// use this: pick_directory is the checkpoints picker and silently
/// repointed all future model downloads to whatever folder was picked.
#[tauri::command]
fn pick_folder(app: tauri::AppHandle) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog().file().pick_folder(move |path| {
        let _ = tx.send(path.map(|p| p.to_string()));
    });
    rx.recv().map_err(|e| e.to_string())
}

/// Kill a whole process tree, hidden-console, contained env. Windows:
/// taskkill /T /F (child.kill() alone left uvicorn workers orphaned,
/// still holding port 8001 and locking .venv python.exe — the Errno 13
/// on the next venv creation). POSIX: TERM children + process, the
/// caller escalates to KILL if it does not exit in time.
fn kill_process_tree(pid: u32, force: bool) {
    if cfg!(windows) {
        let _ = run_capture(Command::new("taskkill").args(["/PID", &pid.to_string(), "/T", "/F"]));
    } else {
        let signal = if force { "-KILL" } else { "-TERM" };
        // Children first (workers), then the process itself.
        let _ = run_capture(Command::new("pkill").args([signal, "-P", &pid.to_string()]));
        let _ = run_capture(Command::new("kill").args([signal, &pid.to_string()]));
    }
}

fn wait_child_exit(child: &mut Child, timeout: std::time::Duration) -> bool {
    let deadline = std::time::Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => return true,
            Ok(None) => {
                if std::time::Instant::now() >= deadline {
                    return false;
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            Err(_) => return true,
        }
    }
}

fn stop_child(state: &EngineState) -> Result<(), String> {
    let child = {
        let mut guard = state.child.lock().map_err(|e| e.to_string())?;
        guard.take()
    };
    if let Some(mut child) = child {
        let pid = child.id();
        // Mark stopped first so the reaper cannot race this into "error".
        if let Ok(mut st) = state.state.lock() {
            *st = "stopped".into();
        }
        kill_process_tree(pid, false);
        if !wait_child_exit(&mut child, std::time::Duration::from_secs(8)) {
            state.log(
                "warn",
                &format!(
                    "ACE-Step service (PID {}) did not exit in 8s; force-killing its process tree.",
                    pid
                ),
            );
            kill_process_tree(pid, true);
            let _ = child.kill();
            let _ = wait_child_exit(&mut child, std::time::Duration::from_secs(5));
        }
        let _ = child.wait();
        state.started_by_app.store(false, Ordering::SeqCst);
        if let Ok(mut m) = state.message.lock() {
            *m = "Service stopped.".into();
        }
        state.log(
            "info",
            &format!("Stopped ACE-Step service process tree (PID {}).", pid),
        );
    }
    Ok(())
}

/// Before starting the service or touching the .venv: if our own engine
/// process from a previous session still holds the port, stop its tree
/// cleanly and wait for the port to free. A foreign process is never
/// killed — the error names it and tells the user what to close.
fn clear_our_orphan_on_port(state: &EngineState) -> Result<(), String> {
    let status = engine_port_status(state);
    let Some(owner) = status.owner else {
        if status.listening && !health_ok() {
            return Err(format!(
                "Port {} is in use by a process that could not be identified. \
                 Close the program using port {}, then try again.",
                API_PORT, API_PORT
            ));
        }
        return Ok(());
    };
    let our_child_pid = state
        .child
        .lock()
        .ok()
        .and_then(|c| c.as_ref().map(|p| p.id()));
    if Some(owner.pid) == our_child_pid {
        return Ok(()); // our tracked child; caller handles it
    }
    if !owner.ours {
        return Err(format!(
            "Port {} is already used by {} (PID {}{}). Close that program, \
             then start the ACE-Step service. The app will not kill another \
             program's process.",
            API_PORT,
            owner.process_name.as_deref().unwrap_or("another program"),
            owner.pid,
            owner
                .executable_path
                .as_deref()
                .map(|e| format!(", {}", e))
                .unwrap_or_default()
        ));
    }
    state.log(
        "warn",
        &format!(
            "Stopping orphan ACE-Step engine process (PID {}, {}) holding port {} before continuing.",
            owner.pid,
            owner
                .executable_path
                .as_deref()
                .unwrap_or("venv python"),
            API_PORT
        ),
    );
    kill_process_tree(owner.pid, false);
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    loop {
        let now = engine_port_status(state);
        if !now.listening {
            return Ok(());
        }
        if std::time::Instant::now() >= deadline {
            kill_process_tree(owner.pid, true);
            std::thread::sleep(std::time::Duration::from_millis(500));
            if !engine_port_status(state).listening {
                return Ok(());
            }
            return Err(format!(
                "Our previous ACE-Step engine process (PID {}) still holds port {} \
                 after being stopped. Close python.exe running from {} in Task \
                 Manager, then try again.",
                owner.pid,
                API_PORT,
                venv_dir(state).display()
            ));
        }
        std::thread::sleep(std::time::Duration::from_millis(300));
    }
}

fn spawn_log_reader<R: Read + Send + 'static>(
    reader: R,
    logs: Arc<Mutex<Vec<LogEntry>>>,
    level: &'static str,
) {
    std::thread::spawn(move || {
        let buf = BufReader::new(reader);
        for line in buf.lines() {
            if let Ok(line) = line {
                push_log(&logs, level, &line);
            }
        }
    });
}

fn health_ok() -> bool {
    proxy_request_timeout("GET", "/health", None, DEFAULT_API_URL, 2)
        .map(|v| v.get("ok").and_then(|x| x.as_bool()).unwrap_or(false))
        .unwrap_or(false)
}

fn start_child(state: &EngineState) -> Result<(), String> {
    let py = venv_python(state);
    let facts = venv_facts(state);
    match facts.health {
        VenvHealth::Missing => {
            return Err(format!(
                "Project .venv not found at {}. Run Prepare in Setup first.",
                venv_dir(state).display()
            ));
        }
        VenvHealth::Broken => {
            return Err(format!(
                "The .venv at {} is broken: {} Run Prepare in Setup to repair it \
                 (it is renamed aside, never deleted).",
                venv_dir(state).display(),
                facts.error.as_deref().unwrap_or("python does not run")
            ));
        }
        VenvHealth::Healthy => {}
    }
    if !deps_installed(state) {
        return Err(format!(
            "Python dependencies are not installed in {}. Run Prepare in Setup \
             to install them before starting the service.",
            venv_dir(state).display()
        ));
    }
    reap_dead_child(state);
    {
        let guard = state.child.lock().map_err(|e| e.to_string())?;
        if guard.is_some() {
            if health_ok() {
                if let Ok(mut st) = state.state.lock() {
                    *st = "running".into();
                }
                return Ok(());
            }
            return Err("ACE-Step process exists but /health does not answer. Check the service log, or Stop and Start again.".into());
        }
    }
    // Our orphan from a previous session is stopped cleanly; a foreign
    // listener is named and left alone.
    clear_our_orphan_on_port(state)?;
    if health_ok() {
        return Err(format!(
            "Port {} already answers /health, but this app did not start that \
             process and it is not this install's engine. Stop the other \
             ACE-Step service first.",
            API_PORT
        ));
    }
    if let Ok(mut st) = state.state.lock() {
        *st = "starting".into();
    }
    if let Ok(mut m) = state.message.lock() {
        *m = "Launching acestep-api on 127.0.0.1:8001, waiting for /health...".into();
    }
    state.log(
        "info",
        &format!(
            "Starting ACE-Step service: {} -m acestep.api_server --no-init --host 127.0.0.1 --port 8001 (cwd {}, checkpoints {}, log {})",
            py.display(),
            state.ace_dir().display(),
            checkpoints_root(state).display(),
            log_path().display()
        ),
    );

    let mut cmd = Command::new(&py);
    no_window(&mut cmd);
    cmd.args([
        "-m",
        "acestep.api_server",
        "--no-init",
        "--host",
        "127.0.0.1",
        "--port",
        "8001",
    ]);
    apply_contained_env(&mut cmd);
    let checkpoints = state
        .checkpoints_dir
        .lock()
        .ok()
        .and_then(|d| d.clone())
        .or_else(load_saved_checkpoints_dir)
        .unwrap_or_else(|| state.ace_dir().join("checkpoints"));
    let _ = fs::create_dir_all(&checkpoints);
    cmd.env("ACESTEP_CHECKPOINTS_DIR", &checkpoints);
    cmd.env("ACESTEP_PROJECT_ROOT", state.ace_dir());
    // nano-vllm is not installed by CreateVenv (local package, commented in
    // requirements), so the engine default "vllm" silently falls back.
    // Say so explicitly and use the PyTorch LM backend.
    cmd.env("ACESTEP_LM_BACKEND", "pt");
    let hw = detect_hardware();
    if hw.vram_gb.map(|v| v < 20.0).unwrap_or(true) {
        // gpu_config tier default for <20GB; API layer defaults it False.
        cmd.env("ACESTEP_OFFLOAD_DIT_TO_CPU", "true");
    }
    if let Some(src) = config_path_value("download_source") {
        cmd.env("ACESTEP_DOWNLOAD_SOURCE", src);
    }
    let mut child = cmd
        .current_dir(state.ace_dir())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| {
            let msg = format!("Failed to spawn {}: {}", py.display(), e);
            if let Ok(mut st) = state.state.lock() {
                *st = "error".into();
            }
            if let Ok(mut m) = state.message.lock() {
                *m = msg.clone();
            }
            msg
        })?;
    if let Some(out) = child.stdout.take() {
        spawn_log_reader(out, state.logs.clone(), "info");
    }
    if let Some(err) = child.stderr.take() {
        spawn_log_reader(err, state.logs.clone(), "warn");
    }
    let pid = child.id();
    {
        let mut guard = state.child.lock().map_err(|e| e.to_string())?;
        *guard = Some(child);
    }
    state.started_by_app.store(true, Ordering::SeqCst);

    // "Running" means /health answers, not merely that a process spawned.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(120);
    loop {
        if state.cancel.load(Ordering::SeqCst) {
            let _ = stop_child(state);
            return Err("Service start cancelled by user.".into());
        }
        reap_dead_child(state);
        let alive = state.child.lock().map(|c| c.is_some()).unwrap_or(false);
        if !alive {
            let msg = state.message.lock().map(|m| m.clone()).unwrap_or_default();
            return Err(if msg.is_empty() {
                "ACE-Step service exited during startup. See service log.".into()
            } else {
                msg
            });
        }
        if health_ok() {
            if let Ok(mut st) = state.state.lock() {
                *st = "running".into();
            }
            if let Ok(mut m) = state.message.lock() {
                *m = format!("ACE-Step service running and /health OK (PID {}).", pid);
            }
            state.log(
                "info",
                &format!("ACE-Step service healthy on 127.0.0.1:8001 (PID {}).", pid),
            );
            return Ok(());
        }
        if std::time::Instant::now() > deadline {
            let tail = state.last_log_lines(5);
            let msg = format!(
                "ACE-Step process (PID {}) did not answer /health within 120s, \
                 so its process tree was stopped instead of leaving a wedged \
                 orphan on port {}. Last log: {}",
                pid, API_PORT, tail
            );
            let _ = stop_child(state);
            if let Ok(mut st) = state.state.lock() {
                *st = "error".into();
            }
            if let Ok(mut m) = state.message.lock() {
                *m = msg.clone();
            }
            state.log("error", &msg);
            return Err(msg);
        }
        std::thread::sleep(std::time::Duration::from_millis(500));
    }
}

/// Drain one child pipe: append to the combined-output buffer (for the
/// final tail/error text) AND stream every line into the shared log as it
/// arrives, so the Setup UI can show live pip/download progress instead of
/// a silent spinner until the command exits. Progress bars rewrite their
/// line with '\r' instead of '\n'; those segments are forwarded at most
/// every 2 seconds (plus the final 100% segment) so engine-control.log is
/// not flooded with thousands of bar redraws.
fn spawn_command_output_reader<R: Read + Send + 'static>(
    reader: R,
    combined: Arc<Mutex<String>>,
    logs: Arc<Mutex<Vec<LogEntry>>>,
    level: &'static str,
) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        let mut r = BufReader::new(reader);
        let mut chunk = [0u8; 4096];
        let mut pending = String::new();
        let mut last_progress_forward: Option<std::time::Instant> = None;
        loop {
            match r.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let text = String::from_utf8_lossy(&chunk[..n]).into_owned();
                    if let Ok(mut b) = combined.lock() {
                        b.push_str(&text);
                        if b.len() > 200_000 {
                            let mut cut = b.len() - 200_000;
                            while cut < b.len() && !b.is_char_boundary(cut) {
                                cut += 1;
                            }
                            b.drain(..cut);
                        }
                    }
                    pending.push_str(&text);
                    // Emit every complete segment; keep the partial tail.
                    loop {
                        let Some(idx) = pending.find(['\n', '\r']) else {
                            break;
                        };
                        let terminator = pending.as_bytes()[idx];
                        let segment: String = pending.drain(..=idx).collect();
                        let line = segment.trim();
                        if line.is_empty() {
                            continue;
                        }
                        if terminator == b'\r' {
                            let due = last_progress_forward
                                .map(|t| t.elapsed() >= std::time::Duration::from_secs(2))
                                .unwrap_or(true);
                            if !due && !line.contains("100%") {
                                continue;
                            }
                            last_progress_forward = Some(std::time::Instant::now());
                        }
                        push_log(&logs, level, line);
                    }
                }
            }
        }
        let line = pending.trim();
        if !line.is_empty() {
            push_log(&logs, level, line);
        }
    })
}

fn run_command_checked(
    cmd: &mut Command,
    cancel: &Arc<AtomicBool>,
    label: &str,
    logs: &Arc<Mutex<Vec<LogEntry>>>,
) -> Result<String, String> {
    apply_contained_env(cmd);
    // Belt-and-braces: callers also apply this at construction, but every
    // long-running child (venv, pip, model download) funnels through here,
    // so enforce it once more right before spawn.
    no_window(cmd);
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("{} failed to start: {}", label, e))?;
    // pid is used by the unix cancel branch below.
    let pid = child.id();
    let _ = pid;
    // Drain both pipes concurrently: pip/torch output is far larger than a
    // pipe buffer, and not reading until exit deadlocks the install. Lines
    // are also streamed into the shared log live (see reader above).
    let out_buf = Arc::new(Mutex::new(String::new()));
    let err_buf = Arc::new(Mutex::new(String::new()));
    let mut readers = Vec::new();
    if let Some(out) = child.stdout.take() {
        readers.push(spawn_command_output_reader(
            out,
            out_buf.clone(),
            logs.clone(),
            "info",
        ));
    }
    if let Some(err) = child.stderr.take() {
        readers.push(spawn_command_output_reader(
            err,
            err_buf.clone(),
            logs.clone(),
            "warn",
        ));
    }
    loop {
        if cancel.load(Ordering::SeqCst) {
            // Whole tree: pip/download grandchildren must not keep
            // writing into the .venv or checkpoints after a cancel.
            kill_process_tree(pid, false);
            if !wait_child_exit(&mut child, std::time::Duration::from_secs(5)) {
                kill_process_tree(pid, true);
                let _ = child.kill();
            }
            let _ = child.wait();
            for r in readers {
                let _ = r.join();
            }
            return Err(format!("{} cancelled by user.", label));
        }
        match child.try_wait() {
            Ok(Some(status)) => {
                for r in readers {
                    let _ = r.join();
                }
                let combined = format!(
                    "{}{}",
                    out_buf.lock().map(|b| b.clone()).unwrap_or_default(),
                    err_buf.lock().map(|b| b.clone()).unwrap_or_default()
                );
                let tail: String = combined
                    .lines()
                    .rev()
                    .take(40)
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                    .collect::<Vec<_>>()
                    .join("\n");
                if status.success() {
                    return Ok(tail.trim().to_string());
                }
                return Err(format!("{} exited with {}: {}", label, status, tail.trim()));
            }
            Ok(None) => std::thread::sleep(std::time::Duration::from_millis(250)),
            Err(e) => return Err(format!("{}: {}", label, e)),
        }
    }
}

/// Clear read-only attributes recursively (best effort) so a broken
/// .venv can be renamed aside even if files were marked read-only.
fn clear_readonly_recursive(path: &Path) {
    if let Ok(meta) = fs::metadata(path) {
        let mut perms = meta.permissions();
        if perms.readonly() {
            perms.set_readonly(false);
            let _ = fs::set_permissions(path, perms);
        }
    }
    if path.is_dir() {
        if let Ok(entries) = fs::read_dir(path) {
            for entry in entries.flatten() {
                clear_readonly_recursive(&entry.path());
            }
        }
    }
}

/// Verify dependencies by really importing them in the venv python
/// (hidden console, contained env, live log). Folder presence alone
/// proved nothing: a half-installed torch imports as a failure.
fn verify_deps_import(state: &EngineState) -> Result<String, String> {
    let py = venv_python(state);
    let mut cmd = Command::new(&py);
    no_window(&mut cmd);
    cmd.args([
        "-c",
        "import torch, fastapi; print('torch', torch.__version__, 'fastapi', fastapi.__version__)",
    ])
    .current_dir(state.ace_dir());
    run_command_checked(&mut cmd, &state.cancel, "Verify dependencies", &state.logs)
}

/// Install requirements into the (healthy, freshly created or reused)
/// venv, then prove torch+fastapi import. Engine must already be
/// stopped by the caller: pip must never write into a live venv.
fn install_deps(state: &EngineState) -> Result<String, String> {
    let pip = venv_python(state);
    let requirements = state.ace_dir().join("requirements.txt");
    if !requirements.is_file() {
        return Err(format!(
            "requirements.txt not found at {}. The bundled ACE-Step engine \
             folder is incomplete; reinstall the app into your chosen folder.",
            requirements.display()
        ));
    }
    // A venv created with --without-pip or a damaged pip gets ensurepip
    // first instead of a cryptic "No module named pip".
    let pip_ok = run_capture(Command::new(&pip).args(["-m", "pip", "--version"]))
        .map(|o| o.status.success())
        .unwrap_or(false);
    if !pip_ok {
        state.log(
            "warn",
            &format!(
                "pip is missing/broken in {}; running ensurepip to repair it.",
                venv_dir(state).display()
            ),
        );
        let mut ensure = Command::new(&pip);
        no_window(&mut ensure);
        ensure
            .args(["-m", "ensurepip", "--upgrade"])
            .current_dir(state.ace_dir());
        run_command_checked(
            &mut ensure,
            &state.cancel,
            "Repair pip (ensurepip)",
            &state.logs,
        )
        .map_err(|e| {
            format!(
                "Repairing pip in {} failed: {}",
                venv_dir(state).display(),
                e
            )
        })?;
    }
    state.log(
        "info",
        &format!(
            "Installing Python dependencies: {} -m pip install -r {} (packages land in {})",
            pip.display(),
            requirements.display(),
            venv_dir(state).display()
        ),
    );
    let mut pip_cmd = Command::new(&pip);
    no_window(&mut pip_cmd);
    pip_cmd
        .args(["-m", "pip", "install", "-r", "requirements.txt"])
        .current_dir(state.ace_dir());
    let tail = run_command_checked(
        &mut pip_cmd,
        &state.cancel,
        "Install requirements",
        &state.logs,
    )
    .map_err(|e| {
        format!(
            "Installing dependencies from {} into {} failed: {}",
            requirements.display(),
            venv_dir(state).display(),
            e
        )
    })?;
    let verified = verify_deps_import(state).map_err(|e| {
        format!(
            "Dependencies installed into {} but importing torch/fastapi \
             still fails, so the environment is NOT ready: {}",
            venv_dir(state).display(),
            e
        )
    })?;
    Ok(if tail.is_empty() {
        format!(
            "Environment ready: {} (verified: {})",
            venv_dir(state).display(),
            verified.trim()
        )
    } else {
        format!(
            "Environment ready: {} (verified: {})\n{}",
            venv_dir(state).display(),
            verified.trim(),
            tail
        )
    })
}

fn create_fresh_venv(state: &EngineState) -> Result<(), String> {
    let py = find_python().ok_or_else(|| {
        "No Python 3.11 or 3.12 found. Install Python 3.11/3.12 from python.org (tick 'Add python.exe to PATH' and the py launcher), then re-check Prerequisites. The Microsoft Store python3 stub is not usable.".to_string()
    })?;
    let venv = venv_dir(state);
    if venv.exists() {
        // Never create over an existing folder: that is exactly the
        // Errno 13 (permission denied overwriting .venv/Scripts/python.exe)
        // failure. The caller renames a broken venv aside first.
        return Err(format!(
            "Refusing to create a virtual environment over the existing folder {}. \
             Run Prepare again; a broken environment is renamed aside first, never overwritten.",
            venv.display()
        ));
    }
    state.log(
        "info",
        &format!(
            "Creating virtual environment with {} {} (Python {}.{}) at {}",
            py.program,
            py.prefix_args.join(" "),
            py.version.0,
            py.version.1,
            venv.display()
        ),
    );
    let mut venv_cmd = Command::new(&py.program);
    no_window(&mut venv_cmd);
    venv_cmd
        .args(&py.prefix_args)
        .args(["-m", "venv", ".venv"])
        .current_dir(state.ace_dir());
    run_command_checked(&mut venv_cmd, &state.cancel, "Create .venv", &state.logs).map_err(
        |e| {
            format!(
                "Creating virtual environment at {} failed: {}",
                venv.display(),
                e
            )
        },
    )?;
    let facts = venv_facts(state);
    if facts.health != VenvHealth::Healthy {
        return Err(format!(
            "venv creation finished but {} is not healthy: {}",
            venv.display(),
            facts.error.as_deref().unwrap_or("its python does not run")
        ));
    }
    Ok(())
}

/// Stop our tracked child and any orphan of ours on the port, so venv
/// files are not locked by a running engine while we repair them.
fn stop_engine_for_venv_ops(state: &EngineState) -> Result<(), String> {
    let had_child = state.child.lock().map(|c| c.is_some()).unwrap_or(false);
    if had_child {
        state.log(
            "warn",
            "Stopping the ACE-Step service before environment repair; start it again afterwards (Prepare does this for you).",
        );
        stop_child(state)?;
    }
    clear_our_orphan_on_port(state)
}

/// Idempotent Prepare for the runtime environment. Safe to press
/// repeatedly: a healthy venv with verified dependencies is skipped
/// untouched (service keeps running); missing deps are installed after
/// stopping the engine; a broken venv is renamed aside
/// (.venv.broken-<timestamp>, never deleted) and recreated; a locked
/// venv produces a named, actionable error. It never creates a venv
/// over a live one.
fn prepare_venv(state: &EngineState) -> Result<String, String> {
    if !state.ace_dir().is_dir() {
        return Err(format!(
            "ACE-Step engine folder not found at {}. Reinstall the app into \
             your chosen folder, or pick the engine folder in Setup → Runtime Env.",
            state.ace_dir().display()
        ));
    }
    let facts = venv_facts(state);
    match facts.health {
        VenvHealth::Healthy => {
            state.log(
                "info",
                &format!(
                    "Existing .venv at {} is healthy ({}); keeping it, not recreating over a live python.",
                    venv_dir(state).display(),
                    facts.version.as_deref().unwrap_or("python runs")
                ),
            );
            if deps_installed(state) {
                // A running service answering /health already proves the
                // dependencies import; do not spawn a second torch import
                // next to a live GPU process just to re-verify.
                let service_healthy =
                    state.child.lock().map(|c| c.is_some()).unwrap_or(false) && health_ok();
                if service_healthy {
                    return Ok(format!(
                        "Environment already healthy, nothing to repair: {} (service running, /health OK).",
                        venv_dir(state).display()
                    ));
                }
                match verify_deps_import(state) {
                    Ok(verified) => {
                        return Ok(format!(
                            "Environment already healthy, nothing to repair: {} (verified: {}).",
                            venv_dir(state).display(),
                            verified.trim()
                        ));
                    }
                    Err(e) => {
                        state.log(
                            "warn",
                            &format!(
                                "Dependencies in {} do not import cleanly; repairing with pip. Detail: {}",
                                venv_dir(state).display(),
                                e.lines().next().unwrap_or_default()
                            ),
                        );
                    }
                }
            }
            stop_engine_for_venv_ops(state)?;
            install_deps(state)
        }
        VenvHealth::Missing => {
            stop_engine_for_venv_ops(state)?;
            create_fresh_venv(state)?;
            install_deps(state)
        }
        VenvHealth::Broken => {
            let venv = venv_dir(state);
            state.log(
                "warn",
                &format!(
                    "Broken .venv at {}: {} Renaming it aside and recreating.",
                    venv.display(),
                    facts.error.as_deref().unwrap_or("python does not run")
                ),
            );
            stop_engine_for_venv_ops(state)?;
            clear_readonly_recursive(&venv);
            let stamp = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs();
            let mut aside = state.ace_dir().join(format!(".venv.broken-{}", stamp));
            let mut n = 1;
            while aside.exists() {
                aside = state
                    .ace_dir()
                    .join(format!(".venv.broken-{}-{}", stamp, n));
                n += 1;
            }
            fs::rename(&venv, &aside).map_err(|e| {
                format!(
                    "The broken .venv at {} could not be moved aside to {}: {}. \
                     A process still holds its files open. Close any python.exe \
                     running from this .venv (the ACE-Step service, terminals, \
                     editors), then press Prepare again. Nothing was deleted.",
                    venv.display(),
                    aside.display(),
                    e
                )
            })?;
            state.log(
                "info",
                &format!(
                    "Broken environment kept at {} (not deleted); creating a fresh .venv.",
                    aside.display()
                ),
            );
            create_fresh_venv(state)?;
            install_deps(state).map(|msg| {
                format!(
                    "{}\nOld broken environment kept at {} (safe to delete manually later).",
                    msg,
                    aside.display()
                )
            })
        }
    }
}

fn download_one(state: &EngineState, model: &DownloadModelItem) -> Result<String, String> {
    let py = venv_python(state);
    let facts = venv_facts(state);
    if facts.health != VenvHealth::Healthy {
        return Err(format!(
            "Cannot download {}: the .venv at {} is {}. Run Prepare in Setup first{}.",
            model.id,
            venv_dir(state).display(),
            match facts.health {
                VenvHealth::Missing => "missing",
                _ => "broken",
            },
            facts
                .error
                .as_deref()
                .map(|e| format!(" ({})", e))
                .unwrap_or_default()
        ));
    }
    if !deps_installed(state) {
        return Err(format!(
            "Cannot download {}: Python dependencies are not installed in {}. Run Prepare in Setup first.",
            model.id,
            venv_dir(state).display()
        ));
    }
    if model.category == "poster" {
        return download_poster_model(state, model);
    }
    let source_flag = if model.source == "modelscope" {
        "modelscope"
    } else {
        "huggingface"
    };
    let dir = Some(
        state
            .checkpoints_dir
            .lock()
            .ok()
            .and_then(|d| d.clone())
            .unwrap_or_else(|| state.ace_dir().join("checkpoints")),
    );
    let engine_name = engine_download_name(&model.id);
    let is_main = engine_name == "main";
    let root = dir
        .clone()
        .unwrap_or_else(|| state.ace_dir().join("checkpoints"));
    let dest = root.join(checkpoint_dir_name(&model.id));
    // A main-bundle component counts as downloaded only when the whole
    // bundle is on disk; a lone turbo folder must not skip vae/encoder/LM.
    let already = if is_main {
        main_model_ready(&root)
    } else {
        checkpoint_dir_ready(&dest)
    };
    if already {
        state.log(
            "info",
            &format!(
                "{} is already downloaded at {}; skipping (safe to press Prepare again).",
                model.id,
                dest.display()
            ),
        );
        return Ok(format!(
            "Already downloaded: {} at {} (skipped)",
            model.id,
            dest.display()
        ));
    }
    state.log(
        "info",
        &format!(
            "Downloading {} ({:.1} GB) from {} to {}{}",
            model.id,
            model.size_gb,
            source_flag,
            dest.display(),
            if is_main {
                " (part of the main model bundle: turbo + vae + text encoder + LM 1.7B)"
            } else if model.category == "dit" {
                " (plus the shared main-model files into the checkpoints folder itself)"
            } else {
                ""
            }
        ),
    );
    let mut cmd = Command::new(&py);
    no_window(&mut cmd);
    cmd.args(["-m", "acestep.model_downloader", "--model", engine_name]);
    if let Some(d) = &dir {
        cmd.args(["--dir", &d.to_string_lossy()]);
    }
    if !is_main && (model.category == "lm" || model.category == "dit-xl") {
        cmd.arg("--skip-main");
    }
    cmd.env("ACESTEP_DOWNLOAD_SOURCE", &source_flag);
    cmd.env("ACESTEP_PROJECT_ROOT", state.ace_dir());
    let _ = save_config_key("download_source", json!(source_flag));
    if let Some(d) = &dir {
        let _ = fs::create_dir_all(d);
        cmd.env("ACESTEP_CHECKPOINTS_DIR", d);
    }
    run_command_checked(
        cmd.current_dir(state.ace_dir()),
        &state.cancel,
        &format!("Download {}", model.id),
        &state.logs,
    )
    .and_then(|tail| {
        // Exit code 0 is not proof: the checkpoint must really be on disk.
        let ready = if is_main {
            main_model_ready(&root)
        } else {
            checkpoint_dir_ready(&dest)
        };
        if ready {
            Ok(if tail.is_empty() {
                format!("Downloaded {} to {}", model.id, dest.display())
            } else {
                format!("Downloaded {} to {}\n{}", model.id, dest.display(), tail)
            })
        } else {
            Err(format!(
                "Download {} reported success but no checkpoint weights/config \
                 were found in {}. It is NOT downloaded; check free disk space \
                 and press Prepare again to resume/retry.",
                model.id,
                dest.display()
            ))
        }
    })
    .map_err(|e| {
        if e.contains("NOT downloaded") {
            e
        } else {
            format!("Download {} to {} failed: {}", model.id, dest.display(), e)
        }
    })
}

// ---- Optional poster image model (explicit download only) ----
// LCM Dreamshaper v7 (SimianLuo/LCM_Dreamshaper_v7): 4-step latent
// consistency model, MIT-declared repo (upstream OpenRAIL terms apply).
// Selective diffusers-components download ~4.3 GB into
// checkpoints/poster-lcm-dreamshaper-v7; fp16 load fits 10 GB VRAM.
const POSTER_MODEL_ID: &str = "poster-lcm-dreamshaper-v7";
const POSTER_REPO_ID: &str = "SimianLuo/LCM_Dreamshaper_v7";

fn poster_model_ready(dir: &Path) -> bool {
    dir.join("model_index.json").is_file()
        && dir.join("unet").join("diffusion_pytorch_model.safetensors").is_file()
        && dir.join("text_encoder").join("model.safetensors").is_file()
        && dir.join("vae").join("diffusion_pytorch_model.safetensors").is_file()
}

fn download_poster_model(state: &EngineState, model: &DownloadModelItem) -> Result<String, String> {
    let root = checkpoints_root(state);
    let dest = root.join(POSTER_MODEL_ID);
    if poster_model_ready(&dest) {
        return Ok(format!("Already downloaded: {} at {} (skipped)", model.id, dest.display()));
    }
    let _ = fs::create_dir_all(&dest);
    state.log("info", &format!(
        "Downloading poster model {} ({:.1} GB, optional) from Hugging Face to {}",
        POSTER_REPO_ID, model.size_gb, dest.display()
    ));
    let script = r#"
import sys
from huggingface_hub import snapshot_download
dest = sys.argv[1]
patterns = ["model_index.json","scheduler/*","text_encoder/config.json",
 "text_encoder/model.safetensors","tokenizer/*","unet/config.json",
 "unet/diffusion_pytorch_model.safetensors","vae/config.json",
 "vae/diffusion_pytorch_model.safetensors"]
print("Downloading poster model components to " + dest, flush=True)
snapshot_download("SimianLuo/LCM_Dreamshaper_v7", local_dir=dest, allow_patterns=patterns)
print("Poster model download complete.", flush=True)
"#;
    let py = venv_python(state);
    let mut cmd = Command::new(&py);
    no_window(&mut cmd);
    cmd.args(["-c", script]).arg(&dest);
    cmd.env("HF_HUB_DISABLE_TELEMETRY", "1");
    run_command_checked(cmd.current_dir(state.ace_dir()), &state.cancel,
        "Download poster model", &state.logs)
    .and_then(|tail| {
        if poster_model_ready(&dest) {
            Ok(format!("Downloaded {} to {}\n{}", model.id, dest.display(), tail))
        } else {
            Err(format!("Poster download reported success but weights are missing in {}. It is NOT downloaded; press download again to resume.", dest.display()))
        }
    })
    .map_err(|e| format!("Download {} to {} failed: {}", model.id, dest.display(), e))
}

/// Generate one AI poster image with the optional local model. Returns
/// { ok, message, path, data_base64 }; the PNG also lands in
/// <install>/outputs. Cancellable via cancel_active_operation.
#[tauri::command]
async fn generate_poster_image(
    state: State<'_, EngineState>,
    prompt: String,
    negative_prompt: String,
    width: u32,
    height: u32,
    seed: i64,
) -> Result<Value, String> {
    if let Some(message) = music_suspended_guard(&state) {
        return Ok(json!({"ok": false, "message": message, "path": null, "data_base64": null}));
    }
    if state.op_running.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_err() {
        return Ok(json!({"ok": false, "message": "Another backend operation is already running; wait or cancel it first.", "path": null, "data_base64": null}));
    }
    state.cancel.store(false, Ordering::SeqCst);
    // Hard cap at model-native size (long side <= 768) to bound VRAM
    // (~2-3 GB fp16 peak); the app upscales app-side for export.
    let cap = |v: u32| -> u32 { ((v.clamp(256, 768) + 4) / 8 * 8).clamp(256, 768) };
    let (width, height) = (cap(width), cap(height));
    let result = generate_poster_inner(&state, &prompt, &negative_prompt, width, height, seed);
    state.op_running.store(false, Ordering::SeqCst);
    match result {
        Ok((path, bytes)) => Ok(json!({
            "ok": true,
            "message": format!("Poster image generated: {}", path.display()),
            "path": path.to_string_lossy(),
            "data_base64": base64_encode(&bytes),
        })),
        Err(e) => Ok(json!({"ok": false, "message": display_text(&e), "path": null, "data_base64": null})),
    }
}

fn generate_poster_inner(
    state: &EngineState,
    prompt: &str,
    negative_prompt: &str,
    width: u32,
    height: u32,
    seed: i64,
) -> Result<(PathBuf, Vec<u8>), String> {
    let model_dir = checkpoints_root(state).join(POSTER_MODEL_ID);
    if !poster_model_ready(&model_dir) {
        return Err(format!(
            "Poster AI model is not downloaded yet (expected in {}). Download it explicitly from Models or Studio -> Poster first; template posters need no model.",
            model_dir.display()
        ));
    }
    let facts = venv_facts(state);
    if facts.health != VenvHealth::Healthy || !deps_installed(state) {
        return Err("Python environment is not ready. Run Prepare in Setup first.".into());
    }
    let outputs = install_dir().join("outputs");
    let _ = fs::create_dir_all(&outputs);
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_secs();
    let out = outputs.join(format!("poster-ai-{}.png", stamp));
    let script = r#"
import sys
import torch
from diffusers import DiffusionPipeline, LCMScheduler
model_dir, out, prompt, negative = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
width, height, seed = int(sys.argv[5]), int(sys.argv[6]), int(sys.argv[7])
cuda = torch.cuda.is_available()
print("Loading poster model (" + ("CUDA fp16" if cuda else "CPU fp32, slow") + ")...", flush=True)
pipe = DiffusionPipeline.from_pretrained(
    model_dir,
    torch_dtype=torch.float16 if cuda else torch.float32,
    safety_checker=None, requires_safety_checker=False,
)
pipe.scheduler = LCMScheduler.from_config(pipe.scheduler.config)
pipe = pipe.to("cuda" if cuda else "cpu")
gen = torch.Generator(device="cuda" if cuda else "cpu")
if seed >= 0:
    gen.manual_seed(seed)
def cb(pipe_, step, timestep, kwargs):
    print(f"Generating poster step {step + 1} of 4", flush=True)
    return kwargs
try:
    image = pipe(prompt=prompt, negative_prompt=negative, width=width, height=height,
                 num_inference_steps=4, guidance_scale=8.0, generator=gen,
                 callback_on_step_end=cb).images[0]
    image.save(out)
    print("Poster saved: " + out, flush=True)
finally:
    # Always unload: this short-lived process exits right after, returning
    # VRAM to 0; explicit cleanup covers error paths before exit too.
    try:
        del pipe
    except Exception:
        pass
    import gc
    gc.collect()
    if cuda:
        torch.cuda.empty_cache()
        torch.cuda.synchronize()
"#;
    let py = venv_python(state);
    let mut cmd = Command::new(&py);
    no_window(&mut cmd);
    cmd.args(["-c", script])
        .arg(&model_dir).arg(&out).arg(prompt).arg(negative_prompt)
        .arg(width.to_string()).arg(height.to_string()).arg(seed.to_string());
    cmd.env("HF_HUB_OFFLINE", "1");
    cmd.env("HF_HUB_DISABLE_TELEMETRY", "1");
    run_command_checked(cmd.current_dir(state.ace_dir()), &state.cancel,
        "Generate poster image", &state.logs)?;
    let bytes = fs::read(&out).map_err(|e| format!("Poster file missing after generation: {}", e))?;
    Ok((out, bytes))
}



// ---- PeDitX RVC Studio isolated bridge ----
// Entering My Voice / RVC suspends Music Studio completely: the ACE
// backend child is stopped (VRAM freed), music GPU commands are refused,
// and RVC runs as its own process from its own install/data folders with
// its own token and loopback port. The only shared surface is explicit
// audio handoff files under <music install>/handoff. Exiting kills the
// RVC process tree fully, then resumes the music backend if it was up.

struct RvcSession {
    child: Child,
    port: u16,
    token: String,
    install_dir: PathBuf,
    data_dir: PathBuf,
    resume_music: bool,
}

fn handoff_dir() -> PathBuf {
    install_dir().join("handoff")
}

fn rvc_exe_in(dir: &Path) -> Option<PathBuf> {
    for name in [
        "PeDitX RVC Studio.exe",
        "peditx-rvc-studio.exe",
        "rvc-studio.exe",
        "PeDitX RVC Studio",
    ] {
        let candidate = dir.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    // Any .exe whose name mentions RVC (installer naming can drift).
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            let name = path
                .file_name()
                .map(|n| n.to_string_lossy().to_lowercase())
                .unwrap_or_default();
            if name.ends_with(".exe") && name.contains("rvc") {
                return Some(path);
            }
        }
    }
    None
}

fn rvc_backend_dir(install: &Path) -> Option<PathBuf> {
    for candidate in [
        install.join("backend"),
        install.join("_up_").join("backend"),
        install.join("resources").join("backend"),
    ] {
        if candidate.join("server.py").is_file() {
            return Some(candidate);
        }
    }
    None
}

/// RVC's chosen data folder, recorded by RVC itself in its settings.json
/// under its app-data dir (identifier ir.peditx.rvcstudio). We only read
/// it; RVC's data stays RVC's.
fn rvc_recorded_data_dir() -> Option<PathBuf> {
    let mut settings_candidates: Vec<PathBuf> = Vec::new();
    if let Ok(appdata) = std::env::var("APPDATA") {
        settings_candidates.push(
            PathBuf::from(appdata)
                .join("ir.peditx.rvcstudio")
                .join("settings.json"),
        );
    }
    if let Ok(home) = std::env::var("HOME") {
        settings_candidates.push(
            PathBuf::from(&home)
                .join(".local/share/ir.peditx.rvcstudio/settings.json"),
        );
        settings_candidates.push(
            PathBuf::from(home)
                .join("Library/Application Support/ir.peditx.rvcstudio/settings.json"),
        );
    }
    for path in settings_candidates {
        if let Ok(raw) = fs::read_to_string(&path) {
            if let Ok(value) = serde_json::from_str::<Value>(&raw) {
                if let Some(dir) = value.get("dataDir").and_then(|v| v.as_str()) {
                    let dir = PathBuf::from(dir.trim());
                    if dir.is_absolute() {
                        return Some(dir);
                    }
                }
            }
        }
    }
    None
}

fn rvc_python(data_dir: &Path) -> Option<PathBuf> {
    for candidate in [
        data_dir.join("python-runtime").join("python").join("python.exe"),
        data_dir
            .join("python-runtime")
            .join("python")
            .join("bin")
            .join("python3"),
    ] {
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn rvc_candidate_dirs(saved: Option<&str>) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = Vec::new();
    let mut push = |path: PathBuf| {
        if !out
            .iter()
            .any(|p| p.to_string_lossy().to_lowercase() == path.to_string_lossy().to_lowercase())
        {
            out.push(path);
        }
    };
    if let Some(dir) = saved.map(str::trim).filter(|s| !s.is_empty()) {
        push(PathBuf::from(dir));
    }
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        push(PathBuf::from(local).join("Programs").join("PeDitX RVC Studio"));
    }
    for var in ["ProgramFiles", "ProgramFiles(x86)"] {
        if let Ok(root) = std::env::var(var) {
            push(PathBuf::from(root).join("PeDitX RVC Studio"));
        }
    }
    if let Ok(home) = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")) {
        push(PathBuf::from(home).join("PeDitX RVC Studio"));
    }
    for drive in ["C", "D", "E", "F", "G", "H"] {
        push(PathBuf::from(format!("{drive}:\\AI\\PeDitX RVC Studio")));
        push(PathBuf::from(format!("{drive}:\\PeDitX RVC Studio")));
    }
    out
}

struct RvcDetection {
    install_dir: Option<PathBuf>,
    exe_path: Option<PathBuf>,
    data_dir: Option<PathBuf>,
    ready: bool,
    setup_message: Option<String>,
    checked: Vec<String>,
}

fn rvc_detect_inner(saved: Option<&str>) -> RvcDetection {
    let candidates = rvc_candidate_dirs(saved);
    let checked: Vec<String> = candidates
        .iter()
        .map(|p| display_text(&p.to_string_lossy()))
        .collect();
    let data_dir = rvc_recorded_data_dir();
    for dir in &candidates {
        let exe = rvc_exe_in(dir);
        let backend = rvc_backend_dir(dir);
        if exe.is_none() && backend.is_none() {
            continue;
        }
        // Found an install. Ready only when RVC has been set up by its
        // owner: data folder chosen and its isolated runtime present.
        let (ready, setup_message) = match (&data_dir, backend.as_ref()) {
            (None, _) => (
                false,
                Some(
                    "PeDitX RVC Studio is installed but has not chosen its data folder yet. \
                     Open RVC Studio once, pick where its runtime/models live, then come back. \
                     Nothing was downloaded or installed for you."
                        .to_string(),
                ),
            ),
            (Some(_), None) => (
                false,
                Some(
                    "RVC backend (server.py) was not found inside that folder. \
                     Pick the real PeDitX RVC Studio install folder."
                        .to_string(),
                ),
            ),
            (Some(data), Some(_)) => {
                if rvc_python(data).is_some() {
                    (true, None)
                } else {
                    (
                        false,
                        Some(
                            "RVC runtime is not installed in its data folder yet. \
                             Open RVC Studio once so it prepares its own runtime, then come back."
                                .to_string(),
                        ),
                    )
                }
            }
        };
        return RvcDetection {
            install_dir: Some(dir.clone()),
            exe_path: exe,
            data_dir,
            ready,
            setup_message,
            checked,
        };
    }
    RvcDetection {
        install_dir: None,
        exe_path: None,
        data_dir,
        ready: false,
        setup_message: Some(
            "PeDitX RVC Studio was not found on this machine. Pick its folder if it is \
             installed somewhere else, or open the download page and install it yourself. \
             Nothing downloads automatically."
                .to_string(),
        ),
        checked,
    }
}

#[tauri::command]
fn rvc_detect(state: State<'_, EngineState>, saved_dir: Option<String>) -> Value {
    let det = rvc_detect_inner(saved_dir.as_deref());
    let active = state.rvc.lock().map(|g| g.is_some()).unwrap_or(false);
    json!({
        "found": det.install_dir.is_some(),
        "ready": det.ready,
        "install_dir": det.install_dir.as_ref().map(|p| display_text(&p.to_string_lossy())),
        "exe_path": det.exe_path.as_ref().map(|p| display_text(&p.to_string_lossy())),
        "data_dir": det.data_dir.as_ref().map(|p| display_text(&p.to_string_lossy())),
        "setup_message": det.setup_message,
        "candidates_checked": det.checked,
        "handoff_in": display_text(&handoff_dir().join("in").to_string_lossy()),
        "handoff_out": display_text(&handoff_dir().join("out").to_string_lossy()),
        "active": active,
        "music_suspended": state.music_suspended.load(Ordering::SeqCst),
    })
}

fn rvc_free_port() -> Result<u16, String> {
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0))
        .map_err(|e| format!("Could not reserve a loopback port for RVC: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Could not read the RVC port: {e}"))?
        .port();
    drop(listener);
    Ok(port)
}

fn rvc_token() -> String {
    // Loopback-only, per-session token handed to the RVC backend via env
    // and never exposed to the frontend. Seeded from time+pid+address.
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let mut state = (nanos as u64) ^ ((std::process::id() as u64) << 32) ^ 0x9e3779b97f4a7c15;
    let mut out = String::new();
    for _ in 0..4 {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        out.push_str(&format!("{state:016x}"));
    }
    out
}

fn rvc_http(
    port: u16,
    token: &str,
    method: &str,
    path: &str,
    body: Option<Value>,
    timeout_secs: u64,
) -> Result<Value, String> {
    let url = format!("http://127.0.0.1:{port}{path}");
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(timeout_secs))
        .build()
        .map_err(|e| e.to_string())?;
    let mut req = client
        .request(
            reqwest::Method::from_bytes(method.to_uppercase().as_bytes())
                .map_err(|e| e.to_string())?,
            &url,
        )
        .header("X-RVC-Token", token);
    if let Some(b) = body {
        req = req.json(&b);
    }
    let resp = req.send().map_err(|e| format!("{url}: {e}"))?;
    let status = resp.status().as_u16();
    let data: Value = resp.json().unwrap_or(Value::Null);
    Ok(json!({ "ok": status >= 200 && status < 300, "status": status, "data": data }))
}

fn stop_rvc_session(state: &EngineState) -> bool {
    let session = {
        let mut guard = match state.rvc.lock() {
            Ok(g) => g,
            Err(_) => return false,
        };
        guard.take()
    };
    let Some(mut session) = session else {
        state.music_suspended.store(false, Ordering::SeqCst);
        return false;
    };
    let pid = session.child.id();
    kill_process_tree(pid, false);
    if !wait_child_exit(&mut session.child, std::time::Duration::from_secs(6)) {
        kill_process_tree(pid, true);
        let _ = session.child.kill();
        let _ = wait_child_exit(&mut session.child, std::time::Duration::from_secs(4));
    }
    let _ = session.child.wait();
    state.music_suspended.store(false, Ordering::SeqCst);
    session.resume_music
}

#[tauri::command]
async fn rvc_enter(state: State<'_, EngineState>, install_dir: String) -> Result<Value, String> {
    if state.rvc.lock().map(|g| g.is_some()).unwrap_or(false) {
        return Ok(json!({ "ok": true, "message": "RVC is already active and isolated." }));
    }
    if state.op_running.load(Ordering::SeqCst) {
        return Ok(json!({
            "ok": false,
            "message": "A music backend operation is still running. Wait for it or cancel it, then enter RVC. Nothing was suspended halfway."
        }));
    }
    let det = rvc_detect_inner(Some(&install_dir));
    if !det.ready {
        return Ok(json!({
            "ok": false,
            "message": det.setup_message.unwrap_or_else(|| "RVC is not set up yet.".into())
        }));
    }
    let install = det.install_dir.clone().unwrap();
    let data_dir = det.data_dir.clone().unwrap();
    let backend = rvc_backend_dir(&install).unwrap();
    let python = rvc_python(&data_dir).unwrap();

    // Suspend Music Studio completely first: stop the ACE backend child
    // so its VRAM is freed before RVC touches the GPU.
    reap_dead_child(&state);
    let music_was_running = state.child.lock().map(|c| c.is_some()).unwrap_or(false)
        || health_ok();
    if music_was_running {
        stop_child(&state)?;
    }
    state.music_suspended.store(true, Ordering::SeqCst);
    state.log(
        "info",
        "Music Studio suspended for isolated PeDitX RVC Studio (ACE backend stopped, VRAM freed).",
    );

    let resume_on_fail = |state: &EngineState| {
        state.music_suspended.store(false, Ordering::SeqCst);
        if music_was_running {
            let _ = start_child(state);
        }
    };

    let port = match rvc_free_port() {
        Ok(p) => p,
        Err(e) => {
            resume_on_fail(&state);
            return Ok(json!({ "ok": false, "message": e }));
        }
    };
    let token = rvc_token();
    let log_dir = data_dir.join("logs");
    let _ = fs::create_dir_all(&log_dir);
    let log_file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_dir.join("backend.log"));
    let (stdout, stderr) = match log_file {
        Ok(file) => {
            let clone = file.try_clone().unwrap_or_else(|_| {
                OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(log_dir.join("backend.log"))
                    .expect("rvc log")
            });
            (Stdio::from(file), Stdio::from(clone))
        }
        Err(_) => (Stdio::null(), Stdio::null()),
    };
    let python_home = data_dir.join("python-runtime").join("python");
    let mut cmd = Command::new(&python);
    no_window(&mut cmd);
    cmd.arg("-I")
        .arg(backend.join("server.py"))
        .current_dir(&backend)
        .env("RVC_API_TOKEN", &token)
        .env("RVC_API_PORT", port.to_string())
        .env("RVC_DATA_DIR", &data_dir)
        .env("PYTHONHOME", &python_home)
        .env("PYTHONNOUSERSITE", "1")
        .env_remove("PYTHONPATH")
        .env_remove("VIRTUAL_ENV")
        .stdin(Stdio::null())
        .stdout(stdout)
        .stderr(stderr);
    let child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            resume_on_fail(&state);
            return Ok(json!({
                "ok": false,
                "message": format!("Could not start the isolated RVC backend: {e}. Music Studio resumed.")
            }));
        }
    };
    let pid = child.id();
    {
        let mut guard = state.rvc.lock().map_err(|e| e.to_string())?;
        *guard = Some(RvcSession {
            child,
            port,
            token: token.clone(),
            install_dir: install.clone(),
            data_dir: data_dir.clone(),
            resume_music: music_was_running,
        });
    }
    // Wait for RVC health; on failure kill the tree and resume music.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(60);
    loop {
        if let Ok(res) = rvc_http(port, &token, "GET", "/api/health", None, 3) {
            if res.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
                break;
            }
        }
        let died = {
            let mut guard = state.rvc.lock().map_err(|e| e.to_string())?;
            match guard.as_mut() {
                Some(session) => matches!(session.child.try_wait(), Ok(Some(_))),
                None => true,
            }
        };
        if died || std::time::Instant::now() > deadline {
            let _ = stop_rvc_session(&state);
            resume_on_fail(&state);
            return Ok(json!({
                "ok": false,
                "message": format!(
                    "RVC backend did not answer (see {}). Music Studio resumed; nothing was left running.",
                    display_text(&log_dir.join("backend.log").to_string_lossy())
                )
            }));
        }
        std::thread::sleep(std::time::Duration::from_millis(600));
    }
    state.log(
        "info",
        &format!("Isolated RVC backend up (PID {pid}, port {port}); music stays suspended until exit."),
    );
    Ok(json!({
        "ok": true,
        "message": "Music Studio suspended. RVC is running isolated with its own folders."
    }))
}

#[tauri::command]
async fn rvc_exit(state: State<'_, EngineState>) -> Result<Value, String> {
    let resume = stop_rvc_session(&state);
    if resume {
        match start_child(&state) {
            Ok(()) => Ok(json!({
                "ok": true,
                "message": "RVC closed completely (process tree killed). Music backend resumed."
            })),
            Err(e) => Ok(json!({
                "ok": false,
                "message": format!("RVC closed completely, but the music backend did not restart: {e} Start it in Setup.")
            })),
        }
    } else {
        Ok(json!({
            "ok": true,
            "message": "RVC closed completely (process tree killed). Music Studio is back."
        }))
    }
}

/// Allowlisted RVC API paths. Anything else is refused in Rust, so the
/// bridge can never become a general-purpose proxy into RVC.
fn rvc_path_allowed(method: &str, path: &str) -> bool {
    let path = path.split('?').next().unwrap_or(path);
    matches!(
        (method.to_uppercase().as_str(), path),
        ("GET", "/api/health")
            | ("GET", "/api/models/inventory")
            | ("GET", "/api/tasks")
            | ("GET", "/api/profiles")
            | ("POST", "/api/profiles")
            | ("POST", "/api/profiles/active")
            | ("POST", "/api/recordings/import")
            | ("POST", "/api/recordings/send-to-dataset")
            | ("POST", "/api/training/one-click")
            | ("POST", "/api/training/stop")
            | ("POST", "/api/inference/convert")
            | ("POST", "/api/inference/convert/cancel")
    )
}

#[tauri::command]
fn rvc_request(
    state: State<'_, EngineState>,
    method: String,
    path: String,
    body: Option<Value>,
) -> Result<Value, String> {
    if !rvc_path_allowed(&method, &path) {
        return Ok(json!({
            "ok": false, "status": 403,
            "data": { "error": "That RVC endpoint is not part of the Music Studio bridge." }
        }));
    }
    let (port, token) = {
        let guard = state.rvc.lock().map_err(|e| e.to_string())?;
        match guard.as_ref() {
            Some(session) => (session.port, session.token.clone()),
            None => {
                return Ok(json!({
                    "ok": false, "status": 0,
                    "data": { "error": "RVC is not active. Enter My Voice / RVC first." }
                }))
            }
        }
    };
    rvc_http(port, &token, &method, &path, body, 120)
}

#[tauri::command]
fn rvc_handoff_prepare(filename: String, data_base64: String) -> Result<Value, String> {
    // Filename may carry a dataset subpath; every segment is sanitized
    // and the result must stay inside <install>/handoff/in.
    let bytes = base64_decode(&data_base64)?;
    let root = handoff_dir().join("in");
    let mut target = root.clone();
    for segment in filename.split(['/', '\\']) {
        let safe = sanitize_file_name(segment);
        if safe == "project" && segment.trim().is_empty() {
            continue;
        }
        target = target.join(safe);
    }
    if !target.starts_with(&root) || target == root {
        return Err("Handoff filename escapes the handoff folder.".into());
    }
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let target = unique_path(
        target.parent().unwrap_or(&root),
        &target
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| "vocal.wav".into()),
    );
    fs::write(&target, &bytes).map_err(|e| e.to_string())?;
    let out_dir = handoff_dir().join("out");
    let _ = fs::create_dir_all(&out_dir);
    Ok(json!({
        "path": target.to_string_lossy(),
        "handoff_out": out_dir.to_string_lossy(),
    }))
}

#[tauri::command]
fn rvc_open_setup(install_dir: Option<String>) -> Result<Value, String> {
    let det = rvc_detect_inner(install_dir.as_deref());
    // Installed but not set up: launch RVC itself so its own first-run
    // storage choice happens there. Not installed: open the download
    // page. Either way the user pressed the button; nothing auto-installs.
    let target = match &det.exe_path {
        Some(exe) => exe.to_string_lossy().into_owned(),
        None => "https://github.com/peditx/rvc-studio/releases".to_string(),
    };
    #[cfg(windows)]
    let mut cmd = {
        let mut c = Command::new("cmd");
        c.args(["/C", "start", "", &target]);
        c
    };
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = Command::new("open");
        c.arg(&target);
        c
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut cmd = {
        let mut c = Command::new("xdg-open");
        c.arg(&target);
        c
    };
    no_window(&mut cmd);
    cmd.spawn()
        .map_err(|e| format!("Could not open {target}: {e}"))?;
    Ok(json!({
        "ok": true,
        "message": if det.exe_path.is_some() {
            "Opened PeDitX RVC Studio. Finish its storage choice there, then come back and Check again."
        } else {
            "Opened the PeDitX RVC Studio download page. Install it, open it once, then come back."
        }
    }))
}

fn music_suspended_guard(state: &EngineState) -> Option<String> {
    if state.music_suspended.load(Ordering::SeqCst) {
        Some(
            "Music Studio is suspended while PeDitX RVC Studio runs isolated. \
             Exit RVC to resume music; nothing was started on the GPU."
                .to_string(),
        )
    } else {
        None
    }
}


// ---- Optional NVIDIA NIM connector (user-run endpoint only) ----
// Studio Voice NIM needs Linux + Docker + NVIDIA Container Toolkit; it
// does not run natively on Windows and is never downloaded here. The API
// key lives only in memory for this session — never in plain config.

static NIM_API_KEY: Mutex<Option<String>> = Mutex::new(None);

#[tauri::command]
fn nim_set_api_key(key: String) -> Value {
    let trimmed = key.trim().to_string();
    if let Ok(mut guard) = NIM_API_KEY.lock() {
        *guard = if trimmed.is_empty() { None } else { Some(trimmed) };
    }
    json!({ "ok": true, "has_key": NIM_API_KEY.lock().map(|g| g.is_some()).unwrap_or(false) })
}

fn nim_endpoint_ok(endpoint: &str) -> bool {
    (endpoint.starts_with("http://") || endpoint.starts_with("https://"))
        && !endpoint.contains(char::is_whitespace)
}

#[tauri::command]
fn nim_health(endpoint: String) -> Value {
    let base = endpoint.trim().trim_end_matches('/');
    if !nim_endpoint_ok(base) {
        return json!({ "ok": false, "message": "Enter a valid NIM endpoint URL first." });
    }
    let client = match reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(8))
        .build()
    {
        Ok(c) => c,
        Err(e) => return json!({ "ok": false, "message": e.to_string() }),
    };
    let mut req = client.get(format!("{base}/v1/health"));
    if let Ok(guard) = NIM_API_KEY.lock() {
        if let Some(key) = guard.as_ref() {
            req = req.bearer_auth(key);
        }
    }
    match req.send() {
        Ok(resp) if resp.status().is_success() => {
            json!({ "ok": true, "message": "NIM endpoint reachable." })
        }
        Ok(resp) => json!({
            "ok": false,
            "message": format!("NIM endpoint answered HTTP {}. Built-in DSP makeup will be used.", resp.status().as_u16())
        }),
        Err(e) => json!({
            "ok": false,
            "message": format!("NIM endpoint unreachable ({e}). Built-in DSP makeup will be used.")
        }),
    }
}

#[tauri::command]
fn nim_enhance(endpoint: String, filename: String, data_base64: String) -> Result<Value, String> {
    let base = endpoint.trim().trim_end_matches('/');
    if !nim_endpoint_ok(base) {
        return Ok(json!({ "ok": false, "message": "Invalid NIM endpoint.", "data_base64": null }));
    }
    let bytes = base64_decode(&data_base64)?;
    let part = reqwest::blocking::multipart::Part::bytes(bytes)
        .file_name(sanitize_file_name(&filename))
        .mime_str("audio/wav")
        .map_err(|e| e.to_string())?;
    let form = reqwest::blocking::multipart::Form::new().part("file", part);
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(180))
        .build()
        .map_err(|e| e.to_string())?;
    let mut req = client
        .post(format!("{base}/v1/audio/enhancements"))
        .multipart(form);
    if let Ok(guard) = NIM_API_KEY.lock() {
        if let Some(key) = guard.as_ref() {
            req = req.bearer_auth(key);
        }
    }
    match req.send() {
        Ok(resp) if resp.status().is_success() => {
            let audio = resp.bytes().map_err(|e| e.to_string())?;
            if audio.is_empty() {
                return Ok(json!({ "ok": false, "message": "NIM returned empty audio; DSP fallback.", "data_base64": null }));
            }
            Ok(json!({
                "ok": true,
                "message": "Studio Voice NIM enhancement applied.",
                "data_base64": base64_encode(&audio),
            }))
        }
        Ok(resp) => Ok(json!({
            "ok": false,
            "message": format!("NIM enhancement failed HTTP {}; DSP fallback.", resp.status().as_u16()),
            "data_base64": null
        })),
        Err(e) => Ok(json!({
            "ok": false,
            "message": format!("NIM enhancement unreachable ({e}); DSP fallback."),
            "data_base64": null
        })),
    }
}

fn ace_command_inner(state: &EngineState, action: AceCommand) -> Result<String, String> {
    match action {
        AceCommand::StartService => start_child(state).map(|_| "ACE-Step service started.".into()),
        AceCommand::StopService => stop_child(state).map(|_| "ACE-Step service stopped.".into()),
        AceCommand::RestartService => {
            stop_child(state)?;
            start_child(state)?;
            Ok("ACE-Step service restarted.".into())
        }
        // Idempotent prepare/repair: healthy venv is reused, broken one
        // is renamed aside and recreated, never created over a live one.
        AceCommand::CreateVenv => prepare_venv(state),
        AceCommand::DownloadModel { model } => download_one(state, &model),
        AceCommand::DownloadModels { models } => {
            if models.is_empty() {
                return Err("No models selected.".into());
            }
            let mut results = Vec::new();
            for model in &models {
                if state.cancel.load(Ordering::SeqCst) {
                    return Err(format!(
                        "Download queue cancelled after {} model(s).",
                        results.len()
                    ));
                }
                match download_one(state, model) {
                    Ok(msg) => results.push(format!("OK {}: {}", model.id, msg)),
                    Err(e) => {
                        results.push(format!("FAIL {}: {}", model.id, e));
                        return Err(results.join("\n"));
                    }
                }
            }
            Ok(results.join("\n"))
        }
        AceCommand::RemoveModel { model_id, category } => {
            let root = state
                .checkpoints_dir
                .lock()
                .ok()
                .and_then(|d| d.clone())
                .unwrap_or_else(|| state.ace_dir().join("checkpoints"));
            let safe = |v: &str| {
                !v.is_empty() && !v.contains('/') && !v.contains('\\') && v != ".." && v != "."
            };
            if !safe(&category) || !safe(&model_id) {
                return Err("Invalid model id or category.".into());
            }
            // Downloads land in checkpoints/<id>; older layout used
            // checkpoints/<category>/<id>. Check both or removal never
            // frees space.
            let dir_name = checkpoint_dir_name(&model_id);
            for dir in [root.join(dir_name), root.join(&category).join(dir_name)] {
                if dir.exists() {
                    let display = dir.to_string_lossy().to_string();
                    fs::remove_dir_all(&dir).map_err(|e| e.to_string())?;
                    return Ok(format!("Removed checkpoint: {}", display));
                }
            }
            Err(format!(
                "Checkpoint directory not found under {}",
                root.display()
            ))
        }
        AceCommand::InitModel {
            model,
            slot,
            init_llm,
            lm_model_path,
        } => {
            let mut body = json!({ "slot": slot, "init_llm": init_llm });
            if let Some(m) = model {
                body["model"] = json!(m);
            }
            if let Some(lm) = lm_model_path {
                body["lm_model_path"] = json!(lm);
            }
            let checkpoints = checkpoints_root(state);
            state.log(
                "info",
                &format!(
                    "Loading model into service (POST /v1/init, slot {}): DiT {} from {}, LM {}",
                    slot,
                    body.get("model")
                        .and_then(|v| v.as_str())
                        .unwrap_or("(keep current)"),
                    checkpoints.display(),
                    if init_llm {
                        body.get("lm_model_path")
                            .and_then(|v| v.as_str())
                            .unwrap_or("(default)")
                    } else {
                        "not initialized"
                    }
                ),
            );
            if !health_ok() {
                let status = service_status_inner(state);
                return Err(format!(
                    "Cannot load a model: the ACE-Step service is not answering \
                     /health on port {} (state: {}, {}). Start the service first.",
                    API_PORT, status.state, status.message
                ));
            }
            // Weight loading routinely takes longer than the generic 30s
            // proxy timeout; a timeout here used to report failure while
            // the service kept loading. Non-2xx must also surface as an
            // error, not as a successful result carrying an error body.
            let r = proxy_request_timeout("POST", "/v1/init", Some(body), DEFAULT_API_URL, 600)?;
            let ok = r.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
            let status = r.get("status").and_then(|v| v.as_u64()).unwrap_or(0);
            let data = r.get("data").cloned().unwrap_or(Value::Null);
            if !ok {
                return Err(format!("Model init failed (HTTP {}): {}", status, data));
            }
            // HTTP 200 is not proof the weights loaded: confirm via /health.
            let health = proxy_request_timeout("GET", "/health", None, DEFAULT_API_URL, 10)
                .unwrap_or_else(|_| json!({}));
            let hdata = health
                .get("data")
                .and_then(|d| d.get("data").cloned().or_else(|| Some(d.clone())))
                .unwrap_or(Value::Null);
            let dit_ready = hdata.get("models_initialized").and_then(|v| v.as_bool());
            let lm_ready = hdata.get("llm_initialized").and_then(|v| v.as_bool());
            if dit_ready == Some(false) || (init_llm && lm_ready == Some(false)) {
                return Err(format!(
                    "Model init returned HTTP {} but /health does not confirm it \
                     (DiT initialized: {:?}, LM initialized: {:?}). The model is \
                     NOT ready; check the service log at {}.",
                    status,
                    dit_ready,
                    lm_ready,
                    log_path().display()
                ));
            }
            Ok(format!(
                "Model init OK (HTTP {}, confirmed by /health: DiT {:?}, LM {:?}): {}",
                status, dit_ready, lm_ready, data
            ))
        }
        AceCommand::TestDownloadSource { source } => {
            let url = if source == "modelscope" {
                "https://www.modelscope.cn"
            } else {
                "https://huggingface.co"
            };
            match reqwest::blocking::Client::builder()
                .timeout(std::time::Duration::from_secs(8))
                .build()
            {
                Ok(client) => match client.head(url).send() {
                    Ok(r) => Ok(format!("{} reachable (HTTP {})", url, r.status())),
                    Err(e) => Ok(format!("{} unreachable: {}", url, e)),
                },
                Err(e) => Err(e.to_string()),
            }
        }
        AceCommand::TestPort => {
            let status = engine_port_status(state);
            Ok(match status.owner {
                Some(owner) if owner.ours => format!(
                    "Port {} is held by our ACE-Step engine process (PID {}, {}). \
                     Start/Prepare stops it cleanly if it is an orphan.",
                    API_PORT,
                    owner.pid,
                    owner.executable_path.as_deref().unwrap_or("venv python")
                ),
                Some(owner) => format!(
                    "Port {} is used by {} (PID {}{}). Close that program before \
                     starting the ACE-Step service; the app will not kill it.",
                    API_PORT,
                    owner.process_name.as_deref().unwrap_or("another program"),
                    owner.pid,
                    owner
                        .executable_path
                        .as_deref()
                        .map(|e| format!(", {}", e))
                        .unwrap_or_default()
                ),
                None if status.listening => format!(
                    "Port {} is in use by a process that could not be identified.",
                    API_PORT
                ),
                None => format!("Port {} is free for the ACE-Step service.", API_PORT),
            })
        }
    }
}

#[tauri::command]
async fn ace_command(
    state: State<'_, EngineState>,
    action: AceCommand,
) -> Result<ActionResult, String> {
    // Stop and the read-only tests stay available during a long
    // operation; everything that mutates the backend chain is exclusive.
    let exclusive = !matches!(
        action,
        AceCommand::StopService | AceCommand::TestPort | AceCommand::TestDownloadSource { .. }
    );
    if exclusive {
        if let Some(message) = music_suspended_guard(&state) {
            state.log("warn", &message);
            return Ok(ActionResult { ok: false, message: message.clone(), log: Some(message) });
        }
    }
    if exclusive {
        if state
            .op_running
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            let message = "Another backend operation is already running (environment, download, service start or model load). Wait for it to finish or cancel it first; nothing was started twice.".to_string();
            state.log("warn", &message);
            return Ok(ActionResult {
                ok: false,
                message: message.clone(),
                log: Some(message),
            });
        }
        state.cancel.store(false, Ordering::SeqCst);
    }
    let result = ace_command_inner(&state, action);
    if exclusive {
        state.op_running.store(false, Ordering::SeqCst);
    }
    let ok = result.is_ok();
    let message = display_text(&result.unwrap_or_else(|e| e));
    // Live command output is already in the log line by line; record only
    // the summary here so the tail is not duplicated. The full message
    // still returns to the UI, which shows it in the outcome banner.
    let summary = message.lines().next().unwrap_or_default();
    if message.lines().count() > 1 {
        state.log(
            if ok { "info" } else { "error" },
            &format!("{} (full output in the lines above)", summary),
        );
    } else {
        state.log(if ok { "info" } else { "error" }, &message);
    }
    Ok(ActionResult {
        ok,
        message: message.clone(),
        log: Some(message),
    })
}

#[tauri::command]
fn save_project_file(
    app: tauri::AppHandle,
    filename: String,
    content: String,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog()
        .file()
        .set_file_name(filename)
        .save_file(move |path| {
            let _ = tx.send(path.map(|p| p.to_string()));
        });
    let chosen = rx.recv().map_err(|e| e.to_string())?;
    if let Some(p) = chosen {
        fs::write(&p, &content).map_err(|e| e.to_string())?;
        return Ok(Some(p));
    }
    Ok(None)
}

/// Save binary export via native dialog defaulting to <install>/outputs,
/// instead of <a download> which WebView2 sends to C:\Users\...\Downloads.
#[tauri::command]
fn save_binary_file(
    app: tauri::AppHandle,
    filename: String,
    data_base64: String,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let bytes = base64_decode(&data_base64)?;
    let outputs = install_dir().join("outputs");
    let _ = fs::create_dir_all(&outputs);
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog()
        .file()
        .set_directory(outputs)
        .set_file_name(filename)
        .save_file(move |path| {
            let _ = tx.send(path.map(|p| p.to_string()));
        });
    let chosen = rx.recv().map_err(|e| e.to_string())?;
    if let Some(p) = chosen {
        fs::write(&p, &bytes).map_err(|e| e.to_string())?;
        return Ok(Some(p));
    }
    Ok(None)
}

#[tauri::command]
fn open_project_file(app: tauri::AppHandle) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog()
        .file()
        .add_filter("Project JSON", &["json"])
        .pick_file(move |path| {
            let _ = tx.send(path.map(|p| p.to_string()));
        });
    let chosen = rx.recv().map_err(|e| e.to_string())?;
    if let Some(p) = chosen {
        return Ok(Some(fs::read_to_string(&p).map_err(|e| e.to_string())?));
    }
    Ok(None)
}

#[tauri::command]
fn ace_request(
    method: String,
    path: String,
    body: Option<Value>,
    base_url: Option<String>,
) -> Result<Value, String> {
    proxy_request(
        &method,
        &path,
        body,
        base_url.as_deref().unwrap_or(DEFAULT_API_URL),
    )
}

fn proxy_request(
    method: &str,
    path: &str,
    body: Option<Value>,
    base_url: &str,
) -> Result<Value, String> {
    proxy_request_timeout(method, path, body, base_url, 30)
}

fn proxy_request_timeout(
    method: &str,
    path: &str,
    body: Option<Value>,
    base_url: &str,
    timeout_secs: u64,
) -> Result<Value, String> {
    let url = format!("{}{}", base_url.trim_end_matches('/'), path);
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(timeout_secs))
        .build()
        .map_err(|e| e.to_string())?;
    let upper = method.to_uppercase();
    let mut req = client.request(
        reqwest::Method::from_bytes(upper.as_bytes()).map_err(|e| e.to_string())?,
        &url,
    );
    if let Some(b) = body {
        req = req.json(&b);
    }
    let resp = req.send().map_err(|e| format!("{}: {}", url, e))?;
    let status = resp.status().as_u16();
    let data: Value = resp.json().unwrap_or(Value::Null);
    Ok(json!({ "ok": status >= 200 && status < 300, "status": status, "data": data }))
}

#[derive(Deserialize)]
struct MultipartFile {
    field: String,
    filename: String,
    content_type: String,
    data_base64: String,
}

fn base64_decode(input: &str) -> Result<Vec<u8>, String> {
    fn val(c: u8) -> Result<u32, String> {
        match c {
            b'A'..=b'Z' => Ok((c - b'A') as u32),
            b'a'..=b'z' => Ok((c - b'a' + 26) as u32),
            b'0'..=b'9' => Ok((c - b'0' + 52) as u32),
            b'+' => Ok(62),
            b'/' => Ok(63),
            _ => Err("invalid base64".into()),
        }
    }
    let clean: Vec<u8> = input.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    let mut out = Vec::new();
    for chunk in clean.chunks(4) {
        if chunk.len() < 2 {
            return Err("invalid base64".into());
        }
        let pad = chunk.iter().filter(|&&c| c == b'=').count();
        let mut n: u32 = 0;
        for i in 0..4 {
            n <<= 6;
            if i < chunk.len() && chunk[i] != b'=' {
                n |= val(chunk[i])?;
            }
        }
        out.push((n >> 16) as u8);
        if pad < 2 {
            out.push((n >> 8) as u8);
        }
        if pad < 1 {
            out.push(n as u8);
        }
    }
    Ok(out)
}

/// Multipart upload through Rust. The WebView origin on Windows is
/// http://tauri.localhost, which the ACE-Step CORS allowlist rejects, so
/// cover/repaint uploads from the frontend fetch() would always fail.
fn ace_request_multipart_inner(
    path: String,
    fields: Vec<(String, String)>,
    files: Vec<MultipartFile>,
    base_url: Option<String>,
) -> Result<Value, String> {
    let base = base_url.unwrap_or_else(|| DEFAULT_API_URL.to_string());
    let url = format!("{}{}", base.trim_end_matches('/'), path);
    let mut form = reqwest::blocking::multipart::Form::new();
    for (k, v) in fields {
        form = form.text(k, v);
    }
    for f in files {
        let bytes = base64_decode(&f.data_base64)?;
        let part = reqwest::blocking::multipart::Part::bytes(bytes)
            .file_name(f.filename)
            .mime_str(&f.content_type)
            .map_err(|e| e.to_string())?;
        form = form.part(f.field, part);
    }
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client
        .post(&url)
        .multipart(form)
        .send()
        .map_err(|e| format!("{}: {}", url, e))?;
    let status = resp.status().as_u16();
    let data: Value = resp.json().unwrap_or(Value::Null);
    Ok(json!({ "ok": status >= 200 && status < 300, "status": status, "data": data }))
}

#[tauri::command]
async fn ace_request_multipart(path: String, fields: Vec<(String, String)>, files: Vec<MultipartFile>, base_url: Option<String>) -> Result<Value, String> {
    // reqwest::blocking panics inside the async runtime; run it on a
    // blocking thread. This was why waveform bytes never arrived while
    // direct <audio> playback worked.
    tauri::async_runtime::spawn_blocking(move || ace_request_multipart_inner(path, fields, files, base_url))
        .await.map_err(|e| e.to_string())?
}

fn base64_encode(data: &[u8]) -> String {
    const TABLE: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    for chunk in data.chunks(3) {
        let b = [
            chunk[0] as u32,
            *chunk.get(1).unwrap_or(&0) as u32,
            *chunk.get(2).unwrap_or(&0) as u32,
        ];
        let n = (b[0] << 16) | (b[1] << 8) | b[2];
        out.push(TABLE[(n >> 18) as usize & 63] as char);
        out.push(TABLE[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 {
            TABLE[(n >> 6) as usize & 63] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[n as usize & 63] as char
        } else {
            '='
        });
    }
    out
}

/// Fetch generated audio bytes through Rust. Playback/peaks/export need the
/// real bytes; fetching them from the WebView hits the ACE-Step CORS
/// allowlist (tauri.localhost is not allowed) and a plain <audio> element
/// cannot be routed through WebAudio or decoded for a true waveform.
fn ace_fetch_binary_inner(
    path: String,
    base_url: Option<String>,
    api_key: Option<String>,
) -> Result<Value, String> {
    let base = base_url.unwrap_or_else(|| DEFAULT_API_URL.to_string());
    let url = format!("{}{}", base.trim_end_matches('/'), path);
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;
    let mut req = client.get(&url);
    if let Some(key) = api_key.filter(|k| !k.trim().is_empty()) {
        req = req.header(
            reqwest::header::AUTHORIZATION,
            format!("Bearer {}", key.trim()),
        );
    }
    let resp = req.send().map_err(|e| format!("{}: {}", url, e))?;
    let status = resp.status().as_u16();
    if !(200..300).contains(&status) {
        return Ok(json!({ "ok": false, "status": status, "data_base64": "", "content_type": "" }));
    }
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();
    let bytes = resp.bytes().map_err(|e| e.to_string())?;
    // A 10-minute stereo WAV is ~115 MB; refuse anything absurd.
    if bytes.len() > 256 * 1024 * 1024 {
        return Err(format!("audio file too large: {} bytes", bytes.len()));
    }
    Ok(json!({
        "ok": true,
        "status": status,
        "data_base64": base64_encode(&bytes),
        "content_type": content_type,
    }))
}

#[tauri::command]
async fn ace_fetch_binary(path: String, base_url: Option<String>, api_key: Option<String>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || ace_fetch_binary_inner(path, base_url, api_key))
        .await.map_err(|e| e.to_string())?
}

/// Waveform peaks computed in Rust from the actual audio bytes (WAV:
/// PCM 8/16/24/32, float32/64, WAVE_FORMAT_EXTENSIBLE). The WebView
/// decode path produced flat lines on songs that play fine; this path
/// is deterministic and returns a diagnostic (bytes/samples/peakMax)
/// the UI shows. Non-WAV returns ok=false so the frontend decodes.
fn wav_peaks(bytes: &[u8], bars: usize) -> Option<(Vec<f64>, f64, String)> {
    if bytes.len() < 44 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return None;
    }
    let u16le = |o: usize| u16::from_le_bytes([bytes[o], bytes[o + 1]]) as usize;
    let u32le = |o: usize| {
        u32::from_le_bytes([bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]]) as usize
    };
    let (mut format, mut channels, mut rate, mut bits) = (1usize, 1usize, 44100usize, 16usize);
    let (mut data_start, mut data_len) = (0usize, 0usize);
    let mut off = 12usize;
    while off + 8 <= bytes.len() {
        let id = &bytes[off..off + 4];
        let size = u32le(off + 4);
        if id == b"fmt " && off + 8 + 16 <= bytes.len() {
            format = u16le(off + 8);
            channels = u16le(off + 10).max(1);
            rate = u32le(off + 12).max(1);
            bits = u16le(off + 22);
            if format == 0xfffe && size >= 40 && off + 8 + 26 <= bytes.len() {
                format = u16le(off + 8 + 24); // SubFormat GUID first u16
            }
        } else if id == b"data" {
            data_start = off + 8;
            data_len = size.min(bytes.len().saturating_sub(data_start));
            break;
        }
        off += 8 + size + (size % 2);
    }
    if data_start == 0 || data_len == 0 || bits == 0 {
        return None;
    }
    let bps = (bits / 8).max(1);
    let frame = bps * channels;
    let frames = data_len / frame;
    if frames == 0 {
        return None;
    }
    let sample = |pos: usize| -> f64 {
        match (format, bits) {
            (3, 32) => f32::from_le_bytes([bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]]) as f64,
            (3, 64) => f64::from_le_bytes([
                bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3],
                bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7],
            ]),
            (_, 16) => i16::from_le_bytes([bytes[pos], bytes[pos + 1]]) as f64 / 32768.0,
            (_, 24) => {
                let raw = bytes[pos] as i32 | ((bytes[pos + 1] as i32) << 8) | ((bytes[pos + 2] as i32) << 16);
                (if raw & 0x800000 != 0 { raw - 0x1000000 } else { raw }) as f64 / 8388608.0
            }
            (_, 32) => i32::from_le_bytes([bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]]) as f64 / 2147483648.0,
            (_, 8) => (bytes[pos] as f64 - 128.0) / 128.0,
            _ => 0.0,
        }
    };
    let bars = bars.clamp(16, 2048);
    let mut peaks = vec![0f64; bars];
    let mut raw_max = 0f64;
    for bar in 0..bars {
        let start = bar * frames / bars;
        let end = ((bar + 1) * frames / bars).max(start + 1).min(frames);
        let mut peak = 0f64;
        for f in start..end {
            for ch in 0..channels {
                let v = sample(data_start + f * frame + ch * bps).abs();
                if v > peak {
                    peak = v;
                }
            }
        }
        if peak > raw_max {
            raw_max = peak;
        }
        peaks[bar] = peak;
    }
    if raw_max <= 0.0 {
        return Some((peaks, frames as f64 / rate as f64,
            format!("rust-wav bytes={} samples={} channels={} bits={} peakMax=0.000 SILENT", bytes.len(), frames, channels, bits)));
    }
    // Normalize any nonzero master to full scale (quiet renders were
    // rounding to a flat line in the frontend).
    for p in peaks.iter_mut() {
        *p = ((*p / raw_max).min(1.0) * 10000.0).round() / 10000.0;
    }
    Some((peaks, frames as f64 / rate as f64,
        format!("rust-wav bytes={} samples={} channels={} bits={} rawPeak={:.4} peakMax=1.000 bars={}",
            bytes.len(), frames, channels, bits, raw_max, bars)))
}

fn waveform_peaks_inner(
    path: String,
    base_url: String,
    local_path: String,
    bars: usize,
    api_key: String,
) -> Result<Value, String> {
    let bytes: Vec<u8> = if !local_path.trim().is_empty() {
        let canonical = fs::canonicalize(&local_path).map_err(|e| e.to_string())?;
        let root = fs::canonicalize(install_dir()).map_err(|e| e.to_string())?;
        if !canonical.starts_with(&root) {
            return Err("Imported audio must live inside the install folder.".into());
        }
        fs::read(&canonical).map_err(|e| e.to_string())?
    } else {
        let base = if base_url.trim().is_empty() { DEFAULT_API_URL.to_string() } else { base_url };
        let url = format!("{}{}", base.trim_end_matches('/'), path);
        let client = reqwest::blocking::Client::builder()
            .timeout(std::time::Duration::from_secs(120))
            .build()
            .map_err(|e| e.to_string())?;
        let mut req = client.get(&url);
        if !api_key.trim().is_empty() {
            req = req.header(reqwest::header::AUTHORIZATION, format!("Bearer {}", api_key.trim()));
        }
        let resp = req.send().map_err(|e| format!("{}: {}", url, e))?;
        if !resp.status().is_success() {
            return Ok(json!({ "ok": false, "peaks": [], "duration": 0, "diag": format!("rust http={}", resp.status().as_u16()) }));
        }
        resp.bytes().map_err(|e| e.to_string())?.to_vec()
    };
    match wav_peaks(&bytes, bars) {
        Some((peaks, duration, diag)) => Ok(json!({
            "ok": peaks.iter().any(|p| *p > 0.001),
            "peaks": peaks, "duration": duration, "diag": diag,
        })),
        None => Ok(json!({ "ok": false, "peaks": [], "duration": 0,
            "diag": format!("rust not-wav bytes={} head={:?}", bytes.len(), &bytes[..bytes.len().min(4)]) })),
    }
}

#[tauri::command]
async fn waveform_peaks(
    path: String,
    base_url: String,
    local_path: String,
    bars: usize,
    api_key: String,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        waveform_peaks_inner(path, base_url, local_path, bars, api_key)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn synth_wav(amplitude: f32, frames: usize) -> Vec<u8> {
        let mut b = Vec::new();
        let data_len = (frames * 4) as u32;
        b.extend(b"RIFF"); b.extend((36 + data_len).to_le_bytes()); b.extend(b"WAVE");
        b.extend(b"fmt "); b.extend(16u32.to_le_bytes());
        b.extend(3u16.to_le_bytes()); b.extend(1u16.to_le_bytes());
        b.extend(44100u32.to_le_bytes()); b.extend((44100u32 * 4).to_le_bytes());
        b.extend(4u16.to_le_bytes()); b.extend(32u16.to_le_bytes());
        b.extend(b"data"); b.extend(data_len.to_le_bytes());
        for i in 0..frames {
            let v = amplitude * ((i as f32) * 0.1).sin();
            b.extend(v.to_le_bytes());
        }
        b
    }

    #[test]
    fn wav_peaks_loud_and_quiet_both_visible() {
        for amp in [0.9f32, 0.004, 0.0001] {
            let (peaks, dur, diag) = wav_peaks(&synth_wav(amp, 44100), 512).unwrap();
            assert!(peaks.iter().any(|p| *p > 0.9), "amp {amp} diag {diag}");
            assert!((dur - 1.0).abs() < 0.01);
        }
        let (peaks, _, diag) = wav_peaks(&synth_wav(0.0, 4410), 64).unwrap();
        assert!(peaks.iter().all(|p| *p == 0.0) && diag.contains("SILENT"));
        assert!(wav_peaks(b"ID3xxxx", 64).is_none());
    }

    #[test]
    fn probe_environment_is_read_only_and_returns_project_paths() {
        let st = EngineState::default();
        let p = probe_environment_inner(&st);
        assert!(
            p.ace_project_dir.ends_with("ACE-Step-1.5") || p.ace_project_dir.ends_with("ace-step")
        );
        assert_eq!(p.api_default_url, "http://127.0.0.1:8001");
        assert!(!p.hardware.tier.is_empty());
        assert!(!p.hardware.platform.is_empty());
    }

    #[test]
    fn service_status_defaults_to_stopped_and_not_started_by_app() {
        let s = EngineState::default();
        let st = service_status_inner(&s);
        assert!(!st.running);
        assert_eq!(st.pid, None);
        assert!(!st.started_by_app);
        assert_eq!(st.state, "stopped");
    }

    #[test]
    fn cancel_active_operation_sets_flag() {
        let s = EngineState::default();
        let res = cancel_active_operation_inner(&s);
        assert!(res.ok);
    }

    #[test]
    fn contained_env_stays_under_root() {
        let root = PathBuf::from("/chosen/install");
        for (key, path) in contained_env_pairs(&root) {
            assert!(path.starts_with(&root), "{} -> {:?}", key, path);
        }
        let keys: Vec<&str> = contained_env_pairs(&root).iter().map(|(k, _)| *k).collect();
        for required in [
            "PIP_CACHE_DIR",
            "HF_HOME",
            "TORCH_HOME",
            "TEMP",
            "TMP",
            "TMPDIR",
            "NUMBA_CACHE_DIR",
            "MPLCONFIGDIR",
            "XDG_CACHE_HOME",
            "TRITON_CACHE_DIR",
            "TORCHINDUCTOR_CACHE_DIR",
            "TORCH_EXTENSIONS_DIR",
            "CUDA_CACHE_PATH",
            "HF_DATASETS_CACHE",
            "GRADIO_TEMP_DIR",
            "ACESTEP_TMPDIR",
            "VLLM_CACHE_ROOT",
        ] {
            assert!(keys.contains(&required), "missing {}", required);
        }
    }

    #[test]
    fn parses_python_versions() {
        assert_eq!(parse_python_version("Python 3.11.9"), Some((3, 11)));
        assert_eq!(parse_python_version("Python 3.12.4\r\n"), Some((3, 12)));
        assert_eq!(parse_python_version("Python 3.13.0"), Some((3, 13)));
        assert_eq!(parse_python_version("not python"), None);
    }

    #[test]
    fn rejects_store_stub_paths() {
        assert!(is_store_stub(Path::new(
            r"C:\Users\x\AppData\Local\Microsoft\WindowsApps\python3.exe"
        )));
        assert!(!is_store_stub(Path::new(r"C:\Python312\python.exe")));
    }

    #[test]
    fn base64_roundtrip_values() {
        assert_eq!(base64_decode("aGVsbG8=").unwrap(), b"hello");
        assert_eq!(base64_decode("YQ==").unwrap(), b"a");
        assert!(base64_decode("!!").is_err());
        for sample in [
            &b""[..],
            b"a",
            b"ab",
            b"abc",
            b"hello world",
            &[0u8, 255, 128, 7],
        ] {
            assert_eq!(base64_decode(&base64_encode(sample)).unwrap(), sample);
        }
    }

    #[test]
    fn venv_classification_missing_healthy_broken() {
        // missing folder
        assert_eq!(
            classify_venv(false, false, false, None, false, None).0,
            VenvHealth::Missing
        );
        // healthy: runs, 3.11/3.12, pyvenv.cfg present
        assert_eq!(
            classify_venv(true, true, true, Some("Python 3.11.9"), true, None).0,
            VenvHealth::Healthy
        );
        assert_eq!(
            classify_venv(true, true, true, Some("Python 3.12.4"), true, None).0,
            VenvHealth::Healthy
        );
        // folder exists, python missing (half-created)
        let (h, e) = classify_venv(true, false, false, None, false, None);
        assert_eq!(h, VenvHealth::Broken);
        assert!(e.unwrap().contains("missing"));
        // python exists but does not run (corrupt/locked)
        assert_eq!(
            classify_venv(true, true, false, None, true, Some("boom")).0,
            VenvHealth::Broken
        );
        // wrong version
        assert_eq!(
            classify_venv(true, true, true, Some("Python 3.13.0"), true, None).0,
            VenvHealth::Broken
        );
        // no pyvenv.cfg
        assert_eq!(
            classify_venv(true, true, true, Some("Python 3.12.4"), false, None).0,
            VenvHealth::Broken
        );
    }

    #[test]
    fn our_engine_process_detection() {
        let venv = Path::new(r"E:\AI\ace-step\.venv");
        let ace = Path::new(r"E:\AI\ace-step");
        // our venv python
        assert!(is_our_engine_process(
            Some(r"E:\AI\ace-step\.venv\Scripts\python.exe"),
            None,
            venv,
            ace
        ));
        // case/slash-insensitive
        assert!(is_our_engine_process(
            Some("e:/ai/ace-step/.venv/scripts/python.exe"),
            None,
            venv,
            ace
        ));
        // command line from our install
        assert!(is_our_engine_process(
            Some(r"C:\Python312\python.exe"),
            Some(r"C:\Python312\python.exe -m acestep.api_server --port 8001 (cwd E:\AI\ace-step)"),
            venv,
            ace
        ));
        // foreign python / foreign program: never ours
        assert!(!is_our_engine_process(
            Some(r"C:\Python312\python.exe"),
            Some(r"C:\Python312\python.exe -m http.server 8001"),
            venv,
            ace
        ));
        assert!(!is_our_engine_process(
            Some(r"C:\Program Files\Other\app.exe"),
            Some("app.exe --port 8001"),
            venv,
            ace
        ));
        // a different install's venv is not ours to kill
        assert!(!is_our_engine_process(
            Some(r"D:\Other\ace-step\.venv\Scripts\python.exe"),
            None,
            venv,
            ace
        ));
    }

    #[test]
    fn parses_port_owner_json() {
        let raw = parse_port_owner_json(
            r#"{"pid":4242,"name":"python.exe","exe":"C:\\Python311\\python.exe","cmd":"python -m acestep.api_server","pexe":"E:\\AI\\ace-step\\.venv\\Scripts\\python.exe","pcmd":"E:\\AI\\ace-step\\.venv\\Scripts\\python.exe -m acestep.api_server"}"#,
        )
        .unwrap();
        assert_eq!(raw.pid, 4242);
        assert_eq!(raw.name.as_deref(), Some("python.exe"));
        // Listener is the base interpreter; parent is our venv launcher.
        assert!(is_our_engine_process(
            raw.parent_exe.as_deref(),
            raw.parent_cmd.as_deref(),
            Path::new(r"E:\AI\ace-step\.venv"),
            Path::new(r"E:\AI\ace-step")
        ));
        assert!(parse_port_owner_json("").is_none());
        assert!(parse_port_owner_json("not json").is_none());
    }

    #[test]
    fn start_service_without_venv_fails_without_spawning() {
        let s = EngineState::default();
        let res = ace_command_inner(&s, AceCommand::StartService);
        assert!(res.is_err());
        assert!(res.unwrap_err().contains(".venv"));
    }
}

// ─── User training profiles (install/profiles/<slug>) ────────────────────
// Confined filesystem for named LoRA profiles: dataset audio, checkpoints
// and profile.json metadata all live inside the user-chosen install folder.

fn profiles_root() -> PathBuf { install_dir().join("profiles") }

fn valid_slug(slug: &str) -> bool {
    !slug.is_empty() && slug.len() <= 80
        && slug.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        && !slug.starts_with('-') && !slug.ends_with('-')
}

fn profile_dir(slug: &str) -> Result<PathBuf, String> {
    if !valid_slug(slug) { return Err(format!("Invalid profile id: {}", slug)); }
    Ok(profiles_root().join(slug))
}

fn copy_tree(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| e.to_string())?;
    for entry in fs::read_dir(src).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let (from, to) = (entry.path(), dst.join(entry.file_name()));
        if entry.file_type().map(|t| t.is_dir()).unwrap_or(false) { copy_tree(&from, &to)?; }
        else { fs::copy(&from, &to).map_err(|e| e.to_string())?; }
    }
    Ok(())
}

fn profile_summary(dir: &Path) -> Option<Value> {
    let meta_raw = fs::read_to_string(dir.join("profile.json")).ok()?;
    let mut meta: Value = serde_json::from_str(&meta_raw).ok()?;
    let adapter = dir.join("adapter");
    let has_adapter = adapter.is_dir()
        && fs::read_dir(&adapter).map(|mut d| d.next().is_some()).unwrap_or(false);
    let mut checkpoints: Vec<String> = Vec::new();
    if let Ok(entries) = fs::read_dir(dir.join("checkpoints")) {
        for e in entries.flatten() {
            if e.path().is_dir() { checkpoints.push(e.path().to_string_lossy().to_string()); }
        }
    }
    checkpoints.sort();
    if let Some(obj) = meta.as_object_mut() {
        obj.insert("trained".into(), json!(has_adapter));
        obj.insert("adapterPath".into(), json!(if has_adapter { adapter.to_string_lossy().to_string() } else { String::new() }));
        obj.insert("checkpoints".into(), json!(checkpoints));
        obj.insert("dir".into(), json!(dir.to_string_lossy().to_string()));
        obj.insert("datasetDir".into(), json!(dir.join("dataset").to_string_lossy().to_string()));
        obj.insert("tensorsDir".into(), json!(dir.join("tensors").to_string_lossy().to_string()));
        obj.insert("checkpointsDir".into(), json!(dir.join("checkpoints").to_string_lossy().to_string()));
        let mut versions: Vec<String> = Vec::new();
        if let Ok(entries) = fs::read_dir(dir.join("versions")) {
            for e in entries.flatten() {
                if e.path().is_dir() { versions.push(e.file_name().to_string_lossy().to_string()); }
            }
        }
        versions.sort();
        obj.insert("versionDirs".into(), json!(versions));
    }
    Some(meta)
}

#[tauri::command]
fn profile_fs(state: State<'_, EngineState>, action: String, payload: Value) -> Result<Value, String> {
    let slug = payload.get("id").and_then(|v| v.as_str()).unwrap_or("");
    match action.as_str() {
        "list" => {
            let root = profiles_root();
            let _ = fs::create_dir_all(&root);
            let mut out = Vec::new();
            if let Ok(entries) = fs::read_dir(&root) {
                for e in entries.flatten() {
                    if e.path().is_dir() {
                        if let Some(m) = profile_summary(&e.path()) { out.push(m); }
                    }
                }
            }
            Ok(json!({ "profiles": out, "root": root.to_string_lossy() }))
        }
        "save" => {
            let dir = profile_dir(slug)?;
            for sub in ["dataset", "tensors", "checkpoints", "adapter"] {
                fs::create_dir_all(dir.join(sub)).map_err(|e| e.to_string())?;
            }
            let meta = payload.get("meta").cloned().ok_or("meta missing")?;
            fs::write(dir.join("profile.json"), serde_json::to_string_pretty(&meta).unwrap_or_default())
                .map_err(|e| e.to_string())?;
            Ok(profile_summary(&dir).unwrap_or(meta))
        }
        "delete" => {
            let dir = profile_dir(slug)?;
            if dir.is_dir() { fs::remove_dir_all(&dir).map_err(|e| e.to_string())?; }
            Ok(json!({ "ok": true }))
        }
        "duplicate" => {
            let new_id = payload.get("newId").and_then(|v| v.as_str()).unwrap_or("");
            let (src, dst) = (profile_dir(slug)?, profile_dir(new_id)?);
            if dst.exists() { return Err("A profile with that name already exists.".into()); }
            copy_tree(&src, &dst)?;
            Ok(profile_summary(&dst).unwrap_or(json!({})))
        }
        "rename" => {
            let new_id = payload.get("newId").and_then(|v| v.as_str()).unwrap_or("");
            let (src, dst) = (profile_dir(slug)?, profile_dir(new_id)?);
            if dst.exists() { return Err("A profile with that name already exists.".into()); }
            fs::rename(&src, &dst).map_err(|e| e.to_string())?;
            Ok(profile_summary(&dst).unwrap_or(json!({})))
        }
        "add_files" => {
            // Copy user-picked audio (base64 from the webview file input)
            // into the profile dataset folder.
            let dir = profile_dir(slug)?.join("dataset");
            fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            let mut saved = Vec::new();
            for f in payload.get("files").and_then(|v| v.as_array()).cloned().unwrap_or_default() {
                let name = sanitize_file_name(f.get("filename").and_then(|v| v.as_str()).unwrap_or("audio.wav"));
                let data = f.get("data_base64").and_then(|v| v.as_str()).unwrap_or("");
                if data.len() > 700_000_000 { return Err("A dataset file is too large (over ~512 MB).".into()); }
                let mut candidate = name.clone(); let mut n = 1;
                while dir.join(&candidate).exists() {
                    let (stem, ext) = candidate.rsplit_once('.').unwrap_or((&candidate, "wav"));
                    candidate = format!("{}-{}.{}", stem.trim_end_matches(|c: char| c.is_ascii_digit() || c == '-'), n, ext);
                    n += 1;
                }
                fs::write(dir.join(&candidate), base64_decode(data)?).map_err(|e| e.to_string())?;
                saved.push(candidate);
            }
            Ok(json!({ "saved": saved }))
        }
        "add_folder" => {
            // Copy audio files from a user-picked folder (non-recursive).
            let src = payload.get("path").and_then(|v| v.as_str()).unwrap_or("");
            let dir = profile_dir(slug)?.join("dataset");
            fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            let mut saved = Vec::new();
            for e in fs::read_dir(src).map_err(|e| e.to_string())?.flatten() {
                let p = e.path();
                let ext = p.extension().and_then(|x| x.to_str()).unwrap_or("").to_lowercase();
                if p.is_file() && matches!(ext.as_str(), "wav" | "mp3" | "flac" | "ogg" | "m4a") {
                    let name = sanitize_file_name(&e.file_name().to_string_lossy());
                    if !dir.join(&name).exists() {
                        fs::copy(&p, dir.join(&name)).map_err(|e| e.to_string())?;
                        saved.push(name);
                    }
                }
            }
            Ok(json!({ "saved": saved }))
        }
        "remove_file" => {
            let name = sanitize_file_name(payload.get("filename").and_then(|v| v.as_str()).unwrap_or(""));
            let target = profile_dir(slug)?.join("dataset").join(&name);
            if target.is_file() { fs::remove_file(&target).map_err(|e| e.to_string())?; }
            Ok(json!({ "ok": true }))
        }
        "export" => {
            let dest = payload.get("path").and_then(|v| v.as_str()).unwrap_or("");
            if dest.is_empty() { return Err("Export folder missing.".into()); }
            let dst = Path::new(dest).join(format!("{}-profile", slug));
            if dst.exists() { return Err("That export folder already exists.".into()); }
            copy_tree(&profile_dir(slug)?, &dst)?;
            Ok(json!({ "path": dst.to_string_lossy() }))
        }
        "import" => {
            let src = Path::new(payload.get("path").and_then(|v| v.as_str()).unwrap_or(""));
            if !src.join("profile.json").is_file() {
                return Err("That folder is not a profile package (profile.json missing).".into());
            }
            let dst = profile_dir(slug)?;
            if dst.exists() { return Err("A profile with that name already exists.".into()); }
            copy_tree(src, &dst)?;
            Ok(profile_summary(&dst).unwrap_or(json!({})))
        }

        "url_status" => {
            // Is yt-dlp available in the contained venv? Never auto-install.
            let py = venv_python(&state);
            if !py.is_file() {
                return Ok(json!({ "available": false, "message": "Prepare the engine first (Setup) — the URL importer runs inside its contained environment." }));
            }
            let mut cmd = Command::new(&py);
            cmd.args(["-m", "yt_dlp", "--version"]);
            apply_contained_env(&mut cmd);
            no_window(&mut cmd);
            match cmd.output() {
                Ok(out) if out.status.success() => Ok(json!({
                    "available": true,
                    "version": String::from_utf8_lossy(&out.stdout).trim().to_string(),
                })),
                _ => Ok(json!({ "available": false, "message": "yt-dlp is not installed yet. Press the install button — it goes into the app environment inside the install folder, nothing system-wide." })),
            }
        }
        "url_install" => {
            // Explicit user action only: install yt-dlp into the contained venv.
            let py = venv_python(&state);
            if !py.is_file() { return Err("Prepare the engine first (Setup).".into()); }
            let mut cmd = Command::new(&py);
            cmd.args(["-m", "pip", "install", "--no-cache-dir", "yt-dlp"]);
            apply_contained_env(&mut cmd);
            no_window(&mut cmd);
            let out = cmd.output().map_err(|e| e.to_string())?;
            if out.status.success() {
                Ok(json!({ "ok": true, "message": "yt-dlp installed inside the install folder." }))
            } else {
                Err(display_text(&String::from_utf8_lossy(&out.stderr)).chars().take(600).collect())
            }
        }
        "url_fetch" => {
            // Download audio + subtitles for ONE queued URL into
            // profiles/<slug>/imports/<job>/. Frontend slices/normalizes.
            let url = payload.get("url").and_then(|v| v.as_str()).unwrap_or("");
            if !(url.starts_with("https://") || url.starts_with("http://")) {
                return Err("Only http(s) URLs are supported.".into());
            }
            let job = sanitize_file_name(payload.get("jobId").and_then(|v| v.as_str()).unwrap_or("job"));
            let lang = payload.get("language").and_then(|v| v.as_str()).unwrap_or("fa");
            let playlist = payload.get("playlist").and_then(|v| v.as_bool()).unwrap_or(false);
            let dest = profile_dir(slug)?.join("imports").join(&job);
            fs::create_dir_all(&dest).map_err(|e| e.to_string())?;
            let py = venv_python(&state);
            if !py.is_file() { return Err("Prepare the engine first (Setup).".into()); }
            let template = dest.join("%(title).80s-%(id)s.%(ext)s");
            let mut cmd = Command::new(&py);
            cmd.args([
                "-m", "yt_dlp",
                "-f", "bestaudio/best",
                "--write-subs", "--write-auto-subs",
                "--sub-format", "vtt/srt/best",
                "--write-info-json",
                "--restrict-filenames",
                "--no-progress",
                "-o", &template.to_string_lossy(),
            ]);
            cmd.arg("--sub-langs").arg(format!("{}.*,en.*,fa.*,uz.*", lang));
            if !playlist { cmd.arg("--no-playlist"); }
            cmd.arg(url);
            apply_contained_env(&mut cmd);
            no_window(&mut cmd);
            let out = cmd.output().map_err(|e| e.to_string())?;
            let mut audio: Vec<Value> = Vec::new();
            let mut subtitles = String::new();
            let mut title = String::new();
            let mut duration = 0.0f64;
            if let Ok(entries) = fs::read_dir(&dest) {
                for e in entries.flatten() {
                    let path = e.path();
                    let ext = path.extension().and_then(|x| x.to_str()).unwrap_or("").to_lowercase();
                    if matches!(ext.as_str(), "webm" | "m4a" | "mp3" | "opus" | "ogg" | "wav" | "flac" | "mp4") {
                        audio.push(json!({
                            "path": path.to_string_lossy(),
                            "filename": e.file_name().to_string_lossy(),
                            "size": e.metadata().map(|m| m.len()).unwrap_or(0),
                        }));
                    } else if (ext == "vtt" || ext == "srt") && subtitles.is_empty() {
                        if let Ok(text) = fs::read_to_string(&path) {
                            subtitles = text.chars().take(2_000_000).collect();
                        }
                    } else if path.to_string_lossy().ends_with(".info.json") {
                        if let Ok(raw) = fs::read_to_string(&path) {
                            if let Ok(info) = serde_json::from_str::<Value>(&raw) {
                                title = info.get("title").and_then(|v| v.as_str()).unwrap_or("").to_string();
                                duration = info.get("duration").and_then(|v| v.as_f64()).unwrap_or(0.0);
                            }
                        }
                    }
                }
            }
            if audio.is_empty() {
                let err = display_text(&String::from_utf8_lossy(&out.stderr));
                let tail: String = err.chars().rev().take(500).collect::<String>().chars().rev().collect();
                return Err(format!("Download produced no audio. {}", tail));
            }
            Ok(json!({ "audio": audio, "subtitles": subtitles, "title": title, "durationSec": duration }))
        }
        "archive_version" => {
            // Replace mode: set the previous dataset/adapter/checkpoints
            // aside as versions/v<N> and start with empty folders, so the
            // new language/style is learned entirely from new data.
            let version = payload.get("version").and_then(|v| v.as_u64()).unwrap_or(1);
            let dir = profile_dir(slug)?;
            let vdir = dir.join("versions").join(format!("v{}", version));
            if vdir.exists() { return Err(format!("Version v{} already archived.", version)); }
            fs::create_dir_all(&vdir).map_err(|e| e.to_string())?;
            for sub in ["dataset", "tensors", "checkpoints", "adapter"] {
                let src = dir.join(sub);
                if src.is_dir() {
                    fs::rename(&src, vdir.join(sub)).map_err(|e| e.to_string())?;
                }
                fs::create_dir_all(dir.join(sub)).map_err(|e| e.to_string())?;
            }
            if dir.join("profile.json").is_file() {
                let _ = fs::copy(dir.join("profile.json"), vdir.join("profile.json"));
            }
            Ok(json!({ "ok": true, "version": version }))
        }
        "rollback_version" => {
            // Swap current folders with an archived version (current is kept
            // as versions/v<next> by the caller archiving first when needed).
            let version = payload.get("version").and_then(|v| v.as_u64()).unwrap_or(1);
            let dir = profile_dir(slug)?;
            let vdir = dir.join("versions").join(format!("v{}", version));
            if !vdir.is_dir() { return Err(format!("Version v{} not found.", version)); }
            let tmp = dir.join("versions").join(".rollback-tmp");
            if tmp.exists() { fs::remove_dir_all(&tmp).map_err(|e| e.to_string())?; }
            fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
            for sub in ["dataset", "tensors", "checkpoints", "adapter"] {
                let cur = dir.join(sub);
                if cur.is_dir() { fs::rename(&cur, tmp.join(sub)).map_err(|e| e.to_string())?; }
                let old = vdir.join(sub);
                if old.is_dir() { fs::rename(&old, &cur).map_err(|e| e.to_string())?; }
                else { fs::create_dir_all(&cur).map_err(|e| e.to_string())?; }
                let parked = tmp.join(sub);
                if parked.is_dir() { fs::rename(&parked, vdir.join(sub)).map_err(|e| e.to_string())?; }
            }
            let _ = fs::remove_dir_all(&tmp);
            Ok(profile_summary(&dir).unwrap_or(json!({ "ok": true })))
        }

        "tinyasr_status" => {
            // Optional TinyASR Persian pack in checkpoints/tinyasr-fa.
            let dir = install_dir().join("ace-step").join("checkpoints").join("tinyasr-fa");
            let model = dir.join("en-fa.tzf");
            let vad = dir.join("silero_vad.onnx");
            let cli = dir.join(if cfg!(windows) { "tinyasr-cli.exe" } else { "tinyasr-cli" });
            Ok(json!({
                "modelReady": model.is_file(),
                "vadReady": vad.is_file(),
                "cliReady": cli.is_file(),
                "dir": dir.to_string_lossy(),
                "message": if model.is_file() && vad.is_file() {
                    if cli.is_file() { "TinyASR Persian ready (CPU, offline)." }
                    else { "Model downloaded. Transcription needs the tinyasr-cli runner in the same folder (upstream ships a library, no official CLI); subtitles/manual remain the fallback." }
                } else { "Not downloaded yet — explicit download only, ~38 MB into checkpoints." },
            }))
        }
        "tinyasr_download" => {
            // Explicit user action: download model + VAD into checkpoints.
            let dir = install_dir().join("ace-step").join("checkpoints").join("tinyasr-fa");
            fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            let py = venv_python(&state);
            if !py.is_file() { return Err("Prepare the engine first (Setup) — download runs in its contained environment.".into()); }
            let script = r#"
import gzip, shutil, sys, urllib.request
jobs = [
    ("https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/en-fa.tzf.gz", sys.argv[1]),
    ("https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/silero_vad.onnx.gz", sys.argv[2]),
]
for url, dest in jobs:
    tmp = dest + ".gz"
    urllib.request.urlretrieve(url, tmp)
    with gzip.open(tmp, "rb") as src, open(dest, "wb") as out:
        shutil.copyfileobj(src, out)
print("ok")
"#;
            let mut cmd = Command::new(&py);
            cmd.args(["-c", script,
                &dir.join("en-fa.tzf").to_string_lossy(),
                &dir.join("silero_vad.onnx").to_string_lossy()]);
            apply_contained_env(&mut cmd);
            no_window(&mut cmd);
            let out = cmd.output().map_err(|e| e.to_string())?;
            if out.status.success() {
                Ok(json!({ "ok": true, "message": "TinyASR Persian model downloaded into checkpoints (CPU, offline from now on)." }))
            } else {
                Err(display_text(&String::from_utf8_lossy(&out.stderr)).chars().take(600).collect())
            }
        }
        "tinyasr_transcribe" => {
            // Transcribe one dataset slice with the local runner, CPU only.
            let filename = sanitize_file_name(payload.get("filename").and_then(|v| v.as_str()).unwrap_or(""));
            let audio = profile_dir(slug)?.join("dataset").join(&filename);
            if !audio.is_file() { return Err("Slice file not found in the dataset.".into()); }
            let dir = install_dir().join("ace-step").join("checkpoints").join("tinyasr-fa");
            let cli = dir.join(if cfg!(windows) { "tinyasr-cli.exe" } else { "tinyasr-cli" });
            if !cli.is_file() {
                return Err("tinyasr-cli runner not found in checkpoints/tinyasr-fa. Upstream TinyASR ships a library without an official CLI; place a built tinyasr-cli there, or use subtitles/manual lyrics.".into());
            }
            let mut cmd = Command::new(&cli);
            cmd.args([
                "--model", &dir.join("en-fa.tzf").to_string_lossy(),
                "--vad", &dir.join("silero_vad.onnx").to_string_lossy(),
                "--language", "fa",
                "--json",
                &audio.to_string_lossy(),
            ]);
            apply_contained_env(&mut cmd);
            no_window(&mut cmd);
            let out = cmd.output().map_err(|e| e.to_string())?;
            if out.status.success() {
                Ok(json!({ "output": String::from_utf8_lossy(&out.stdout).to_string() }))
            } else {
                Err(display_text(&String::from_utf8_lossy(&out.stderr)).chars().take(600).collect())
            }
        }

        "ferdowsi_status" => {
            let dir = install_dir().join("ace-step").join("checkpoints").join("ferdowsi");
            let mut models: Vec<String> = Vec::new();
            if let Ok(entries) = fs::read_dir(&dir) {
                for e in entries.flatten() {
                    let name = e.file_name().to_string_lossy().to_string();
                    if name.ends_with(".gguf") && !name.contains("mmproj") { models.push(name); }
                }
            }
            let cli = dir.join(if cfg!(windows) { "llama-cli.exe" } else { "llama-cli" });
            Ok(json!({
                "models": models, "cliReady": cli.is_file(), "dir": dir.to_string_lossy(),
                "message": if models.is_empty() {
                    "Ferdowsi not downloaded yet — explicit download only, into checkpoints."
                } else if cli.is_file() {
                    "Ferdowsi ready: isolated llama.cpp process, shuts down after each task."
                } else {
                    "Model present. Generation uses your local Ollama/LM Studio endpoint, or place llama-cli in checkpoints/ferdowsi for the isolated process."
                },
            }))
        }
        "ferdowsi_download" => {
            // Explicit download: resolve the Q4_K_M GGUF in the ClueyLabs repo
            // via the HF API, into checkpoints/ferdowsi. Apache-2.0.
            let repo = payload.get("repo").and_then(|v| v.as_str()).unwrap_or("ClueyLabs/ferdowsi-2b-v1-GGUF");
            if !repo.starts_with("ClueyLabs/ferdowsi-") { return Err("Unknown Ferdowsi repo.".into()); }
            let dir = install_dir().join("ace-step").join("checkpoints").join("ferdowsi");
            fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            let py = venv_python(&state);
            if !py.is_file() { return Err("Prepare the engine first (Setup).".into()); }
            let script = r#"
import json, sys, urllib.request
repo, dest_dir = sys.argv[1], sys.argv[2]
api = f"https://huggingface.co/api/models/{repo}"
with urllib.request.urlopen(api) as r:
    info = json.load(r)
files = [s["rfilename"] for s in info.get("siblings", [])]
gguf = [f for f in files if f.endswith(".gguf") and "mmproj" not in f]
pick = next((f for f in gguf if "Q4_K_M" in f), gguf[0] if gguf else None)
if not pick:
    print("no gguf found"); sys.exit(2)
url = f"https://huggingface.co/{repo}/resolve/main/{pick}"
dest = dest_dir + "/" + pick.split("/")[-1]
urllib.request.urlretrieve(url, dest)
print(dest)
"#;
            let mut cmd = Command::new(&py);
            cmd.args(["-c", script, repo, &dir.to_string_lossy()]);
            apply_contained_env(&mut cmd);
            no_window(&mut cmd);
            let out = cmd.output().map_err(|e| e.to_string())?;
            if out.status.success() {
                Ok(json!({ "ok": true, "message": format!("Ferdowsi downloaded into checkpoints: {}", String::from_utf8_lossy(&out.stdout).trim()) }))
            } else {
                Err(display_text(&String::from_utf8_lossy(&out.stderr)).chars().take(600).collect())
            }
        }
        "ferdowsi_generate" => {
            // Isolated process (llama-cli) or local endpoint (Ollama/LM Studio).
            // Runs to completion and exits — nothing stays resident.
            let prompt = payload.get("prompt").and_then(|v| v.as_str()).unwrap_or("");
            if prompt.is_empty() { return Err("Prompt missing.".into()); }
            let dir = install_dir().join("ace-step").join("checkpoints").join("ferdowsi");
            let cli = dir.join(if cfg!(windows) { "llama-cli.exe" } else { "llama-cli" });
            let model = fs::read_dir(&dir).ok()
                .and_then(|entries| entries.flatten().map(|e| e.path())
                    .find(|p| p.to_string_lossy().ends_with(".gguf") && !p.to_string_lossy().contains("mmproj")));
            if cli.is_file() {
                if let Some(model_path) = model {
                    let mut cmd = Command::new(&cli);
                    cmd.args([
                        "-m", &model_path.to_string_lossy(),
                        "-p", prompt,
                        "-n", "900", "--temp", "0.7",
                        "--no-display-prompt", "-no-cnv",
                    ]);
                    apply_contained_env(&mut cmd);
                    no_window(&mut cmd);
                    let out = cmd.output().map_err(|e| e.to_string())?;
                    if out.status.success() {
                        return Ok(json!({ "output": String::from_utf8_lossy(&out.stdout).to_string(), "via": "llama.cpp isolated process (exited)" }));
                    }
                    return Err(display_text(&String::from_utf8_lossy(&out.stderr)).chars().take(600).collect());
                }
            }
            // Endpoint fallback via contained python (Ollama 11434, LM Studio 1234).
            let py = venv_python(&state);
            if !py.is_file() { return Err("Prepare the engine first (Setup), or place llama-cli in checkpoints/ferdowsi.".into()); }
            let script = r#"
import json, sys, urllib.request
prompt = sys.stdin.read()
for url, model in [
    ("http://127.0.0.1:11434/api/generate", "hf.co/ClueyLabs/ferdowsi-2b-v1-GGUF:Q4_K_M"),
    ("http://127.0.0.1:1234/v1/chat/completions", "ferdowsi"),
]:
    try:
        if "11434" in url:
            body = json.dumps({"model": model, "prompt": prompt, "stream": False}).encode()
        else:
            body = json.dumps({"model": model, "messages": [{"role": "user", "content": prompt}]}).encode()
        req = urllib.request.Request(url, data=body, headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=300) as r:
            data = json.load(r)
        text = data.get("response") or data["choices"][0]["message"]["content"]
        print(text)
        sys.exit(0)
    except Exception:
        continue
print("No local Ferdowsi runtime found: place llama-cli in checkpoints/ferdowsi, or run Ollama/LM Studio with the Ferdowsi model.", file=sys.stderr)
sys.exit(3)
"#;
            let mut cmd = Command::new(&py);
            cmd.args(["-c", script]);
            cmd.stdin(Stdio::piped());
            cmd.stdout(Stdio::piped());
            cmd.stderr(Stdio::piped());
            apply_contained_env(&mut cmd);
            no_window(&mut cmd);
            let mut child = cmd.spawn().map_err(|e| e.to_string())?;
            if let Some(mut stdin) = child.stdin.take() {
                let _ = stdin.write_all(prompt.as_bytes());
            }
            let out = child.wait_with_output().map_err(|e| e.to_string())?;
            if out.status.success() {
                Ok(json!({ "output": String::from_utf8_lossy(&out.stdout).to_string(), "via": "local Ollama/LM Studio endpoint" }))
            } else {
                Err(display_text(&String::from_utf8_lossy(&out.stderr)).chars().take(600).collect())
            }
        }
        other => Err(format!("Unknown profile action: {}", other)),
    }
}


pub fn run() {
    use tauri::RunEvent;
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .setup(|app| {
            // Installed app: resource_dir() is the user-chosen install folder
            // (NSIS currentUser default is %LOCALAPPDATA% on C: unless the
            // user picks another folder in the installer directory page).
            // Dev: resource_dir() is <workspace>/src-tauri.
            let res_dir = app.path().resource_dir().unwrap_or_else(|_| install_dir());
            let _ = INSTALL_DIR.set(res_dir.clone());
            app.manage(EngineState::default());
            // Keep the WebView2 profile (localStorage/cache) inside the
            // install folder instead of %LOCALAPPDATA% on C:. The config
            // window has create:false; build it here with an absolute
            // data_directory, which tauri.conf.json cannot express.
            let webview_dir = res_dir.join("webview-data");
            let _ = fs::create_dir_all(&webview_dir);
            let window_config = app
                .config()
                .app
                .windows
                .first()
                .cloned()
                .expect("main window config missing");
            tauri::WebviewWindowBuilder::from_config(app.handle(), &window_config)?
                .data_directory(webview_dir)
                .build()?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            probe_environment,
            ace_service_status,
            read_ace_logs,
            cancel_active_operation,
            pick_directory,
            pick_folder,
            pick_ace_root,
            ace_command,
            ace_request,
            ace_request_multipart,
            ace_fetch_binary,
            waveform_peaks,
            load_ui_state,
            save_ui_state,
            save_project_file,
            save_binary_file,
            open_project_file,
            write_project_file,
            save_project_as,
            pick_project_file,
            read_project_file,
            list_project_files,
            save_autosave,
            list_autosaves,
            clear_autosaves,
            read_session_marker,
            write_session_marker,
            import_audio_file,
            read_local_audio,
            save_recording_file,
            save_files_to_folder,
            generate_poster_image,
            profile_fs,
            rvc_detect,
            rvc_enter,
            rvc_exit,
            rvc_request,
            rvc_handoff_prepare,
            rvc_open_setup,
            nim_set_api_key,
            nim_health,
            nim_enhance
        ])
        .build(tauri::generate_context!())
        .expect("error while building PeDitX Music Studio")
        .run(|app, event| {
            if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit) {
                // Never leave an orphan engine holding port 8001 and
                // locking the .venv after the app closes.
                let state = app.state::<EngineState>();
                let _ = stop_rvc_session(&state);
                let has_child = state.child.lock().map(|c| c.is_some()).unwrap_or(false);
                if has_child || state.started_by_app.load(Ordering::SeqCst) {
                    let _ = stop_child(&state);
                }
            }
        });
}
