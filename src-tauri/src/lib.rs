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

struct EngineState {
    child: Mutex<Option<Child>>,
    started_by_app: AtomicBool,
    state: Mutex<String>,
    message: Mutex<String>,
    cancel: Arc<AtomicBool>,
    logs: Arc<Mutex<Vec<LogEntry>>>,
    checkpoints_dir: Mutex<Option<PathBuf>>,
    ace_root: Mutex<Option<PathBuf>>,
}

impl Default for EngineState {
    fn default() -> Self {
        Self {
            child: Mutex::new(None),
            started_by_app: AtomicBool::new(false),
            state: Mutex::new("stopped".into()),
            message: Mutex::new("Service not running (start it explicitly in Setup).".into()),
            cancel: Arc::new(AtomicBool::new(false)),
            logs: Arc::new(Mutex::new(Vec::new())),
            checkpoints_dir: Mutex::new(load_saved_checkpoints_dir()),
            ace_root: Mutex::new(load_saved_ace_root()),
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
            message: line.to_string(),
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
    disk_free_gb: Option<f64>,
    ace_project_dir: String,
    api_default_url: String,
    install_dir: String,
    data_dir: String,
    checkpoints_dir: String,
    deps_installed: bool,
    downloaded_models: Vec<String>,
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
    fs::read_to_string(ui_state_path()).ok()
}

#[tauri::command]
fn save_ui_state(content: String) -> Result<(), String> {
    // Validate JSON so a corrupt write can never replace a good state file.
    let _: Value = serde_json::from_str(&content).map_err(|e| e.to_string())?;
    if let Some(parent) = ui_state_path().parent() {
        let _ = fs::create_dir_all(parent);
    }
    fs::write(ui_state_path(), content).map_err(|e| e.to_string())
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
    let stem = if stem.is_empty() { "audio".to_string() } else { stem };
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
    let root = data_dir();
    for (key, path) in contained_env_pairs(&root) {
        let _ = fs::create_dir_all(&path);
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
    match Command::new(name).args(args).output() {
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
        let out = match Command::new(&program)
            .args(&prefix)
            .arg("--version")
            .output()
        {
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

    if let Ok(out) = Command::new("nvidia-smi")
        .args([
            "--query-gpu=name,memory.total",
            "--format=csv,noheader,nounits",
        ])
        .output()
    {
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
        if let Ok(out) = Command::new("rocm-smi")
            .arg("--showmeminfo")
            .arg("vram")
            .output()
        {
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

fn disk_free_gb(path: &PathBuf) -> Option<f64> {
    if cfg!(windows) {
        // Ask PowerShell for the free bytes of the drive holding `path`.
        let drive = path.to_string_lossy().chars().next()?;
        if !drive.is_ascii_alphabetic() {
            return None;
        }
        let script = format!("(Get-PSDrive -Name {}).Free", drive);
        let out = Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", &script])
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let bytes: f64 = String::from_utf8_lossy(&out.stdout).trim().parse().ok()?;
        return Some(bytes / 1_073_741_824.0);
    }
    let out = Command::new("df")
        .args(["-Pk", path.to_str().unwrap_or(".")])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let line = text.lines().nth(1)?;
    let cols: Vec<&str> = line.split_whitespace().collect();
    let kb: f64 = cols.get(3)?.parse().ok()?;
    Some(kb / 1_048_576.0)
}

fn venv_python(state: &EngineState) -> PathBuf {
    let base = state.ace_dir().join(".venv");
    if cfg!(windows) {
        base.join("Scripts").join("python.exe")
    } else {
        base.join("bin").join("python")
    }
}

fn probe_python(path: &PathBuf) -> VenvInfo {
    if !path.exists() {
        return VenvInfo {
            exists: false,
            python: None,
            version: None,
        };
    }
    let version = Command::new(path)
        .args(["--version"])
        .output()
        .ok()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string());
    VenvInfo {
        exists: true,
        python: Some(path.to_string_lossy().to_string()),
        version,
    }
}

fn probe_environment_inner(state: &EngineState) -> EnvProbe {
    let ace_dir = state.ace_dir();
    EnvProbe {
        python: python_tool_info(),
        uv: check_tool("uv", &["--version"]),
        git: check_tool("git", &["--version"]),
        venv: probe_python(&venv_python(&state)),
        hardware: detect_hardware(),
        disk_free_gb: disk_free_gb(&ace_dir),
        ace_project_dir: ace_dir.to_string_lossy().to_string(),
        api_default_url: DEFAULT_API_URL.to_string(),
        install_dir: install_dir().to_string_lossy().to_string(),
        data_dir: data_dir().to_string_lossy().to_string(),
        checkpoints_dir: checkpoints_root(state).to_string_lossy().to_string(),
        deps_installed: deps_installed(state),
        downloaded_models: downloaded_models(state),
    }
}

fn checkpoints_root(state: &EngineState) -> PathBuf {
    state
        .checkpoints_dir
        .lock()
        .ok()
        .and_then(|d| d.clone())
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
    candidates
        .iter()
        .any(|sp| sp.join("torch").is_dir() && sp.join("fastapi").is_dir())
}

fn checkpoint_dir_ready(dir: &Path) -> bool {
    if dir.join("config.json").is_file() {
        return true;
    }
    if let Ok(entries) = fs::read_dir(dir) {
        for e in entries.flatten() {
            let name = e.file_name().to_string_lossy().to_lowercase();
            if name.ends_with(".safetensors") || name.ends_with(".bin") {
                return true;
            }
        }
    }
    false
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
                if name.starts_with("acestep-")
                    && e.path().is_dir()
                    && checkpoint_dir_ready(&e.path())
                    && !found.contains(&name)
                {
                    found.push(name);
                }
            }
        }
    };
    scan(&root, &mut found);
    for category in ["dit", "dit-xl", "lm", "core"] {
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
            let tail = state.last_log_lines(5);
            let msg = format!(
                "ACE-Step service exited ({}) PID {}. Last log: {}",
                status, pid, tail
            );
            if let Ok(mut st) = state.state.lock() {
                *st = "error".into();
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
        running: pid.is_some() && state_str == "running",
        pid,
        started_by_app: state.started_by_app.load(Ordering::SeqCst),
        state: state_str,
        message: state.message.lock().map(|s| s.clone()).unwrap_or_default(),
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

fn stop_child(state: &EngineState) -> Result<(), String> {
    let mut guard = state.child.lock().map_err(|e| e.to_string())?;
    if let Some(mut child) = guard.take() {
        #[allow(unused_variables)]
        let pid = child.id();
        #[cfg(unix)]
        {
            let _ = Command::new("kill").arg(pid.to_string()).status();
            let _ = child.wait();
        }
        #[cfg(not(unix))]
        {
            let _ = child.kill();
            let _ = child.wait();
        }
        state.started_by_app.store(false, Ordering::SeqCst);
        if let Ok(mut st) = state.state.lock() {
            *st = "stopped".into();
        }
        if let Ok(mut m) = state.message.lock() {
            *m = "Service stopped.".into();
        }
        state.log("info", &format!("Stopped ACE-Step service (PID {}).", pid));
    }
    Ok(())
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
    if !py.exists() {
        return Err("Project .venv not found. Create it first in Setup → Runtime Env.".into());
    }
    reap_dead_child(state);
    {
        let guard = state.child.lock().map_err(|e| e.to_string())?;
        if guard.is_some() {
            if health_ok() {
                return Ok(());
            }
            return Err("ACE-Step process exists but /health does not answer yet. Check the service log, or Stop and Start again.".into());
        }
    }
    if health_ok() {
        return Err("Port 8001 already answers /health, but this app did not start that process. Stop the other ACE-Step service first.".into());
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
            "Starting ACE-Step service: {} -m acestep.api_server --no-init (cwd {})",
            py.display(),
            state.ace_dir().display()
        ),
    );

    let mut cmd = Command::new(&py);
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
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to spawn Python: {}", e))?;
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
            if let Ok(mut st) = state.state.lock() {
                *st = "error".into();
            }
            if let Ok(mut m) = state.message.lock() {
                *m = format!(
                    "ACE-Step process (PID {}) did not answer /health within 120s. Last log: {}",
                    pid, tail
                );
            }
            return Err(state.message.lock().map(|m| m.clone()).unwrap_or_default());
        }
        std::thread::sleep(std::time::Duration::from_millis(500));
    }
}

fn run_command_checked(
    cmd: &mut Command,
    cancel: &Arc<AtomicBool>,
    label: &str,
) -> Result<String, String> {
    apply_contained_env(cmd);
    let mut child = cmd
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("{} failed to start: {}", label, e))?;
    let _pid = child.id();
    // Drain both pipes concurrently: pip/torch output is far larger than a
    // pipe buffer, and not reading until exit deadlocks the install.
    let out_buf = Arc::new(Mutex::new(String::new()));
    let err_buf = Arc::new(Mutex::new(String::new()));
    let mut readers = Vec::new();
    if let Some(out) = child.stdout.take() {
        let buf = out_buf.clone();
        readers.push(std::thread::spawn(move || {
            let mut r = BufReader::new(out);
            let mut line = String::new();
            while r.read_line(&mut line).unwrap_or(0) > 0 {
                if let Ok(mut b) = buf.lock() {
                    b.push_str(&line);
                    if b.len() > 200_000 {
                        let cut = b.len() - 200_000;
                        b.drain(..cut);
                    }
                }
                line.clear();
            }
        }));
    }
    if let Some(err) = child.stderr.take() {
        let buf = err_buf.clone();
        readers.push(std::thread::spawn(move || {
            let mut r = BufReader::new(err);
            let mut line = String::new();
            while r.read_line(&mut line).unwrap_or(0) > 0 {
                if let Ok(mut b) = buf.lock() {
                    b.push_str(&line);
                    if b.len() > 200_000 {
                        let cut = b.len() - 200_000;
                        b.drain(..cut);
                    }
                }
                line.clear();
            }
        }));
    }
    loop {
        if cancel.load(Ordering::SeqCst) {
            #[cfg(unix)]
            let _ = Command::new("kill").arg(pid.to_string()).status();
            #[cfg(not(unix))]
            let _ = child.kill();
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

fn download_one(state: &EngineState, model: &DownloadModelItem) -> Result<String, String> {
    let py = venv_python(state);
    if !py.exists() {
        return Err("Create .venv first.".into());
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
    state.log(
        "info",
        &format!(
            "Download requested: {} ({:.1} GB) from {}{}",
            model.id,
            model.size_gb,
            source_flag,
            dir.as_ref()
                .map(|d| format!(" into {}", d.display()))
                .unwrap_or_default()
        ),
    );
    let mut cmd = Command::new(&py);
    cmd.args(["-m", "acestep.model_downloader", "--model", &model.id]);
    if let Some(d) = &dir {
        cmd.args(["--dir", &d.to_string_lossy()]);
    }
    if model.category == "lm" || model.category == "dit-xl" {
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
    )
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
        AceCommand::CreateVenv => {
            let py = find_python().ok_or_else(|| {
                "No Python 3.11 or 3.12 found. Install Python 3.11/3.12 from python.org (tick 'Add python.exe to PATH' and the py launcher), then re-check Prerequisites. The Microsoft Store python3 stub is not usable.".to_string()
            })?;
            state.log(
                "info",
                &format!(
                    "Creating .venv with {} {} (Python {}.{}) in {}",
                    py.program,
                    py.prefix_args.join(" "),
                    py.version.0,
                    py.version.1,
                    state.ace_dir().display()
                ),
            );
            let mut venv_cmd = Command::new(&py.program);
            venv_cmd
                .args(&py.prefix_args)
                .args(["-m", "venv", ".venv"])
                .current_dir(state.ace_dir());
            run_command_checked(&mut venv_cmd, &state.cancel, "Create .venv")?;
            let pip = venv_python(state);
            if !pip.exists() {
                return Err(format!(
                    "venv creation finished but {} does not exist.",
                    pip.display()
                ));
            }
            let mut pip_cmd = Command::new(&pip);
            pip_cmd
                .args(["-m", "pip", "install", "-r", "requirements.txt"])
                .current_dir(state.ace_dir());
            run_command_checked(&mut pip_cmd, &state.cancel, "Install requirements")
        }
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
            for dir in [root.join(&model_id), root.join(&category).join(&model_id)] {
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
            proxy_request("POST", "/v1/init", Some(body), DEFAULT_API_URL).map(|r| r.to_string())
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
        AceCommand::TestPort => match std::net::TcpListener::bind(("127.0.0.1", API_PORT)) {
            Ok(_) => Ok(format!("Port {} is free for local bind.", API_PORT)),
            Err(e) => Ok(format!(
                "Port {} bind check: {} (service may already be listening).",
                API_PORT, e
            )),
        },
    }
}

#[tauri::command]
async fn ace_command(
    state: State<'_, EngineState>,
    action: AceCommand,
) -> Result<ActionResult, String> {
    state.cancel.store(false, Ordering::SeqCst);
    let result = ace_command_inner(&state, action);
    let ok = result.is_ok();
    let message = result.unwrap_or_else(|e| e);
    state.log(if ok { "info" } else { "error" }, &message);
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
#[tauri::command]
async fn ace_request_multipart(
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
#[tauri::command]
async fn ace_fetch_binary(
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

#[cfg(test)]
mod tests {
    use super::*;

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
    fn start_service_without_venv_fails_without_spawning() {
        let s = EngineState::default();
        let res = ace_command_inner(&s, AceCommand::StartService);
        assert!(res.is_err());
        assert!(res.unwrap_err().contains(".venv"));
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
            save_files_to_folder
        ])
        .build(tauri::generate_context!())
        .expect("error while building PeDitX Music Studio")
        .run(|app, event| {
            if let RunEvent::ExitRequested { .. } = event {
                let state = app.state::<EngineState>();
                if state.started_by_app.load(Ordering::SeqCst) {
                    let _ = stop_child(&state);
                }
            }
        });
}
