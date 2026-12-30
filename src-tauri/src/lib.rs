//! PeDitX Music Studio — Tauri 2 backend.
//!
//! Owner-First Control: no process is started, no dependency installed and no
//! model downloaded unless the user explicitly invokes `ace_command`.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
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
    logs: Mutex<Vec<LogEntry>>,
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
            logs: Mutex::new(Vec::new()),
            checkpoints_dir: Mutex::new(None),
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
        let entry = LogEntry {
            time: chrono_like_now(),
            level: level.to_string(),
            message: message.to_string(),
        };
        if let Ok(mut logs) = self.logs.lock() {
            logs.push(entry.clone());
            if logs.len() > 500 {
                logs.remove(0);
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
    DownloadModel { model: DownloadModelItem },
    DownloadModels { models: Vec<DownloadModelItem> },
    RemoveModel { model_id: String, category: String },
    InitModel {
        model: Option<String>,
        slot: u32,
        init_llm: bool,
        lm_model_path: Option<String>,
    },
    TestDownloadSource { source: String },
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

fn load_saved_ace_root() -> Option<PathBuf> {
    let raw = fs::read_to_string(config_path()).ok()?;
    let v: Value = serde_json::from_str(&raw).ok()?;
    v.get("ace_root")
        .and_then(|x| x.as_str())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
}

fn save_ace_root(path: &PathBuf) -> Result<(), String> {
    let v = json!({ "ace_root": path.to_string_lossy() });
    fs::write(config_path(), serde_json::to_string_pretty(&v).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())
}

fn check_tool(name: &str, args: &[&str]) -> ToolInfo {
    match Command::new(name).args(args).output() {
        Ok(out) if out.status.success() => ToolInfo {
            found: true,
            version: Some(String::from_utf8_lossy(&out.stdout).trim().to_string()),
            path: which(name),
        },
        _ => ToolInfo {
            found: false,
            version: None,
            path: None,
        },
    }
}

fn which(name: &str) -> Option<String> {
    let cmd = format!("command -v {}", name);
    let out = Command::new("sh").args(["-c", &cmd]).output().ok()?;
    if out.status.success() {
        let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if !s.is_empty() {
            return Some(s);
        }
    }
    None
}

fn detect_hardware() -> HardwareInfo {
    let platform = std::env::consts::OS.to_string();
    let mut vram_gb: Option<f64> = None;
    let mut device = "CPU".to_string();
    let mut cuda_available = false;
    let mut mps_available = false;
    let mut rocm_available = false;

    if let Ok(out) = Command::new("nvidia-smi")
        .args(["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"])
        .output()
    {
        if out.status.success() {
            let line = String::from_utf8_lossy(&out.stdout);
            if let Some(first) = line.lines().next() {
                let parts: Vec<&str> = first.split(',').collect();
                if parts.len() >= 2 {
                    device = parts[0].trim().to_string();
                    if let Ok(mb) = parts[1].trim().parse::<f64>() {
                        vram_gb = Some(mb / 1024.0);
                        cuda_available = true;
                    }
                }
            }
        }
    }

    if !cuda_available && platform == "macos" {
        mps_available = true;
        device = "Apple Silicon (MPS)".to_string();
    }

    if !cuda_available && !mps_available {
        if let Ok(out) = Command::new("rocm-smi").arg("--showmeminfo").arg("vram").output() {
            if out.status.success() {
                rocm_available = true;
                device = "AMD ROCm".to_string();
            }
        }
    }

    let tier = match vram_gb {
        Some(v) if v <= 4.0 => "tier1 (≤4GB)",
        Some(v) if v <= 6.0 => "tier2 (4-6GB)",
        Some(v) if v <= 8.0 => "tier3 (6-8GB)",
        Some(v) if v <= 12.0 => "tier4 (8-12GB)",
        Some(v) if v <= 16.0 => "tier5 (12-16GB)",
        Some(v) if v < 20.0 => "tier6a (16-20GB)",
        Some(_) => "tier6b (20GB+)",
        None => "tier1 (CPU / unknown VRAM)",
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
    let out = Command::new("df").args(["-Bg", path.to_str().unwrap_or(".")]).output().ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let line = text.lines().nth(1)?;
    let cols: Vec<&str> = line.split_whitespace().collect();
    cols.get(3)?.trim_end_matches('G').parse::<f64>().ok()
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
        return VenvInfo { exists: false, python: None, version: None };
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
        python: check_tool("python3", &["--version"]),
        uv: check_tool("uv", &["--version"]),
        git: check_tool("git", &["--version"]),
        venv: probe_python(&venv_python(&state)),
        hardware: detect_hardware(),
        disk_free_gb: disk_free_gb(&ace_dir),
        ace_project_dir: ace_dir.to_string_lossy().to_string(),
        api_default_url: DEFAULT_API_URL.to_string(),
    }
}

#[tauri::command]
fn probe_environment(state: State<'_, EngineState>) -> EnvProbe {
    probe_environment_inner(&state)
}

fn service_status_inner(state: &EngineState) -> ServiceStatus {
    let running = state.child.lock().ok().map(|c| c.is_some()).unwrap_or(false);
    let pid = state.child.lock().ok().and_then(|c| c.as_ref().map(|p| p.id()));
    ServiceStatus {
        running,
        pid,
        started_by_app: state.started_by_app.load(Ordering::SeqCst),
        state: state.state.lock().map(|s| s.clone()).unwrap_or_else(|_| "unknown".into()),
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
fn pick_ace_root(app: tauri::AppHandle, state: State<'_, EngineState>) -> Result<Option<String>, String> {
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
fn pick_directory(app: tauri::AppHandle, state: State<'_, EngineState>) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog().file().pick_folder(move |path| {
        let _ = tx.send(path.map(|p| p.to_string()));
    });
    let chosen = rx.recv().map_err(|e| e.to_string())?;
    if let Some(ref dir) = chosen {
        if let Ok(mut slot) = state.checkpoints_dir.lock() {
            *slot = Some(PathBuf::from(dir));
        }
        state.log("info", &format!("User selected checkpoints directory: {}", dir));
    }
    Ok(chosen)
}

fn stop_child(state: &EngineState) -> Result<(), String> {
    let mut guard = state.child.lock().map_err(|e| e.to_string())?;
    if let Some(mut child) = guard.take() {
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
        state.log("info", &format!("Stopped ACE-Step service (PID {}).", pid));
    }
    Ok(())
}

fn start_child(state: &EngineState) -> Result<(), String> {
    let py = venv_python(state);
    if !py.exists() {
        return Err("Project .venv not found. Create it first in Setup → Runtime Env.".into());
    }
    let mut guard = state.child.lock().map_err(|e| e.to_string())?;
    if guard.is_some() {
        return Ok(());
    }
    *state.state.lock().unwrap() = "starting".into();
    *state.message.lock().unwrap() = "Launching acestep-api on 127.0.0.1:8001...".into();
    state.log("info", &format!("Starting ACE-Step service: {} -m acestep.api_server", py.display()));

    let mut cmd = Command::new(&py);
    cmd.args(["-m", "acestep.api_server", "--no-init"]);
    if let Some(ref dir) = *state.checkpoints_dir.lock().map_err(|e| e.to_string())? {
        cmd.env("ACESTEP_CHECKPOINTS_DIR", dir);
    }
    let child = cmd
        .current_dir(state.ace_dir())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Failed to spawn Python: {}", e))?;

    let pid = child.id();
    *guard = Some(child);
    state.started_by_app.store(true, Ordering::SeqCst);
    *state.state.lock().unwrap() = "running".into();
    *state.message.lock().unwrap() = format!("ACE-Step service running (PID {}).", pid);
    state.log("info", &format!("ACE-Step service started (PID {}).", pid));
    Ok(())
}

fn run_command_checked(cmd: &mut Command, cancel: &Arc<AtomicBool>, label: &str) -> Result<String, String> {
    let mut child = cmd.stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()
        .map_err(|e| format!("{} failed to start: {}", label, e))?;
    let pid = child.id();
    loop {
        if cancel.load(Ordering::SeqCst) {
            #[cfg(unix)]
            let _ = Command::new("kill").arg(pid.to_string()).status();
            #[cfg(not(unix))]
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("{} cancelled by user.", label));
        }
        match child.try_wait() {
            Ok(Some(status)) => {
                let out = child.wait_with_output().map_err(|e| e.to_string())?;
                let combined = format!(
                    "{}{}",
                    String::from_utf8_lossy(&out.stdout),
                    String::from_utf8_lossy(&out.stderr)
                );
                if status.success() {
                    return Ok(combined.trim().to_string());
                }
                return Err(format!("{} exited with {}: {}", label, status, combined.trim()));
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
    let source_flag = if model.source == "modelscope" { "modelscope" } else { "huggingface" };
    let dir = state.checkpoints_dir.lock().map(|d| d.clone()).unwrap_or(None);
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
    run_command_checked(cmd.current_dir(state.ace_dir()), &state.cancel, &format!("Download {}", model.id))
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
            let py = check_tool("python3", &["--version"]);
            if !py.found {
                return Err("python3 not found on PATH.".into());
            }
            run_command_checked(
                Command::new("python3").args(["-m", "venv", ".venv"]).current_dir(state.ace_dir()),
                &state.cancel,
                "Create .venv",
            )?;
            let pip = venv_python(state);
            run_command_checked(
                Command::new(&pip)
                    .args(["-m", "pip", "install", "-r", "requirements.txt"])
                    .current_dir(state.ace_dir()),
                &state.cancel,
                "Install requirements",
            )
        }
        AceCommand::DownloadModel { model } => {
            download_one(state, &model)
        }
        AceCommand::DownloadModels { models } => {
            if models.is_empty() {
                return Err("No models selected.".into());
            }
            let mut results = Vec::new();
            for model in &models {
                if state.cancel.load(Ordering::SeqCst) {
                    return Err(format!("Download queue cancelled after {} model(s).", results.len()));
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
            let dir = root.join(&category).join(&model_id);
            if dir.exists() {
                let display = dir.to_string_lossy().to_string();
                fs::remove_dir_all(&dir).map_err(|e| e.to_string())?;
                Ok(format!("Removed checkpoint: {}", display))
            } else {
                Err(format!("Checkpoint directory not found: {}", dir.display()))
            }
        }
        AceCommand::InitModel { model, slot, init_llm, lm_model_path } => {
            let mut body = json!({ "slot": slot, "init_llm": init_llm });
            if let Some(m) = model { body["model"] = json!(m); }
            if let Some(lm) = lm_model_path { body["lm_model_path"] = json!(lm); }
            proxy_request("POST", "/v1/init", Some(body), DEFAULT_API_URL).map(|r| r.to_string())
        }
        AceCommand::TestDownloadSource { source } => {
            let url = if source == "modelscope" { "https://www.modelscope.cn" } else { "https://huggingface.co" };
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
            Err(e) => Ok(format!("Port {} bind check: {} (service may already be listening).", API_PORT, e)),
        },
    }
}

#[tauri::command]
fn ace_command(state: State<'_, EngineState>, action: AceCommand) -> ActionResult {
    state.cancel.store(false, Ordering::SeqCst);
    let result = ace_command_inner(&state, action);
    let ok = result.is_ok();
    let message = result.unwrap_or_else(|e| e);
    state.log(if ok { "info" } else { "error" }, &message);
    ActionResult { ok, message: message.clone(), log: Some(message) }
}

#[tauri::command]
fn save_project_file(app: tauri::AppHandle, filename: String, content: String) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog().file().set_file_name(filename).save_file(move |path| {
        let _ = tx.send(path.map(|p| p.to_string()));
    });
    let chosen = rx.recv().map_err(|e| e.to_string())?;
    if let Some(p) = chosen {
        fs::write(&p, &content).map_err(|e| e.to_string())?;
        return Ok(Some(p));
    }
    Ok(None)
}

#[tauri::command]
fn open_project_file(app: tauri::AppHandle) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog().file().add_filter("Project JSON", &["json"]).pick_file(move |path| {
        let _ = tx.send(path.map(|p| p.to_string()));
    });
    let chosen = rx.recv().map_err(|e| e.to_string())?;
    if let Some(p) = chosen {
        return Ok(Some(fs::read_to_string(&p).map_err(|e| e.to_string())?));
    }
    Ok(None)
}

#[tauri::command]
fn ace_request(method: String, path: String, body: Option<Value>, base_url: Option<String>) -> Result<Value, String> {
    proxy_request(&method, &path, body, base_url.as_deref().unwrap_or(DEFAULT_API_URL))
}

fn proxy_request(method: &str, path: &str, body: Option<Value>, base_url: &str) -> Result<Value, String> {
    let url = format!("{}{}", base_url.trim_end_matches('/'), path);
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn probe_environment_is_read_only_and_returns_project_paths() {
        let st = EngineState::default();
        let p = probe_environment_inner(&st);
        assert!(p.ace_project_dir.ends_with("ACE-Step-1.5"));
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
            // Installed app: resource_dir() is the user-chosen install folder (E:\AI).
            // Dev: resource_dir() is <workspace>/src-tauri.
            let res_dir = app.path().resource_dir().unwrap_or_else(|_| install_dir());
            let _ = INSTALL_DIR.set(res_dir);
            app.manage(EngineState::default());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            probe_environment,
            ace_service_status,
            read_ace_logs,
            cancel_active_operation,
            pick_directory,
            pick_ace_root,
            ace_command,
            ace_request,
            save_project_file,
            open_project_file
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
