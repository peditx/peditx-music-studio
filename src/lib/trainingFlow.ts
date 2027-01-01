/**
 * Guided Training flow (pure, unit-tested).
 *
 * Training was a disaster for a first-time user because every feature
 * (profiles, DNA, YouTube ingestion, TinyASR, evaluation, raw LoRA console)
 * was dumped on one page with no order and no "you are here / next step".
 * This derives the one clear path from real state:
 *   1 Choose identity -> 2 Add data -> 3 Review slices/coverage ->
 *   4 Train -> 5 Evaluate/promote -> 6 Use by name
 * Every step states its prerequisite and the single next action.
 */
export interface TrainingFlowState {
  hasProfile: boolean;
  profileName?: string;
  samples: number;
  minutes: number;
  readinessPercent: number;
  connected: boolean;
  isTraining: boolean;
  trained: boolean;
  hasEval: boolean;
  selectedForGeneration: boolean;
}

export interface TrainingStep {
  id: 1 | 2 | 3 | 4 | 5 | 6;
  title: string;
  state: 'done' | 'current' | 'blocked' | 'todo';
  detail: string;
  nextAction: string;
  anchor: string;
}

export function deriveTrainingFlow(s: TrainingFlowState): { steps: TrainingStep[]; current: TrainingStep } {
  const enoughData = s.samples > 0 && s.minutes >= 1;
  const reviewOk = enoughData && s.readinessPercent >= 40;
  const steps: TrainingStep[] = [
    {
      id: 1, title: 'Choose identity', anchor: 'training-step-1',
      state: s.hasProfile ? 'done' : 'current',
      detail: s.hasProfile ? `Profile “${s.profileName ?? ''}” — language, style, instrument or voice.` : 'Name what the model must learn: a language, a style, an instrument or a voice.',
      nextAction: s.hasProfile ? 'Identity chosen.' : 'Type a name, pick a type, press Create profile.',
    },
    {
      id: 2, title: 'Add data', anchor: 'training-step-2',
      state: !s.hasProfile ? 'todo' : enoughData ? 'done' : 'current',
      detail: enoughData ? `${s.samples} slice(s), ${s.minutes.toFixed(1)} minutes. Hours can keep being added.` : 'Add audio files, a folder, YouTube/video links, or record a take.',
      nextAction: enoughData ? 'Data added — more hours always help.' : 'Add files, a folder, paste YouTube links, or record.',
    },
    {
      id: 3, title: 'Review slices & coverage', anchor: 'training-step-3',
      state: !enoughData ? 'todo' : reviewOk ? 'done' : 'current',
      detail: enoughData ? `Readiness ${s.readinessPercent}%. Check captions/lyrics and the coverage gaps below.` : 'Slices, captions, lyrics alignment and coverage appear here after data is added.',
      nextAction: reviewOk ? 'Coverage is usable.' : 'Fix captions/lyrics and add what the coverage gaps ask for.',
    },
    {
      id: 4, title: 'Train', anchor: 'training-step-4',
      state: s.isTraining ? 'current' : s.trained ? 'done' : !reviewOk ? 'todo' : !s.connected ? 'blocked' : 'current',
      detail: s.isTraining ? 'Training is running — progress, loss and cancel are below.' : s.trained ? 'Trained. Retrain anytime after adding more data.' : !s.connected && reviewOk ? 'The local engine service is not connected yet.' : 'Preset is chosen from your GPU caps; rank/batch never exceed your card.',
      nextAction: s.isTraining ? 'Wait, or cancel — checkpoints are kept.' : !s.connected && reviewOk ? 'Open Setup, press Prepare / Start service, then come back — detection is automatic.' : 'Press Train profile.',
    },
    {
      id: 5, title: 'Evaluate & promote', anchor: 'training-step-5',
      state: s.hasEval ? 'done' : s.trained ? 'current' : 'todo',
      detail: s.hasEval ? 'Evaluation recorded; promotion gate passed or overridden by you.' : 'Generate the fixed-seed sample and tick what you hear; promote only if it beats the previous version.',
      nextAction: s.hasEval ? 'Evaluated.' : 'Run the fixed-seed evaluation checklist.',
    },
    {
      id: 6, title: 'Use by name', anchor: 'training-step-6',
      state: s.selectedForGeneration ? 'done' : s.trained ? 'current' : 'todo',
      detail: s.selectedForGeneration ? 'Active in generation — call it by name in Create and chat.' : 'Turn the profile on here, then call it by name when you make music.',
      nextAction: s.selectedForGeneration ? 'In use.' : 'Press “Use in generation”.',
    },
  ];
  const current = steps.find((x) => x.state === 'current' || x.state === 'blocked') ?? steps[5];
  return { steps, current };
}
