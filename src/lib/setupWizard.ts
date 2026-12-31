/**
 * Guided first-run setup derivation (pure logic, no I/O).
 *
 * Given one honest snapshot of the machine (probe + service + /health),
 * derive where the user is in the chain
 *   Python → .venv+deps → model download → service → model init → ready
 * and the exact ordered plan "Prepare everything" will run. Nothing here
 * executes anything: the wizard UI shows the plan, the user confirms,
 * then each step runs through the existing Setup machinery and stops
 * honestly on the first failure.
 */

export type SetupStepId =
  | 'python'
  | 'venv'
  | 'models'
  | 'service'
  | 'init'
  | 'ready';

export type SetupStepStatus = 'done' | 'current' | 'blocked' | 'pending' | 'unknown';

export interface SetupSnapshot {
  /** False in browser preview: native state cannot be read at all. */
  desktop: boolean;
  pythonFound: boolean;
  pythonVersion: string | null;
  venvExists: boolean;
  /** missing | healthy | broken when the probe reports it. */
  venvHealth?: 'missing' | 'healthy' | 'broken' | null;
  venvError?: string | null;
  /** null = unknown (older probe); treated as "verify by running install". */
  depsInstalled: boolean | null;
  /** Model ids found on disk in the checkpoints folder (disk truth). */
  downloadedModelIds: string[];
  serviceRunning: boolean;
  serviceState: string | null;
  /** Tracked service child pid, when one exists (even wedged/error). */
  servicePid?: number | null;
  /** Foreign program holding the engine port, when detected. */
  foreignPortOwner?: { pid: number; processName: string | null; port: number } | null;
  /** null = /health not checked yet or unreachable. */
  healthReachable: boolean | null;
  modelInitialized: boolean | null;
  llmInitialized: boolean | null;
  /** Free GB on the checkpoints drive (where models download), null = unknown. */
  diskFreeGb: number | null;
  /** Label of that drive, e.g. "E:", when known. */
  diskDriveLabel?: string | null;
}

export interface SetupSelection {
  ditModelId: string;
  ditSizeGb: number;
  lmModelId: string | null;
  lmSizeGb: number;
}

export interface SetupStep {
  id: SetupStepId;
  status: SetupStepStatus;
  /** Short factual detail, e.g. "Python 3.12.4" or "acestep-v15-turbo missing". */
  detail: string;
}

export type PrepareAction =
  | { kind: 'create_venv' }
  | { kind: 'restart_service' }
  | { kind: 'download_models'; modelIds: string[]; totalGb: number }
  | { kind: 'start_service' }
  | { kind: 'wait_health' }
  | { kind: 'init_model'; ditModelId: string; lmModelId: string | null };

export interface PreparePlan {
  /** Empty when already ready or hard-blocked. */
  actions: PrepareAction[];
  /** Hard blocker the app cannot fix itself (e.g. no Python). */
  blocker: string | null;
  /** Total GB that would be downloaded by this plan. */
  downloadGb: number;
  alreadyReady: boolean;
}

export function missingModels(
  snapshot: SetupSnapshot,
  selection: SetupSelection
): string[] {
  const have = new Set(snapshot.downloadedModelIds);
  const missing: string[] = [];
  if (!have.has(selection.ditModelId)) missing.push(selection.ditModelId);
  if (selection.lmModelId && !have.has(selection.lmModelId)) {
    missing.push(selection.lmModelId);
  }
  return missing;
}

export function deriveSetupSteps(
  snapshot: SetupSnapshot,
  selection: SetupSelection
): SetupStep[] {
  const missing = missingModels(snapshot, selection);
  const depsOk = snapshot.venvExists && snapshot.depsInstalled === true;
  const serviceOk = snapshot.serviceRunning && snapshot.healthReachable === true;
  const initOk =
    serviceOk &&
    snapshot.modelInitialized === true &&
    (selection.lmModelId === null || snapshot.llmInitialized === true);

  const done: Record<SetupStepId, boolean> = {
    python: snapshot.pythonFound,
    venv: depsOk,
    models: missing.length === 0,
    service: serviceOk,
    init: initOk,
    ready: initOk,
  };

  const details: Record<SetupStepId, string> = {
    python: snapshot.pythonFound
      ? snapshot.pythonVersion || 'found'
      : 'Python 3.11–3.12 not found',
    venv: snapshot.venvHealth === 'broken'
      ? `.venv broken${snapshot.venvError ? `: ${snapshot.venvError}` : ''} (Prepare renames it aside and recreates it)`
      : !snapshot.venvExists
        ? '.venv not created yet'
        : snapshot.depsInstalled === true
        ? '.venv + dependencies installed'
        : snapshot.depsInstalled === false
          ? '.venv exists, dependencies missing'
          : '.venv exists, dependencies unverified',
    models:
      missing.length === 0
        ? `${selection.ditModelId}${selection.lmModelId ? ` + ${selection.lmModelId}` : ''} on disk`
        : `missing: ${missing.join(', ')}`,
    service: serviceOk
      ? 'running, /health OK'
      : snapshot.serviceRunning
        ? `process ${snapshot.serviceState || 'starting'}, /health not answering yet`
        : 'not running',
    init: initOk
      ? 'DiT' + (selection.lmModelId ? ' + LM' : '') + ' initialized'
      : !serviceOk
        ? 'needs the running service'
        : snapshot.modelInitialized === true
          ? 'DiT loaded, LM not initialized'
          : 'model not loaded into the service yet',
    ready: initOk ? 'ready to generate' : 'not ready yet',
  };

  const order: SetupStepId[] = ['python', 'venv', 'models', 'service', 'init', 'ready'];
  const firstUndone = order.find((id) => !done[id]);
  return order.map((id) => {
    let status: SetupStepStatus;
    if (!snapshot.desktop) status = 'unknown';
    else if (done[id]) status = 'done';
    else if (id === firstUndone) status = id === 'python' ? 'blocked' : 'current';
    else status = 'pending';
    return { id, status, detail: details[id] };
  });
}

/** The step the user should look at next, or null when ready/unknown. */
export function nextSetupStep(steps: SetupStep[]): SetupStep | null {
  return steps.find((s) => s.status === 'current' || s.status === 'blocked') || null;
}

export function planPrepareEverything(
  snapshot: SetupSnapshot,
  selection: SetupSelection
): PreparePlan {
  if (!snapshot.desktop) {
    return {
      actions: [],
      blocker: 'Setup runs in the desktop app; the browser preview cannot inspect or change this machine.',
      downloadGb: 0,
      alreadyReady: false,
    };
  }
  if (!snapshot.pythonFound) {
    return {
      actions: [],
      blocker:
        'Python 3.11 or 3.12 was not found. Install it from python.org (tick "Add python.exe to PATH" and the py launcher), then re-check. The app never installs Python for you.',
      downloadGb: 0,
      alreadyReady: false,
    };
  }

  const missing = missingModels(snapshot, selection);
  const downloadGb =
    (missing.includes(selection.ditModelId) ? selection.ditSizeGb : 0) +
    (selection.lmModelId && missing.includes(selection.lmModelId)
      ? selection.lmSizeGb
      : 0);

  // Unknown/NaN/negative free space must neither block nor reassure.
  const diskFreeGb =
    snapshot.diskFreeGb != null &&
    Number.isFinite(snapshot.diskFreeGb) &&
    snapshot.diskFreeGb >= 0
      ? snapshot.diskFreeGb
      : null;
  if (diskFreeGb != null && downloadGb > 0 && downloadGb > diskFreeGb) {
    return {
      actions: [],
      blocker: `Selected models need ${downloadGb.toFixed(1)} GB but only ${diskFreeGb.toFixed(1)} GB is free on ${snapshot.diskDriveLabel ? `${snapshot.diskDriveLabel} ` : ''}(checkpoints drive). Free space or pick smaller models.`,
      downloadGb,
      alreadyReady: false,
    };
  }

  // A foreign program on the engine port is a hard blocker: Prepare
  // must name it, never kill it, and not download GBs only to fail at
  // service start. (Our own orphan is fine: Rust stops it cleanly.)
  if (snapshot.foreignPortOwner && !snapshot.serviceRunning) {
    const o = snapshot.foreignPortOwner;
    return {
      actions: [],
      blocker: `Port ${o.port} is already used by ${o.processName || 'another program'} (PID ${o.pid}). Close that program, then press Prepare again. The app will not kill another program's process.`,
      downloadGb,
      alreadyReady: false,
    };
  }

  const actions: PrepareAction[] = [];
  if (
    !snapshot.venvExists ||
    snapshot.venvHealth === 'broken' ||
    snapshot.depsInstalled !== true
  ) {
    actions.push({ kind: 'create_venv' });
  }
  if (missing.length) {
    actions.push({ kind: 'download_models', modelIds: missing, totalGb: downloadGb });
  }
  const serviceOk = snapshot.serviceRunning && snapshot.healthReachable === true;
  if (snapshot.servicePid && !serviceOk && snapshot.serviceState === 'error') {
    // Wedged/dead-but-tracked child: a plain start would be refused
    // ("process exists"); restart stops its tree first, then starts.
    actions.push({ kind: 'restart_service' });
  } else if (!snapshot.serviceRunning && !snapshot.servicePid) {
    actions.push({ kind: 'start_service' });
  }
  if (!serviceOk) actions.push({ kind: 'wait_health' });
  const initOk =
    serviceOk &&
    snapshot.modelInitialized === true &&
    (selection.lmModelId === null || snapshot.llmInitialized === true);
  if (!initOk) {
    // Init only ever runs after the download step above, so the engine's
    // ensure_model_downloaded path is never triggered into a surprise
    // multi-GB fetch: by then the checkpoints are already on disk.
    actions.push({
      kind: 'init_model',
      ditModelId: selection.ditModelId,
      lmModelId: selection.lmModelId,
    });
  }

  return {
    actions,
    blocker: null,
    downloadGb,
    alreadyReady: actions.length === 0,
  };
}
