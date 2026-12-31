import React, { useState } from 'react';
import type { ChordProgression, ChordQuality } from '../types/studio';
import {
  CHORD_QUALITIES,
  chordName,
  estimateKeyFromProgression,
  parseChordProgressionText,
  progressionToPrompt,
  ROOT_OPTIONS,
  setBarChord,
  sortedBars,
  suggestProgression,
  transposeProgression,
} from '../lib/chords';

interface ChordTrackEditorProps {
  progression: ChordProgression | undefined;
  onChange: (progression: ChordProgression | undefined) => void;
  /** Track/params metadata for the key-based suggestion. */
  keyScale?: string;
  bpm?: number;
  /** Where the guidance goes, for the honest label. */
  appliesTo: string;
  compact?: boolean;
}

const MAX_BARS = 16;

/**
 * Chord track editor: one chord per bar (root + quality), transpose,
 * key-based suggestion from the track metadata, quick text entry.
 * The progression is prompt guidance for the model — ACE-Step has no
 * chord-conditioning input, so harmony is steered, never guaranteed.
 */
export const ChordTrackEditor: React.FC<ChordTrackEditorProps> = ({
  progression,
  onChange,
  keyScale,
  bpm,
  appliesTo,
  compact = false,
}) => {
  const [textDraft, setTextDraft] = useState('');
  const [textError, setTextError] = useState('');
  const bars = sortedBars(progression);
  const barCount = Math.max(4, bars.length ? bars[bars.length - 1].bar : 4);
  const estimated = estimateKeyFromProgression(progression);
  const promptPreview = progressionToPrompt(progression, { keyScale, bpm });

  const byBar = new Map(bars.map((b) => [b.bar, b]));

  const applyText = () => {
    const parsed = parseChordProgressionText(textDraft);
    if (!parsed) {
      setTextError('Could not parse — try "Am F C G" or "C G Am F".');
      return;
    }
    setTextError('');
    setTextDraft('');
    onChange(parsed);
  };

  return (
    <div className="rounded-lg bg-[#09090A] border border-white/[0.07] p-2.5 space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-[11px]">
        <span className="text-xs font-semibold text-white">Chord Track</span>
        <button
          type="button"
          onClick={() =>
            onChange(
              progression
                ? { ...progression, enabled: !progression.enabled }
                : suggestProgression(keyScale) || { enabled: true, bars: [] }
            )
          }
          className={`px-2 py-0.5 rounded ${
            progression?.enabled
              ? 'bg-white/[0.14] text-white border border-white/25'
              : 'bg-white/[0.05] text-[#7E7E87] border border-white/[0.08]'
          }`}
          title="Include the progression in the prompt guidance"
        >
          {progression?.enabled ? 'On' : 'Off'}
        </button>
        <button
          type="button"
          disabled={!keyScale}
          onClick={() => {
            const suggested = suggestProgression(keyScale, barCount);
            if (suggested) onChange(suggested);
          }}
          className="px-2 py-0.5 rounded bg-white/[0.06] text-[#D4D4D8] disabled:opacity-35"
          title={keyScale ? `Suggest a progression in ${keyScale}` : 'No key metadata on this track'}
        >
          Suggest from {keyScale || 'key'}
        </button>
        <span className="flex items-center gap-1 text-[#A1A1AA]">
          Transpose
          <button
            type="button"
            disabled={!bars.length}
            onClick={() => progression && onChange(transposeProgression(progression, -1))}
            className="px-1.5 py-0.5 rounded bg-white/[0.06] disabled:opacity-35"
            aria-label="Transpose down a semitone"
          >
            −1
          </button>
          <button
            type="button"
            disabled={!bars.length}
            onClick={() => progression && onChange(transposeProgression(progression, 1))}
            className="px-1.5 py-0.5 rounded bg-white/[0.06] disabled:opacity-35"
            aria-label="Transpose up a semitone"
          >
            +1
          </button>
        </span>
        {estimated && bars.length > 0 && (
          <span className="text-[#71717A]">
            reads as <span className="text-[#D4D4D8]">{estimated.label}</span>
            {bpm ? ` · ${Math.round(bpm)} BPM` : ''}
          </span>
        )}
        <span className="flex-1" />
        {bars.length > 0 && (
          <button
            type="button"
            onClick={() => onChange(undefined)}
            className="px-2 py-0.5 rounded bg-white/[0.06] text-[#A1A1AA]"
          >
            Clear
          </button>
        )}
      </div>

      <div className="flex flex-wrap gap-1.5">
        {Array.from({ length: barCount }).map((_, idx) => {
          const bar = idx + 1;
          const chord = byBar.get(bar);
          return (
            <div
              key={bar}
              className={`rounded-md border px-1.5 py-1 ${
                chord
                  ? 'bg-[#17171A] border-white/[0.14]'
                  : 'bg-white/[0.02] border-dashed border-white/[0.09]'
              }`}
            >
              <div className="flex items-center justify-between gap-1">
                <span className="text-[9px] font-mono text-[#63636C]">bar {bar}</span>
                {chord && (
                  <button
                    type="button"
                    aria-label={`Clear bar ${bar} chord`}
                    onClick={() => onChange(setBarChord(progression, bar, null))}
                    className="text-[10px] text-[#71717A] hover:text-white leading-none"
                  >
                    ×
                  </button>
                )}
              </div>
              <div className={`font-mono font-semibold text-white ${compact ? 'text-xs' : 'text-sm'}`}>
                {chord ? chordName(chord) : '—'}
              </div>
              <div className="flex gap-1 mt-0.5">
                <select
                  value={chord?.root || ''}
                  aria-label={`Bar ${bar} chord root`}
                  onChange={(e) => {
                    const root = e.target.value;
                    if (!root) return;
                    onChange(
                      setBarChord(progression, bar, {
                        root,
                        quality: chord?.quality || 'maj',
                      })
                    );
                  }}
                  className="bg-[#0D0D0F] border border-white/[0.09] rounded px-1 py-0.5 text-[11px] text-white"
                >
                  <option value="">root</option>
                  {ROOT_OPTIONS.map((root) => (
                    <option key={root} value={root}>
                      {root}
                    </option>
                  ))}
                  {chord && !ROOT_OPTIONS.includes(chord.root) && (
                    <option value={chord.root}>{chord.root}</option>
                  )}
                </select>
                <select
                  value={chord?.quality || 'maj'}
                  aria-label={`Bar ${bar} chord quality`}
                  disabled={!chord}
                  onChange={(e) =>
                    chord &&
                    onChange(
                      setBarChord(progression, bar, {
                        root: chord.root,
                        quality: e.target.value as ChordQuality,
                      })
                    )
                  }
                  className="bg-[#0D0D0F] border border-white/[0.09] rounded px-1 py-0.5 text-[11px] text-white disabled:opacity-40"
                >
                  {CHORD_QUALITIES.map((q) => (
                    <option key={q.id} value={q.id}>
                      {q.suffix || 'maj'}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          );
        })}
        {barCount < MAX_BARS && (
          <button
            type="button"
            onClick={() => {
              const last = bars[bars.length - 1];
              onChange(
                setBarChord(progression, barCount + 1, {
                  root: last?.root || 'C',
                  quality: last?.quality || 'maj',
                })
              );
            }}
            className="self-center px-2 py-1 rounded-md border border-dashed border-white/[0.15] text-[11px] text-[#A1A1AA] hover:text-white"
          >
            + bar
          </button>
        )}
      </div>

      {!compact && (
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            value={textDraft}
            onChange={(e) => setTextDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') applyText();
            }}
            placeholder="Type a progression: Am F C G"
            aria-label="Chord progression text entry"
            className="flex-1 min-w-0 bg-[#0D0D0F] border border-white/[0.09] rounded px-2 py-1 text-[11px] text-white placeholder:text-[#52525B]"
          />
          <button
            type="button"
            disabled={!textDraft.trim()}
            onClick={applyText}
            className="px-2 py-1 rounded bg-white/[0.08] text-[11px] text-white disabled:opacity-35"
          >
            Apply
          </button>
        </div>
      )}
      {textError && <p className="text-[11px] text-[#FCA5A5]">{textError}</p>}

      <p className="text-[10px] leading-snug text-[#71717A]">
        Model guidance, not guaranteed harmony: ACE-Step has no chord input, so this progression
        is written into {appliesTo} as text. The model usually follows it, but verify by ear.
        {promptPreview && progression?.enabled ? (
          <>
            {' '}
            Sent as: <span className="font-mono text-[#A1A1AA]" dir="ltr">“{promptPreview}”</span>
          </>
        ) : null}
      </p>
    </div>
  );
};
