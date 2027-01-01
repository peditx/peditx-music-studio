/**
 * Context-aware activation orchestration (pure state machine).
 *
 * The app itself knows where/what to activate; the user never manually
 * starts services or loads models:
 *   Create / Studio generation → engine + selected model
 *   Stems extract/lego/complete → Base model (switch + load if on disk)
 *   Training                   → training engine (same service)
 *   Poster                     → poster model only after music, off after
 *   My Voice                   → suspend music, isolated RVC
 *   Lyrics                     → Ferdowsi only when a Ferdowsi task runs
 *
 * Downloads/installs are never automatic: a missing piece yields one
 * clear Prepare step. VRAM owners are exclusive: exactly one heavy
 * owner at a time, freed when its context ends.
 */

export type ActivationContext =
  | 'create'
  | 'studio_generate'
  | 'stems_task'
  | 'training'
  | 'poster'
  | 'my_voice'
  | 'lyrics_ferdowsi'
  | 'idle';

export type VramOwner = 'none' | 'music' | 'training' | 'poster' | 'rvc' | 'ferdowsi';

export interface ActivationInput {
  context: ActivationContext;
  /** Stem task when context is stems_task. */
  stemTask?: 'extract' | 'lego' | 'complete' | 'repaint' | null;
  selectedModelId: string;
  selectedModelSupportsStems: boolean;
  baseModelId: string;
  baseDownloaded: boolean;
  selectedDownloaded: boolean;
  engineReady: boolean;
  musicJobRunning: boolean;
  posterModelDownloaded: boolean;
  ferdowsiDownloaded: boolean;
  rvcReady: boolean;
  currentOwner: VramOwner;
}

export type ActivationAction =
  | { kind: 'ensure_engine'; modelId: string; label: string }
  | { kind: 'switch_model'; modelId: string; label: string }
  | { kind: 'suspend_music'; label: string }
  | { kind: 'start_rvc'; label: string }
  | { kind: 'run_poster_ai'; shutdownAfter: true; label: string }
  | { kind: 'run_poster_template'; label: string }
  | { kind: 'run_ferdowsi'; shutdownAfter: true; label: string }
  | { kind: 'prepare'; reason: string; label: string }
  | { kind: 'wait'; reason: string; label: string }
  | { kind: 'none'; label: string };

export interface ActivationPlan {
  actions: ActivationAction[];
  /** VRAM owner once the plan completes. */
  ownerAfter: VramOwner;
  /** Status line the UI shows while/after activating. */
  status: string;
  /** True when the user must do the one Prepare step first. */
  needsPrepare: boolean;
}

const STEM_TASKS_NEEDING_BASE = new Set(['extract', 'lego', 'complete']);

export function planActivation(input: ActivationInput): ActivationPlan {
  switch (input.context) {
    case 'idle':
      return { actions: [{ kind: 'none', label: 'Idle' }], ownerAfter: input.currentOwner, status: 'Idle', needsPrepare: false };

    case 'create':
    case 'studio_generate': {
      if (!input.selectedDownloaded) {
        return {
          actions: [{ kind: 'prepare', reason: `${input.selectedModelId} is not downloaded yet.`, label: 'Prepare' }],
          ownerAfter: input.currentOwner,
          status: `One Prepare step: download ${input.selectedModelId} in Setup. Nothing downloads automatically.`,
          needsPrepare: true,
        };
      }
      return {
        actions: [{ kind: 'ensure_engine', modelId: input.selectedModelId, label: `Starting engine + ${input.selectedModelId}…` }],
        ownerAfter: 'music',
        status: input.engineReady ? `Ready — ${input.selectedModelId} loaded` : `Activating engine + ${input.selectedModelId}…`,
        needsPrepare: false,
      };
    }

    case 'stems_task': {
      const needsBase = input.stemTask ? STEM_TASKS_NEEDING_BASE.has(input.stemTask) : true;
      if (needsBase && !input.selectedModelSupportsStems) {
        if (!input.baseDownloaded) {
          return {
            actions: [{ kind: 'prepare', reason: `${input.stemTask} needs the Base model (${input.baseModelId}), which is not downloaded yet.`, label: 'Prepare' }],
            ownerAfter: input.currentOwner,
            status: `One Prepare step: download ${input.baseModelId} in Setup for stem tasks. Nothing downloads automatically.`,
            needsPrepare: true,
          };
        }
        // Base is on disk: the app switches and loads it by itself.
        return {
          actions: [
            { kind: 'switch_model', modelId: input.baseModelId, label: `Switching to Base model for ${input.stemTask}…` },
            { kind: 'ensure_engine', modelId: input.baseModelId, label: `Loading ${input.baseModelId}…` },
          ],
          ownerAfter: 'music',
          status: `Activating Base model for ${input.stemTask}…`,
          needsPrepare: false,
        };
      }
      return {
        actions: [{ kind: 'ensure_engine', modelId: input.selectedModelId, label: `Starting engine + ${input.selectedModelId}…` }],
        ownerAfter: 'music',
        status: `Activating engine for ${input.stemTask ?? 'stem task'}…`,
        needsPrepare: false,
      };
    }

    case 'training': {
      if (!input.selectedDownloaded) {
        return {
          actions: [{ kind: 'prepare', reason: 'Training needs the base model on disk first.', label: 'Prepare' }],
          ownerAfter: input.currentOwner,
          status: 'One Prepare step: download the model in Setup, then training activates itself.',
          needsPrepare: true,
        };
      }
      return {
        actions: [{ kind: 'ensure_engine', modelId: input.selectedModelId, label: 'Starting training engine…' }],
        ownerAfter: 'training',
        status: 'Activating training engine…',
        needsPrepare: false,
      };
    }

    case 'poster': {
      // Poster AI only after music, and it shuts down right after.
      if (input.musicJobRunning) {
        return {
          actions: [{ kind: 'wait', reason: 'Music is generating; poster starts after it finishes.', label: 'Poster queued after music' }],
          ownerAfter: 'music',
          status: 'Poster will start after the music finishes, then shut off.',
          needsPrepare: false,
        };
      }
      if (!input.posterModelDownloaded) {
        return {
          actions: [{ kind: 'run_poster_template', label: 'Making template poster (no GPU)…' }],
          ownerAfter: 'none',
          status: 'Template poster — poster AI model is never auto-downloaded.',
          needsPrepare: false,
        };
      }
      return {
        actions: [{ kind: 'run_poster_ai', shutdownAfter: true, label: 'Making poster, then shutting the image model off…' }],
        ownerAfter: 'none',
        status: 'Poster model active only for this image; VRAM freed after.',
        needsPrepare: false,
      };
    }

    case 'my_voice': {
      if (!input.rvcReady) {
        return {
          actions: [{ kind: 'prepare', reason: 'PeDitX RVC Studio is not set up yet.', label: 'Set up RVC' }],
          ownerAfter: input.currentOwner,
          status: 'One setup step: point My Voice at your PeDitX RVC Studio folder.',
          needsPrepare: true,
        };
      }
      return {
        actions: [
          { kind: 'suspend_music', label: 'Suspending music engine, freeing VRAM…' },
          { kind: 'start_rvc', label: 'Starting isolated RVC…' },
        ],
        ownerAfter: 'rvc',
        status: 'My Voice: music suspended, RVC owns the GPU in isolation.',
        needsPrepare: false,
      };
    }

    case 'lyrics_ferdowsi': {
      if (input.musicJobRunning) {
        return {
          actions: [{ kind: 'wait', reason: 'Music is generating; Ferdowsi waits so VRAM is never shared.', label: 'Ferdowsi queued' }],
          ownerAfter: 'music',
          status: 'Ferdowsi waits until music finishes.',
          needsPrepare: false,
        };
      }
      if (!input.ferdowsiDownloaded) {
        return {
          actions: [{ kind: 'prepare', reason: 'Ferdowsi model is not downloaded yet.', label: 'Prepare' }],
          ownerAfter: input.currentOwner,
          status: 'One Prepare step: download Ferdowsi in Lyrics Lab. It only runs when you use it.',
          needsPrepare: true,
        };
      }
      return {
        actions: [{ kind: 'run_ferdowsi', shutdownAfter: true, label: 'Ferdowsi is writing, then shutting down…' }],
        ownerAfter: 'none',
        status: 'Ferdowsi active only for this task; VRAM freed after.',
        needsPrepare: false,
      };
    }
  }
}

/** Route → context for passive activation on entering a place. */
export function contextForRoute(route: string): ActivationContext {
  switch (route) {
    case 'create': return 'create';
    case 'studio': return 'studio_generate';
    case 'training': return 'training';
    // Lyrics alone never starts Ferdowsi; only a Ferdowsi task does.
    case 'lyrics': return 'idle';
    default: return 'idle';
  }
}

/** Exclusive VRAM ownership transition guard. */
export function canTakeVram(current: VramOwner, next: VramOwner): boolean {
  if (next === 'none' || current === 'none' || current === next) return true;
  // Music/training share the same engine process; poster/RVC/Ferdowsi
  // must wait for (or suspend) the current owner, never share.
  return (current === 'music' && next === 'training') || (current === 'training' && next === 'music');
}
