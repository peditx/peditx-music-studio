import type { ChordBar, ChordProgression, ChordQuality } from '../types/studio';

/**
 * Chord track (Phase 3) — pure music-theory helpers.
 *
 * Honesty boundary: ACE-Step 1.5 has no chord-conditioning input. The
 * progression is injected into the generation prompt / caption and the
 * Stem Chat Lego prompt as text guidance for the model. It steers the
 * harmony; it does not guarantee it. The UI says so wherever it applies.
 */

export const CHORD_QUALITIES: { id: ChordQuality; suffix: string; label: string }[] = [
  { id: 'maj', suffix: '', label: 'Major' },
  { id: 'min', suffix: 'm', label: 'Minor' },
  { id: '7', suffix: '7', label: 'Dominant 7' },
  { id: 'maj7', suffix: 'maj7', label: 'Major 7' },
  { id: 'min7', suffix: 'm7', label: 'Minor 7' },
  { id: 'dim', suffix: 'dim', label: 'Diminished' },
  { id: 'dim7', suffix: 'dim7', label: 'Diminished 7' },
  { id: 'aug', suffix: 'aug', label: 'Augmented' },
  { id: 'sus2', suffix: 'sus2', label: 'Sus2' },
  { id: 'sus4', suffix: 'sus4', label: 'Sus4' },
  { id: '6', suffix: '6', label: 'Major 6' },
  { id: 'min6', suffix: 'm6', label: 'Minor 6' },
  { id: '9', suffix: '9', label: 'Dominant 9' },
  { id: 'add9', suffix: 'add9', label: 'Add9' },
  { id: 'm7b5', suffix: 'm7b5', label: 'Half-diminished' },
  { id: '5', suffix: '5', label: 'Power (5)' },
];

export const ROOT_NAMES_SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const ROOT_NAMES_FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
/** Roots offered in the editor (common spellings, flats where usual). */
export const ROOT_OPTIONS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

const ROOT_PC: Record<string, number> = {
  C: 0, 'B#': 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, Fb: 4,
  'E#': 5, F: 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10,
  Bb: 10, B: 11, Cb: 11,
};

export function rootPitchClass(root: string): number | null {
  const pc = ROOT_PC[root.trim()];
  return pc === undefined ? null : pc;
}

export function spellRoot(pitchClass: number, preferFlats = false): string {
  const pc = ((pitchClass % 12) + 12) % 12;
  return (preferFlats ? ROOT_NAMES_FLAT : ROOT_NAMES_SHARP)[pc];
}

const SUFFIX_ALIASES: [string, ChordQuality][] = [
  ['maj7', 'maj7'], ['major7', 'maj7'], ['ma7', 'maj7'], ['Δ7', 'maj7'],
  ['min7', 'min7'], ['minor7', 'min7'], ['m7', 'min7'], ['-7', 'min7'],
  ['m7b5', 'm7b5'], ['ø7', 'm7b5'], ['ø', 'm7b5'], ['halfdim', 'm7b5'],
  ['dim7', 'dim7'], ['°7', 'dim7'],
  ['dim', 'dim'], ['°', 'dim'],
  ['aug', 'aug'], ['+', 'aug'],
  ['sus2', 'sus2'], ['sus4', 'sus4'], ['sus', 'sus4'],
  ['add9', 'add9'],
  ['min6', 'min6'], ['m6', 'min6'],
  ['min', 'min'], ['minor', 'min'], ['m', 'min'], ['-', 'min'],
  ['maj', 'maj'], ['major', 'maj'], ['M', 'maj'],
  ['7', '7'], ['9', '9'], ['6', '6'], ['5', '5'],
  ['', 'maj'],
];

/** Parse one chord symbol: 'Am', 'F#m7', 'Eb', 'G7', 'Bdim', 'Dsus4'… */
export function parseChord(text: string): { root: string; quality: ChordQuality } | null {
  const cleaned = text.trim().replace(/\s+/g, '');
  const match = cleaned.match(/^([A-Ga-g])(#|b|♯|♭)?(.*)$/);
  if (!match) return null;
  const letter = match[1].toUpperCase();
  const accidental = match[2] === '♯' ? '#' : match[2] === '♭' ? 'b' : match[2] || '';
  const root = `${letter}${accidental}`;
  if (rootPitchClass(root) === null) return null;
  const suffix = match[3] || '';
  for (const [alias, quality] of SUFFIX_ALIASES) {
    if (suffix === alias) return { root, quality };
  }
  return null;
}

export function chordName(chord: { root: string; quality: ChordQuality }): string {
  const suffix = CHORD_QUALITIES.find((q) => q.id === chord.quality)?.suffix ?? '';
  return `${chord.root}${suffix}`;
}

/** Parse "Am F C G" / "Am | F | C | G" into a progression (one per bar). */
export function parseChordProgressionText(text: string): ChordProgression | null {
  const tokens = text
    .split(/[\s|,;/]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  if (!tokens.length) return null;
  const bars: ChordBar[] = [];
  for (const token of tokens) {
    const chord = parseChord(token);
    if (!chord) return null;
    bars.push({ bar: bars.length + 1, ...chord });
  }
  return { enabled: true, bars };
}

export function sortedBars(progression: ChordProgression | undefined): ChordBar[] {
  if (!progression) return [];
  return [...progression.bars]
    .filter((b) => rootPitchClass(b.root) !== null)
    .sort((a, b) => a.bar - b.bar);
}

export function progressionIsUsable(progression: ChordProgression | undefined): boolean {
  return Boolean(progression?.enabled && sortedBars(progression).length > 0);
}

export function setBarChord(
  progression: ChordProgression | undefined,
  bar: number,
  chord: { root: string; quality: ChordQuality } | null
): ChordProgression {
  const bars = sortedBars(progression).filter((b) => b.bar !== bar);
  if (chord) bars.push({ bar, ...chord });
  bars.sort((a, b) => a.bar - b.bar);
  return { enabled: progression?.enabled ?? true, bars };
}

/**
 * Transpose every chord. Spelling follows the resulting key: flat keys
 * (F/Bb/Eb/Ab/Db major, Dm/Gm/Cm/Fm/Bbm/Ebm minor) spell Eb/Bb, sharp
 * keys spell D#/A# (so Eb-major +1 correctly becomes E major sharps).
 */
export function transposeProgression(
  progression: ChordProgression,
  semitones: number
): ChordProgression {
  const bars = sortedBars(progression);
  const shifted = bars.map((bar) => {
    const pc = rootPitchClass(bar.root);
    return pc === null ? bar : { ...bar, root: spellRoot(pc + semitones, false) };
  });
  const estimated = estimateKeyFromProgression({ enabled: true, bars: shifted });
  const flatMajorPcs = new Set([5, 10, 3, 8, 1]);
  const flatMinorPcs = new Set([2, 7, 0, 5, 10, 3]);
  const preferFlats = estimated
    ? estimated.minor
      ? flatMinorPcs.has(estimated.pitchClass)
      : flatMajorPcs.has(estimated.pitchClass)
    : bars.some((b) => b.root.includes('b'));
  if (!preferFlats) return { ...progression, bars: shifted };
  return {
    ...progression,
    bars: bars.map((bar) => {
      const pc = rootPitchClass(bar.root);
      return pc === null ? bar : { ...bar, root: spellRoot(pc + semitones, true) };
    }),
  };
}

export interface ParsedKey {
  root: string;
  pitchClass: number;
  minor: boolean;
  /** Display form matching the app's key options, e.g. 'C Major'. */
  label: string;
}

/** Parse track/params key metadata: 'C Major', 'A minor', 'F# Minor', 'Eb major'. */
export function parseKeyScale(keyScale: string | undefined): ParsedKey | null {
  if (!keyScale) return null;
  const match = keyScale.trim().match(/^([A-Ga-g])(#|b)?\s*(major|minor|maj|min)?$/i);
  if (!match) return null;
  const root = `${match[1].toUpperCase()}${match[2] || ''}`;
  const pc = rootPitchClass(root);
  if (pc === null) return null;
  const minor = (match[3] || '').toLowerCase().startsWith('min');
  return { root, pitchClass: pc, minor, label: `${root} ${minor ? 'Minor' : 'Major'}` };
}

const MAJOR_SCALE = [0, 2, 4, 5, 7, 9, 11];
const MINOR_SCALE = [0, 2, 3, 5, 7, 8, 10];

/**
 * Suggest a 4-bar progression from the track's key metadata.
 * Major: I–V–vi–IV. Minor: i–VI–III–VII. Both are the workhorse pop
 * loops; the user edits from there. Returns null without a usable key.
 */
export function suggestProgression(
  keyScale: string | undefined,
  bars = 4
): ChordProgression | null {
  const key = parseKeyScale(keyScale);
  if (!key) return null;
  const preferFlats = key.root.includes('b');
  const degrees: { offset: number; quality: ChordQuality }[] = key.minor
    ? [
        { offset: 0, quality: 'min' },
        { offset: 8, quality: 'maj' },
        { offset: 3, quality: 'maj' },
        { offset: 10, quality: 'maj' },
      ]
    : [
        { offset: 0, quality: 'maj' },
        { offset: 7, quality: 'maj' },
        { offset: 9, quality: 'min' },
        { offset: 5, quality: 'maj' },
      ];
  const out: ChordBar[] = [];
  for (let i = 0; i < Math.max(1, bars); i += 1) {
    const degree = degrees[i % degrees.length];
    out.push({
      bar: i + 1,
      root: spellRoot(key.pitchClass + degree.offset, preferFlats),
      quality: degree.quality,
    });
  }
  return { enabled: true, bars: out };
}

/**
 * Estimate the key a progression implies (diatonic fit + tonic weight).
 * Used to label the editor honestly; not an audio analysis.
 */
export function estimateKeyFromProgression(
  progression: ChordProgression | undefined
): ParsedKey | null {
  const bars = sortedBars(progression);
  if (!bars.length) return null;
  let best: { key: ParsedKey; score: number } | null = null;
  for (let pc = 0; pc < 12; pc += 1) {
    for (const minor of [false, true]) {
      const scale = minor ? MINOR_SCALE : MAJOR_SCALE;
      const diatonic = new Set(scale.map((s) => (pc + s) % 12));
      let score = 0;
      bars.forEach((bar, idx) => {
        const rootPc = rootPitchClass(bar.root);
        if (rootPc === null) return;
        if (diatonic.has(rootPc)) score += 2;
        else score -= 2;
        const isTonicChord =
          rootPc === pc && (minor ? bar.quality === 'min' || bar.quality === 'min7' : bar.quality === 'maj' || bar.quality === 'maj7');
        if (isTonicChord) score += idx === 0 ? 3 : 1.5;
        // Dominant pull: major/7 chord a fifth above the tonic.
        if (rootPc === (pc + 7) % 12 && (bar.quality === 'maj' || bar.quality === '7')) score += 1;
      });
      const root = spellRoot(pc, [3, 8, 10].includes(pc));
      const key: ParsedKey = {
        root,
        pitchClass: pc,
        minor,
        label: `${root} ${minor ? 'Minor' : 'Major'}`,
      };
      if (!best || score > best.score) best = { key, score };
    }
  }
  return best?.key ?? null;
}

/**
 * The exact guidance text injected into prompts/captions. Empty string
 * when the progression is disabled/empty, so prompts stay untouched.
 */
export function progressionToPrompt(
  progression: ChordProgression | undefined,
  meta?: { keyScale?: string; bpm?: number }
): string {
  if (!progressionIsUsable(progression)) return '';
  const names = sortedBars(progression).map(chordName);
  const key = parseKeyScale(meta?.keyScale);
  const keyPart = key ? ` in ${key.label}` : '';
  const bpmPart = meta?.bpm && meta.bpm > 0 ? ` at ${Math.round(meta.bpm)} BPM` : '';
  return (
    `chord progression, one chord per bar: | ${names.join(' | ')} |${keyPart}${bpmPart}, ` +
    'follow this harmony and chord changes'
  );
}

/** Append chord guidance to a prompt once (idempotent). */
export function injectChordGuidance(
  prompt: string,
  progression: ChordProgression | undefined,
  meta?: { keyScale?: string; bpm?: number }
): string {
  const guidance = progressionToPrompt(progression, meta);
  if (!guidance) return prompt;
  if (prompt.includes('chord progression, one chord per bar')) return prompt;
  const base = prompt.trim().replace(/,\s*$/, '');
  return base ? `${base}, ${guidance}` : guidance;
}

/** Validate a progression from a project file / UI state. */
export function sanitizeChordProgression(raw: unknown): ChordProgression | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const record = raw as Record<string, unknown>;
  if (!Array.isArray(record.bars)) return undefined;
  const qualities = new Set(CHORD_QUALITIES.map((q) => q.id));
  const bars: ChordBar[] = [];
  for (const entry of record.bars) {
    if (!entry || typeof entry !== 'object') continue;
    const b = entry as Record<string, unknown>;
    if (typeof b.bar !== 'number' || typeof b.root !== 'string') continue;
    if (rootPitchClass(b.root) === null) continue;
    const quality = qualities.has(b.quality as ChordQuality)
      ? (b.quality as ChordQuality)
      : 'maj';
    bars.push({ bar: Math.max(1, Math.round(b.bar)), root: b.root, quality });
  }
  if (!bars.length) return undefined;
  bars.sort((a, b) => a.bar - b.bar);
  return { enabled: record.enabled !== false, bars };
}
