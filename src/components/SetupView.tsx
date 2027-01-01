/**
 * Setup & Control Panel — Owner-First Control.
 *
 * Every action in this view is explicitly triggered by the user. Nothing is
 * auto-downloaded, auto-installed, or auto-started. Before any heavy action the
 * exact command/size/VRAM/risk is shown and the user can cancel at any time.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Download,
  FolderOpen,
  HardDrive,
  Loader2,
  Play,
  RefreshCw,
  Server,
  ShieldCheck,
  Square,
  ListChecks,
  Terminal,
  Trash2,
  Wand2,
  XCircle,
} from 'lucide-react';
import { ACE_MODELS } from '../data/aceCatalog';
import {
  aceRequest,
  cancelActiveOperation,
  getServiceStatus,
  pickAceRoot,
  pickDirectory,
  probeEnvironment,
  readAceLogs,
  runAceCommand,
  type AceCommandAction,
  type EnvProbe,
  type LogEntry,
  type ModelDownloadItem,
  type ServiceStatus,
} from '../lib/tauriBridge';
import type { ApiConnectionConfig } from '../types/studio';
import { gpuCapsForVram } from '../lib/gpuCaps';
import { capsSummaryLine } from '../lib/caps';
import { autoDetectDelayMs, detectPhase, detectStatusLine, shouldRetryDetect, AUTO_DETECT_PERIODIC_MS } from '../lib/autoDetect';
import { checkpointDirName, displayPath, displayText, isMainComponent } from '../lib/modelRegistry';
import {
  diskSpaceForPath,
  formatDiskSpace,
  formatFreeGb,
  normalizeDiskSpace,
  requiredSpaceWarning,
  sameDrive,
} from '../lib/diskSpace';
import {
  deriveSetupSteps,
  nextSetupStep,
  planPrepareEverything,
  type PrepareAction,
  type SetupSnapshot,
  type SetupStepId,
} from '../lib/setupWizard';
import {
  BACKEND_STATE_LABELS,
  deriveBackendSteps,
  type BackendStepId,
} from '../lib/backendState';

interface SetupViewProps {
  apiConfig: ApiConnectionConfig;
  activeModelId?: string;
  activeLmId?: string;
  onUpdateApiConfig: (patch: Partial<ApiConnectionConfig>) => void;
  onTestApiConnection: () => Promise<boolean>;
  onRefreshModels: () => Promise<void>;
  onNotify: (msg: string) => void;
}

type Panel = 'prereq' | 'runtime' | 'downloads' | 'service' | 'models' | 'diagnostics';

const PANELS: { id: Panel; label: string; desc: string; icon: React.ReactNode }[] = [
  { id: 'prereq', label: '1 · Prerequisites', desc: 'Read-only system inspection', icon: <ShieldCheck className="w-4 h-4" /> },
  { id: 'runtime', label: '2 · Runtime Env', desc: 'Python virtual environment', icon: <Terminal className="w-4 h-4" /> },
  { id: 'downloads', label: '3 · Model Downloads', desc: 'Choose & control checkpoints', icon: <Download className="w-4 h-4" /> },
  { id: 'service', label: '4 · Service Control', desc: 'Start / Stop / Logs', icon: <Server className="w-4 h-4" /> },
  { id: 'models', label: '5 · Model Loading', desc: 'DiT / LM init & switching', icon: <Cpu className="w-4 h-4" /> },
  { id: 'diagnostics', label: '6 · Self-Check', desc: 'GPU, network, port, action log', icon: <Activity className="w-4 h-4" /> },
];

const SOURCE_LABELS: Record<string, string> = {
  huggingface: 'Hugging Face',
  modelscope: 'ModelScope',
};

function statusPill(ok: boolean | null, label?: string) {
  if (ok === null) return <span className="text-[11px] font-mono text-[#71717A]">—</span>;
  return (
    <span className={`inline-flex items-center gap-1.5 text-[11px] font-mono ${ok ? 'text-[#67CE9A]' : 'text-[#E5484D]'}`}>
      {ok ? <CheckCircle2 className="w-3.5 h-3.5" /> : <XCircle className="w-3.5 h-3.5" />}
      {label ?? (ok ? 'OK' : 'Missing')}
    </span>
  );
}

/** Join a path using the separator style of the base (Windows vs POSIX). */
function joinPath(base: string, ...parts: string[]): string {
  const sep = base.includes('\\') ? '\\' : '/';
  return [base.replace(/[\\/]+$/, ''), ...parts].join(sep);
}

const ACTION_STEP_LABELS: Record<AceCommandAction['kind'], string> = {
  create_venv: 'Prepare / repair environment (.venv + dependencies)',
  download_model: 'Model download',
  download_models: 'Model download',
  start_service: 'Start local service',
  stop_service: 'Stop local service',
  restart_service: 'Restart local service',
  remove_model: 'Remove model checkpoint',
  init_model: 'Load model into service',
  test_download_source: 'Download source check',
  test_port: 'Port check',
};

/**
 * Live tail of the Rust action/service log (engine-control.log). Auto-scrolls
 * while an operation runs so pip/download/service output is visible as it
 * happens, not only after the step finishes.
 */
const LiveLog: React.FC<{ logs: LogEntry[]; heightClass?: string; emptyText?: string }> = ({
  logs,
  heightClass = 'h-[220px]',
  emptyText = 'No log entries yet.',
}) => {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [logs]);
  return (
    <div
      ref={ref}
      className={`${heightClass} overflow-y-auto rounded-md bg-[#09090A] border border-white/[0.08] p-3 font-mono text-[11px] space-y-1`}
    >
      {logs.length === 0 ? (
        <div className="text-[#52525B]">{emptyText}</div>
      ) : (
        logs.map((l, i) => (
          <div key={i} className="flex gap-2">
            <span className="text-[#52525B] shrink-0">{l.time}</span>
            <span
              className={`whitespace-pre-wrap break-all ${
                l.level === 'error' ? 'text-[#E5484D]' : 'text-[#D4D4D8]'
              }`}
            >
              {l.message}
            </span>
          </div>
        ))
      )}
    </div>
  );
};

export const SetupView: React.FC<SetupViewProps> = ({
  apiConfig,
  activeModelId,
  activeLmId,
  onUpdateApiConfig,
  onTestApiConnection,
  onRefreshModels,
  onNotify,
}) => {
  const [panel, setPanel] = useState<Panel>('prereq');
  const [probe, setProbe] = useState<EnvProbe | null>(null);
  const [service, setService] = useState<ServiceStatus | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<{
    title: string;
    detail: string;
    warning?: string;
    action: AceCommandAction;
  } | null>(null);
  const [selectedModels, setSelectedModels] = useState<Record<string, boolean>>({});
  const [downloadSource, setDownloadSource] = useState<'huggingface' | 'modelscope'>('huggingface');
  const [initSlot, setInitSlot] = useState(1);
  const [initLlm, setInitLlm] = useState(true);
  const [initModel, setInitModel] = useState('');
  const [initLmModel, setInitLmModel] = useState('acestep-5Hz-lm-0.6B');
  const caps = gpuCapsForVram(probe?.hardware.vram_gb ?? 0);
  const [healthInfo, setHealthInfo] = useState<Record<string, unknown> | null>(null);
  const [statsInfo, setStatsInfo] = useState<Record<string, unknown> | null>(null);
  const [diagResult, setDiagResult] = useState<Record<string, string> | null>(null);
  const [customUrl, setCustomUrl] = useState(apiConfig.baseUrl);
  const [checkpointsDir, setCheckpointsDir] = useState<string | null>(null);
  // Persistent outcome of the last setup action. The toast disappears after
  // a few seconds, so failures (full error text + which step failed) and
  // successes (with destination paths) stay visible here until dismissed.
  const [lastOutcome, setLastOutcome] = useState<{
    ok: boolean;
    step: string;
    kind: string;
    message: string;
  } | null>(null);
  const [runningOp, setRunningOp] = useState<{
    step: string;
    kind: string;
    detail: string;
  } | null>(null);

  // Exact on-disk destinations, derived from the probe so every step can
  // show where its files land before, during, and after it runs.
  const aceDir = displayPath(probe?.ace_project_dir ?? 'ace-step');
  const isWindows = probe?.hardware.platform === 'windows' || aceDir.includes('\\');
  const venvDir = joinPath(aceDir, '.venv');
  const venvPython = isWindows
    ? joinPath(venvDir, 'Scripts', 'python.exe')
    : joinPath(venvDir, 'bin', 'python');
  const venvPyMinor = probe?.venv.version?.match(/Python (\d+\.\d+)/)?.[1];
  const sitePackagesDir = isWindows
    ? joinPath(venvDir, 'Lib', 'site-packages')
    : venvPyMinor
      ? joinPath(venvDir, 'lib', `python${venvPyMinor}`, 'site-packages')
      : joinPath(venvDir, 'lib', 'python3.x', 'site-packages');
  const requirementsPath = joinPath(aceDir, 'requirements.txt');
  const checkpointsRoot = displayPath(checkpointsDir ?? probe?.checkpoints_dir ?? joinPath(aceDir, 'checkpoints'));
  const modelDest = useCallback(
    (id: string) => joinPath(checkpointsRoot, checkpointDirName(id)),
    [checkpointsRoot]
  );
  const logFilePath =
    displayPath(
      probe?.log_file ??
        (probe?.install_dir ? joinPath(probe.install_dir, 'engine-control.log') : 'engine-control.log')
    );

  /** One-line "what + exact destination" description of an action. */
  const describeAction = useCallback(
    (action: AceCommandAction): string => {
      switch (action.kind) {
        case 'create_venv':
          return `Prepare ${venvDir} safely: a healthy .venv is kept and only verified (torch + fastapi import), missing dependencies are pip-installed from ${requirementsPath} into ${sitePackagesDir}, and a broken .venv is renamed aside (.venv.broken-<timestamp>, never deleted) and recreated. The engine is stopped first if dependencies must change.`;
        case 'download_model':
          return `Download ${action.model.id}${isMainComponent(action.model.id) ? ' (part of the main model bundle)' : ''} (${action.model.size_gb} GB from ${SOURCE_LABELS[action.model.source] ?? action.model.source}) to ${modelDest(action.model.id)}`;
        case 'download_models':
          return action.models
            .map(
              (m) =>
                `Download ${m.id}${isMainComponent(m.id) ? ' (part of the main model bundle)' : ''} (${m.size_gb} GB from ${SOURCE_LABELS[m.source] ?? m.source}) to ${modelDest(m.id)}`
            )
            .join('; ');
        case 'start_service':
        case 'restart_service':
          return `Run ${venvPython} -m acestep.api_server --no-init --host 127.0.0.1 --port 8001 (working folder ${aceDir}, checkpoints ${checkpointsRoot}, log ${logFilePath})`;
        case 'stop_service':
          return 'Stop the local ACE-Step service on 127.0.0.1:8001';
        case 'remove_model':
          return `Delete checkpoint folder ${modelDest(action.model_id)}`;
        case 'init_model':
          return `Load DiT ${action.model ?? '(keep current)'}${action.model ? ` from ${modelDest(action.model)}` : ''}${
            action.init_llm
              ? ` + LM ${action.lm_model_path ?? '(default)'}${action.lm_model_path ? ` from ${modelDest(action.lm_model_path)}` : ''}`
              : ''
          } into the running service (POST /v1/init, slot ${action.slot})`;
        case 'test_download_source':
          return `Check reachability of ${SOURCE_LABELS[action.source] ?? action.source} (no download)`;
        case 'test_port':
          return 'Check whether local port 8001 is free';
      }
    },
    [aceDir, checkpointsRoot, logFilePath, modelDest, requirementsPath, sitePackagesDir, venvDir, venvPython]
  );

  const [detectAttempt, setDetectAttempt] = useState(0);
  const refreshAll = useCallback(async (): Promise<boolean> => {
    // Each source settles independently: one failed IPC call (common on
    // first launch after install) must not discard the rest or leave the
    // page blank until a manual Re-detect press.
    const [pr, sr, lr] = await Promise.allSettled([
      probeEnvironment(), getServiceStatus(), readAceLogs(),
    ]);
    const p = pr.status === 'fulfilled' ? pr.value : null;
    if (p) {
      setProbe(p);
      if (p.checkpoints_dir) setCheckpointsDir(p.checkpoints_dir);
    }
    if (sr.status === 'fulfilled' && sr.value) setService(sr.value);
    if (lr.status === 'fulfilled') setLogs(lr.value);
    return Boolean(p);
  }, []);

  const [desktopRuntime, setDesktopRuntime] = useState<boolean | null>(null);

  // Automatic detection: on launch, retry with backoff until a real probe
  // lands, refresh on window focus, and keep a slow periodic refresh.
  // The user never has to press Re-detect; it is only an instant refresh.
  useEffect(() => {
    let alive = true;
    let attempt = 0;
    let timer = 0;
    const run = async () => {
      const ok = await refreshAll().catch(() => false);
      if (!alive) return;
      setDesktopRuntime((prev) => (ok ? true : prev));
      attempt += 1;
      setDetectAttempt(attempt);
      if (shouldRetryDetect(ok, attempt)) {
        timer = window.setTimeout(() => void run(), autoDetectDelayMs(attempt));
      }
    };
    void run();
    const periodic = window.setInterval(() => void refreshAll().catch(() => false), AUTO_DETECT_PERIODIC_MS);
    const onFocus = () => void refreshAll().catch(() => false);
    window.addEventListener('focus', onFocus);
    return () => {
      alive = false;
      window.clearTimeout(timer);
      window.clearInterval(periodic);
      window.removeEventListener('focus', onFocus);
    };
  }, [refreshAll]);

  // Poll service status + the live log while visible (read-only, never
  // starts anything). Logs are fetched in every panel — and faster while an
  // operation runs — so venv/pip/download/init output streams into the UI
  // instead of only appearing in Panel 4 after the fact.
  useEffect(() => {
    const timer = window.setInterval(
      async () => {
        const s = await getServiceStatus();
        if (s) setService(s);
        setLogs(await readAceLogs());
      },
      busy ? 1000 : 2500
    );
    return () => window.clearInterval(timer);
  }, [busy]);

  const downloadableModels = useMemo<ModelDownloadItem[]>(
    () =>
      ACE_MODELS.filter((m) => m.category !== 'core').map((m) => ({
        id: m.id,
        size_gb: m.sizeGb,
        source: downloadSource,
        vram_min_gb: m.vramMinGb,
        category: m.category,
      })),
    [downloadSource]
  );

  const selectedTotalGb = useMemo(
    () =>
      downloadableModels
        .filter((m) => selectedModels[m.id])
        .reduce((sum, m) => sum + m.size_gb, 0),
    [downloadableModels, selectedModels]
  );

  // Free disk: the install drive and the checkpoints drive (models land
  // on the latter, so download warnings use it). Values are sanitized —
  // unknown/NaN/huge renders "Unknown" — and picking a checkpoints folder
  // on another drive drops the old drive's figure until the next probe.
  const installDisk = normalizeDiskSpace(probe?.install_disk, probe?.install_dir ?? '');
  const checkpointsDisk = diskSpaceForPath(
    normalizeDiskSpace(
      probe?.checkpoints_disk,
      probe?.checkpoints_dir ?? checkpointsRoot,
      probe?.disk_free_gb
    ),
    checkpointsDir
  );
  const checkpointsOnInstallDrive = sameDrive(installDisk.drive, checkpointsDisk.drive);
  const diskSummary = checkpointsOnInstallDrive
    ? `${formatDiskSpace(checkpointsDisk)} (install + checkpoints)`
    : `Install ${formatDiskSpace(installDisk)} · Checkpoints ${formatDiskSpace(checkpointsDisk)}`;
  const downloadSpaceWarning = requiredSpaceWarning(selectedTotalGb, checkpointsDisk);

  const execute = useCallback(
    async (action: AceCommandAction, label: string) => {
      const step = ACTION_STEP_LABELS[action.kind];
      setBusy(label);
      setRunningOp({ step, kind: action.kind, detail: describeAction(action) });
      setLastOutcome(null);
      try {
        let res;
        try {
          res = await runAceCommand(action);
        } catch (err) {
          // An IPC-level throw used to vanish (busy cleared, nothing shown).
          res = {
            ok: false,
            message: err instanceof Error ? err.message : String(err),
          };
        }
        // Full result stays in the outcome banner; the toast only gets the
        // first line so a 40-line pip/download tail cannot flood it.
        setLastOutcome({ ok: res.ok, step, kind: action.kind, message: res.message });
        onNotify(res.message.split('\n')[0]);
        await refreshAll();
        if (res.ok && (action.kind === 'start_service' || action.kind === 'restart_service')) {
          // The backend needs time to boot; a single immediate /health
          // check used to fail and leave the whole app "disconnected"
          // even though the service came up seconds later. Retry.
          let connected = false;
          for (let attempt = 0; attempt < 20 && !connected; attempt++) {
            connected = await onTestApiConnection();
            if (!connected) await new Promise((r) => window.setTimeout(r, 3000));
          }
          if (connected) {
            await onRefreshModels();
          } else {
            const fresh = await getServiceStatus();
            setLastOutcome({
              ok: false,
              step,
              kind: action.kind,
              message: `Service process started but /health did not answer after 60s of retries. Live log: ${logFilePath} (also shown in Panel 4). Last service message: ${fresh?.message ?? 'unknown'}`,
            });
          }
          await refreshAll();
        }
        if (action.kind === 'stop_service' && res.ok) {
          onUpdateApiConfig({ status: 'disconnected', enabled: false, lastMessage: 'Service stopped.' });
        }
        return res;
      } finally {
        setBusy(null);
        setRunningOp(null);
        setConfirmAction(null);
      }
    },
    [describeAction, logFilePath, onNotify, onUpdateApiConfig, refreshAll, onTestApiConnection, onRefreshModels]
  );

  const askConfirm = (title: string, detail: string, action: AceCommandAction, warning?: string) => {
    setConfirmAction({ title, detail, warning, action });
  };

  const handleCancel = async () => {
    const res = await cancelActiveOperation();
    onNotify(res.message);
    setBusy(null);
    await refreshAll();
  };

  const handleHealth = async () => {
    const res = await aceRequest('GET', '/health', undefined, apiConfig.baseUrl);
    const data = (res.data as any)?.data ?? res.data;
    setHealthInfo(data);
    if (res.ok) {
      onNotify('Health check completed.');
    } else {
      const detail =
        typeof data === 'string' ? data : JSON.stringify(data ?? 'no response body');
      setLastOutcome({
        ok: false,
        step: 'Service health check (GET /health)',
        kind: 'health_check',
        message: `HTTP ${res.status}: ${detail}. Service state: ${service?.state ?? 'unknown'} — ${service?.message ?? ''} Log: ${logFilePath}`,
      });
      onNotify(`Health check failed (HTTP ${res.status}).`);
    }
  };

  const handleStats = async () => {
    const res = await aceRequest('GET', '/v1/stats', undefined, apiConfig.baseUrl);
    const data = (res.data as any)?.data ?? res.data;
    setStatsInfo(data);
  };

  const handleDiagnostics = async () => {
    setBusy('diagnostics');
    try {
      const out: Record<string, string> = {};
      const [p, s] = await Promise.all([probeEnvironment(), getServiceStatus()]);
      setProbe(p);
      setService(s);
      out['Hardware / Tier'] = p
        ? `${p.hardware.device} · ${p.hardware.vram_gb?.toFixed(1) ?? '?'} GB VRAM · ${p.hardware.tier}`
        : 'Desktop runtime required for hardware detection';
      const health = await aceRequest('GET', '/health', undefined, apiConfig.baseUrl).catch(() => ({
        ok: false,
        status: 0,
        data: null,
      }));
      out['Service /health'] = health.ok
        ? 'Reachable'
        : health.status
        ? `Unreachable (HTTP ${health.status})`
        : 'Not reachable (start service in desktop app)';
      const portTest = await runAceCommand({ kind: 'test_port' });
      out['Local port 8001'] = portTest.ok
        ? portTest.message
        : 'Native port check available in the desktop app';
      const srcTest = await runAceCommand({ kind: 'test_download_source', source: downloadSource });
      out[`${SOURCE_LABELS[downloadSource]} reachability`] = srcTest.ok
        ? srcTest.message
        : 'Native reachability probe available in the desktop app';
      out['Free disk'] = p
        ? `Install ${formatDiskSpace(normalizeDiskSpace(p.install_disk, p.install_dir))} · Checkpoints ${formatDiskSpace(normalizeDiskSpace(p.checkpoints_disk, p.checkpoints_dir, p.disk_free_gb))}`
        : 'Unknown';
      out['Action log entries'] = String(logs.length);
      out['Log file'] = p?.log_file ?? logFilePath;
      out['Checkpoints folder'] = p?.checkpoints_dir ?? checkpointsRoot;
      setDiagResult(out);
      onNotify('Self-check finished.');
    } catch (err) {
      setLastOutcome({
        ok: false,
        step: 'System self-check',
        kind: 'diagnostics',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(null);
    }
  };

  // ---- Guided first-run wizard (Phase 1) ----
  // Read-only detection first; "Prepare everything" runs the derived plan
  // sequentially through the same commands as the panels below, with a
  // visible log, and stops honestly on the first failure.
  const [healthState, setHealthState] = useState<{
    reachable: boolean;
    modelsInitialized: boolean | null;
    llmInitialized: boolean | null;
  } | null>(null);
  const [inventoryIds, setInventoryIds] = useState<string[]>([]);
  const [wizardDit, setWizardDit] = useState(activeModelId || 'acestep-v15-turbo');
  const [wizardLm, setWizardLm] = useState<string | null>(activeLmId || 'acestep-5Hz-lm-0.6B');
  const [confirmPrepare, setConfirmPrepare] = useState(false);
  const [wizardRunning, setWizardRunning] = useState<string | null>(null);
  const [wizardLog, setWizardLog] = useState<string[]>([]);
  const [wizardError, setWizardError] = useState<string | null>(null);
  const wizardCancelRef = useRef(false);

  const refreshHealth = useCallback(async () => {
    const res = await aceRequest('GET', '/health', undefined, apiConfig.baseUrl).catch(
      () => ({ ok: false, status: 0, data: null as unknown })
    );
    if (!res.ok) {
      setHealthState({ reachable: false, modelsInitialized: null, llmInitialized: null });
      return null;
    }
    const data = ((res.data as any)?.data ?? res.data ?? {}) as Record<string, unknown>;
    const state = {
      reachable: true,
      modelsInitialized: Boolean(data.models_initialized),
      llmInitialized: Boolean(data.llm_initialized),
    };
    setHealthState(state);
    const inv = await aceRequest('GET', '/v1/models', undefined, apiConfig.baseUrl).catch(
      () => null
    );
    const invData = ((inv?.data as any)?.data ?? (inv?.data as any) ?? {}) as Record<string, any>;
    const ids: string[] = [];
    for (const list of [invData.models, invData.lm_models]) {
      if (Array.isArray(list)) {
        for (const m of list) if (m?.name) ids.push(String(m.name));
      }
    }
    if (ids.length) setInventoryIds(ids);
    return state;
  }, [apiConfig.baseUrl]);

  useEffect(() => {
    void refreshHealth();
    const timer = window.setInterval(() => void refreshHealth(), 5000);
    return () => window.clearInterval(timer);
  }, [refreshHealth]);

  const wizardSelection = useMemo(() => {
    const dit = ACE_MODELS.find((m) => m.id === wizardDit);
    const lm = wizardLm ? ACE_MODELS.find((m) => m.id === wizardLm) : undefined;
    return {
      ditModelId: wizardDit,
      ditSizeGb: dit?.sizeGb ?? 0,
      lmModelId: wizardLm,
      lmSizeGb: lm?.sizeGb ?? 0,
    };
  }, [wizardDit, wizardLm]);

  const wizardSnapshot = useMemo<SetupSnapshot>(
    () => ({
      desktop: desktopRuntime === true,
      pythonFound: Boolean(probe?.python.found),
      pythonVersion: probe?.python.version ?? null,
      venvExists: Boolean(probe?.venv.exists),
      venvHealth: probe?.venv.state ?? null,
      venvError: probe?.venv.error ?? null,
      depsInstalled: probe ? probe.deps_installed ?? null : null,
      downloadedModelIds: Array.from(
        new Set([...(probe?.downloaded_models ?? []), ...inventoryIds])
      ),
      serviceRunning: Boolean(service?.running),
      serviceState: service?.state ?? null,
      servicePid: service?.pid ?? null,
      foreignPortOwner:
        probe?.engine_port?.owner && !probe.engine_port.owner.ours && !service?.pid
          ? {
              pid: probe.engine_port.owner.pid,
              processName: probe.engine_port.owner.process_name,
              port: probe.engine_port.port,
            }
          : null,
      healthReachable: healthState ? healthState.reachable : null,
      modelInitialized: healthState?.modelsInitialized ?? null,
      llmInitialized: healthState?.llmInitialized ?? null,
      diskFreeGb: checkpointsDisk.free_gb,
      diskDriveLabel: checkpointsDisk.drive,
    }),
    [desktopRuntime, probe, service, healthState, inventoryIds, checkpointsDir]
  );

  const wizardSteps = useMemo(
    () => deriveSetupSteps(wizardSnapshot, wizardSelection),
    [wizardSnapshot, wizardSelection]
  );
  const wizardNext = nextSetupStep(wizardSteps);
  const preparePlan = useMemo(
    () => planPrepareEverything(wizardSnapshot, wizardSelection),
    [wizardSnapshot, wizardSelection]
  );

  // One clear backend state machine: every chain step with its state
  // (Not started / Running / Healthy / Broken / Failed), exact path and
  // exact error text, derived only from real probe/service/health facts.
  const backendSteps = useMemo(
    () =>
      deriveBackendSteps({
        desktop: desktopRuntime === true,
        python: {
          found: Boolean(probe?.python.found),
          version: probe?.python.version ?? null,
          path: probe?.python.path ?? null,
        },
        venv: {
          health:
            probe?.venv.state ??
            (probe?.venv.exists ? 'broken' : 'missing'),
          dir: probe?.venv.dir ?? venvDir,
          pythonPath: probe?.venv.python ?? venvPython,
          version: probe?.venv.version ?? null,
          error: probe?.venv.error ?? null,
        },
        deps: {
          installed: probe ? probe.deps_installed ?? null : null,
          sitePackagesPath: sitePackagesDir,
          requirementsPath,
        },
        models: {
          destinations: [
            {
              id: wizardSelection.ditModelId,
              path: modelDest(wizardSelection.ditModelId),
              downloaded: wizardSnapshot.downloadedModelIds.includes(
                wizardSelection.ditModelId
              ),
            },
            ...(wizardSelection.lmModelId
              ? [
                  {
                    id: wizardSelection.lmModelId,
                    path: modelDest(wizardSelection.lmModelId),
                    downloaded: wizardSnapshot.downloadedModelIds.includes(
                      wizardSelection.lmModelId
                    ),
                  },
                ]
              : []),
          ],
          checkpointsDir: checkpointsRoot,
        },
        service: {
          state: service?.state ?? null,
          pid: service?.pid ?? null,
          message: service?.message ?? null,
          exitCode: service?.exit_code ?? null,
          port: probe?.engine_port?.port ?? service?.port ?? 8001,
          portOwner: probe?.engine_port?.owner
            ? {
                pid: probe.engine_port.owner.pid,
                processName: probe.engine_port.owner.process_name,
                executablePath: probe.engine_port.owner.executable_path,
                ours: probe.engine_port.owner.ours,
              }
            : null,
          portListening: probe?.engine_port?.listening ?? null,
        },
        health: {
          reachable: healthState ? healthState.reachable : null,
          modelsInitialized: healthState?.modelsInitialized ?? null,
          llmInitialized: healthState?.llmInitialized ?? null,
          lmRequired: Boolean(wizardSelection.lmModelId),
        },
        runningOpKind: runningOp?.kind ?? wizardRunning,
        lastFailure:
          lastOutcome && !lastOutcome.ok
            ? { kind: lastOutcome.kind, message: lastOutcome.message }
            : wizardError
              ? { kind: wizardRunning ?? 'create_venv', message: wizardError }
              : null,
      }),
    [
      desktopRuntime,
      probe,
      service,
      healthState,
      runningOp,
      wizardRunning,
      lastOutcome,
      wizardError,
      wizardSelection,
      wizardSnapshot.downloadedModelIds,
      venvDir,
      venvPython,
      sitePackagesDir,
      requirementsPath,
      checkpointsRoot,
      modelDest,
    ]
  );
  const BACKEND_STEP_PANELS: Record<BackendStepId, Panel> = {
    python: 'prereq',
    venv: 'runtime',
    dependencies: 'runtime',
    models: 'downloads',
    service: 'service',
    health: 'service',
    init: 'models',
  };

  const wizardSay = useCallback((line: string) => {
    setWizardLog((prev) => [...prev.slice(-80), displayText(line)]);
  }, []);

  const describePrepareAction = (action: PrepareAction): string => {
    switch (action.kind) {
      case 'create_venv':
        return describeAction({ kind: 'create_venv' });
      case 'download_models':
        return (
          action.modelIds
            .map((id) => {
              const spec = ACE_MODELS.find((m) => m.id === id);
              return `Download ${id}${isMainComponent(id) ? ' (part of the main model bundle)' : ''} (${spec?.sizeGb ?? '?'} GB from ${SOURCE_LABELS[downloadSource]}) to ${modelDest(id)}`;
            })
            .join('; ') +
          (action.modelIds.some(
            (id) => ACE_MODELS.find((m) => m.id === id)?.category === 'dit'
          )
            ? `; shared main-model files go into ${checkpointsRoot} itself`
            : '')
        );
      case 'start_service':
        return describeAction({ kind: 'start_service' });
      case 'restart_service':
        return `Stop the wedged ACE-Step process tree, then ${describeAction({ kind: 'start_service' })}`;
      case 'wait_health':
        return 'Wait until GET /health answers on http://127.0.0.1:8001';
      case 'init_model':
        return describeAction({
          kind: 'init_model',
          model: action.ditModelId,
          slot: 1,
          init_llm: Boolean(action.lmModelId),
          lm_model_path: action.lmModelId,
        });
    }
  };

  const runPrepareEverything = useCallback(async () => {
    setConfirmPrepare(false);
    setWizardError(null);
    setWizardLog([]);
    wizardCancelRef.current = false;
    const plan = preparePlan;
    try {
      for (const action of plan.actions) {
        if (wizardCancelRef.current) throw new Error('Cancelled by user.');
        setWizardRunning(action.kind);
        wizardSay(`▶ ${describePrepareAction(action)}`);
        if (action.kind === 'wait_health') {
          let ok = false;
          for (let attempt = 0; attempt < 40 && !ok; attempt++) {
            if (wizardCancelRef.current) throw new Error('Cancelled by user.');
            ok = Boolean(await refreshHealth());
            if (!ok) await new Promise((r) => window.setTimeout(r, 3000));
          }
          if (!ok) {
            throw new Error(
              `Service process started but /health never answered. Live log below and on disk at ${logFilePath}; last service message: ${service?.message ?? 'unknown'}`
            );
          }
          await onTestApiConnection();
          wizardSay('✓ /health OK');
          continue;
        }
        let aceAction: AceCommandAction;
        if (action.kind === 'create_venv') aceAction = { kind: 'create_venv' };
        else if (action.kind === 'download_models') {
          aceAction = {
            kind: 'download_models',
            models: action.modelIds.map((id) => {
              const spec = ACE_MODELS.find((m) => m.id === id);
              return {
                id,
                size_gb: spec?.sizeGb ?? 0,
                source: downloadSource,
                vram_min_gb: spec?.vramMinGb ?? 0,
                category: spec?.category ?? 'dit',
              };
            }),
          };
        } else if (action.kind === 'start_service') aceAction = { kind: 'start_service' };
        else if (action.kind === 'restart_service') aceAction = { kind: 'restart_service' };
        else
          aceAction = {
            kind: 'init_model',
            model: action.ditModelId,
            slot: 1,
            init_llm: Boolean(action.lmModelId),
            lm_model_path: action.lmModelId,
          };
        const res = await execute(aceAction, `wizard:${action.kind}`);
        if (!res?.ok) {
          throw new Error(res?.message || `${action.kind} failed.`);
        }
        wizardSay(`✓ ${action.kind} done: ${res.message.split('\n')[0]}`);
        await refreshAll();
        await refreshHealth();
      }
      await refreshAll();
      const healthy = await refreshHealth();
      if (!healthy) {
        throw new Error('Steps finished but /health is not answering; not claiming ready.');
      }
      if (!healthy.modelsInitialized || (wizardSelection.lmModelId && !healthy.llmInitialized)) {
        throw new Error(
          `Service is up but model initialization is not confirmed by /health (DiT: ${healthy.modelsInitialized}, LM: ${healthy.llmInitialized}). Check Panel 5 · Model Loading and the live log.`
        );
      }
      await onRefreshModels();
      wizardSay('✓ Setup complete. You can generate music now.');
      onNotify('Setup complete — you can generate music now.');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setWizardError(displayText(message));
      wizardSay(`✗ Stopped: ${message}`);
      onNotify(`Setup stopped: ${message}`);
    } finally {
      setWizardRunning(null);
      await refreshAll();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preparePlan, downloadSource, execute, refreshAll, refreshHealth, onTestApiConnection, onRefreshModels, onNotify, wizardSay]);

  const STEP_LABELS: Record<SetupStepId, { en: string; panel: Panel }> = {
    python: { en: 'Python 3.11–3.12', panel: 'prereq' },
    venv: { en: 'Environment & dependencies', panel: 'runtime' },
    models: { en: 'Model download', panel: 'downloads' },
    service: { en: 'Local service', panel: 'service' },
    init: { en: 'Load model', panel: 'models' },
    ready: { en: 'Ready', panel: 'diagnostics' },
  };

  return (
    <div className="p-5 lg:p-7 max-w-[1280px] mx-auto space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-[10px] font-mono uppercase tracking-[0.18em] text-[#71717A]">
            <ShieldCheck className="w-3.5 h-3.5 text-[#67CE9A]" />
            Owner-First Control · Local Machine
          </div>
          <h1 className="font-display text-2xl font-bold text-white mt-1">Setup &amp; Engine Control</h1>
          <p className="text-[13px] text-[#94949D] mt-1 max-w-2xl">
            Downloads and installs happen only when you click Prepare — nothing is fetched
            automatically. Once prepared, the engine service and selected model start by
            themselves on launch and in each context (Create, Studio, Training). Each action
            shows its exact command, size, VRAM impact, and can be cancelled.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {desktopRuntime === false && (
            <span className="px-2.5 py-1.5 rounded-md text-[10.5px] font-mono bg-[#E5A03B]/10 border border-[#E5A03B]/30 text-[#F0C07A]">
              Browser preview — native controls require the desktop app
            </span>
          )}
          <button
            type="button"
            onClick={() => void refreshAll()}
            className="inline-flex items-center gap-2 px-3 py-2 rounded-md text-xs bg-[#1B1B1E] hover:bg-[#29292E] border border-white/[0.1] text-[#F4F4F5]"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Re-read state
          </button>
          {busy && (
            <button
              type="button"
              onClick={() => void handleCancel()}
              className="inline-flex items-center gap-2 px-3 py-2 rounded-md text-xs bg-[#E5484D]/15 hover:bg-[#E5484D]/25 border border-[#E5484D]/40 text-[#FF9EA1]"
            >
              <Square className="w-3.5 h-3.5 fill-current" /> Cancel operation
            </button>
          )}
        </div>
      </div>

      {/* Status Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="p-3.5 rounded-lg bg-[#141416] border border-white/[0.08]">
          <div className="text-[10px] font-mono uppercase tracking-wider text-[#71717A]">Service</div>
          <div className="mt-1.5 flex items-center gap-2 text-sm font-medium text-white">
            <span className={`w-2 h-2 rounded-full ${service?.running ? 'bg-[#30A46C]' : 'bg-[#E5484D]'}`} />
            {service?.state ?? (desktopRuntime === false ? 'desktop only' : 'unknown')}
          </div>
          <div className="text-[10px] font-mono text-[#71717A] mt-1 break-all">
            {service?.pid
              ? `PID ${service.pid} · port ${service.port ?? 8001}`
              : service?.state === 'error'
                ? `exited${service.exit_code != null ? ` (code ${service.exit_code})` : ''} · ${service.message}`
                : probe?.engine_port?.owner
                  ? probe.engine_port.owner.ours
                    ? `orphan engine PID ${probe.engine_port.owner.pid} holds port ${probe.engine_port.port}`
                    : `port ${probe.engine_port.port} used by ${probe.engine_port.owner.process_name ?? 'another program'} (PID ${probe.engine_port.owner.pid})`
                  : 'not running'}
          </div>
        </div>
        <div className="p-3.5 rounded-lg bg-[#141416] border border-white/[0.08]">
          <div className="text-[10px] font-mono uppercase tracking-wider text-[#71717A]">Hardware</div>
          <div className="mt-1.5 text-sm font-medium text-white truncate">
            {probe?.hardware.device ?? 'detecting…'}
          </div>
          <div className="text-[10px] font-mono text-[#71717A] mt-1">
            {probe ? `${probe.hardware.vram_gb?.toFixed(1) ?? '?'} GB · ${probe.hardware.tier}` : '—'}
          </div>
        </div>
        <div className="p-3.5 rounded-lg bg-[#141416] border border-white/[0.08]">
          <div className="text-[10px] font-mono uppercase tracking-wider text-[#71717A]">Python Env</div>
          <div className="mt-1.5 text-sm font-medium text-white">
            {probe?.venv.state === 'healthy'
              ? probe.deps_installed
                ? '.venv + deps healthy'
                : '.venv healthy, deps missing'
              : probe?.venv.state === 'broken'
                ? '.venv broken — repair needed'
                : probe?.venv.exists
                  ? '.venv present, unverified'
                  : 'No .venv'}
          </div>
          <div className="text-[10px] font-mono text-[#71717A] mt-1 break-all">
            {probe?.venv.state === 'broken'
              ? probe.venv.error
              : (probe?.venv.version ?? probe?.venv.dir ?? 'not created')}
          </div>
        </div>
        <div className="p-3.5 rounded-lg bg-[#141416] border border-white/[0.08]">
          <div className="text-[10px] font-mono uppercase tracking-wider text-[#71717A]">Free Disk</div>
          <div className="mt-1.5 text-sm font-medium text-white">
            {formatFreeGb(checkpointsDisk.free_gb)}
          </div>
          <div className="text-[10px] font-mono text-[#71717A] mt-1 leading-snug" title={diskSummary}>
            {checkpointsOnInstallDrive
              ? `${checkpointsDisk.drive ?? '—'} · install + checkpoints`
              : `Checkpoints ${formatDiskSpace(checkpointsDisk)} · Install ${formatDiskSpace(installDisk)}`}
          </div>
        </div>
      </div>

      {/* Last action outcome: full error/success text stays until dismissed */}
      {lastOutcome && !busy && !wizardRunning && (
        <div
          className={`p-3.5 rounded-lg border text-[12px] ${
            lastOutcome.ok
              ? 'bg-[#30A46C]/10 border-[#30A46C]/35 text-[#A7E8C5]'
              : 'bg-[#E5484D]/10 border-[#E5484D]/40 text-[#FFB3B6]'
          }`}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="font-medium">
              {lastOutcome.ok ? 'Done' : 'Failed'}: {lastOutcome.step}
            </div>
            <button
              type="button"
              onClick={() => setLastOutcome(null)}
              className="text-[11px] font-mono opacity-70 hover:opacity-100 shrink-0"
            >
              Dismiss
            </button>
          </div>
          <pre className="mt-1.5 whitespace-pre-wrap break-all font-mono text-[11px] max-h-[220px] overflow-y-auto">
            {lastOutcome.message}
          </pre>
          {!lastOutcome.ok && (
            <div className="mt-1.5 text-[11px] opacity-80">
              Full log on disk: <span className="font-mono break-all">{logFilePath}</span>
            </div>
          )}
        </div>
      )}

      {/* Live operation status + log tail, visible in every panel */}
      {(busy || wizardRunning) && (
        <div className="rounded-lg bg-[#141416] border border-[#E5A03B]/40 p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[13px] font-medium text-white">
              <Loader2 className="w-4 h-4 animate-spin text-[#F0C07A]" />
              Running: {runningOp?.step ?? (wizardRunning ? `Guided setup (${wizardRunning})` : busy)}
            </div>
            <span className="text-[10.5px] font-mono text-[#71717A] break-all">
              Log: {logFilePath}
            </span>
          </div>
          {runningOp && (
            <div className="text-[11.5px] font-mono text-[#A1A1AA] break-all">{runningOp.detail}</div>
          )}
          <LiveLog
            logs={logs.slice(-80)}
            heightClass="h-[180px]"
            emptyText="Waiting for the first output line..."
          />
        </div>
      )}

      {/* Guided first-run wizard */}
      <div className="rounded-lg bg-[#141416] border border-white/[0.12] p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-[10px] font-mono uppercase tracking-[0.18em] text-[#71717A]">
              <ListChecks className="w-3.5 h-3.5 text-[#67CE9A]" />
              Guided setup
            </div>
            <h2 className="font-display text-lg font-semibold text-white mt-1">
              {preparePlan.alreadyReady
                ? 'Everything is ready'
                : wizardNext
                  ? `You are here: ${STEP_LABELS[wizardNext.id].en}`
                  : 'Checking your machine…'}
            </h2>
            <p className="text-xs text-[#94949D] mt-1 max-w-2xl">
              {detectStatusLine(detectPhase(Boolean(probe), desktopRuntime), detectAttempt)} Detected from your real machine (probe + checkpoints on disk + /health). Nothing
              runs until you press Prepare — then steps run in order, with logs, and stop on
              the first failure. Everything stays inside the install folder you chose.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              void refreshAll();
              void refreshHealth();
            }}
            className="inline-flex items-center gap-2 px-3 py-2 rounded-md text-xs bg-[#1B1B1E] hover:bg-[#29292E] border border-white/[0.1] text-[#F4F4F5]"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Re-detect
          </button>
        </div>

        <ol className="space-y-2">
          {backendSteps.map((step, i) => (
            <li key={step.id}>
              <button
                type="button"
                onClick={() => setPanel(BACKEND_STEP_PANELS[step.id])}
                className={`w-full text-left p-3 rounded-md border transition-colors ${
                  step.state === 'healthy'
                    ? 'bg-[#0F0F11] border-[#30A46C]/35 hover:border-[#30A46C]/60'
                    : step.state === 'running'
                      ? 'bg-[#222226] border-[#E5A03B]/60'
                      : step.state === 'broken' || step.state === 'failed'
                        ? 'bg-[#E5484D]/10 border-[#E5484D]/45'
                        : 'bg-[#0F0F11] border-white/[0.07] hover:border-white/[0.14]'
                }`}
              >
                <div className="flex flex-wrap items-center gap-2 text-[12.5px] font-medium text-white">
                  {step.state === 'healthy' ? (
                    <CheckCircle2 className="w-4 h-4 text-[#67CE9A] shrink-0" />
                  ) : step.state === 'running' ? (
                    <Loader2 className="w-4 h-4 animate-spin text-[#F0C07A] shrink-0" />
                  ) : step.state === 'broken' || step.state === 'failed' ? (
                    <XCircle className="w-4 h-4 text-[#E5484D] shrink-0" />
                  ) : (
                    <span className="w-4 h-4 shrink-0 rounded-full border border-white/25 text-[9px] font-mono flex items-center justify-center text-[#A1A1AA]">
                      {i + 1}
                    </span>
                  )}
                  <span>{step.label}</span>
                  <span
                    className={`px-1.5 py-0.5 rounded text-[10px] font-mono uppercase tracking-wide ${
                      step.state === 'healthy'
                        ? 'bg-[#30A46C]/15 text-[#67CE9A]'
                        : step.state === 'running'
                          ? 'bg-[#E5A03B]/15 text-[#F0C07A]'
                          : step.state === 'broken' || step.state === 'failed'
                            ? 'bg-[#E5484D]/15 text-[#FF9EA1]'
                            : 'bg-white/[0.06] text-[#A1A1AA]'
                    }`}
                  >
                    {BACKEND_STATE_LABELS[step.state]}
                  </span>
                </div>
                <div className="text-[11px] text-[#A1A1AA] mt-1">{step.detail}</div>
                <div className="text-[10.5px] font-mono text-[#71717A] mt-0.5 break-all">
                  {step.path}
                </div>
                {step.error && step.state !== 'healthy' && (
                  <pre className="mt-1.5 whitespace-pre-wrap break-all font-mono text-[10.5px] text-[#FF9EA1] max-h-[120px] overflow-y-auto">
                    {step.error}
                  </pre>
                )}
              </button>
            </li>
          ))}
        </ol>

        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label className="block text-[11px] font-mono text-[#71717A] mb-1">DiT model</label>
            <select
              value={wizardDit}
              onChange={(e) => setWizardDit(e.target.value)}
              className="bg-[#0F0F11] border border-white/[0.1] rounded-md px-3 py-2 text-xs text-[#ECECEF]"
            >
              {ACE_MODELS.filter((m) => m.category === 'dit' || m.category === 'dit-xl').map((m) => (
                <option key={m.id} value={m.id}>
                  {m.id} · {m.sizeGb} GB · min {m.vramMinGb} GB VRAM
                  {wizardSnapshot.downloadedModelIds.includes(m.id) ? ' · downloaded ✓' : ''}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-mono text-[#71717A] mb-1">5Hz LM planner</label>
            <select
              value={wizardLm ?? ''}
              onChange={(e) => setWizardLm(e.target.value || null)}
              className="bg-[#0F0F11] border border-white/[0.1] rounded-md px-3 py-2 text-xs text-[#ECECEF]"
            >
              <option value="">None (no thinking/sample/format)</option>
              {ACE_MODELS.filter((m) => m.category === 'lm').map((m) => {
                const allowed = !caps || caps.availableLmModels.includes(m.id);
                return (
                  <option key={m.id} value={m.id} disabled={!allowed}>
                    {m.id} · {m.sizeGb} GB{allowed ? '' : ` · over ${caps?.tier} cap`}
                    {wizardSnapshot.downloadedModelIds.includes(m.id) ? ' · downloaded ✓' : ''}
                  </option>
                );
              })}
            </select>
          </div>
          <button
            type="button"
            disabled={Boolean(busy) || Boolean(wizardRunning) || Boolean(preparePlan.blocker)}
            onClick={() => setConfirmPrepare(true)}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-md text-xs font-medium bg-[#F4F4F5] text-[#0A0A0B] hover:bg-white disabled:opacity-40"
          >
            {wizardRunning ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wand2 className="w-3.5 h-3.5" />}
            {preparePlan.alreadyReady
              ? 'Verify / repair everything (safe to repeat)'
              : 'Prepare / repair everything'}
            {preparePlan.downloadGb > 0 ? ` (${preparePlan.downloadGb.toFixed(1)} GB download)` : ''}
          </button>
          {wizardRunning && (
            <button
              type="button"
              onClick={() => {
                wizardCancelRef.current = true;
                void handleCancel();
              }}
              className="inline-flex items-center gap-2 px-3 py-2 rounded-md text-xs bg-[#E5484D]/15 hover:bg-[#E5484D]/25 border border-[#E5484D]/40 text-[#FF9EA1]"
            >
              <Square className="w-3.5 h-3.5 fill-current" /> Cancel
            </button>
          )}
        </div>

        {preparePlan.blocker && (
          <div className="p-3 rounded-md bg-[#E5484D]/10 border border-[#E5484D]/30 text-[12px] text-[#FF9EA1]">
            {preparePlan.blocker}
          </div>
        )}
        {wizardError && (
          <div className="p-3 rounded-md bg-[#E5484D]/10 border border-[#E5484D]/30 text-[12px] text-[#FF9EA1]">
            <div className="font-medium">Setup stopped — failed step error:</div>
            <pre className="mt-1 whitespace-pre-wrap break-all font-mono text-[11px] max-h-[220px] overflow-y-auto">
              {wizardError}
            </pre>
            <div className="mt-1.5">
              Fix it and press Prepare again — finished steps are detected and skipped. Full
              log: <span className="font-mono break-all">{logFilePath}</span>
            </div>
          </div>
        )}
        {wizardLog.length > 0 && (
          <div className="max-h-[180px] overflow-y-auto rounded-md bg-[#09090A] border border-white/[0.08] p-3 font-mono text-[11px] space-y-1">
            {wizardLog.map((line, i) => (
              <div
                key={i}
                className={`whitespace-pre-wrap break-all ${line.startsWith('✗') ? 'text-[#E5484D]' : 'text-[#D4D4D8]'}`}
              >
                {line}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="flex flex-col lg:flex-row gap-5">
        {/* Step Navigation */}
        <div className="lg:w-[240px] shrink-0 space-y-1">
          {PANELS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setPanel(p.id)}
              className={`w-full text-left px-3 py-2.5 rounded-md border transition-colors ${
                panel === p.id
                  ? 'bg-[#222226] border-white/[0.12] text-white'
                  : 'bg-transparent border-transparent text-[#94949D] hover:bg-white/[0.04] hover:text-white'
              }`}
            >
              <div className="flex items-center gap-2.5 text-[13px] font-medium">
                <span className={panel === p.id ? 'text-white' : 'text-[#71717A]'}>{p.icon}</span>
                {p.label}
              </div>
              <div className="text-[10.5px] text-[#71717A] mt-0.5 pl-6">{p.desc}</div>
            </button>
          ))}
        </div>

        {/* Active Panel */}
        <div className="flex-1 min-w-0 rounded-lg bg-[#141416] border border-white/[0.08] p-5">
          {/* 1. Prerequisites (read-only) */}
          {panel === 'prereq' && (
            <div className="space-y-4">
              <div>
                <h2 className="font-display text-lg font-semibold text-white">Prerequisites Inspection</h2>
                <p className="text-xs text-[#94949D] mt-1">
                  Read-only check. This panel never installs or modifies anything on your machine.
                </p>
              </div>
              <div className="divide-y divide-white/[0.07] rounded-md border border-white/[0.08]">
                {[
                  ['Python 3.11–3.12', probe?.python.found ?? null, probe?.python.version || 'Not found'],
                  ['uv (package manager)', probe?.uv.found ?? null, probe?.uv.version || 'Not installed — you decide'],
                  ['git', probe?.git.found ?? null, probe?.git.version || 'Not found'],
                  ['Project .venv', probe?.venv.exists ?? null, probe?.venv.version || 'Not created'],
                  ['CUDA GPU', probe?.hardware.cuda_available ?? null, probe ? `${probe.hardware.tier}` : '—'],
                  ['MPS / Apple Silicon', probe?.hardware.mps_available ?? null, probe?.hardware.platform || '—'],
                  ['ROCm', probe?.hardware.rocm_available ?? null, 'Optional'],
                  ['Free disk space', checkpointsDisk.free_gb == null ? null : checkpointsDisk.free_gb > 20, diskSummary],
                ].map(([label, ok, detail]) => (
                  <div key={String(label)} className="flex items-center justify-between gap-3 px-4 py-3 text-[13px]">
                    <span className="text-[#ECECEF]">{label}</span>
                    <div className="flex items-center gap-3">
                      <span className="text-[11px] font-mono text-[#71717A]">{detail}</span>
                      {statusPill(ok as boolean | null)}
                    </div>
                  </div>
                ))}
              </div>
              <div className="p-3 rounded-md bg-[#0F0F11] border border-white/[0.07] text-[11px] font-mono text-[#A1A1AA] break-all">
                ACE-Step project: {aceDir}
                <br />
                Install / data folder: {probe?.data_dir ?? '—'} (caches, temp, config, logs, UI state stay here)
                <br />
                Python environment (.venv): {venvDir}
                {probe?.venv.exists
                  ? probe.deps_installed
                    ? ' (dependencies installed)'
                    : ' (dependencies NOT installed yet)'
                  : ' (not created yet)'}
                <br />
                Checkpoints (model downloads): {checkpointsRoot}
                <br />
                Free disk: {diskSummary}
                <br />
                Card caps: {capsSummaryLine({ vramGb: probe?.hardware.vram_gb ?? 0 })}
                <br />
                Setup/service log file: {logFilePath}
                {probe?.ace_project_dir?.match(/^[Cc]:/) && (
                  <span className="block text-[#FCD34D]">
                    Warning: app/engine folder is on C:. Heavy data (venv, models, caches) will
                    fill the system drive — reinstall choosing another drive (e.g. E:) to move it.
                  </span>
                )}
                <br />
                Default local API: {probe?.api_default_url ?? 'http://127.0.0.1:8001'}
              </div>
            </div>
          )}

          {/* 2. Runtime environment */}
          {panel === 'runtime' && (
            <div className="space-y-4">
              <div>
                <h2 className="font-display text-lg font-semibold text-white">Python Runtime Environment</h2>
                <p className="text-xs text-[#94949D] mt-1">
                  The ACE-Step 1.5 engine is bundled inside the exact folder you chose during
                  installation. Your <code className="text-[#ECECEF]">.venv</code>, Python packages,
                  config, logs and downloaded models all stay inside that same folder — nothing is
                  written outside it. Creation happens only if you press the button below.
                </p>
              </div>
              <div className="p-3 rounded-md bg-[#0F0F11] border border-white/[0.08] space-y-2">
                <div className="text-[10px] font-mono uppercase tracking-wider text-[#71717A]">
                  ACE-Step 1.5 installation directory
                </div>
                <div className="flex items-center gap-2">
                  <code className="flex-1 text-[11.5px] font-mono text-[#ECECEF] truncate">
                    {probe?.ace_project_dir ?? 'detecting…'}
                  </code>
                  <button
                    type="button"
                    onClick={async () => {
                      const dir = await pickAceRoot();
                      if (dir) {
                        onNotify(`ACE-Step root set to ${dir}`);
                        await refreshAll();
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs bg-[#1B1B1E] border border-white/[0.1] text-[#ECECEF] whitespace-nowrap"
                  >
                    <FolderOpen className="w-3.5 h-3.5" /> Override folder (optional)
                  </button>
                </div>
              </div>
              <div className="p-4 rounded-md bg-[#0F0F11] border border-white/[0.08] space-y-2">
                <div className="text-[10px] font-mono uppercase tracking-wider text-[#71717A]">Exact command to be executed</div>
                <pre className="text-[12px] font-mono text-[#ECECEF] whitespace-pre-wrap">
                  {probe?.hardware.platform === 'windows'
                    ? `cd "${probe?.ace_project_dir ?? 'ace-step'}"\npy -3.12 -m venv .venv   (or py -3.11 / python, verified 3.11–3.12)\n.venv\\Scripts\\python.exe -m pip install -r requirements.txt`
                    : `cd "${probe?.ace_project_dir ?? 'ACE-Step-1.5'}"\npython3 -m venv .venv\n.venv/bin/python -m pip install -r requirements.txt`}
                </pre>
                {!probe?.uv.found && (
                  <p className="text-[11px] text-[#E5A03B]">
                    Note: <code>uv</code> is not installed. The command above uses only{' '}
                    <code>python3 -m venv</code> + pip inside the project-local <code>.venv</code>;
                    nothing is installed system-wide.
                  </p>
                )}
              </div>
              <div className="p-3 rounded-md bg-[#0F0F11] border border-white/[0.07] text-[11px] font-mono text-[#A1A1AA] break-all space-y-1">
                <div>
                  Step 1 destination (virtual environment):{' '}
                  <span className="text-[#ECECEF]">{venvDir}</span>
                  {probe?.venv.exists ? ' — exists' : ' — not created yet'}
                </div>
                <div>
                  Step 2 destination (pip packages from {requirementsPath}):{' '}
                  <span className="text-[#ECECEF]">{sitePackagesDir}</span>
                  {probe?.deps_installed
                    ? ' — dependencies installed'
                    : ' — dependencies not installed yet'}
                </div>
                <div>
                  Live pip output appears in the log at the top of this page and in {logFilePath}.
                </div>
              </div>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={() =>
                    askConfirm(
                      probe?.venv.state === 'broken'
                        ? 'Repair broken .venv?'
                        : probe?.venv.exists
                          ? 'Verify / repair environment?'
                          : 'Create project-local .venv?',
                      describeAction({ kind: 'create_venv' }),
                      { kind: 'create_venv' },
                      'This downloads Python packages into the folder above and may take several minutes. Live pip output is shown in the log; you can cancel at any time.'
                    )
                  }
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-md text-xs font-medium bg-[#F4F4F5] text-[#0A0A0B] hover:bg-white disabled:opacity-40"
                >
                  {busy === 'create_venv' || busy === 'wizard:create_venv' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Terminal className="w-3.5 h-3.5" />}
                  {probe?.venv.state === 'broken'
                    ? 'Repair broken .venv (rename aside + recreate)'
                    : probe?.venv.exists && probe?.deps_installed
                      ? 'Verify / repair environment (safe to repeat)'
                      : probe?.venv.exists
                        ? 'Install dependencies (explicit)'
                        : 'Create .venv + install dependencies (explicit)'}
                </button>
                <span className="text-[11px] text-[#71717A]">
                  Safe to press repeatedly: healthy steps are skipped, broken
                  ones repaired, nothing deleted. No system packages are touched.
                </span>
              </div>
            </div>
          )}

          {/* 3. Model downloads */}
          {panel === 'downloads' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="font-display text-lg font-semibold text-white">Model Downloads</h2>
                  <p className="text-xs text-[#94949D] mt-1">
                    Select exactly which checkpoints to fetch. Each model lands in its own folder
                    under <code className="text-[#ECECEF] break-all">{checkpointsRoot}</code> (exact
                    destination under each model below); nothing downloads automatically.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <select
                    value={downloadSource}
                    onChange={(e) => setDownloadSource(e.target.value as 'huggingface' | 'modelscope')}
                    className="bg-[#0F0F11] border border-white/[0.1] rounded-md px-3 py-1.5 text-xs text-[#ECECEF]"
                  >
                    <option value="huggingface">Hugging Face</option>
                    <option value="modelscope">ModelScope</option>
                  </select>
                  <button
                    type="button"
                    onClick={async () => {
                      const dir = await pickDirectory();
                      if (dir) {
                        setCheckpointsDir(dir);
                        onNotify(`Model destination: ${dir}`);
                        // Re-probe so free disk reflects the new folder's drive.
                        await refreshAll();
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs bg-[#1B1B1E] border border-white/[0.1] text-[#ECECEF]"
                  >
                    <FolderOpen className="w-3.5 h-3.5" /> Choose folder
                  </button>
                </div>
              </div>

              <div className="space-y-2 max-h-[380px] overflow-y-auto pr-1">
                {downloadableModels.map((m) => {
                  const spec = ACE_MODELS.find((s) => s.id === m.id);
                  const tooBig = probe?.hardware.vram_gb != null && probe.hardware.vram_gb < m.vram_min_gb;
                  return (
                    <label
                      key={m.id}
                      className={`flex items-center justify-between gap-3 p-3 rounded-md border cursor-pointer transition-colors ${
                        selectedModels[m.id]
                          ? 'bg-[#222226] border-white/[0.18]'
                          : 'bg-[#0F0F11] border-white/[0.07] hover:border-white/[0.12]'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <input
                          type="checkbox"
                          checked={Boolean(selectedModels[m.id])}
                          onChange={(e) => setSelectedModels((p) => ({ ...p, [m.id]: e.target.checked }))}
                          className="accent-[#F4F4F5] w-4 h-4 shrink-0"
                        />
                        <div className="min-w-0">
                          <div className="text-[13px] font-medium text-white truncate">{spec?.name || m.id}</div>
                          <div className="text-[10.5px] font-mono text-[#71717A]">
                            {m.id} · {m.category} · {m.vram_min_gb} GB min VRAM
                            {probe?.downloaded_models?.includes(m.id) ? ' · downloaded ✓' : ''}
                          </div>
                          <div className="text-[10.5px] font-mono text-[#52525B] break-all">
                            Destination: {modelDest(m.id)}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        {tooBig && (
                          <span className="inline-flex items-center gap-1 text-[10px] text-[#E5A03B]">
                            <AlertTriangle className="w-3 h-3" /> GPU below min
                          </span>
                        )}
                        <span className="text-[12px] font-mono text-[#ECECEF]">{m.size_gb} GB</span>
                        <button
                          type="button"
                          title={`Remove ${m.id} checkpoint`}
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            askConfirm(
                              `Remove ${m.id}?`,
                              `Deletes the checkpoint folder ${modelDest(m.id)} (and the older ${joinPath(checkpointsRoot, m.category, m.id)} layout if present).`,
                              { kind: 'remove_model', model_id: m.id, category: m.category },
                              'This permanently removes the checkpoint files. You will need to download them again to use this model.'
                            );
                          }}
                          className="p-1.5 rounded-md text-[#71717A] hover:text-[#FCA5A5] hover:bg-[#E5484D]/15"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </label>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-white/[0.07]">
                <div className="text-xs text-[#A1A1AA]">
                  <div className="text-[10.5px] font-mono text-[#67CE9A] mb-1 break-all">
                    Download destination folder: {checkpointsRoot}
                  </div>
                  Selected: <span className="font-mono text-white">{Object.values(selectedModels).filter(Boolean).length}</span> model(s) ·{' '}
                  <span className="font-mono text-white">{selectedTotalGb.toFixed(1)} GB</span>
                  <div className="text-[10.5px] font-mono text-[#71717A] mt-1">
                    Free on checkpoints drive: {formatDiskSpace(checkpointsDisk)}
                    {!checkpointsOnInstallDrive && <> · Install drive: {formatDiskSpace(installDisk)}</>}
                  </div>
                  {downloadSpaceWarning && (
                    <div className="mt-1 text-[#E5484D]">⚠ {downloadSpaceWarning}</div>
                  )}
                </div>
                <button
                  type="button"
                  disabled={Boolean(busy) || selectedTotalGb === 0}
                  onClick={() => {
                    const chosen = downloadableModels.filter((m) => selectedModels[m.id]);
                    askConfirm(
                      `Download ${chosen.length} model(s)?`,
                      `${chosen
                        .map((m) => `${m.id} (${m.size_gb} GB) -> ${modelDest(m.id)}`)
                        .join('; ')}. Total ${selectedTotalGb.toFixed(1)} GB from ${SOURCE_LABELS[downloadSource]}.${
                        chosen.some((m) => m.category === 'dit')
                          ? ` Shared main-model files also go into ${checkpointsRoot} itself.`
                          : ''
                      } Live download progress appears in the log at the top of this page.`,
                      { kind: 'download_models', models: chosen },
                      downloadSpaceWarning
                        ? `⚠ ${downloadSpaceWarning} The download will likely fail partway.`
                        : chosen.some((m) => probe?.hardware.vram_gb != null && probe.hardware.vram_gb < m.vram_min_gb)
                          ? 'At least one selected model requires more VRAM than detected on this machine. You can still download it, but loading it may fail.'
                          : 'You can cancel the active download at any time.'
                    );
                  }}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-md text-xs font-medium bg-[#F4F4F5] text-[#0A0A0B] hover:bg-white disabled:opacity-40"
                >
                  {busy === 'download_models' || busy === 'wizard:download_models' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                  Download selected
                </button>
              </div>
            </div>
          )}

          {/* 4. Service control */}
          {panel === 'service' && (
            <div className="space-y-4">
              <div>
                <h2 className="font-display text-lg font-semibold text-white">Local ACE-Step Service</h2>
                <p className="text-xs text-[#94949D] mt-1">
                  The Python FastAPI server binds to <code className="text-[#ECECEF]">127.0.0.1:8001</code>.
                  It is never started automatically — use the controls below.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={Boolean(busy) || Boolean(service?.running) || Boolean(service?.pid)}
                  onClick={() =>
                    askConfirm(
                      'Start local ACE-Step service?',
                      `${describeAction({ kind: 'start_service' })} and waits for /health.`,
                      { kind: 'start_service' },
                      'Model loading may consume several GB of RAM/VRAM. You can stop the service at any time.'
                    )
                  }
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-md text-xs font-medium bg-[#30A46C] text-[#06170E] hover:bg-[#3BB97B] disabled:opacity-40"
                >
                  <Play className="w-3.5 h-3.5 fill-current" /> Start service
                </button>
                <button
                  type="button"
                  disabled={Boolean(busy) || (!service?.running && !service?.pid)}
                  onClick={() =>
                    askConfirm(
                      'Stop local service?',
                      'Stops the whole ACE-Step process tree on 127.0.0.1:8001 (including any worker processes), so no orphan keeps the port or locks the .venv.',
                      { kind: 'stop_service' }
                    )
                  }
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-md text-xs font-medium bg-[#E5484D]/15 border border-[#E5484D]/40 text-[#FF9EA1] hover:bg-[#E5484D]/25 disabled:opacity-40"
                >
                  <Square className="w-3.5 h-3.5 fill-current" /> Stop service
                </button>
                <button
                  type="button"
                  disabled={Boolean(busy) || (!service?.running && !service?.pid)}
                  onClick={() =>
                    askConfirm(
                      'Restart service?',
                      'Stops the whole ACE-Step process tree, then starts it again and waits for /health.',
                      { kind: 'restart_service' }
                    )
                  }
                  className="inline-flex items-center gap-2 px-3 py-2 rounded-md text-xs bg-[#1B1B1E] border border-white/[0.1] text-[#ECECEF] disabled:opacity-40"
                >
                  <RefreshCw className="w-3.5 h-3.5" /> Restart
                </button>
                <button
                  type="button"
                  onClick={() => void onTestApiConnection()}
                  className="inline-flex items-center gap-2 px-3 py-2 rounded-md text-xs bg-[#1B1B1E] border border-white/[0.1] text-[#ECECEF]"
                >
                  <Activity className="w-3.5 h-3.5" /> Test /health
                </button>
              </div>
              <div className="p-3 rounded-md bg-[#0F0F11] border border-white/[0.07] text-[11.5px] font-mono text-[#A1A1AA] break-all">
                <div>Status: <span className="text-white">{service?.state ?? 'unknown'}</span> · PID: {service?.pid ?? '—'} · Started by app: {service?.started_by_app ? 'yes' : 'no'}</div>
                <div className="mt-1 whitespace-pre-wrap">{service?.message ?? 'No activity yet.'}</div>
                <div className="mt-2 text-[10.5px] text-[#71717A]">
                  Command: {venvPython} -m acestep.api_server --no-init --host 127.0.0.1 --port 8001
                  <br />
                  Working folder: {aceDir} · Checkpoints: {checkpointsRoot}
                  <br />
                  Log file: {logFilePath}
                </div>
              </div>
              <div>
                <div className="text-[10px] font-mono uppercase tracking-wider text-[#71717A] mb-2">
                  Live service &amp; action log ({logFilePath})
                </div>
                <LiveLog logs={logs} />
              </div>
            </div>
          )}

          {/* 5. Model loading */}
          {panel === 'models' && (
            <div className="space-y-4">
              <div>
                <h2 className="font-display text-lg font-semibold text-white">Model Initialization</h2>
                <p className="text-xs text-[#94949D] mt-1">
                  Calls <code className="text-[#ECECEF]">/v1/init</code> to load or switch DiT/LM
                  weights in the running service, with your explicit confirmation.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-mono text-[#71717A] mb-1">Slot (1–3)</label>
                  <select
                    value={initSlot}
                    onChange={(e) => setInitSlot(Number(e.target.value))}
                    className="w-full bg-[#0F0F11] border border-white/[0.1] rounded-md px-3 py-2 text-xs text-[#ECECEF]"
                  >
                    <option value={1}>Slot 1 (default)</option>
                    <option value={2}>Slot 2 (needs ACESTEP_CONFIG_PATH2)</option>
                    <option value={3}>Slot 3 (needs ACESTEP_CONFIG_PATH3)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-mono text-[#71717A] mb-1">DiT model (blank = current)</label>
                  <select
                    value={initModel}
                    onChange={(e) => setInitModel(e.target.value)}
                    className="w-full bg-[#0F0F11] border border-white/[0.1] rounded-md px-3 py-2 text-xs text-[#ECECEF]"
                  >
                    <option value="">Keep current</option>
                    {ACE_MODELS.filter((m) => m.category === 'dit' || m.category === 'dit-xl').map((m) => {
                      const tooBig =
                        probe?.hardware.vram_gb != null && probe.hardware.vram_gb < m.vramMinGb;
                      return (
                        <option key={m.id} value={m.id} disabled={tooBig}>
                          {m.id} ({m.sizeGb} GB{tooBig ? `, needs ${m.vramMinGb} GB VRAM` : ''})
                        </option>
                      );
                    })}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-mono text-[#71717A] mb-1">5Hz LM model</label>
                  <select
                    value={initLmModel}
                    onChange={(e) => setInitLmModel(e.target.value)}
                    className="w-full bg-[#0F0F11] border border-white/[0.1] rounded-md px-3 py-2 text-xs text-[#ECECEF]"
                  >
                    {['acestep-5Hz-lm-0.6B', 'acestep-5Hz-lm-1.7B', 'acestep-5Hz-lm-4B'].map((id) => {
                      const allowed = !caps || caps.availableLmModels.includes(id);
                      return (
                        <option key={id} value={id} disabled={!allowed}>
                          {id}
                          {allowed ? '' : ` (over ${caps?.tier} cap)`}
                        </option>
                      );
                    })}
                  </select>
                </div>
                <div className="flex items-end pb-2">
                  <label className="flex items-center gap-2 text-xs text-[#ECECEF]">
                    <input
                      type="checkbox"
                      checked={initLlm}
                      onChange={(e) => setInitLlm(e.target.checked)}
                      className="accent-[#F4F4F5] w-4 h-4"
                    />
                    Also initialize 5Hz LM (<code>thinking</code>, sample, format)
                  </label>
                </div>
              </div>
              <div className="p-3 rounded-md bg-[#0F0F11] border border-white/[0.07] text-[11px] font-mono text-[#A1A1AA] break-all space-y-1">
                <div>
                  DiT source on disk:{' '}
                  <span className="text-[#ECECEF]">
                    {initModel ? modelDest(initModel) : `${checkpointsRoot} (keep current model)`}
                  </span>
                  {initModel
                    ? probe?.downloaded_models?.includes(initModel)
                      ? ' — downloaded ✓'
                      : ' — NOT downloaded yet (download it in Panel 3 first)'
                    : ''}
                </div>
                <div>
                  LM source on disk:{' '}
                  <span className="text-[#ECECEF]">
                    {initLlm ? modelDest(initLmModel) : 'LM init disabled'}
                  </span>
                  {initLlm
                    ? probe?.downloaded_models?.includes(initLmModel)
                      ? ' — downloaded ✓'
                      : ' — NOT downloaded yet (download it in Panel 3 first)'
                    : ''}
                </div>
                <div>
                  Service state: {service?.state ?? 'unknown'} · DiT initialized:{' '}
                  {healthState?.modelsInitialized == null
                    ? 'unknown (/health not answering)'
                    : healthState.modelsInitialized
                      ? 'yes'
                      : 'no'}{' '}
                  · LM initialized:{' '}
                  {healthState?.llmInitialized == null
                    ? 'unknown'
                    : healthState.llmInitialized
                      ? 'yes'
                      : 'no'}
                </div>
                <div>Load progress and errors appear in the live log at the top of this page and in {logFilePath}.</div>
              </div>
              <button
                type="button"
                disabled={Boolean(busy) || !service?.running}
                onClick={() =>
                  askConfirm(
                    'Load / switch model now?',
                    `${describeAction({
                      kind: 'init_model',
                      model: initModel || null,
                      slot: initSlot,
                      init_llm: initLlm,
                      lm_model_path: initLlm ? initLmModel : null,
                    })}. POST /v1/init { slot: ${initSlot}, model: ${initModel || 'current'}, init_llm: ${initLlm}, lm_model_path: ${initLlm ? initLmModel : 'null'} }`,
                    {
                      kind: 'init_model',
                      model: initModel || null,
                      slot: initSlot,
                      init_llm: initLlm,
                      lm_model_path: initLlm ? initLmModel : null,
                    },
                    'Loading weights can use significant RAM/VRAM. Check your GPU tier in Prerequisites first.'
                  )
                }
                className="inline-flex items-center gap-2 px-4 py-2 rounded-md text-xs font-medium bg-[#F4F4F5] text-[#0A0A0B] hover:bg-white disabled:opacity-40"
              >
                {busy === 'init_model' || busy === 'wizard:init_model' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Cpu className="w-3.5 h-3.5" />
                )}{' '}
                {busy === 'init_model' || busy === 'wizard:init_model'
                  ? 'Loading model...'
                  : 'Initialize model (explicit)'}
              </button>

              <div className="pt-3 border-t border-white/[0.07] space-y-2">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleHealth()}
                    className="px-3 py-1.5 rounded-md text-[11px] bg-[#1B1B1E] border border-white/[0.1] text-[#ECECEF]"
                  >
                    GET /health
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleStats()}
                    className="px-3 py-1.5 rounded-md text-[11px] bg-[#1B1B1E] border border-white/[0.1] text-[#ECECEF]"
                  >
                    GET /v1/stats
                  </button>
                </div>
                {healthInfo && (
                  <pre className="p-3 rounded-md bg-[#09090A] border border-white/[0.07] text-[11px] font-mono text-[#67CE9A] overflow-x-auto">
                    {JSON.stringify(healthInfo, null, 2)}
                  </pre>
                )}
                {statsInfo && (
                  <pre className="p-3 rounded-md bg-[#09090A] border border-white/[0.07] text-[11px] font-mono text-[#A1A1AA] overflow-x-auto">
                    {JSON.stringify(statsInfo, null, 2)}
                  </pre>
                )}
              </div>
            </div>
          )}

          {/* 6. Diagnostics */}
          {panel === 'diagnostics' && (
            <div className="space-y-4">
              <div>
                <h2 className="font-display text-lg font-semibold text-white">System Self-Check</h2>
                <p className="text-xs text-[#94949D] mt-1">
                  Verifies GPU tier, reachability, port availability, and disk space — all read-only
                  except the source reachability probe (no downloads).
                </p>
              </div>
              <button
                type="button"
                disabled={Boolean(busy)}
                onClick={() => void handleDiagnostics()}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-md text-xs font-medium bg-[#F4F4F5] text-[#0A0A0B] hover:bg-white disabled:opacity-40"
              >
                {busy === 'diagnostics' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Activity className="w-3.5 h-3.5" />}
                Run self-check
              </button>
              {diagResult && (
                <div className="divide-y divide-white/[0.07] rounded-md border border-white/[0.08]">
                  {Object.entries(diagResult).map(([k, v]) => (
                    <div key={k} className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs">
                      <span className="text-[#94949D]">{k}</span>
                      <span className="font-mono text-[#ECECEF] text-right">{v}</span>
                    </div>
                  ))}
                </div>
              )}
              <div className="pt-3 border-t border-white/[0.07] space-y-2">
                <div className="text-[11px] font-medium text-[#ECECEF]">Optional API endpoint (future use)</div>
                <div className="flex gap-2">
                  <input
                    value={customUrl}
                    onChange={(e) => setCustomUrl(e.target.value)}
                    placeholder="http://127.0.0.1:8001"
                    className="flex-1 bg-[#0F0F11] border border-white/[0.1] rounded-md px-3 py-1.5 text-xs font-mono text-[#ECECEF]"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      onUpdateApiConfig({ baseUrl: customUrl });
                      onNotify(`API base URL set to ${customUrl}`);
                    }}
                    className="px-3 py-1.5 rounded-md text-xs bg-[#1B1B1E] border border-white/[0.1] text-[#ECECEF]"
                  >
                    Apply
                  </button>
                </div>
                <p className="text-[10.5px] text-[#71717A]">
                  Default is local loopback. Remote endpoints are not enabled by default.
                </p>
              </div>
              <div className="flex items-center gap-2 text-[10.5px] text-[#71717A]">
                <HardDrive className="w-3.5 h-3.5 shrink-0" />{' '}
                <span className="break-all">
                  All actions stream into the live log at the top of this page and are recorded in{' '}
                  {logFilePath}.
                </span>
              </div>
            </div>
          )}
        </div>
      </div>

      {confirmPrepare && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4" onClick={() => setConfirmPrepare(false)}>
          <div className="w-full max-w-lg rounded-lg bg-[#18181B] border border-white/[0.14] p-5 space-y-4 shadow-2xl max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center gap-2 text-[#F4F4F5]">
              <Wand2 className="w-5 h-5 text-[#67CE9A]" />
              <h3 className="font-display text-base font-semibold">Prepare / repair everything?</h3>
            </div>
            {preparePlan.actions.length === 0 ? (
              <p className="text-[12.5px] text-[#D4D4D8]">
                Every step already looks healthy. Running Prepare again only
                re-verifies (environment import check, models on disk,
                /health) and repairs anything that broke since — healthy
                steps are skipped, nothing is recreated or re-downloaded.
              </p>
            ) : (
              <ol className="list-decimal pl-5 space-y-1.5 text-[12.5px] text-[#D4D4D8] break-all">
                {preparePlan.actions.map((a, i) => (
                  <li key={i}>{describePrepareAction(a)}</li>
                ))}
              </ol>
            )}
            <div className="p-3 rounded-md bg-[#E5A03B]/10 border border-[#E5A03B]/30 text-[11.5px] text-[#F0C07A]">
              Everything stays inside your chosen install folder. Steps run in order and stop on
              the first failure; you can cancel at any time. Nothing is downloaded or installed without your permission.
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setConfirmPrepare(false)} className="px-4 py-2 rounded-md text-xs bg-[#222226] border border-white/[0.1] text-[#ECECEF]">
                Cancel
              </button>
              <button type="button" onClick={() => void runPrepareEverything()} className="px-4 py-2 rounded-md text-xs font-medium bg-[#F4F4F5] text-[#0A0A0B] hover:bg-white">
                Confirm &amp; run
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Explicit Confirmation Dialog */}
      {confirmAction && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4" onClick={() => setConfirmAction(null)}>
          <div
            className="w-full max-w-lg rounded-lg bg-[#18181B] border border-white/[0.14] p-5 space-y-4 shadow-2xl max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2 text-[#F4F4F5]">
              <AlertTriangle className="w-5 h-5 text-[#E5A03B]" />
              <h3 className="font-display text-base font-semibold">{confirmAction.title}</h3>
            </div>
            <p className="text-[13px] text-[#D4D4D8] break-all whitespace-pre-wrap">{confirmAction.detail}</p>
            {confirmAction.warning && (
              <div className="p-3 rounded-md bg-[#E5A03B]/10 border border-[#E5A03B]/30 text-[11.5px] text-[#F0C07A]">
                {confirmAction.warning}
              </div>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setConfirmAction(null)}
                className="px-4 py-2 rounded-md text-xs bg-[#222226] border border-white/[0.1] text-[#ECECEF]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void execute(confirmAction.action, confirmAction.action.kind)}
                className="px-4 py-2 rounded-md text-xs font-medium bg-[#F4F4F5] text-[#0A0A0B] hover:bg-white"
              >
                Confirm &amp; run
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
