import React, { useMemo, useRef, useState } from 'react';
import { AudioLines, Mic, Sparkles, Upload, Wand2 } from 'lucide-react';
import type {
  FxBusSettings, MasterSettings, SongMap, StemTrack, StudioTrack, ViewRoute,
} from '../types/studio';
import { NOTE_NAMES } from '../lib/autoTune';
import { chordName, parseChord } from '../lib/chords';
import { VOCAL_PRESETS } from '../lib/vocalPresets';
import { buildVocalGenerationPrompt, songMapKeyLabel } from '../lib/vocalStudio';
import {
  analyzeTrackSongMap, runMakeItFit, DEFAULT_VOCAL_OPTIONS, type VocalStudioOptions,
} from '../lib/vocalStudioRender';

interface Props {
  track: StudioTrack;
  tracks: StudioTrack[];
  onSelectTrack: (t: StudioTrack) => void;
  songMap?: SongMap;
  onSongMapChange: (map: SongMap | undefined) => void;
  onUpdateStems: (stems: StemTrack[]) => void;
  fxBus: FxBusSettings;
  onFxBusChange: (s: FxBusSettings) => void;
  master: MasterSettings;
  onMasterChange: (s: MasterSettings) => void;
  onImportVocalFile: (f: File) => void;
  onGenerateVocal: (prompt: string, lyrics: string) => Promise<string>;
  jobRunning?: boolean;
  onCancelJob?: () => void;
  onExportMix: () => void;
  onNavigate: (route: ViewRoute) => void;
  onNotify: (msg: string) => void;
  apiStatus: string;
}

const inputCls = 'bg-white/[0.04] border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-white outline-none focus:border-[#67CE9A]/60';
const btnCls = 'px-3 py-2 rounded-lg text-xs font-semibold bg-white/[0.06] hover:bg-white/[0.1] border border-white/10 disabled:opacity-40';

export const VocalStudioView: React.FC<Props> = (props) => {
  const { track, songMap, onSongMapChange } = props;
  const [busy, setBusy] = useState('');
  const [report, setReport] = useState<string[]>([]);
  const [options, setOptions] = useState<VocalStudioOptions>(DEFAULT_VOCAL_OPTIONS);
  const [vocalId, setVocalId] = useState('');
  const [lyrics, setLyrics] = useState(track.lyrics || '');
  const [style, setStyle] = useState('modern pop vocal');
  const [confirmGenerate, setConfirmGenerate] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const vocalLanes = useMemo(
    () => track.stems.filter((s) => s.customAudioUrl && (s.trackClass === 'vocals' || s.trackClass === 'backing_vocals' || s.origin === 'recording')),
    [track.stems]
  );
  const vocal = vocalLanes.find((s) => s.id === vocalId) || vocalLanes[vocalLanes.length - 1];
  const hasMusic = Boolean(track.audioUrl || track.stems.some((s) => s.customAudioUrl));

  const analyze = async () => {
    setBusy('Analyzing the music…');
    try {
      const map = await analyzeTrackSongMap(track);
      onSongMapChange(map);
      setReport([
        `Song map: ${map.bpm} BPM (confidence ${Math.round(map.tempoConfidence * 100)}%), key ${songMapKeyLabel(map)} (${Math.round(map.keyConfidence * 100)}%).`,
        `Sections: ${map.sections.map((s) => `${s.label} ${s.startSec.toFixed(0)}–${s.endSec.toFixed(0)}s`).join(' · ')}`,
        'Analysis is an estimate — edit BPM, key, chords and section labels below.',
      ]);
    } catch (err) {
      props.onNotify(err instanceof Error ? err.message : String(err));
    } finally { setBusy(''); }
  };

  const makeFit = async () => {
    if (!songMap) { props.onNotify('Analyze the song first.'); return; }
    if (!vocal) { props.onNotify('No vocal lane yet. Record, import, or generate a vocal.'); return; }
    setBusy('Making the vocal fit the music…');
    try {
      const result = await runMakeItFit({
        track, vocal, map: songMap, options, fxBus: props.fxBus, master: props.master,
      });
      props.onUpdateStems(result.stems);
      if (result.fxBus) props.onFxBusChange(result.fxBus);
      if (result.master) props.onMasterChange(result.master);
      setReport(result.lines);
    } catch (err) {
      props.onNotify(err instanceof Error ? err.message : String(err));
    } finally { setBusy(''); }
  };

  const generate = async () => {
    if (!songMap) return;
    setConfirmGenerate(false);
    setBusy('Generating vocal on the GPU…');
    try {
      const prompt = buildVocalGenerationPrompt(songMap, style);
      const message = await props.onGenerateVocal(prompt, lyrics);
      setReport([message, 'Then press “Make it fit” to lock the generated vocal to the song map.']);
    } catch (err) {
      props.onNotify(err instanceof Error ? err.message : String(err));
    } finally { setBusy(''); }
  };

  const editMap = (patch: Partial<SongMap>) => {
    if (songMap) onSongMapChange({ ...songMap, ...patch, source: 'edited' });
  };
  const toggle = (key: keyof VocalStudioOptions, label: string) => (
    <label key={key} className="flex items-center gap-2 text-xs text-zinc-300">
      <input type="checkbox" checked={Boolean(options[key])}
        onChange={(e) => setOptions({ ...options, [key]: e.target.checked })} />
      {label}
    </label>
  );

  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-3">
      <div>
        <h1 className="text-lg font-bold flex items-center gap-2"><AudioLines className="w-5 h-5 text-[#67CE9A]" /> Vocal Studio</h1>
        <p className="text-xs text-zinc-400 mt-1 max-w-3xl">
          The vocal is built and seated from the song map — beat grid, chords, sections — instead of
          being glued onto the music afterwards. Analysis is an estimate and fully editable.
          AI vocal quality (especially Persian) is unproven until your Windows/GPU test.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <select className={inputCls} value={track.id}
          onChange={(e) => { const t = props.tracks.find((x) => x.id === e.target.value); if (t) props.onSelectTrack(t); }}>
          {props.tracks.length === 0 && <option value={track.id}>No track yet</option>}
          {props.tracks.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
        </select>
        <button className={btnCls} disabled={!hasMusic || Boolean(busy)} onClick={analyze}>
          {songMap ? 'Re-analyze song' : 'Analyze song'}
        </button>
        {busy && <span className="text-xs text-[#67CE9A]">{busy}</span>}
        {props.jobRunning && props.onCancelJob && (
          <button className={btnCls} onClick={props.onCancelJob}>Cancel generation</button>
        )}
        {!hasMusic && <span className="text-xs text-amber-300">Import or generate the music first (Create / Library).</span>}
      </div>

      {songMap && (
        <section className="border border-white/10 rounded-xl p-4 space-y-3 bg-white/[0.02]">
          <h2 className="text-sm font-semibold">Song Map</h2>
          <div className="flex flex-wrap gap-3 items-end">
            <label className="text-[11px] text-zinc-400">BPM<br />
              <input className={inputCls} type="number" step="0.5" value={songMap.bpm}
                onChange={(e) => editMap({ bpm: Number(e.target.value) || songMap.bpm })} /></label>
            <label className="text-[11px] text-zinc-400">Key<br />
              <select className={inputCls} value={songMap.keyRootPc}
                onChange={(e) => editMap({ keyRootPc: Number(e.target.value) })}>
                {NOTE_NAMES.map((n, i) => <option key={n} value={i}>{n}</option>)}
              </select></label>
            <label className="text-[11px] text-zinc-400">Scale<br />
              <select className={inputCls} value={songMap.keyScale}
                onChange={(e) => editMap({ keyScale: e.target.value as SongMap['keyScale'] })}>
                <option value="major">Major</option><option value="minor">Minor</option>
              </select></label>
            <span className="text-[11px] text-zinc-500">
              tempo confidence {Math.round(songMap.tempoConfidence * 100)}% · key confidence {Math.round(songMap.keyConfidence * 100)}%
            </span>
          </div>
          <div>
            <div className="text-[11px] text-zinc-400 mb-1">Chords per bar (editable, e.g. Am F C G)</div>
            <input className={`${inputCls} w-full`} value={songMap.chords.map((c) => chordName(c)).join(' ')}
              onChange={(e) => {
                const parsed = e.target.value.split(/[\s,|]+/).filter(Boolean).map(parseChord).filter(Boolean);
                if (parsed.length) editMap({ chords: parsed.map((c, i) => ({ bar: i + 1, root: c!.root, quality: c!.quality })) });
              }} />
          </div>
          <div className="flex flex-wrap gap-2">
            {songMap.sections.map((s, i) => (
              <span key={s.id} className="flex items-center gap-1.5 text-[11px] bg-white/[0.04] border border-white/10 rounded-lg px-2 py-1">
                <input className="bg-transparent w-16 outline-none text-white" value={s.label}
                  onChange={(e) => editMap({ sections: songMap.sections.map((x, xi) => xi === i ? { ...x, label: e.target.value } : x) })} />
                {s.startSec.toFixed(0)}–{s.endSec.toFixed(0)}s · energy {Math.round(s.energy * 100)}%
              </span>
            ))}
          </div>
        </section>
      )}

      <section className="border border-white/10 rounded-xl p-4 space-y-3 bg-white/[0.02]">
        <h2 className="text-sm font-semibold">Vocal entrance</h2>
        <div className="flex flex-wrap gap-2 items-center">
          <button className={btnCls} onClick={() => props.onNavigate('stems')}><Mic className="w-3.5 h-3.5 inline mr-1" />Record in Studio lanes</button>
          <button className={btnCls} onClick={() => fileRef.current?.click()}><Upload className="w-3.5 h-3.5 inline mr-1" />Import vocal file</button>
          <input ref={fileRef} type="file" accept="audio/*" className="hidden"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) props.onImportVocalFile(f); e.target.value = ''; }} />
          <select className={inputCls} value={vocal?.id || ''} onChange={(e) => setVocalId(e.target.value)}>
            {vocalLanes.length === 0 && <option value="">No vocal lane yet</option>}
            {vocalLanes.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </div>
        <div className="grid md:grid-cols-2 gap-3">
          <label className="text-[11px] text-zinc-400">Lyrics for AI vocal
            <textarea className={`${inputCls} w-full h-20 mt-1`} value={lyrics} onChange={(e) => setLyrics(e.target.value)} /></label>
          <div className="space-y-2">
            <label className="text-[11px] text-zinc-400 block">Style / artist preset
              <select className={`${inputCls} w-full mt-1`} value={options.presetId || ''}
                onChange={(e) => setOptions({ ...options, presetId: e.target.value || undefined })}>
                <option value="">No artist preset</option>
                {VOCAL_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select></label>
            <input className={`${inputCls} w-full`} value={style} onChange={(e) => setStyle(e.target.value)} placeholder="Vocal style" />
            {!confirmGenerate ? (
              <button className={btnCls} disabled={!songMap || Boolean(busy)} onClick={() => setConfirmGenerate(true)}>
                <Sparkles className="w-3.5 h-3.5 inline mr-1" />Generate AI vocal from song map
              </button>
            ) : (
              <div className="text-xs bg-amber-400/10 border border-amber-300/30 rounded-lg p-2.5 space-y-2">
                <div>GPU run (Lego vocals) with prompt from the song map. Backend: {props.apiStatus}. Continue?</div>
                <div className="flex gap-2">
                  <button className={btnCls} onClick={generate}>Yes, generate</button>
                  <button className={btnCls} onClick={() => setConfirmGenerate(false)}>Cancel</button>
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      <section className="border border-[#67CE9A]/30 rounded-xl p-4 space-y-3 bg-[#67CE9A]/[0.03]">
        <h2 className="text-sm font-semibold">Make it fit</h2>
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-2">
          {toggle('cleanup', 'Breath / silence cleanup')}
          {toggle('sectionEnergy', 'Section energy matching')}
          {toggle('double', 'Chorus double')}
          {toggle('harmonyUp', 'Harmony up (chord tones)')}
          {toggle('harmonyDown', 'Harmony down (chord tones)')}
          {toggle('backing', 'Backing vocal')}
          {toggle('adlibs', 'Adlibs in gaps')}
          {toggle('pocket', 'Pocket mix (carve + duck + space)')}
        </div>
        <div className="flex flex-wrap gap-4 text-[11px] text-zinc-400">
          <label>Timing strength {Math.round(options.timingStrength * 100)}%
            <input type="range" min={0} max={1} step={0.05} value={options.timingStrength}
              onChange={(e) => setOptions({ ...options, timingStrength: Number(e.target.value) })} /></label>
          <label>Chord pitch strength {Math.round(options.chordStrength * 100)}%
            <input type="range" min={0} max={1} step={0.05} value={options.chordStrength}
              onChange={(e) => setOptions({ ...options, chordStrength: Number(e.target.value) })} /></label>
          <label>Loudness target
            <select className={`${inputCls} ml-2`} value={options.targetLufs}
              onChange={(e) => setOptions({ ...options, targetLufs: Number(e.target.value) })}>
              <option value={-14}>Streaming −14 LUFS</option>
              <option value={-9}>Loud −9 LUFS</option>
              <option value={-16}>Dynamic −16 LUFS</option>
            </select></label>
        </div>
        <div className="flex flex-wrap gap-2">
          <button className="px-4 py-2.5 rounded-lg text-sm font-bold bg-[#67CE9A] text-black disabled:opacity-40"
            disabled={!songMap || !vocal || Boolean(busy)} onClick={makeFit}>
            <Wand2 className="w-4 h-4 inline mr-1.5" />Make it fit
          </button>
          <button className={btnCls} onClick={() => props.onNavigate('stems')}>Lanes are in this Studio (A/B, undo)</button>
          <button className={btnCls} onClick={props.onExportMix}>Export full mix</button>
        </div>
        {!vocal && <p className="text-xs text-amber-300">Next step: record, import, or generate a vocal lane.</p>}
        {!songMap && <p className="text-xs text-amber-300">Next step: analyze the song to build its map.</p>}
      </section>

      {report.length > 0 && (
        <section className="border border-white/10 rounded-xl p-4 bg-white/[0.02]">
          <h2 className="text-sm font-semibold mb-2">Fit report</h2>
          <ul className="text-xs text-zinc-300 space-y-1">
            {report.map((line, i) => <li key={i}>{line}</li>)}
          </ul>
        </section>
      )}
    </div>
  );
};
