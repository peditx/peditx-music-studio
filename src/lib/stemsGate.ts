// Pure gating decisions for Stems Studio: what is missing and the one
// clear next action. The view renders this; tests pin the decisions so a
// first-time user never hits a silent dead end again.

export type StemTaskKind = 'extract' | 'lego' | 'complete' | 'repaint';

export type StemsNextActionKind =
  | 'import_track'
  | 'generate_track'
  | 'start_backend'
  | 'download_base'
  | 'switch_base'
  | 'wait_job'
  | 'run_task';

export interface StemsGateInput {
  hasTrack: boolean;
  hasAudio: boolean;
  apiStatus: 'disconnected' | 'checking' | 'connected' | 'error';
  activeModelId: string;
  activeModelSupportsTask: boolean;
  baseDownloaded: boolean;
  jobRunning: boolean;
  task: StemTaskKind;
}

export interface StemsGate {
  ready: boolean;
  blockers: string[];
  nextAction: { kind: StemsNextActionKind; label: string };
}

export function evaluateStemsGate(input: StemsGateInput): StemsGate {
  const blockers: string[] = [];
  if (!input.hasTrack) {
    blockers.push('No track is selected yet. Import an audio file or generate a track first — Stems works on imported audio too, generation is not required.');
    return { ready: false, blockers, nextAction: { kind: 'import_track', label: 'Import audio file' } };
  }
  if (!input.hasAudio) {
    blockers.push('This track has no audio file yet, so there is nothing to extract or build on.');
    return { ready: false, blockers, nextAction: { kind: 'import_track', label: 'Import audio file' } };
  }
  if (input.jobRunning) {
    blockers.push('A GPU job is already running. Wait for it to finish, then run the next stem task.');
    return { ready: false, blockers, nextAction: { kind: 'wait_job', label: 'Job running…' } };
  }
  if (input.task !== 'repaint' && !input.activeModelSupportsTask) {
    blockers.push(
      `${input.task} needs a Base model; the active model (${input.activeModelId}) cannot do it. Turbo/SFT only generate and repaint.`
    );
    return input.baseDownloaded
      ? { ready: false, blockers, nextAction: { kind: 'switch_base', label: 'Switch to Base model' } }
      : { ready: false, blockers, nextAction: { kind: 'download_base', label: 'Download Base model' } };
  }
  if (input.apiStatus !== 'connected') {
    blockers.push('The local ACE-Step backend is not connected, so stem tasks cannot run yet. Editing, playback and export of existing stems still work.');
    return { ready: false, blockers, nextAction: { kind: 'start_backend', label: 'Start backend in Setup' } };
  }
  return {
    ready: true,
    blockers,
    nextAction: { kind: 'run_task', label: `Run ${input.task}` },
  };
}

/** Readiness for the whole studio (task-independent banner). */
export function stemsStudioSummary(input: Omit<StemsGateInput, 'task' | 'activeModelSupportsTask'> & {
  activeModelSupportsStems: boolean;
  realStemCount: number;
}): { headline: string; detail: string; nextAction: { kind: StemsNextActionKind; label: string } } {
  if (!input.hasTrack || !input.hasAudio) {
    const gate = evaluateStemsGate({ ...input, task: 'extract', activeModelSupportsTask: input.activeModelSupportsStems });
    return {
      headline: 'Start with a track',
      detail: gate.blockers[0],
      nextAction: gate.nextAction,
    };
  }
  const gate = evaluateStemsGate({ ...input, task: 'extract', activeModelSupportsTask: input.activeModelSupportsStems });
  if (!gate.ready) {
    return {
      headline: 'One step before stem tasks can run',
      detail: gate.blockers[0],
      nextAction: gate.nextAction,
    };
  }
  return {
    headline: input.realStemCount > 0 ? `${input.realStemCount} real stem(s) on this track` : 'Ready — no stems yet',
    detail:
      input.realStemCount > 0
        ? 'Extract, Lego, Complete and Repaint run here and land as lanes below. Playback, editing, mix and export work on the real stems.'
        : 'Extract isolates an instrument, Lego adds one, Complete builds a backing. Results land as lanes below; or import stem audio / edit the main track without the GPU.',
    nextAction: { kind: 'run_task', label: 'Extract vocals' },
  };
}
