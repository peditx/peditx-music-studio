import type { StemClip } from '../types/studio';

/**
 * Non-destructive clip segment operations (pure logic, unit-tested).
 *
 * A stem's audio file is never modified. Its timeline is a list of segments
 * (StemClip with source/timeline seconds); every edit returns a new list.
 * Playback and Export Mix render these segments.
 */

export interface NormalizedClip extends StemClip {
  sourceStartSec: number;
  sourceEndSec: number;
  timelineStartSec: number;
  gain: number;
  fadeInSec: number;
  fadeOutSec: number;
  pitchSemitones: number;
  pitchCents: number;
  timeStretch: number;
  reverse: boolean;
  muted: boolean;
}

let clipSeq = 0;
export function newClipId(prefix = 'clip'): string {
  clipSeq += 1;
  return `${prefix}-${Date.now()}-${clipSeq}`;
}

/** Fill legacy clips (whole file) with explicit segment fields. */
export function normalizeClip(clip: StemClip, sourceDurationSec: number): NormalizedClip {
  const sourceStartSec = Math.max(0, clip.sourceStartSec ?? 0);
  const sourceEndSec = Math.max(
    sourceStartSec,
    clip.sourceEndSec ?? Math.max(sourceDurationSec, sourceStartSec)
  );
  return {
    ...clip,
    sourceStartSec,
    sourceEndSec,
    timelineStartSec: Math.max(0, clip.timelineStartSec ?? 0),
    gain: clip.gain ?? 1,
    fadeInSec: Math.max(0, clip.fadeInSec ?? 0),
    fadeOutSec: Math.max(0, clip.fadeOutSec ?? 0),
    pitchSemitones: clip.pitchSemitones ?? 0,
    pitchCents: clip.pitchCents ?? 0,
    timeStretch: clip.timeStretch && clip.timeStretch > 0 ? clip.timeStretch : 1,
    reverse: Boolean(clip.reverse),
    muted: Boolean(clip.muted),
  };
}

export function normalizeClips(clips: StemClip[], sourceDurationSec: number): NormalizedClip[] {
  if (!clips.length && sourceDurationSec > 0) {
    return [
      normalizeClip(
        {
          id: newClipId('clip'),
          label: 'Audio',
          startBar: 1,
          endBar: 2,
          waveform: [],
          sourceStartSec: 0,
          sourceEndSec: sourceDurationSec,
          timelineStartSec: 0,
        },
        sourceDurationSec
      ),
    ];
  }
  return clips
    .map((c) => normalizeClip(c, sourceDurationSec))
    .sort((a, b) => a.timelineStartSec - b.timelineStartSec);
}

export function clipTimelineDuration(clip: NormalizedClip): number {
  return Math.max(0, (clip.sourceEndSec - clip.sourceStartSec) * clip.timeStretch);
}

export function clipTimelineEnd(clip: NormalizedClip): number {
  return clip.timelineStartSec + clipTimelineDuration(clip);
}

export function timelineDuration(clips: NormalizedClip[]): number {
  return clips.reduce((max, c) => Math.max(max, clipTimelineEnd(c)), 0);
}

/** Sync legacy bar fields from seconds so existing timeline rendering agrees. */
export function syncClipBars(clip: NormalizedClip, secPerBar: number): NormalizedClip {
  if (!secPerBar || secPerBar <= 0) return clip;
  return {
    ...clip,
    startBar: Math.floor(clip.timelineStartSec / secPerBar) + 1,
    endBar: Math.max(
      Math.floor(clip.timelineStartSec / secPerBar) + 2,
      Math.ceil(clipTimelineEnd(clip) / secPerBar) + 1
    ),
  };
}

function sliceWaveform(clip: NormalizedClip, fromSec: number, toSec: number): number[] {
  const wave = clip.waveform || [];
  if (!wave.length) return [];
  const sourceLen = clip.sourceEndSec - clip.sourceStartSec;
  if (sourceLen <= 0) return [];
  const startIdx = Math.floor(((fromSec - clip.sourceStartSec) / sourceLen) * wave.length);
  const endIdx = Math.max(startIdx + 1, Math.ceil(((toSec - clip.sourceStartSec) / sourceLen) * wave.length));
  const slice = wave.slice(Math.max(0, startIdx), Math.min(wave.length, endIdx));
  return clip.reverse ? [...slice].reverse() : slice;
}

function cloneClip(clip: NormalizedClip, patch: Partial<NormalizedClip>): NormalizedClip {
  return { ...clip, ...patch, id: patch.id || newClipId('clip') };
}

/**
 * Split every clip crossing `atSec` (timeline seconds) into two clips.
 * Source position accounts for time-stretch and reverse.
 */
export function splitClipsAt(clips: NormalizedClip[], atSec: number): NormalizedClip[] {
  const out: NormalizedClip[] = [];
  for (const clip of clips) {
    const start = clip.timelineStartSec;
    const end = clipTimelineEnd(clip);
    if (atSec <= start + 0.001 || atSec >= end - 0.001) {
      out.push(clip);
      continue;
    }
    const offsetTimeline = atSec - start;
    const offsetSource = offsetTimeline / clip.timeStretch;
    const sourceLen = clip.sourceEndSec - clip.sourceStartSec;
    const leftSourceEnd = clip.reverse
      ? clip.sourceEndSec - offsetSource
      : clip.sourceStartSec + offsetSource;
    const left: NormalizedClip = cloneClip(clip, {
      id: clip.id,
      sourceStartSec: clip.reverse ? leftSourceEnd : clip.sourceStartSec,
      sourceEndSec: clip.reverse ? clip.sourceEndSec : leftSourceEnd,
      timelineStartSec: start,
      fadeOutSec: 0,
      waveform: sliceWaveform(
        clip,
        clip.reverse ? leftSourceEnd : clip.sourceStartSec,
        clip.reverse ? clip.sourceEndSec : leftSourceEnd
      ),
    });
    const right: NormalizedClip = cloneClip(clip, {
      sourceStartSec: clip.reverse ? clip.sourceStartSec : leftSourceEnd,
      sourceEndSec: clip.reverse ? leftSourceEnd : clip.sourceEndSec,
      timelineStartSec: atSec,
      fadeInSec: 0,
      waveform: sliceWaveform(
        clip,
        clip.reverse ? clip.sourceStartSec : leftSourceEnd,
        clip.reverse ? leftSourceEnd : clip.sourceEndSec
      ),
    });
    void sourceLen;
    out.push(left, right);
  }
  return out.sort((a, b) => a.timelineStartSec - b.timelineStartSec);
}

/**
 * Delete a timeline range. ripple=false leaves a gap (lift);
 * ripple=true closes the gap by shifting later clips left.
 */
export function deleteRange(
  clips: NormalizedClip[],
  startSec: number,
  endSec: number,
  ripple: boolean
): NormalizedClip[] {
  if (endSec <= startSec) return clips;
  let result = splitClipsAt(clips, startSec);
  result = splitClipsAt(result, endSec);
  const kept = result.filter(
    (c) => clipTimelineEnd(c) <= startSec + 0.001 || c.timelineStartSec >= endSec - 0.001
  );
  if (!ripple) return kept;
  const removed = endSec - startSec;
  return kept.map((c) =>
    c.timelineStartSec >= endSec - 0.001
      ? { ...c, timelineStartSec: Math.max(0, c.timelineStartSec - removed) }
      : c
  );
}

/** Copy segments intersecting a range, rebased to start at 0. */
export function copyRange(
  clips: NormalizedClip[],
  startSec: number,
  endSec: number
): NormalizedClip[] {
  let result = splitClipsAt(clips, startSec);
  result = splitClipsAt(result, endSec);
  return result
    .filter((c) => c.timelineStartSec >= startSec - 0.001 && clipTimelineEnd(c) <= endSec + 0.001)
    .map((c) => cloneClip(c, { timelineStartSec: c.timelineStartSec - startSec }));
}

export function copyAllClips(clips: NormalizedClip[]): NormalizedClip[] {
  const start = clips.length ? Math.min(...clips.map((c) => c.timelineStartSec)) : 0;
  return clips.map((c) => cloneClip(c, { timelineStartSec: c.timelineStartSec - start }));
}

/**
 * Paste clipboard segments at `atSec`. ripple=true pushes existing clips at
 * or after the paste point right by the pasted length (insert); otherwise
 * pasted clips overlap whatever is there (overdub-style, both audible).
 */
export function pasteClips(
  clips: NormalizedClip[],
  clipboard: NormalizedClip[],
  atSec: number,
  ripple: boolean
): NormalizedClip[] {
  if (!clipboard.length) return clips;
  const pasteLen = timelineDuration(clipboard);
  let base = clips;
  if (ripple) {
    base = splitClipsAt(clips, atSec).map((c) =>
      c.timelineStartSec >= atSec - 0.001
        ? { ...c, timelineStartSec: c.timelineStartSec + pasteLen }
        : c
    );
  }
  const pasted = clipboard.map((c) =>
    cloneClip(c, { timelineStartSec: atSec + c.timelineStartSec })
  );
  return [...base, ...pasted].sort((a, b) => a.timelineStartSec - b.timelineStartSec);
}

/** Duplicate a range immediately after itself, rippling later clips right. */
export function duplicateRange(
  clips: NormalizedClip[],
  startSec: number,
  endSec: number
): NormalizedClip[] {
  const copied = copyRange(clips, startSec, endSec);
  return pasteClips(clips, copied, endSec, true);
}

/** Keep only the range, rebased to timeline 0. */
export function trimToRange(
  clips: NormalizedClip[],
  startSec: number,
  endSec: number
): NormalizedClip[] {
  return copyRange(clips, startSec, endSec);
}

export function moveClip(
  clips: NormalizedClip[],
  clipId: string,
  newTimelineStartSec: number
): NormalizedClip[] {
  return clips
    .map((c) =>
      c.id === clipId ? { ...c, timelineStartSec: Math.max(0, newTimelineStartSec) } : c
    )
    .sort((a, b) => a.timelineStartSec - b.timelineStartSec);
}

/**
 * Trim one edge of a clip by delta seconds on the timeline.
 * Left edge moves timeline start and source start together (reverse-aware);
 * right edge only changes the source end. Minimum length 0.05s.
 */
export function trimClipEdge(
  clips: NormalizedClip[],
  clipId: string,
  edge: 'left' | 'right',
  deltaTimelineSec: number
): NormalizedClip[] {
  return clips.map((clip) => {
    if (clip.id !== clipId) return clip;
    const deltaSource = deltaTimelineSec / clip.timeStretch;
    const minLen = 0.05;
    if (edge === 'right') {
      if (clip.reverse) {
        const sourceStart = Math.max(
          0,
          Math.min(clip.sourceEndSec - minLen, clip.sourceStartSec - deltaSource)
        );
        return {
          ...clip,
          sourceStartSec: sourceStart,
          waveform: sliceWaveform(clip, sourceStart, clip.sourceEndSec),
        };
      }
      const sourceEnd = Math.max(clip.sourceStartSec + minLen, clip.sourceEndSec + deltaSource);
      return {
        ...clip,
        sourceEndSec: sourceEnd,
        waveform: sliceWaveform(clip, clip.sourceStartSec, sourceEnd),
      };
    }
    // Left edge
    const maxDelta = clipTimelineDuration(clip) - minLen;
    const clampedDelta = Math.max(-clip.timelineStartSec, Math.min(maxDelta, deltaTimelineSec));
    const clampedSource = clampedDelta / clip.timeStretch;
    if (clip.reverse) {
      const sourceEnd = Math.max(
        clip.sourceStartSec + minLen,
        clip.sourceEndSec - clampedSource
      );
      return {
        ...clip,
        timelineStartSec: clip.timelineStartSec + clampedDelta,
        sourceEndSec: sourceEnd,
        waveform: sliceWaveform(clip, clip.sourceStartSec, sourceEnd),
      };
    }
    const sourceStart = Math.max(
      0,
      Math.min(clip.sourceEndSec - minLen, clip.sourceStartSec + clampedSource)
    );
    const applied = (sourceStart - clip.sourceStartSec) * clip.timeStretch;
    return {
      ...clip,
      timelineStartSec: Math.max(0, clip.timelineStartSec + applied),
      sourceStartSec: sourceStart,
      waveform: sliceWaveform(clip, sourceStart, clip.sourceEndSec),
    };
  });
}

export function patchClips(
  clips: NormalizedClip[],
  clipIds: Set<string> | null,
  patch: Partial<NormalizedClip>
): NormalizedClip[] {
  return clips.map((c) => (!clipIds || clipIds.has(c.id) ? { ...c, ...patch } : c));
}

/** Silence a range by splitting and muting the inside segments. */
export function silenceRange(
  clips: NormalizedClip[],
  startSec: number,
  endSec: number
): NormalizedClip[] {
  let result = splitClipsAt(clips, startSec);
  result = splitClipsAt(result, endSec);
  return result.map((c) =>
    c.timelineStartSec >= startSec - 0.001 && clipTimelineEnd(c) <= endSec + 0.001
      ? { ...c, muted: true }
      : c
  );
}

export function snapSeconds(sec: number, bpm: number, enabled: boolean): number {
  if (!enabled || !bpm) return Math.max(0, sec);
  const beat = 60 / bpm;
  return Math.max(0, Math.round(sec / beat) * beat);
}
