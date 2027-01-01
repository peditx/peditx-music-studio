/**
 * Engine auto-start policy + launch sequence (pure decision, injected I/O).
 *
 * Why the service/model did not start themselves: app boot only probed
 * hardware and checked /health; starting the ACE-Step process and loading
 * the selected model lived exclusively behind Setup's manual Prepare /
 * Start / Load buttons. A prepared install therefore sat idle until the
 * user went hunting in Setup.
 *
 * Contract now: on launch (and when the selected model changes), if the
 * venv + dependencies + selected model are already on disk, the engine
 * starts itself and loads the model, with visible status at every step.
 * Nothing is ever downloaded or installed automatically — a missing
 * piece stops at one clear "Prepare" step. GPU caps are respected: a
 * model/LM above the card's tier is never auto-loaded.
 */

export type EnginePhase =
  | 'checking'
  | 'needs_prepare'
  | 'starting_engine'
  | 'waiting_health'
  | 'loading_model'
  | 'ready'
  | 'error'
  | 'unavailable';

export interface EngineStatus {
  phase: EnginePhase;
  /** Plain-English line shown everywhere (sidebar, top bar, banner). */
  message: string;
  detail?: string;
  attempt?: number;
}

export interface AutoStartSnapshot {
  desktop: boolean;
  venvHealth: 'missing' | 'healthy' | 'broken' | null;
  venvError?: string | null;
  depsInstalled: boolean | null;
  downloadedModelIds: string[];
  ditModelId: string;
  /** LM to load, or null when the tier allows no LM / thinking is off. */
  lmModelId: string | null;
  serviceRunning: boolean;
  serviceState: string | null;
  servicePid: number | null;
  healthReachable: boolean | null;
  modelsInitialized: boolean | null;
  llmInitialized: boolean | null;
  foreignPortOwner?: { pid: number; processName: string | null; port: number } | null;
  /** Caps: known VRAM and the selected DiT minimum; null VRAM = unknown. */
  vramGb: number | null;
  ditVramMinGb: number;
  /** False when the LM is above this card's tier (caps). */
  lmAllowed: boolean;
  suspended?: boolean;
}

export type AutoStartDecision =
  | { kind: 'unavailable'; reason: string }
  | { kind: 'needs_prepare'; reason: string }
  | { kind: 'blocked'; reason: string }
  | { kind: 'ready' }
  | { kind: 'start_then_load' }
  | { kind: 'restart_then_load' }
  | { kind: 'wait_then_load' }
  | { kind: 'load_only' };

export function decideAutoStart(s: AutoStartSnapshot): AutoStartDecision {
  if (!s.desktop) {
    return { kind: 'unavailable', reason: 'Engine auto-start runs in the desktop app.' };
  }
  if (s.suspended) {
    return { kind: 'blocked', reason: 'Music engine is suspended while RVC owns the GPU.' };
  }
  // Caps first: never auto-load what the card cannot hold.
  if (s.vramGb != null && s.vramGb < s.ditVramMinGb) {
    return {
      kind: 'needs_prepare',
      reason: `${s.ditModelId} needs at least ${s.ditVramMinGb} GB VRAM; this GPU has ${s.vramGb.toFixed(1)} GB. Pick a smaller model in Models — nothing was started.`,
    };
  }
  if (s.lmModelId && !s.lmAllowed) {
    return {
      kind: 'needs_prepare',
      reason: `${s.lmModelId} is above this GPU's tier cap. Pick the recommended LM in Models — nothing was started.`,
    };
  }
  // Prepared check: venv + deps + selected models already on disk.
  // Anything missing = one clear Prepare step, never a silent download.
  if (s.venvHealth !== 'healthy') {
    return {
      kind: 'needs_prepare',
      reason:
        s.venvHealth === 'broken'
          ? `The Python environment is broken${s.venvError ? `: ${s.venvError}` : ''}. Press Prepare in Setup to repair it — nothing is installed automatically.`
          : 'The Python environment is not prepared yet. Press Prepare in Setup once — after that the engine starts itself.',
    };
  }
  if (s.depsInstalled !== true) {
    return {
      kind: 'needs_prepare',
      reason: 'Python dependencies are not installed yet. Press Prepare in Setup once — nothing is installed automatically.',
    };
  }
  const have = new Set(s.downloadedModelIds);
  const missing = [s.ditModelId, ...(s.lmModelId ? [s.lmModelId] : [])].filter(
    (id) => !have.has(id)
  );
  if (missing.length) {
    return {
      kind: 'needs_prepare',
      reason: `Model not downloaded yet: ${missing.join(', ')}. Press Prepare in Setup to download it — models are never downloaded automatically.`,
    };
  }
  if (s.foreignPortOwner && !s.serviceRunning && s.healthReachable !== true) {
    const o = s.foreignPortOwner;
    return {
      kind: 'blocked',
      reason: `Port ${o.port} is used by ${o.processName || 'another program'} (PID ${o.pid}). Close it, then press Retry — the app will not kill another program.`,
    };
  }

  const serviceOk = s.serviceRunning && s.healthReachable === true;
  const initOk =
    serviceOk &&
    s.modelsInitialized === true &&
    (!s.lmModelId || s.llmInitialized === true);
  if (initOk) return { kind: 'ready' };
  if (serviceOk) return { kind: 'load_only' };
  if (s.servicePid && s.serviceState === 'error') return { kind: 'restart_then_load' };
  if (s.servicePid || s.serviceState === 'starting') return { kind: 'wait_then_load' };
  return { kind: 'start_then_load' };
}

export const AUTO_START_RETRY_MS = [0, 2000, 5000, 10000] as const;
export const AUTO_START_MAX_ATTEMPTS = AUTO_START_RETRY_MS.length;

export function autoStartDelayMs(attempt: number): number {
  return AUTO_START_RETRY_MS[Math.min(attempt, AUTO_START_RETRY_MS.length - 1)];
}

export interface HealthFacts {
  reachable: boolean;
  modelsInitialized: boolean | null;
  llmInitialized: boolean | null;
}

export interface AutoStartDeps {
  probe: () => Promise<Omit<
    AutoStartSnapshot,
    'serviceRunning' | 'serviceState' | 'servicePid' | 'healthReachable' | 'modelsInitialized' | 'llmInitialized'
  > | null>;
  serviceStatus: () => Promise<{ running: boolean; state: string | null; pid: number | null } | null>;
  health: () => Promise<HealthFacts>;
  runCommand: (
    action:
      | { kind: 'start_service' }
      | { kind: 'restart_service' }
      | { kind: 'init_model'; model: string; slot: number; init_llm: boolean; lm_model_path: string | null }
  ) => Promise<{ ok: boolean; message: string }>;
  sleep: (ms: number) => Promise<void>;
  onStatus: (status: EngineStatus) => void;
  /** Health polls while waiting (default 40 × 3s = 2 min, matches Rust). */
  healthPolls?: number;
  healthPollMs?: number;
}

/**
 * One launch sequence with retry/backoff. Returns the final status.
 * Retries re-probe from scratch (the world may have changed); a
 * needs_prepare/blocked verdict is final for this launch — retrying
 * cannot download or install anything, by design.
 */
export async function runEngineAutoStart(deps: AutoStartDeps): Promise<EngineStatus> {
  let lastError = 'Engine did not start.';
  for (let attempt = 0; attempt < AUTO_START_MAX_ATTEMPTS; attempt++) {
    if (attempt > 0) {
      deps.onStatus({
        phase: 'checking',
        message: `Retrying engine start (attempt ${attempt + 1} of ${AUTO_START_MAX_ATTEMPTS})…`,
        attempt: attempt + 1,
      });
      await deps.sleep(autoStartDelayMs(attempt));
    } else {
      deps.onStatus({ phase: 'checking', message: 'Checking engine…', attempt: 1 });
    }
    try {
      const base = await deps.probe();
      if (!base) throw new Error('Could not read the install state yet.');
      const svc = await deps.serviceStatus();
      const health = await deps.health();
      const snapshot: AutoStartSnapshot = {
        ...base,
        serviceRunning: Boolean(svc?.running),
        serviceState: svc?.state ?? null,
        servicePid: svc?.pid ?? null,
        healthReachable: health.reachable,
        modelsInitialized: health.modelsInitialized,
        llmInitialized: health.llmInitialized,
      };
      const decision = decideAutoStart(snapshot);
      if (decision.kind === 'unavailable') {
        const st: EngineStatus = { phase: 'unavailable', message: decision.reason };
        deps.onStatus(st);
        return st;
      }
      if (decision.kind === 'needs_prepare') {
        const st: EngineStatus = { phase: 'needs_prepare', message: 'One Prepare step needed', detail: decision.reason };
        deps.onStatus(st);
        return st;
      }
      if (decision.kind === 'blocked') {
        const st: EngineStatus = { phase: 'error', message: 'Engine cannot start yet', detail: decision.reason };
        deps.onStatus(st);
        return st;
      }
      if (decision.kind === 'ready') {
        const st: EngineStatus = { phase: 'ready', message: `Ready — ${base.ditModelId} loaded` };
        deps.onStatus(st);
        return st;
      }

      if (decision.kind === 'start_then_load' || decision.kind === 'restart_then_load') {
        deps.onStatus({
          phase: 'starting_engine',
          message: 'Starting engine…',
          detail: 'ACE-Step service is starting by itself; no window will pop up.',
          attempt: attempt + 1,
        });
        const res = await deps.runCommand({
          kind: decision.kind === 'restart_then_load' ? 'restart_service' : 'start_service',
        });
        if (!res.ok) throw new Error(res.message || 'Engine service failed to start.');
      }

      // Wait for /health (Rust start already waits, but a process that
      // was already starting, or a slow first boot, lands here).
      deps.onStatus({
        phase: 'waiting_health',
        message: 'Waiting for engine…',
        detail: 'Service process is up; waiting until it answers.',
        attempt: attempt + 1,
      });
      const polls = deps.healthPolls ?? 40;
      const pollMs = deps.healthPollMs ?? 3000;
      let h = await deps.health();
      for (let i = 0; i < polls && !h.reachable; i++) {
        await deps.sleep(pollMs);
        h = await deps.health();
      }
      if (!h.reachable) {
        throw new Error('Engine process started but never answered. Check Setup → live log, then press Retry.');
      }

      const initOk =
        h.modelsInitialized === true && (!base.lmModelId || h.llmInitialized === true);
      if (!initOk) {
        deps.onStatus({
          phase: 'loading_model',
          message: `Loading model ${base.ditModelId}…`,
          detail: base.lmModelId ? `Plus language planner ${base.lmModelId}. This can take a minute.` : 'This can take a minute.',
          attempt: attempt + 1,
        });
        const res = await deps.runCommand({
          kind: 'init_model',
          model: base.ditModelId,
          slot: 1,
          init_llm: Boolean(base.lmModelId),
          lm_model_path: base.lmModelId,
        });
        if (!res.ok) throw new Error(res.message || 'Model failed to load.');
        h = await deps.health();
        if (h.modelsInitialized !== true || (base.lmModelId && h.llmInitialized !== true)) {
          throw new Error('Model load finished but the engine does not confirm it is ready. Press Retry.');
        }
      }

      const st: EngineStatus = { phase: 'ready', message: `Ready — ${base.ditModelId} loaded` };
      deps.onStatus(st);
      return st;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      // Another backend operation (user Prepare/download) is not a
      // failure to retry against: report and let that finish.
      if (/already running/i.test(lastError)) {
        const st: EngineStatus = {
          phase: 'checking',
          message: 'Another setup step is running…',
          detail: 'Engine will be ready when it finishes; press Retry if it does not.',
        };
        deps.onStatus(st);
        return st;
      }
    }
  }
  const st: EngineStatus = {
    phase: 'error',
    message: 'Engine did not start',
    detail: `${lastError} Press Retry, or open Setup for the live log.`,
  };
  deps.onStatus(st);
  return st;
}

export function enginePhaseLabel(phase: EnginePhase): string {
  switch (phase) {
    case 'checking': return 'Checking…';
    case 'needs_prepare': return 'Prepare needed';
    case 'starting_engine': return 'Starting engine…';
    case 'waiting_health': return 'Waiting for engine…';
    case 'loading_model': return 'Loading model…';
    case 'ready': return 'Ready';
    case 'error': return 'Engine error';
    case 'unavailable': return 'Desktop only';
  }
}

export function engineBusy(phase: EnginePhase): boolean {
  return phase === 'checking' || phase === 'starting_engine' || phase === 'waiting_health' || phase === 'loading_model';
}
