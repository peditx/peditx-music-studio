import React, { useRef, useState } from 'react';
import {
  Disc3,
  Download,
  FileAudio,
  Layers,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Scissors,
  SkipBack,
  Square,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  TRACK_CLASSES,
  formatDawTimecode,
  generateWaveform,
} from '../data/aceCatalog';
import type {
  AceTrackClass,
  StemTrack,
  StudioTrack,
  SynthEffects,
} from '../types/studio';
import { RotaryKnob } from './RotaryKnob';
import { SpectrumAnalyzer } from './SpectrumAnalyzer';

interface StemsStudioViewProps {
  tracks: StudioTrack[];
  activeTrack: StudioTrack;
  isPlaying: boolean;
  currentTime: number;
  effects: SynthEffects;
  metronome: boolean;
  onSelectTrack: (track: StudioTrack) => void;
  onTogglePlay: () => void;
  onStop: () => void;
  onSeek: (seconds: number) => void;
  onToggleMetronome: () => void;
  onUpdateStems: (stems: StemTrack[]) => void;
  onUpdateEffects: (patch: Partial<SynthEffects>) => void;
  onTriggerStemTask: (task: 'extract' | 'lego' | 'repaint' | 'complete', trackClass: AceTrackClass) => void;
  onExportMix: () => Promise<void>;
  onImportStemFile: (file: File) => void;
  onNotify: (msg: string) => void;
}

const TOTAL_BARS = 48;

export const StemsStudioView: React.FC<StemsStudioViewProps> = ({
  tracks,
  activeTrack,
  isPlaying,
  currentTime,
  effects,
  metronome,
  onSelectTrack,
  onTogglePlay,
  onStop,
  onSeek,
  onToggleMetronome,
  onUpdateStems,
  onUpdateEffects,
  onTriggerStemTask,
  onExportMix,
  onImportStemFile,
  onNotify,
}) => {
  const [selectedStemId, setSelectedStemId] = useState<string>(activeTrack.stems[0]?.id || '');
  const [zoom, setZoom] = useState(1);
  const [inspectorTab, setInspectorTab] = useState<'instrument' | 'effects' | 'task'>('instrument');
  const [addingTrack, setAddingTrack] = useState(false);
  const [newTrackClass, setNewTrackClass] = useState<AceTrackClass>('strings');
  const [snapGrid, setSnapGrid] = useState(true);
  const [exporting, setExporting] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const selectedStem =
    activeTrack.stems.find((s) => s.id === selectedStemId) || activeTrack.stems[0];

  const anySolo = activeTrack.stems.some((s) => s.solo);
  const progressRatio = activeTrack.duration > 0 ? Math.min(1, currentTime / activeTrack.duration) : 0;
  const pxPerBar = Math.round(28 * zoom);
  const timelineWidth = TOTAL_BARS * pxPerBar;

  const updateStem = (id: string, patch: Partial<StemTrack>) => {
    onUpdateStems(activeTrack.stems.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  };

  const addStemTrack = (cls: AceTrackClass, mode: 'new' | 'lego' | 'extract') => {
    const meta = TRACK_CLASSES.find((c) => c.id === cls) || TRACK_CLASSES[0];
    const seed = Math.floor(Math.random() * 900) + 100;
    const newStem: StemTrack = {
      id: `${activeTrack.id}-${cls}-${Date.now()}`,
      name: meta.label,
      instrument: meta.defaultInstrument,
      trackClass: cls,
      color: meta.color,
      volume: 0.78,
      pan: 0,
      muted: false,
      solo: false,
      clips: [
        {
          id: `clip-${Date.now()}`,
          label: mode === 'lego' ? `Lego ${meta.label}` : mode === 'extract' ? `Extracted ${meta.label}` : `${meta.label} Take`,
          startBar: 1,
          endBar: 33,
          waveform: generateWaveform(seed, 80, 0.8),
        },
      ],
    };
    onUpdateStems([...activeTrack.stems, newStem]);
    setSelectedStemId(newStem.id);
    setAddingTrack(false);
    if (mode !== 'new') {
      onTriggerStemTask(mode, cls);
    } else {
      onNotify(`Added ${meta.label} stem lane.`);
    }
  };

  const handleTimelineClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const ratio = Math.max(0, Math.min(1, x / timelineWidth));
    onSeek(ratio * activeTrack.duration);
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      await onExportMix();
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="flex flex-col h-full min-h-0 bg-[#0D0D0F] text-white overflow-hidden">
      {/* Top DAW Transport Bar matching Reference 2 */}
      <header className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 bg-[#111113] border-b border-white/[0.08] shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <select
            value={activeTrack.id}
            onChange={(e) => {
              const found = tracks.find((t) => t.id === e.target.value);
              if (found) {
                onSelectTrack(found);
                setSelectedStemId(found.stems[0]?.id || '');
              }
            }}
            aria-label="Select track for Stems Studio"
            className="bg-[#1C1C20] border border-white/[0.1] rounded-lg px-3 py-1.5 text-xs font-medium text-white max-w-[200px] truncate"
          >
            {tracks.map((t) => (
              <option key={t.id} value={t.id}>
                {t.title} {t.variationLabel ? `(${t.variationLabel})` : ''}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => setSnapGrid((s) => !s)}
            className={`px-2 py-1.5 rounded-md text-xs font-mono border transition-colors ${
              snapGrid
                ? 'bg-white/[0.11] border-white/25 text-[#F4F4F5]'
                : 'bg-white/[0.04] border-white/[0.08] text-[#7E7E87]'
            }`}
            title="Toggle bar snap grid"
          >
            #
          </button>
        </div>

        {/* Center Transport Controls & Big Timecode */}
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => onSeek(0)}
              aria-label="Rewind to start"
              className="p-2 rounded-lg text-[#B8B8C0] hover:text-white hover:bg-white/[0.06]"
            >
              <SkipBack className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onTogglePlay}
              aria-label={isPlaying ? 'Pause' : 'Play'}
              className="w-9 h-9 rounded-md bg-[#F4F4F5] hover:bg-white text-[#09090B] flex items-center justify-center transition-colors"
            >
              {isPlaying ? (
                <Pause className="w-4 h-4 fill-current" />
              ) : (
                <Play className="w-4 h-4 fill-current ml-0.5" />
              )}
            </button>
            <button
              type="button"
              onClick={onStop}
              aria-label="Stop"
              className="p-2 rounded-lg text-[#B8B8C0] hover:text-white hover:bg-white/[0.06]"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
            </button>
          </div>

          <div className="font-mono tabular-nums text-lg font-semibold tracking-tight text-white px-3 py-0.5 rounded-md bg-[#09090A] border border-white/[0.06]">
            {formatDawTimecode(currentTime)}
          </div>

          <div className="hidden md:flex items-center gap-3 text-xs font-mono tabular-nums text-[#A1A1AA]">
            <span>{activeTrack.bpm} BPM</span>
            <span aria-hidden="true">·</span>
            <span>{activeTrack.timeSignature}</span>
            <span aria-hidden="true">·</span>
            <span>{activeTrack.keyScale}</span>
          </div>
        </div>

        {/* Right Zoom / Metronome / Export */}
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={onToggleMetronome}
            className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap ${
              metronome
                ? 'bg-white/[0.11] border-white/25 text-[#F4F4F5]'
                : 'bg-white/[0.04] border-white/[0.08] text-[#7E7E87] hover:text-white'
            }`}
          >
            Click {metronome ? 'On' : 'Off'}
          </button>

          <div className="hidden xl:flex items-center gap-2 w-24">
            <input
              type="range"
              min={0.65}
              max={2.1}
              step={0.05}
              value={zoom}
              onChange={(e) => setZoom(Number(e.target.value))}
              aria-label="Timeline zoom"
              className="w-full studio-slider-mini"
            />
          </div>

          <button
            type="button"
            onClick={() => {
              void handleExport();
            }}
            disabled={exporting}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md text-xs font-semibold bg-[#F4F4F5] hover:bg-white text-[#09090B] transition-colors whitespace-nowrap disabled:opacity-60"
          >
            <Download className="w-3.5 h-3.5" />
            {exporting ? 'Rendering...' : 'Export Mix'}
          </button>
        </div>
      </header>

      {/* Middle Area: Left Tool Rail + Multitrack Timeline */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* Left Narrow Tool Rail matching Reference 2 */}
        <aside className="hidden md:flex flex-col w-[164px] shrink-0 bg-[#0F0F11] border-r border-white/[0.08] p-2.5 gap-1.5 overflow-y-auto">
          <p className="px-2 pt-1 pb-1 text-[11px] font-medium text-[#71717A]">Stem Tools</p>
          <button
            type="button"
            onClick={() => setAddingTrack(true)}
            className="flex items-center gap-2.5 px-2.5 py-2.5 rounded-lg bg-[#1C1C20] hover:bg-[#29292E] border border-white/[0.06] text-left transition-colors"
          >
            <span className="w-7 h-7 rounded-md bg-white/[0.14] text-[#E4E4E7] flex items-center justify-center shrink-0">
              <Plus className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <div className="text-xs font-medium text-white truncate">New Track</div>
              <div className="text-[10px] text-[#71717A] truncate">Add stem lane</div>
            </div>
          </button>

          <button
            type="button"
            onClick={() => onTriggerStemTask('extract', selectedStem?.trackClass || 'vocals')}
            className="flex items-center gap-2.5 px-2.5 py-2.5 rounded-lg bg-[#1C1C20] hover:bg-[#29292E] border border-white/[0.06] text-left transition-colors"
          >
            <span className="w-7 h-7 rounded-md bg-[#F59E0B]/20 text-[#FCD34D] flex items-center justify-center shrink-0">
              <Scissors className="w-3.5 h-3.5" />
            </span>
            <div className="min-w-0">
              <div className="text-xs font-medium text-white truncate">Extract</div>
              <div className="text-[10px] text-[#71717A] truncate">Isolate stem</div>
            </div>
          </button>

          <button
            type="button"
            onClick={() => onTriggerStemTask('lego', selectedStem?.trackClass || 'guitar')}
            className="flex items-center gap-2.5 px-2.5 py-2.5 rounded-lg bg-[#1C1C20] hover:bg-[#29292E] border border-white/[0.06] text-left transition-colors"
          >
            <span className="w-7 h-7 rounded-md bg-[#30A46C]/15 text-[#67CE9A] flex items-center justify-center shrink-0">
              <Layers className="w-3.5 h-3.5" />
            </span>
            <div className="min-w-0">
              <div className="text-xs font-medium text-white truncate">Lego Layer</div>
              <div className="text-[10px] text-[#71717A] truncate">Add instrument</div>
            </div>
          </button>

          <button
            type="button"
            onClick={() => onTriggerStemTask('repaint', selectedStem?.trackClass || 'synth')}
            className="flex items-center gap-2.5 px-2.5 py-2.5 rounded-lg bg-[#1C1C20] hover:bg-[#29292E] border border-white/[0.06] text-left transition-colors"
          >
            <span className="w-7 h-7 rounded-md bg-[#F472B6]/15 text-[#F9A8D4] flex items-center justify-center shrink-0">
              <RefreshCw className="w-3.5 h-3.5" />
            </span>
            <div className="min-w-0">
              <div className="text-xs font-medium text-white truncate">Repaint</div>
              <div className="text-[10px] text-[#71717A] truncate">Edit region</div>
            </div>
          </button>

          <button
            type="button"
            onClick={() => onTriggerStemTask('complete', selectedStem?.trackClass || 'vocals')}
            className="flex items-center gap-2.5 px-2.5 py-2.5 rounded-lg bg-[#1C1C20] hover:bg-[#29292E] border border-white/[0.06] text-left transition-colors"
          >
            <span className="w-7 h-7 rounded-md bg-[#27C6DA]/15 text-[#E4E4E7] flex items-center justify-center shrink-0">
              <Disc3 className="w-3.5 h-3.5" />
            </span>
            <div className="min-w-0">
              <div className="text-xs font-medium text-white truncate">Complete</div>
              <div className="text-[10px] text-[#71717A] truncate">Full backing</div>
            </div>
          </button>

          <input
            ref={fileRef}
            type="file"
            accept="audio/*"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onImportStemFile(f);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="flex items-center gap-2.5 px-2.5 py-2.5 rounded-lg bg-[#1C1C20] hover:bg-[#29292E] border border-white/[0.06] text-left transition-colors mt-1"
          >
            <span className="w-7 h-7 rounded-md bg-white/[0.08] text-[#E4E4E7] flex items-center justify-center shrink-0">
              <FileAudio className="w-3.5 h-3.5" />
            </span>
            <div className="min-w-0">
              <div className="text-xs font-medium text-white truncate">Import Audio</div>
              <div className="text-[10px] text-[#71717A] truncate">WAV / MP3</div>
            </div>
          </button>
        </aside>

        {/* Center Multitrack Timeline Area */}
        <div className="flex flex-1 min-w-0 overflow-hidden">
          {/* Track Headers Column */}
          <div className="w-[196px] sm:w-[216px] shrink-0 bg-[#111113] border-r border-white/[0.08] flex flex-col overflow-y-auto">
            <div className="h-7 px-3 flex items-center justify-between border-b border-white/[0.08] text-[11px] font-medium text-[#71717A] shrink-0">
              <span>{activeTrack.stems.length} Stems</span>
              <button
                type="button"
                onClick={() => setAddingTrack((v) => !v)}
                className="text-[#E4E4E7] hover:text-white"
                aria-label="Add track"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>

            {activeTrack.stems.map((stem) => {
              const selected = stem.id === selectedStem?.id;
              const silenced = stem.muted || (anySolo && !stem.solo);
              return (
                <div
                  key={stem.id}
                  onClick={() => setSelectedStemId(stem.id)}
                  className={`h-[76px] px-3 py-2 border-b border-white/[0.06] flex flex-col justify-between cursor-pointer transition-colors ${
                    selected ? 'bg-[#F4F4F5]/[0.1]' : 'hover:bg-white/[0.025]'
                  } ${silenced ? 'opacity-55' : ''}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: stem.color }}
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-white truncate">
                          {stem.name}
                        </div>
                        <div className="text-[10px] text-[#71717A] truncate">
                          {stem.instrument}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          updateStem(stem.id, { muted: !stem.muted });
                        }}
                        aria-label={`Mute ${stem.name}`}
                        className={`w-5 h-5 rounded text-[10px] font-semibold transition-colors ${
                          stem.muted
                            ? 'bg-[#EF4444]/85 text-white'
                            : 'bg-white/[0.06] text-[#94949D] hover:text-white'
                        }`}
                      >
                        M
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          updateStem(stem.id, { solo: !stem.solo });
                        }}
                        aria-label={`Solo ${stem.name}`}
                        className={`w-5 h-5 rounded text-[10px] font-semibold transition-colors ${
                          stem.solo
                            ? 'bg-[#F59E0B] text-black'
                            : 'bg-white/[0.06] text-[#94949D] hover:text-white'
                        }`}
                      >
                        S
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {stem.muted ? (
                      <VolumeX className="w-3 h-3 text-[#71717A] shrink-0" />
                    ) : (
                      <Volume2 className="w-3 h-3 text-[#71717A] shrink-0" />
                    )}
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.01}
                      value={stem.volume}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) =>
                        updateStem(stem.id, { volume: Number(e.target.value) })
                      }
                      aria-label={`${stem.name} volume`}
                      className="flex-1 studio-slider-mini"
                    />
                    <span className="text-[10px] font-mono tabular-nums text-[#71717A] w-7 text-right">
                      {Math.round(stem.volume * 100)}
                    </span>
                  </div>
                </div>
              );
            })}

            {/* Add Track Inline Drawer */}
            {addingTrack ? (
              <div className="p-2.5 border-b border-white/[0.06] bg-[#17171A] space-y-2">
                <select
                  value={newTrackClass}
                  onChange={(e) => setNewTrackClass(e.target.value as AceTrackClass)}
                  className="w-full bg-[#09090A] border border-white/[0.1] rounded-md px-2 py-1.5 text-xs text-white"
                >
                  {TRACK_CLASSES.map((tc) => (
                    <option key={tc.id} value={tc.id}>
                      {tc.label}
                    </option>
                  ))}
                </select>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => addStemTrack(newTrackClass, 'lego')}
                    className="flex-1 py-1 rounded-md text-[11px] font-semibold bg-[#F4F4F5] text-[#09090B]"
                  >
                    Add Stem
                  </button>
                  <button
                    type="button"
                    onClick={() => setAddingTrack(false)}
                    className="px-2 py-1 rounded-md text-[11px] bg-white/[0.06] text-[#A1A1AA]"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setAddingTrack(true)}
                className="m-2.5 py-2 rounded-lg border border-dashed border-white/[0.15] hover:border-white/35 text-xs text-[#A1A1AA] hover:text-white flex items-center justify-center gap-1.5 transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                Add Track
              </button>
            )}
          </div>

          {/* Scrollable Bars + Colored Audio Clips Timeline */}
          <div className="flex-1 overflow-auto relative daw-timeline-bg">
            <div style={{ width: timelineWidth, minWidth: '100%' }} className="relative">
              {/* Bar Ruler */}
              <div
                onClick={handleTimelineClick}
                className="h-7 bg-[#111113] border-b border-white/[0.08] flex items-end sticky top-0 z-20 cursor-pointer select-none"
              >
                {Array.from({ length: TOTAL_BARS / 4 }).map((_, i) => {
                  const barNum = i * 4 + 1;
                  return (
                    <div
                      key={barNum}
                      style={{ width: pxPerBar * 4 }}
                      className="h-full border-l border-white/[0.08] pl-1.5 pb-1 flex items-end text-[10px] font-mono tabular-nums text-[#71717A] shrink-0"
                    >
                      {barNum}
                    </div>
                  );
                })}
              </div>

              {/* Stem Lanes */}
              <div onClick={handleTimelineClick} className="relative cursor-pointer">
                {activeTrack.stems.map((stem) => {
                  const silenced = stem.muted || (anySolo && !stem.solo);
                  return (
                    <div
                      key={stem.id}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedStemId(stem.id);
                        handleTimelineClick(e);
                      }}
                      className={`h-[76px] border-b border-white/[0.06] relative ${
                        silenced ? 'opacity-35' : ''
                      }`}
                    >
                      {stem.clips.map((clip) => {
                        const left = (clip.startBar - 1) * pxPerBar;
                        const width = Math.max(40, (clip.endBar - clip.startBar) * pxPerBar);
                        return (
                          <div
                            key={clip.id}
                            className="absolute top-2 bottom-2 rounded-md overflow-hidden border"
                            style={{
                              left,
                              width,
                              backgroundColor: `${stem.color}30`,
                              borderColor: `${stem.color}88`,
                            }}
                          >
                            <div
                              className="px-2 py-0.5 text-[10px] font-medium truncate text-white/95"
                              style={{ backgroundColor: `${stem.color}55` }}
                            >
                              {clip.label}
                            </div>
                            <div className="h-[calc(100%-18px)] px-1 flex items-center gap-[2px]">
                              {clip.waveform.map((pk, idx) => (
                                <span
                                  key={idx}
                                  className="flex-1 rounded-full"
                                  style={{
                                    height: `${Math.max(12, Math.round(pk * 88))}%`,
                                    backgroundColor: stem.color,
                                    opacity: 0.9,
                                  }}
                                />
                              ))}
                            </div>
                          </div>
                        );
                      })}

                      {/* Automation line on FX track matching Reference 2 */}
                      {stem.automationPoints && stem.automationPoints.length > 1 && (
                        <svg
                          className="absolute inset-0 pointer-events-none"
                          width={timelineWidth}
                          height={76}
                        >
                          <polyline
                            fill="none"
                            stroke="#F472B6"
                            strokeWidth="2"
                            strokeOpacity="0.9"
                            points={stem.automationPoints
                              .map((pt) => `${(pt.bar - 1) * pxPerBar},${70 - pt.value * 58}`)
                              .join(' ')}
                          />
                          {stem.automationPoints.map((pt, idx) => (
                            <circle
                              key={idx}
                              cx={(pt.bar - 1) * pxPerBar}
                              cy={70 - pt.value * 58}
                              r="3.5"
                              fill="#F9A8D4"
                              stroke="#0D0D0F"
                              strokeWidth="1.5"
                            />
                          ))}
                        </svg>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Vertical White Playhead Line */}
              <div
                className="absolute top-0 bottom-0 w-[2px] bg-white shadow-[0_0_10px_rgba(255,255,255,0.8)] pointer-events-none z-30"
                style={{ left: progressRatio * timelineWidth }}
              >
                <div className="w-2.5 h-2.5 -ml-[4px] bg-white rounded-b-sm" />
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Bottom Inspector Dock matching Reference 2 (3 zones) */}
      <footer className="grid grid-cols-1 lg:grid-cols-12 gap-4 px-4 py-3 bg-[#111113] border-t border-white/[0.08] shrink-0">
        {/* Left: Instrument / Effects / Knobs */}
        <div className="lg:col-span-6 flex flex-col gap-2 min-w-0">
          <div className="flex items-center gap-4 text-xs border-b border-white/[0.06] pb-1.5">
            {(['instrument', 'effects', 'task'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setInspectorTab(tab)}
                className={`capitalize font-medium transition-colors whitespace-nowrap ${
                  inspectorTab === tab
                    ? 'text-[#E4E4E7] border-b-2 border-white/45 -mb-[7px] pb-1.5'
                    : 'text-[#7E7E87] hover:text-white'
                }`}
              >
                {tab === 'task' ? 'ACE-Step Task' : tab}
              </button>
            ))}
          </div>

          {inspectorTab === 'task' ? (
            <div className="flex flex-wrap items-center gap-2 py-2">
              <span className="text-xs text-[#A1A1AA] mr-2">
                Active stem: <strong className="text-white">{selectedStem?.name}</strong>
              </span>
              {(['extract', 'lego', 'repaint', 'complete'] as const).map((task) => (
                <button
                  key={task}
                  type="button"
                  onClick={() =>
                    onTriggerStemTask(task, selectedStem?.trackClass || 'vocals')
                  }
                  className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[#222226] hover:bg-white/[0.14] border border-white/[0.08] hover:border-white/25 text-white capitalize transition-colors"
                >
                  Run {task}
                </button>
              ))}
            </div>
          ) : (
            <div className="flex items-center gap-4 overflow-x-auto pb-1">
              {/* Envelope Curve Card */}
              <div className="hidden sm:flex flex-col justify-between w-36 h-[74px] shrink-0 p-2 rounded-lg bg-[#09090A] border border-white/[0.06]">
                <span className="text-[11px] font-medium text-white truncate">
                  {selectedStem?.instrument || 'Analog Glide'}
                </span>
                <svg viewBox="0 0 120 38" className="w-full h-9">
                  <defs>
                    <linearGradient id="envFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#F4F4F5" stopOpacity="0.45" />
                      <stop offset="100%" stopColor="#F4F4F5" stopOpacity="0.02" />
                    </linearGradient>
                  </defs>
                  <path
                    d={`M 2 35 L ${Math.max(8, effects.attack * 34)} 6 L ${
                      Math.max(22, effects.attack * 34 + effects.decay * 30)
                    } ${34 - effects.sustain * 22} L ${Math.min(96, 114 - effects.release * 28)} ${
                      34 - effects.sustain * 22
                    } L 118 35 Z`}
                    fill="url(#envFill)"
                    stroke="#F4F4F5"
                    strokeWidth="2"
                  />
                </svg>
              </div>

              {/* Rotary Hardware Knobs */}
              <div className="flex items-center gap-3.5">
                <RotaryKnob
                  label="Cutoff"
                  value={(effects.cutoff - 120) / 11880}
                  defaultValue={0.44}
                  displayValue={
                    effects.cutoff >= 1000
                      ? `${(effects.cutoff / 1000).toFixed(1)}k`
                      : `${Math.round(effects.cutoff)}Hz`
                  }
                  onChange={(v) => onUpdateEffects({ cutoff: 120 + v * 11880 })}
                />
                <RotaryKnob
                  label="Reso"
                  value={(effects.resonance - 0.5) / 13.5}
                  defaultValue={0.1}
                  displayValue={effects.resonance.toFixed(1)}
                  onChange={(v) => onUpdateEffects({ resonance: 0.5 + v * 13.5 })}
                />
                <RotaryKnob
                  label="Attack"
                  value={effects.attack}
                  defaultValue={0.14}
                  displayValue={`${Math.round(effects.attack * 100)}%`}
                  onChange={(v) => onUpdateEffects({ attack: v })}
                />
                <RotaryKnob
                  label="Sustain"
                  value={effects.sustain}
                  defaultValue={0.68}
                  displayValue={`${Math.round(effects.sustain * 100)}%`}
                  onChange={(v) => onUpdateEffects({ sustain: v })}
                />
                <RotaryKnob
                  label="Reverb"
                  value={effects.reverb}
                  defaultValue={0.28}
                  accent="#27C6DA"
                  displayValue={`${Math.round(effects.reverb * 100)}%`}
                  onChange={(v) => onUpdateEffects({ reverb: v })}
                />
                <RotaryKnob
                  label="Delay"
                  value={effects.delay}
                  defaultValue={0.2}
                  accent="#30A46C"
                  displayValue={`${Math.round(effects.delay * 100)}%`}
                  onChange={(v) => onUpdateEffects({ delay: v })}
                />
                <RotaryKnob
                  label="Chorus"
                  value={effects.chorus}
                  defaultValue={0.24}
                  accent="#F6B73C"
                  displayValue={`${Math.round(effects.chorus * 100)}%`}
                  onChange={(v) => onUpdateEffects({ chorus: v })}
                />
              </div>
            </div>
          )}
        </div>

        {/* Center: Master Output & Live FFT Spectrum Analyzer */}
        <div className="lg:col-span-4 flex items-center gap-4 border-t lg:border-t-0 lg:border-l border-white/[0.06] pt-3 lg:pt-0 lg:pl-4">
          <div className="flex flex-col gap-2 w-36 shrink-0">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-[#A1A1AA]">Master</span>
              <span className="font-mono tabular-nums text-white">
                {((effects.masterGain - 1) * 12).toFixed(1)} dB
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={1.2}
              step={0.02}
              value={effects.masterGain}
              onChange={(e) => onUpdateEffects({ masterGain: Number(e.target.value) })}
              aria-label="Master output volume"
              className="w-full studio-slider"
            />
            <span className="text-[10px] text-[#63636C]">48kHz Stereo Bus</span>
          </div>
          <div className="flex-1 min-w-[140px]">
            <SpectrumAnalyzer isPlaying={isPlaying} />
          </div>
        </div>

        {/* Right: Clip Details */}
        <div className="lg:col-span-2 hidden lg:flex flex-col justify-between border-l border-white/[0.06] pl-4 text-xs">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-[#71717A]">Clip</span>
            <span
              className="w-2.5 h-2.5 rounded-full"
              style={{ backgroundColor: selectedStem?.color || '#F4F4F5' }}
            />
          </div>
          <div>
            <p className="font-semibold text-white truncate">
              {selectedStem?.name || 'None'}
            </p>
            <p className="text-[11px] text-[#7E7E87] truncate">
              {selectedStem?.instrument || '—'}
            </p>
          </div>
          <div className="space-y-0.5 text-[11px] font-mono tabular-nums text-[#7E7E87]">
            <div className="flex justify-between">
              <span>Start</span>
              <span className="text-white">
                {selectedStem?.clips[0]?.startBar ?? 1}.1.00
              </span>
            </div>
            <div className="flex justify-between">
              <span>End</span>
              <span className="text-white">
                {selectedStem?.clips[selectedStem.clips.length - 1]?.endBar ?? 49}.1.00
              </span>
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
};
