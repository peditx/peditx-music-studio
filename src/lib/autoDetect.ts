/**
 * Auto-detection policy (pure, unit-tested).
 *
 * Root cause of "must press Re-detect after install": the first probe ran
 * exactly once on mount inside Promise.all — if that single IPC call failed
 * or raced the desktop runtime becoming ready (common on first launch right
 * after install, while WebView2/antivirus warm up), the rejection discarded
 * every result, probe stayed null forever, and the poller only refreshed
 * service+logs, never the probe. Only the manual Re-detect button re-ran it.
 *
 * Fix: detection is automatic and self-healing — retry with backoff until a
 * real probe lands, refresh on window focus, and keep a slow periodic
 * refresh so GPU/venv/models/disk never go stale. Manual Re-detect remains
 * only as an instant refresh.
 */
export const AUTO_DETECT_RETRY_MS = [0, 800, 2000, 4000, 8000, 15000] as const;
export const AUTO_DETECT_PERIODIC_MS = 20000;

export function autoDetectDelayMs(attempt: number): number {
  return AUTO_DETECT_RETRY_MS[Math.min(attempt, AUTO_DETECT_RETRY_MS.length - 1)];
}

/** Keep retrying while we have no probe at all; once detected, periodic only. */
export function shouldRetryDetect(hasProbe: boolean, attempt: number): boolean {
  return !hasProbe && attempt < 60;
}

export type DetectPhase = 'detecting' | 'ready' | 'unavailable';

export function detectPhase(hasProbe: boolean, desktopRuntime: boolean | null): DetectPhase {
  if (hasProbe) return 'ready';
  if (desktopRuntime === false) return 'unavailable';
  return 'detecting';
}

export function detectStatusLine(phase: DetectPhase, attempt: number): string {
  if (phase === 'ready') return 'Detected automatically from your machine.';
  if (phase === 'unavailable') return 'Browser preview — open the desktop app for hardware detection.';
  return attempt > 1
    ? 'Detecting your GPU, Python environment, models and disk automatically… (retrying, no action needed)'
    : 'Detecting your GPU, Python environment, models and disk automatically…';
}
