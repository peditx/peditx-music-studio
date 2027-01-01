import type {
  AutomationEnvelope,
  AutomationParam,
  AutomationPoint,
  StemAutomation,
  StemTrack,
} from '../types/studio';

/**
 * Breakpoint automation envelopes (Phase 3) — pure logic shared by the
 * timeline UI, live playback, offline export and Stem Chat, so the curve
 * the user draws is exactly the curve that renders.
 *
 * Semantics (stated in the UI):
 * - Linear interpolation between points; the value holds before the
 *   first point and after the last point.
 * - gain / master gain values are multipliers (1 = unity, range 0..1.5)
 *   applied on top of the lane volume / master level.
 * - pan / send values are absolute and replace the static lane setting
 *   while the envelope is active.
 * - A bypassed or empty envelope renders the static value.
 */

export interface AutomationRange {
  min: number;
  max: number;
  /** Value a fresh envelope starts from (usually the static lane value). */
  defaultValue: number;
  label: string;
}

export const AUTOMATION_RANGES: Record<AutomationParam | 'masterGain', AutomationRange> = {
  gain: { min: 0, max: 1.5, defaultValue: 1, label: 'Gain' },
  pan: { min: -1, max: 1, defaultValue: 0, label: 'Pan' },
  reverbSend: { min: 0, max: 1, defaultValue: 0, label: 'Reverb Send' },
  delaySend: { min: 0, max: 1, defaultValue: 0, label: 'Delay Send' },
  sidechainAmount: { min: 0, max: 1, defaultValue: 0.8, label: 'Sidechain Amount' },
  masterGain: { min: 0, max: 1.5, defaultValue: 1, label: 'Master Gain' },
};

export const AUTOMATION_PARAMS: AutomationParam[] = ['gain', 'pan', 'reverbSend', 'delaySend', 'sidechainAmount'];

export function clampAutomationValue(
  param: AutomationParam | 'masterGain',
  value: number
): number {
  const range = AUTOMATION_RANGES[param];
  if (!Number.isFinite(value)) return range.defaultValue;
  return Math.max(range.min, Math.min(range.max, value));
}

let pointSeq = 0;
export function newAutomationPointId(): string {
  pointSeq += 1;
  return `auto-${Date.now()}-${pointSeq}-${Math.random().toString(36).slice(2, 7)}`;
}

/** Sorted, de-duplicated (same-time points keep the last), clamped copy. */
export function normalizeEnvelope(
  envelope: AutomationEnvelope | undefined,
  param: AutomationParam | 'masterGain'
): AutomationEnvelope {
  const points = (envelope?.points || [])
    .filter((p) => Number.isFinite(p.timeSec) && Number.isFinite(p.value))
    .map((p) => ({
      id: p.id || newAutomationPointId(),
      timeSec: Math.max(0, p.timeSec),
      value: clampAutomationValue(param, p.value),
      curve: p.curve,
    }))
    .sort((a, b) => a.timeSec - b.timeSec);
  const deduped: AutomationPoint[] = [];
  for (const point of points) {
    const last = deduped[deduped.length - 1];
    if (last && Math.abs(last.timeSec - point.timeSec) < 1e-6) {
      deduped[deduped.length - 1] = point;
    } else {
      deduped.push(point);
    }
  }
  return { bypass: Boolean(envelope?.bypass), points: deduped };
}

export function envelopeIsActive(envelope: AutomationEnvelope | undefined): boolean {
  return Boolean(envelope && !envelope.bypass && envelope.points.length > 0);
}

export function stemHasActiveAutomation(stem: StemTrack): boolean {
  if (!stem.automation) return false;
  return AUTOMATION_PARAMS.some((param) => envelopeIsActive(stem.automation?.[param]));
}

/**
 * Sample the envelope at a timeline second. Returns `fallback` when the
 * envelope is absent/bypassed/empty. Holds the first/last value outside
 * the point range; linear between points.
 */
export function sampleEnvelope(
  envelope: AutomationEnvelope | undefined,
  timeSec: number,
  fallback: number
): number {
  if (!envelopeIsActive(envelope)) return fallback;
  const points = [...envelope!.points].sort((a, b) => a.timeSec - b.timeSec);
  if (timeSec <= points[0].timeSec) return points[0].value;
  const last = points[points.length - 1];
  if (timeSec >= last.timeSec) return last.value;
  for (let i = 1; i < points.length; i += 1) {
    const b = points[i];
    if (timeSec <= b.timeSec) {
      const a = points[i - 1];
      const span = b.timeSec - a.timeSec;
      if (span <= 0) return b.value;
      const t = (timeSec - a.timeSec) / span;
      return a.value + (b.value - a.value) * curveShape(a.curve, t);
    }
  }
  return last.value;
}

/** Segment curve shapes between automation points. */
export function curveShape(curve: AutomationPoint['curve'], t: number): number {
  const x = Math.max(0, Math.min(1, t));
  switch (curve) {
    case 'step':
      return x >= 1 ? 1 : 0;
    case 'smooth':
      return x * x * (3 - 2 * x);
    case 'exp':
      return (Math.exp(3 * x) - 1) / (Math.exp(3) - 1);
    default:
      return x;
  }
}

/** Add a point (replacing any point at ~the same time). Undoable upstream. */
export function addAutomationPoint(
  envelope: AutomationEnvelope | undefined,
  param: AutomationParam | 'masterGain',
  timeSec: number,
  value: number
): AutomationEnvelope {
  const base = normalizeEnvelope(envelope, param);
  const point: AutomationPoint = {
    id: newAutomationPointId(),
    timeSec: Math.max(0, timeSec),
    value: clampAutomationValue(param, value),
  };
  const points = base.points.filter((p) => Math.abs(p.timeSec - point.timeSec) > 0.01);
  return normalizeEnvelope({ ...base, points: [...points, point] }, param);
}

export function moveAutomationPoint(
  envelope: AutomationEnvelope,
  param: AutomationParam | 'masterGain',
  pointId: string,
  timeSec: number,
  value: number
): AutomationEnvelope {
  return normalizeEnvelope(
    {
      ...envelope,
      points: envelope.points.map((p) =>
        p.id === pointId
          ? { ...p, timeSec: Math.max(0, timeSec), value: clampAutomationValue(param, value) }
          : p
      ),
    },
    param
  );
}

export function deleteAutomationPoint(
  envelope: AutomationEnvelope,
  pointId: string
): AutomationEnvelope {
  return { ...envelope, points: envelope.points.filter((p) => p.id !== pointId) };
}

export function setEnvelopeBypass(
  envelope: AutomationEnvelope | undefined,
  bypass: boolean
): AutomationEnvelope {
  return { bypass, points: envelope?.points || [] };
}

/** Replace one parameter's envelope on a stem (immutable). */
export function withStemEnvelope(
  stem: StemTrack,
  param: AutomationParam,
  envelope: AutomationEnvelope | undefined
): StemTrack {
  const automation: StemAutomation = { ...(stem.automation || {}) };
  if (!envelope || envelope.points.length === 0) {
    delete automation[param];
  } else {
    automation[param] = envelope;
  }
  return { ...stem, automation: Object.keys(automation).length ? automation : undefined };
}

/** Static (non-automated) value of a parameter on a stem. */
export function staticParamValue(stem: StemTrack, param: AutomationParam): number {
  switch (param) {
    case 'gain':
      return 1;
    case 'pan':
      return stem.pan;
    case 'reverbSend':
      return stem.sends?.reverb ?? 0;
    case 'delaySend':
      return stem.sends?.delay ?? 0;
    case 'sidechainAmount':
      return stem.sidechain?.amount ?? 0.8;
  }
}

/**
 * Fade-out at the end (e.g. "fade the guitar out at the end"): keep points before the
 * fade window, anchor at the value the envelope had when the fade starts
 * (or `fromValue`), and ramp to `toValue` at the track end.
 */
export function buildEndRampEnvelope(
  envelope: AutomationEnvelope | undefined,
  param: AutomationParam | 'masterGain',
  durationSec: number,
  options: { fadeSec?: number; fromValue: number; toValue: number }
): AutomationEnvelope {
  const duration = Math.max(0.1, durationSec);
  const fadeSec = Math.max(0.1, Math.min(options.fadeSec ?? 8, duration));
  const start = Math.max(0, duration - fadeSec);
  const anchor = envelopeIsActive(envelope)
    ? sampleEnvelope(envelope, start, options.fromValue)
    : options.fromValue;
  const kept = normalizeEnvelope(envelope, param).points.filter((p) => p.timeSec < start - 0.01);
  return normalizeEnvelope(
    {
      bypass: false,
      points: [
        ...kept,
        { id: newAutomationPointId(), timeSec: start, value: anchor },
        { id: newAutomationPointId(), timeSec: duration, value: options.toValue },
      ],
    },
    param
  );
}

/** Fade-in at the start: ramp from `fromValue` at 0 to the held value. */
export function buildStartRampEnvelope(
  envelope: AutomationEnvelope | undefined,
  param: AutomationParam | 'masterGain',
  durationSec: number,
  options: { fadeSec?: number; fromValue: number; toValue: number }
): AutomationEnvelope {
  const duration = Math.max(0.1, durationSec);
  const fadeSec = Math.max(0.1, Math.min(options.fadeSec ?? 8, duration));
  const kept = normalizeEnvelope(envelope, param).points.filter((p) => p.timeSec > fadeSec + 0.01);
  return normalizeEnvelope(
    {
      bypass: false,
      points: [
        { id: newAutomationPointId(), timeSec: 0, value: options.fromValue },
        { id: newAutomationPointId(), timeSec: fadeSec, value: options.toValue },
        ...kept,
      ],
    },
    param
  );
}

/** Whole-track sweep (e.g. pan left -> right). */
export function buildSweepEnvelope(
  param: AutomationParam | 'masterGain',
  durationSec: number,
  fromValue: number,
  toValue: number
): AutomationEnvelope {
  const duration = Math.max(0.1, durationSec);
  return normalizeEnvelope(
    {
      bypass: false,
      points: [
        { id: newAutomationPointId(), timeSec: 0, value: fromValue },
        { id: newAutomationPointId(), timeSec: duration, value: toValue },
      ],
    },
    param
  );
}

/** Minimal AudioParam surface, so scheduling is unit-testable without WebAudio. */
export interface SchedulableParam {
  setValueAtTime(value: number, time: number): void;
  linearRampToValueAtTime(value: number, time: number): void;
  cancelScheduledValues?(time: number): void;
}

/**
 * Schedule an envelope onto an AudioParam with linearRamp segments —
 * identical math live and in OfflineAudioContext export.
 *
 * `ctxTimeAtOffset` is the context time that corresponds to timeline
 * second `startOffsetSec` (0 for offline render, playback start live).
 * `scale` multiplies every value (lane volume for gain, 1 elsewhere).
 * Returns false when the envelope is inactive (caller sets static value).
 */
export function scheduleEnvelope(
  param: SchedulableParam,
  envelope: AutomationEnvelope | undefined,
  options: {
    ctxTimeAtOffset: number;
    startOffsetSec: number;
    scale?: number;
    fallback: number;
  }
): boolean {
  if (!envelopeIsActive(envelope)) return false;
  const scale = options.scale ?? 1;
  const points = [...envelope!.points].sort((a, b) => a.timeSec - b.timeSec);
  const startValue = sampleEnvelope(envelope, options.startOffsetSec, options.fallback);
  param.setValueAtTime(startValue * scale, options.ctxTimeAtOffset);
  let prevTime = options.startOffsetSec;
  let prevValue = startValue;
  for (const point of points) {
    if (point.timeSec <= options.startOffsetSec + 1e-6) {
      prevTime = point.timeSec;
      prevValue = point.value;
      continue;
    }
    const segStart = Math.max(prevTime, options.startOffsetSec);
    const curve = points[points.indexOf(point) - 1]?.curve;
    if (!curve || curve === 'linear') {
      param.linearRampToValueAtTime(
        point.value * scale,
        options.ctxTimeAtOffset + (point.timeSec - options.startOffsetSec)
      );
    } else if (curve === 'step') {
      param.setValueAtTime(prevValue * scale, options.ctxTimeAtOffset + (point.timeSec - options.startOffsetSec) - 0.001);
      param.setValueAtTime(point.value * scale, options.ctxTimeAtOffset + (point.timeSec - options.startOffsetSec));
    } else {
      // Smooth/exp: sample the same curveShape math the UI draws.
      const steps = 16;
      for (let i = 1; i <= steps; i += 1) {
        const t = segStart + ((point.timeSec - segStart) * i) / steps;
        const value = sampleEnvelope(envelope, t, options.fallback);
        param.linearRampToValueAtTime(
          value * scale,
          options.ctxTimeAtOffset + (t - options.startOffsetSec)
        );
      }
    }
    prevTime = point.timeSec;
    prevValue = point.value;
  }
  return true;
}

/** Human readout for a value (UI + chat replies). */
export function formatAutomationValue(
  param: AutomationParam | 'masterGain',
  value: number
): string {
  if (param === 'pan') {
    if (Math.abs(value) < 0.02) return 'C';
    return value < 0 ? `L${Math.round(-value * 100)}` : `R${Math.round(value * 100)}`;
  }
  if (param === 'gain' || param === 'masterGain') {
    if (value <= 0.0001) return '-inf dB';
    const db = 20 * Math.log10(value);
    return `${db >= 0 ? '+' : ''}${db.toFixed(1)} dB`;
  }
  return `${Math.round(value * 100)}%`;
}

/**
 * Validate an envelope coming from a project file / UI state. Returns
 * undefined for anything unusable instead of trusting the JSON shape.
 */
export function sanitizeEnvelope(
  raw: unknown,
  param: AutomationParam | 'masterGain'
): AutomationEnvelope | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const record = raw as Record<string, unknown>;
  if (!Array.isArray(record.points)) return undefined;
  const points: AutomationPoint[] = [];
  for (const entry of record.points) {
    if (!entry || typeof entry !== 'object') continue;
    const p = entry as Record<string, unknown>;
    if (typeof p.timeSec !== 'number' || typeof p.value !== 'number') continue;
    points.push({
      id: typeof p.id === 'string' && p.id ? p.id : newAutomationPointId(),
      timeSec: p.timeSec,
      value: p.value,
      curve: ['linear', 'smooth', 'step', 'exp'].includes(String(p.curve))
        ? (p.curve as AutomationPoint['curve'])
        : undefined,
    });
  }
  if (!points.length) return undefined;
  return normalizeEnvelope({ bypass: record.bypass === true, points }, param);
}

export function sanitizeStemAutomation(raw: unknown): StemAutomation | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const record = raw as Record<string, unknown>;
  const out: StemAutomation = {};
  for (const param of AUTOMATION_PARAMS) {
    const envelope = sanitizeEnvelope(record[param], param);
    if (envelope) out[param] = envelope;
  }
  return Object.keys(out).length ? out : undefined;
}


/** Copy points inside [startSec, endSec], rebased to 0 for paste. */
export function copyAutomationRange(
  envelope: AutomationEnvelope | undefined,
  startSec: number,
  endSec: number
): AutomationPoint[] {
  if (!envelope) return [];
  return envelope.points
    .filter((p) => p.timeSec >= startSec && p.timeSec <= endSec)
    .map((p) => ({ ...p, id: newAutomationPointId(), timeSec: p.timeSec - startSec }));
}

/** Paste copied points at `atSec`, replacing points in the pasted span. */
export function pasteAutomationRange(
  envelope: AutomationEnvelope | undefined,
  param: AutomationParam | 'masterGain',
  copied: AutomationPoint[],
  atSec: number
): AutomationEnvelope {
  if (!copied.length) return normalizeEnvelope(envelope, param);
  const span = Math.max(...copied.map((p) => p.timeSec));
  const kept = normalizeEnvelope(envelope, param).points.filter(
    (p) => p.timeSec < atSec - 0.01 || p.timeSec > atSec + span + 0.01
  );
  const pasted = copied.map((p) => ({
    ...p,
    id: newAutomationPointId(),
    timeSec: atSec + p.timeSec,
  }));
  return normalizeEnvelope({ bypass: false, points: [...kept, ...pasted] }, param);
}

export function setPointCurve(
  envelope: AutomationEnvelope,
  pointId: string,
  curve: AutomationPoint['curve']
): AutomationEnvelope {
  return {
    ...envelope,
    points: envelope.points.map((p) => (p.id === pointId ? { ...p, curve } : p)),
  };
}

/** FX automation key: `${insertId}:${paramKey}`. */
export const fxAutomationKey = (insertId: string, paramKey: string) => `${insertId}:${paramKey}`;

export function sanitizeFxAutomation(
  raw: unknown
): Record<string, AutomationEnvelope> | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const out: Record<string, AutomationEnvelope> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!key.includes(':')) continue;
    // FX values keep their own units (dB, Hz, ms): parse without the
    // gain-range clamping sanitizeEnvelope applies.
    if (!value || typeof value !== 'object') continue;
    const record = value as Record<string, unknown>;
    if (!Array.isArray(record.points)) continue;
    const points: AutomationPoint[] = [];
    for (const entry of record.points) {
      if (!entry || typeof entry !== 'object') continue;
      const pt = entry as Record<string, unknown>;
      if (typeof pt.timeSec !== 'number' || typeof pt.value !== 'number') continue;
      points.push({
        id: typeof pt.id === 'string' && pt.id ? pt.id : newAutomationPointId(),
        timeSec: Math.max(0, pt.timeSec),
        value: pt.value,
        curve: ['linear', 'smooth', 'step', 'exp'].includes(String(pt.curve))
          ? (pt.curve as AutomationPoint['curve'])
          : undefined,
      });
    }
    if (points.length) {
      points.sort((a, b) => a.timeSec - b.timeSec);
      out[key] = { bypass: record.bypass === true, points };
    }
  }
  return Object.keys(out).length ? out : undefined;
}
