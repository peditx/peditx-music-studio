import React, { useEffect, useState } from 'react';
import type { SidechainSettings, StemTrack, StudioTrack } from '../types/studio';
import { audioEngine } from '../lib/audioEngine';
import { clampSidechain, SIDECHAIN_PRESETS } from '../lib/sidechain';

interface SidechainPanelProps {
  track: StudioTrack;
  selectedStem?: StemTrack;
  onCommitStems: (stems: StemTrack[]) => void;
  onNotify: (msg: string) => void;
}

const btn =
  'px-2.5 py-1.5 rounded-lg text-xs font-medium border border-white/10 bg-white/[0.06] hover:bg-white/[0.12] text-white disabled:opacity-40';
const inputCls =
  'bg-white/[0.06] border border-white/10 rounded-lg px-2 py-1.5 text-xs text-white';

/**
 * Sidechain ducking for the selected lane: source lane, threshold,
 * ratio, attack/release, amount, detector band, frequency-selective
 * target, presets and a live gain-reduction meter. The same curve
 * renders in playback and export (see audioEngine.scheduleSidechainAndFx).
 */
export const SidechainPanel: React.FC<SidechainPanelProps> = ({
  track,
  selectedStem,
  onCommitStems,
  onNotify,
}) => {
  const [grDb, setGrDb] = useState(0);
  const stem = selectedStem;
  const sc = stem?.sidechain;

  useEffect(() => {
    if (!stem) return;
    const timer = window.setInterval(() => {
      setGrDb(audioEngine.sidechainReductionDb(stem.id));
    }, 80);
    return () => window.clearInterval(timer);
  }, [stem?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!stem) {
    return <div className="text-xs text-[#A1A1AA]">Select a lane to add sidechain ducking.</div>;
  }

  const commit = (next: SidechainSettings | undefined) => {
    onCommitStems(
      track.stems.map((s) => (s.id === stem.id ? { ...s, sidechain: next } : s))
    );
  };
  const patch = (p: Partial<SidechainSettings>) => {
    if (!sc) return;
    commit(clampSidechain({ ...sc, ...p, presetName: undefined }));
  };
  const applyPreset = (presetId: string) => {
    const preset = SIDECHAIN_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    const source =
      track.stems.find(
        (s) => s.id !== stem.id && s.trackClass === preset.sourceHint && s.customAudioUrl
      ) ||
      track.stems.find((s) => s.id !== stem.id && s.customAudioUrl);
    if (!source) {
      onNotify('No other lane with audio to use as the sidechain source yet.');
      return;
    }
    commit({ ...preset.settings, sourceStemId: source.id, presetName: preset.label });
    onNotify(`${preset.label}: ${source.name} now ducks ${stem.name}. Press play and watch the GR meter.`);
  };

  const slider = (
    label: string,
    value: number,
    min: number,
    max: number,
    step: number,
    format: (v: number) => string,
    onChange: (v: number) => void
  ) => (
    <label className="flex items-center gap-2 text-[#A1A1AA]">
      <span className="w-24 shrink-0">{label}</span>
      <input
        type="range"
        className="flex-1"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        aria-label={label}
      />
      <span className="w-16 text-right text-white tabular-nums">{format(value)}</span>
    </label>
  );

  return (
    <div className="space-y-2.5 text-xs">
      <div className="flex items-center gap-2">
        <div className="font-semibold text-white">Sidechain — {stem.name}</div>
        {sc && (
          <button type="button" className={btn} onClick={() => patch({ enabled: !sc.enabled })}>
            {sc.enabled ? 'On' : 'Off'}
          </button>
        )}
        {sc && (
          <button
            type="button"
            className={btn}
            onClick={() => {
              commit(undefined);
              onNotify(`Sidechain removed from ${stem.name}.`);
            }}
          >
            Remove
          </button>
        )}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {SIDECHAIN_PRESETS.map((preset) => (
          <button key={preset.id} type="button" className={btn} onClick={() => applyPreset(preset.id)}>
            {preset.label}
          </button>
        ))}
      </div>
      {!sc ? (
        <p className="text-[#94949D] leading-5">
          Pick a preset: the source lane (kick, vocal…) ducks this lane in time with it.
          Detector is tapped pre-fader, and export renders the identical curve.
        </p>
      ) : (
        <>
          <div className="flex flex-wrap gap-1.5 items-center">
            <span className="text-[#A1A1AA]">Source</span>
            <select
              className={inputCls}
              value={sc.sourceStemId}
              onChange={(e) => patch({ sourceStemId: e.target.value })}
              aria-label="Sidechain source lane"
            >
              {track.stems
                .filter((s) => s.id !== stem.id)
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
            </select>
            <span className="text-[#A1A1AA]">Detector</span>
            <select
              className={inputCls}
              value={sc.detectorBand}
              onChange={(e) => patch({ detectorBand: e.target.value as SidechainSettings['detectorBand'] })}
              aria-label="Detector band"
            >
              <option value="full">Full band</option>
              <option value="low">Low (kick)</option>
              <option value="vocal">Vocal presence</option>
              <option value="high">High</option>
            </select>
            {sc.presetName && <span className="text-[#71717A]">{sc.presetName}</span>}
          </div>
          {slider('Threshold', sc.thresholdDb, -50, 0, 0.5, (v) => `${v.toFixed(1)} dB`, (v) => patch({ thresholdDb: v }))}
          {slider('Ratio', sc.ratio, 1, 20, 0.1, (v) => `${v.toFixed(1)}:1`, (v) => patch({ ratio: v }))}
          {slider('Attack', sc.attackMs, 0.1, 100, 0.1, (v) => `${v.toFixed(1)} ms`, (v) => patch({ attackMs: v }))}
          {slider('Release', sc.releaseMs, 20, 800, 5, (v) => `${Math.round(v)} ms`, (v) => patch({ releaseMs: v }))}
          {slider('Amount', sc.amount, 0, 1, 0.01, (v) => `${Math.round(v * 100)}%`, (v) => patch({ amount: v }))}
          {slider(
            'Duck below',
            sc.targetBelowHz,
            0,
            800,
            10,
            (v) => (v === 0 ? 'Full band' : `${Math.round(v)} Hz`),
            (v) => patch({ targetBelowHz: v })
          )}
          <div>
            <div className="flex justify-between text-[#A1A1AA]">
              <span>Gain reduction</span>
              <span className="text-white tabular-nums">-{grDb.toFixed(1)} dB</span>
            </div>
            <div className="h-2.5 rounded bg-white/[0.07] overflow-hidden mt-1" aria-label="Gain reduction meter">
              <div
                className="h-full bg-[#E5A13D] transition-[width] duration-75"
                style={{ width: `${Math.min(100, (grDb / 18) * 100)}%` }}
              />
            </div>
            <p className="text-[#71717A] mt-1 leading-5">
              Amount can also be automated (Automation → Sidechain Amount) or driven from a
              MIDI controller CC. Duck-below keeps highs untouched and ducks only the low band.
            </p>
          </div>
        </>
      )}
    </div>
  );
};
