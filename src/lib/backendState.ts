/**
 * Backend chain state machine (pure logic, no I/O).
 *
 * One honest view of the whole chain
 *   Python → .venv → dependencies → model download → service process
 *   → /health → model init
 * derived only from probe facts, service status, /health, the live
 * operation and the last failure. Every step carries its exact path and,
 * when something is wrong, the exact error text — no fake "ready".
 *
 * The venv decision here mirrors the Rust `prepare_venv` repair logic:
 * a healthy venv is reused (never recreated over a live python.exe —
 * that was the Errno 13 permission-denied failure), a broken one is
 * renamed aside (never deleted) and recreated, and a locked one is a
 * clear, named blocker instead of a cryptic pip/venv error.
 */

export type BackendStepState =
  | 'not_started'
  | 'running'
  | 'healthy'
  | 'broken'
  | 'failed';

export const BACKEND_STATE_LABELS: Record<BackendStepState, string> = {
  not_started: 'Not started',
  running: 'Running',
  healthy: 'Healthy',
  broken: 'Broken',
  failed: 'Failed',
};

export type BackendStepId =
  | 'python'
  | 'venv'
  | 'dependencies'
  | 'models'
  | 'service'
  | 'health'
  | 'init';

export interface BackendStep {
  id: BackendStepId;
  label: string;
  state: BackendStepState;
  /** Exact on-disk path / endpoint this step owns. */
  path: string;
  detail: string;
  error: string | null;
}

// ---- venv classification + repair decision ----

export type VenvHealth = 'missing' | 'healthy' | 'broken';

export interface VenvFacts {
  dirExists: boolean;
  pythonExists: boolean;
  /** The venv python actually ran `--version` successfully (hidden console). */
  pythonRuns: boolean;
  /** e.g. "Python 3.11.9"; null when unknown / it did not run. */
  version: string | null;
  pyvenvCfgExists: boolean;
  /** Raw probe error text, when the version check itself failed. */
  probeError?: string | null;
}

export function parsePythonMinor(version: string | null): string | null {
  if (!version) return null;
  const m = version.match(/Python (\d+\.\d+)/);
  return m ? m[1] : null;
}

export function classifyVenv(facts: VenvFacts): { health: VenvHealth; error: string | null } {
  if (!facts.dirExists) return { health: 'missing', error: null };
  if (!facts.pythonExists) {
    return {
      health: 'broken',
      error: 'The .venv folder exists but its python executable is missing (half-created or half-deleted environment).',
    };
  }
  if (!facts.pythonRuns) {
    return {
      health: 'broken',
      error:
        facts.probeError ||
        'The .venv python executable exists but does not run (corrupt or locked environment).',
    };
  }
  const minor = parsePythonMinor(facts.version);
  if (minor !== '3.11' && minor !== '3.12') {
    return {
      health: 'broken',
      error: `The .venv python is ${facts.version || 'an unknown version'}; ACE-Step needs Python 3.11 or 3.12.`,
    };
  }
  if (!facts.pyvenvCfgExists) {
    return {
      health: 'broken',
      error: 'pyvenv.cfg is missing, so this folder is not a working virtual environment.',
    };
  }
  return { health: 'healthy', error: null };
}

export type VenvAction =
  | 'create'
  | 'reuse'
  | 'repair_rename_aside'
  | 'blocked_locked';

export interface VenvDecision {
  action: VenvAction;
  health: VenvHealth;
  reason: string;
}

/**
 * What Prepare must do with the venv. `renameLocked` is only known after
 * a rename attempt fails (a process still holds files open); the caller
 * then surfaces `blocked_locked` naming the path and what to close.
 */
export function decideVenvAction(
  facts: VenvFacts & { renameLocked?: boolean }
): VenvDecision {
  const { health, error } = classifyVenv(facts);
  if (health === 'missing') {
    return { action: 'create', health, reason: 'No .venv yet; create it, then install dependencies.' };
  }
  if (health === 'healthy') {
    return {
      action: 'reuse',
      health,
      reason:
        'Existing .venv python runs and is 3.11/3.12; keep it (never recreate over a live python.exe) and only verify/install dependencies.',
    };
  }
  if (facts.renameLocked) {
    return {
      action: 'blocked_locked',
      health,
      reason: `${error || 'The .venv is broken.'} It could not be moved aside because a process still holds its files open. Close any python.exe running from this .venv (the ACE-Step service, terminals, editors) and press Prepare again. Nothing was deleted.`,
    };
  }
  return {
    action: 'repair_rename_aside',
    health,
    reason: `${error || 'The .venv is broken.'} Stop our engine process from it, rename it aside (.venv.broken-<timestamp>, never deleted) and create a fresh one.`,
  };
}

// ---- whole-chain derivation ----

export interface PortOwnerInfo {
  pid: number;
  processName: string | null;
  executablePath: string | null;
  /** True when the listener is our own engine (venv python / acestep). */
  ours: boolean;
}

export interface BackendSnapshot {
  desktop: boolean;
  python: { found: boolean; version: string | null; path: string | null };
  venv: {
    health: VenvHealth;
    dir: string;
    pythonPath: string;
    version: string | null;
    error: string | null;
  };
  deps: {
    /** null = unknown (older probe). */
    installed: boolean | null;
    sitePackagesPath: string;
    requirementsPath: string;
  };
  models: {
    destinations: { id: string; path: string; downloaded: boolean }[];
    checkpointsDir: string;
  };
  service: {
    /** stopped | starting | running | error | unknown */
    state: string | null;
    pid: number | null;
    message: string | null;
    exitCode: number | null;
    port: number;
    /** null = not probed / nothing listening. */
    portOwner: PortOwnerInfo | null;
    portListening: boolean | null;
  };
  health: {
    reachable: boolean | null;
    modelsInitialized: boolean | null;
    llmInitialized: boolean | null;
    lmRequired: boolean;
  };
  /** Live operation kind (create_venv, download_models, start_service, init_model, ...). */
  runningOpKind: string | null;
  /** Last failed operation kind + full error text. */
  lastFailure: { kind: string; message: string } | null;
}

const OP_STEP: Record<string, BackendStepId> = {
  create_venv: 'venv',
  download_model: 'models',
  download_models: 'models',
  start_service: 'service',
  restart_service: 'service',
  stop_service: 'service',
  init_model: 'init',
};

export function deriveBackendSteps(s: BackendSnapshot): BackendStep[] {
  const runningStep = s.runningOpKind ? OP_STEP[s.runningOpKind] : undefined;
  const failureStep = s.lastFailure ? OP_STEP[s.lastFailure.kind] : undefined;
  const failureFor = (id: BackendStepId): string | null =>
    failureStep === id && s.lastFailure ? s.lastFailure.message : null;

  const steps: BackendStep[] = [];
  const push = (
    id: BackendStepId,
    label: string,
    state: BackendStepState,
    path: string,
    detail: string,
    error: string | null = null
  ) => {
    // A live operation on this step outranks every static reading; a
    // recorded failure outranks static readings unless the step has
    // since become healthy (then the failure is history, not state).
    let finalState = state;
    let finalError = error;
    if (runningStep === id) {
      finalState = 'running';
    } else if (state !== 'healthy' && failureFor(id)) {
      finalState = 'failed';
      finalError = failureFor(id);
    }
    steps.push({ id, label, state: finalState, path, detail, error: finalError });
  };

  if (!s.desktop) {
    const unknown = 'Unknown in the browser preview; open the desktop app to inspect this machine.';
    push('python', 'Python 3.11–3.12', 'not_started', s.python.path || '(not probed)', unknown);
    push('venv', 'Virtual environment (.venv)', 'not_started', s.venv.dir, unknown);
    push('dependencies', 'Python dependencies (pip)', 'not_started', s.deps.sitePackagesPath, unknown);
    push('models', 'Model download', 'not_started', s.models.checkpointsDir, unknown);
    push('service', 'ACE-Step service process', 'not_started', `127.0.0.1:${s.service.port}`, unknown);
    push('health', 'Service /health', 'not_started', `http://127.0.0.1:${s.service.port}/health`, unknown);
    push('init', 'Model loaded in service', 'not_started', s.models.checkpointsDir, unknown);
    return steps;
  }

  // 1 · system Python (only needed to create/repair the venv)
  push(
    'python',
    'Python 3.11–3.12',
    s.python.found ? 'healthy' : 'broken',
    s.python.path || '(not found on PATH)',
    s.python.found
      ? s.python.version || 'found'
      : 'Not found. Install Python 3.11/3.12 from python.org (py launcher + PATH); the Microsoft Store stub is not usable.',
    s.python.found ? null : 'Python 3.11 or 3.12 was not found on this machine.'
  );

  // 2 · venv
  push(
    'venv',
    'Virtual environment (.venv)',
    s.venv.health === 'healthy'
      ? 'healthy'
      : s.venv.health === 'broken'
        ? 'broken'
        : 'not_started',
    s.venv.dir,
    s.venv.health === 'healthy'
      ? `${s.venv.version || 'python runs'} · ${s.venv.pythonPath}`
      : s.venv.health === 'broken'
        ? 'Broken environment; Prepare renames it aside (never deletes) and recreates it.'
        : 'Not created yet; Prepare creates it inside the install folder.',
    s.venv.health === 'broken' ? s.venv.error : null
  );

  // 3 · dependencies
  const depsState: BackendStepState =
    s.deps.installed === true
      ? 'healthy'
      : s.venv.health === 'missing'
        ? 'not_started'
        : 'broken';
  push(
    'dependencies',
    'Python dependencies (pip)',
    depsState,
    s.deps.sitePackagesPath,
    s.deps.installed === true
      ? `torch + fastapi present (from ${s.deps.requirementsPath})`
      : s.deps.installed === false
        ? `Not installed yet; pip install -r ${s.deps.requirementsPath}`
        : 'Not verified yet; Prepare verifies by importing torch + fastapi.',
    depsState === 'broken' && s.deps.installed === false
      ? 'Dependencies are missing or incomplete in this .venv.'
      : null
  );

  // 4 · models on disk
  const missing = s.models.destinations.filter((d) => !d.downloaded);
  const modelsState: BackendStepState =
    s.models.destinations.length > 0 && missing.length === 0
      ? 'healthy'
      : missing.length === s.models.destinations.length
        ? 'not_started'
        : 'broken';
  push(
    'models',
    'Model download',
    modelsState,
    s.models.destinations.map((d) => d.path).join('  ·  ') || s.models.checkpointsDir,
    modelsState === 'healthy'
      ? s.models.destinations.map((d) => `${d.id} on disk`).join(', ')
      : `Missing: ${missing.map((d) => d.id).join(', ') || 'no model selected'}`,
    modelsState === 'broken'
      ? `Some selected models are not downloaded: ${missing.map((d) => d.id).join(', ')}`
      : null
  );

  // 5 · service process (Running is claimed only with /health, step 6)
  const svc = s.service;
  const owner = svc.portOwner;
  let serviceState: BackendStepState;
  let serviceDetail: string;
  let serviceError: string | null = null;
  if (svc.pid && svc.state === 'running' && s.health.reachable === true) {
    serviceState = 'healthy';
    serviceDetail = `PID ${svc.pid} on 127.0.0.1:${svc.port}, /health OK`;
  } else if (svc.pid && (svc.state === 'starting' || svc.state === 'running')) {
    serviceState = 'running';
    serviceDetail = `PID ${svc.pid} ${svc.state}, waiting for /health on 127.0.0.1:${svc.port}`;
  } else if (svc.pid) {
    serviceState = 'broken';
    serviceDetail = `PID ${svc.pid} exists but state is ${svc.state || 'unknown'}; Stop or Restart it.`;
    serviceError = svc.message;
  } else if (svc.state === 'error') {
    serviceState = 'failed';
    serviceDetail =
      svc.exitCode != null
        ? `Service exited with code ${svc.exitCode}.`
        : 'Service exited unexpectedly.';
    serviceError = svc.message;
  } else if (owner?.ours) {
    serviceState = 'broken';
    serviceDetail = `An ACE-Step process from this install (PID ${owner.pid}) is listening on port ${svc.port} but was not started by this app session (orphan). Prepare/Start stops it cleanly first.`;
    serviceError = `Orphan engine process PID ${owner.pid} (${owner.executablePath || owner.processName || 'python'}) holds port ${svc.port}.`;
  } else if (owner) {
    serviceState = 'broken';
    serviceDetail = `Port ${svc.port} is used by another program; the app will not kill it.`;
    serviceError = `Port ${svc.port} is already used by ${owner.processName || 'another program'} (PID ${owner.pid}${owner.executablePath ? `, ${owner.executablePath}` : ''}). Close that program, then start the service. The app will not kill another program's process.`;
  } else if (svc.portListening) {
    serviceState = 'broken';
    serviceDetail = `Something is listening on port ${svc.port} but its owner could not be identified.`;
    serviceError = `Port ${svc.port} is in use by an unidentified process. Close it, then start the service.`;
  } else {
    serviceState = 'not_started';
    serviceDetail = `Not running; binds 127.0.0.1:${svc.port} when started.`;
  }
  push(
    'service',
    'ACE-Step service process',
    serviceState,
    `${s.venv.pythonPath} -m acestep.api_server --port ${svc.port}`,
    serviceDetail,
    serviceError
  );

  // 6 · /health
  const healthState: BackendStepState =
    s.health.reachable === true
      ? 'healthy'
      : svc.pid || owner
        ? 'broken'
        : 'not_started';
  push(
    'health',
    'Service /health',
    healthState,
    `http://127.0.0.1:${svc.port}/health`,
    s.health.reachable === true
      ? 'Answering OK'
      : healthState === 'broken'
        ? 'A process holds the port but /health does not answer.'
        : 'Not checked / service not running.',
    healthState === 'broken' ? svc.message : null
  );

  // 7 · model init inside the service
  const initOk =
    s.health.reachable === true &&
    s.health.modelsInitialized === true &&
    (!s.health.lmRequired || s.health.llmInitialized === true);
  push(
    'init',
    'Model loaded in service',
    initOk ? 'healthy' : 'not_started',
    s.models.checkpointsDir,
    initOk
      ? `DiT${s.health.lmRequired ? ' + LM' : ''} initialized (confirmed by /health)`
      : s.health.reachable === true
        ? s.health.modelsInitialized === true
          ? 'DiT loaded, LM not initialized yet.'
          : 'Service is up; model not loaded yet (POST /v1/init).'
        : 'Needs the running service first.'
  );

  return steps;
}
