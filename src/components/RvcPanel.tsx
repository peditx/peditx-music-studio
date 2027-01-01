import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, FolderOpen, Loader2, Mic2, Package, Sparkles, Square, Undo2, Wand2 } from 'lucide-react';
import type { FxBusSettings, MasterSettings, SongMap, StemTrack, StudioTrack } from '../types/studio';
import { audioEngine } from '../lib/audioEngine';
import { localFileUrl } from '../lib/audioImport';
import { preflightJob } from '../lib/caps';
import { VOCAL_PRESETS } from '../lib/vocalPresets';
import {
  analyzeTrackSongMap, runMakeItFit, DEFAULT_VOCAL_OPTIONS,
} from '../lib/vocalStudioRender';
import {
  buildRvcConvertBody, handoffImportDecision, musicSuspended, parseRvcModels,
  parseRvcTask, rvcTransition, type RvcModel, type RvcPhase,
} from '../lib/rvc';
import {
  isDesktopRuntime, nimEnhance, nimHealth, nimSetApiKey, pickFolder, rvcDetect,
  rvcEnter, rvcExit, rvcHandoffPrepare, rvcOpenSetup, rvcRequest,
  type RvcDetectResult,
} from '../lib/tauriBridge';
import { NIM_EXPLANATION, nimDecision } from '../lib/nim';
import type { StyleMakeupPreset } from '../lib/styleDna';

interface Props {
  track: StudioTrack;
  vramGb: number;
  jobRunning: boolean;
  onCancelMusicJob: () => void;
  savedDir: string | null;
  onSavedDir: (dir: string | null) => void;
  onSuspendChange: (suspended: boolean) => void;
  songMap?: SongMap;
  onSongMapChange: (map: SongMap | undefined) => void;
  fxBus: FxBusSettings;
  master: MasterSettings;
  onApplyStems: (stems: StemTrack[], fxBus?: FxBusSettings, master?: MasterSettings) => void;
  onExportComplete: () => void;
  styleProfileNames: string[];
  /** Style DNA makeup from the selected training profile, if analyzed. */
  styleMakeup?: StyleMakeupPreset | null;
  nimEndpoint: string;
  onNimEndpoint: (endpoint: string) => void;
  onNotify: (msg: string) => void;
}

const inputCls = 'bg-white/[0.04] border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-white outline-none focus:border-[#67CE9A]/60';
const btnCls = 'px-3 py-2 rounded-lg text-xs font-semibold bg-white/[0.06] hover:bg-white/[0.1] border border-white/10 disabled:opacity-40 inline-flex items-center gap-1.5';
const primaryCls = 'px-3 py-2 rounded-lg text-xs font-bold bg-[#67CE9A] text-black hover:bg-[#7fe0ab] disabled:opacity-40 inline-flex items-center gap-1.5';

function presetForStyle(text: string): string {
  const t = text.toLowerCase();
  if (/rock|metal/.test(t)) return 'rock-anthem';
  if (/trap/.test(t)) return 'travis-scott';
  if (/emo/.test(t)) return 'juice-wrld';
  if (/r&b|rnb|soul/.test(t)) return 'the-weeknd';
  if (/rap|hip/.test(t)) return 'drake';
  return '';
}

export const RvcPanel: React.FC<Props> = (props) => {
  const { track } = props;
  const [phase, setPhase] = useState<RvcPhase>('idle');
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const [detect, setDetect] = useState<RvcDetectResult | null>(null);
  const [models, setModels] = useState<RvcModel[]>([]);
  const [modelId, setModelId] = useState('');
  const [laneId, setLaneId] = useState('');
  const [pitch, setPitch] = useState(0);
  const [indexRate, setIndexRate] = useState(0.75);
  const [protect, setProtect] = useState(0.33);
  const [status, setStatus] = useState<string[]>([]);
  const [progress, setProgress] = useState<number | null>(null);
  const [presetId, setPresetId] = useState('');
  const [layers, setLayers] = useState({ double: true, harmony: true, adlibs: false });
  const [undoStems, setUndoStems] = useState<StemTrack[] | null>(null);
  const [dryLaneId, setDryLaneId] = useState<string | null>(null);
  const [voiceName, setVoiceName] = useState('My Voice');
  const [voiceProject, setVoiceProject] = useState<'singing' | 'speaking'>('singing');
  const [voiceCategory, setVoiceCategory] = useState('natural');
  const [datasetPaths, setDatasetPaths] = useState<string[]>([]);
  const [trainingStatus, setTrainingStatus] = useState('');
  const [nimEnabled, setNimEnabled] = useState(false);
  const [nimHealthy, setNimHealthy] = useState<boolean | null>(null);
  const [nimHasKey, setNimHasKey] = useState(false);
  const [nimKeyInput, setNimKeyInput] = useState('');
  const pollRef = useRef<number | null>(null);

  const vocalLanes = useMemo(
    () => track.stems.filter((s) => s.customAudioUrl),
    [track.stems]
  );
  const lane = vocalLanes.find((s) => s.id === laneId)
    || vocalLanes.find((s) => s.trackClass === 'vocals')
    || vocalLanes[vocalLanes.length - 1];
  const model = models.find((m) => m.id === modelId) || models[0];
  const suspended = musicSuspended(phase);

  useEffect(() => { props.onSuspendChange(suspended); }, [suspended]); // eslint-disable-line
  useEffect(() => () => {
    if (pollRef.current) window.clearInterval(pollRef.current);
    if (musicSuspended(phaseRef.current)) void rvcExit().catch(() => undefined);
  }, []);

  const say = useCallback((line: string) => setStatus((prev) => [line, ...prev].slice(0, 8)), []);

  const runDetect = useCallback(async (saved?: string | null) => {
    if (!isDesktopRuntime()) { setPhase('setup'); return null; }
    setPhase((p) => rvcTransition(p, 'detect'));
    const res = await rvcDetect(saved ?? props.savedDir).catch(() => null);
    setDetect(res);
    if (res?.install_dir) props.onSavedDir(res.install_dir);
    setPhase(res?.ready ? 'idle' : 'setup');
    return res;
  }, [props.savedDir]); // eslint-disable-line

  useEffect(() => { void runDetect(); }, []); // eslint-disable-line

  const loadModels = useCallback(async () => {
    const res = await rvcRequest('GET', '/api/models/inventory');
    const list = parseRvcModels(res.data);
    setModels(list);
    if (list[0]) setModelId(list[0].id);
    say(list.length ? `${list.length} clone model(s) registered in RVC.` : 'No clone model in RVC yet — train one from a voice dataset below, or in RVC Studio.');
    return list;
  }, [say]);

  const enter = useCallback(async (): Promise<boolean> => {
    const pre = preflightJob('rvc', { modelVramMinGb: 3 }, { vramGb: props.vramGb });
    if (!pre.ok) { props.onNotify(`${pre.blockedReason} ${pre.alternative}`); return false; }
    if (props.jobRunning) {
      if (!window.confirm('A music job is running. Entering My Voice / RVC suspends Music Studio completely and cancels that job. Continue?')) return false;
      props.onCancelMusicJob();
    }
    const det = detect?.ready ? detect : await runDetect();
    if (!det?.ready || !det.install_dir) {
      props.onNotify(det?.setup_message || 'PeDitX RVC Studio is not set up yet.');
      return false;
    }
    setPhase((p) => rvcTransition(p, 'enter'));
    say('Suspending Music Studio (ACE backend stopping, VRAM freeing) and starting isolated RVC…');
    const res = await rvcEnter(det.install_dir);
    if (!res.ok) {
      setPhase('error');
      say(res.message);
      props.onNotify(res.message);
      return false;
    }
    setPhase((p) => rvcTransition(p, 'entered'));
    say('Music Studio suspended. RVC is running isolated with its own folders.');
    await loadModels();
    return true;
  }, [detect, loadModels, props, runDetect, say]);

  const exit = useCallback(async () => {
    setPhase((p) => rvcTransition(p, 'exit'));
    const res = await rvcExit();
    setPhase('idle');
    say(res.message);
  }, [say]);

  /** Prepare handoff BEFORE suspending: lane bytes need the music backend. */
  const prepareLane = useCallback(async (): Promise<{ path: string; outDir: string } | null> => {
    const url = lane?.customAudioUrl || track.audioUrl;
    if (!url) { props.onNotify('No vocal lane audio yet. Generate or import a vocal first.'); return null; }
    const bytes = await audioEngine.fetchAudioBytes(url);
    if (!bytes) { props.onNotify('Could not read the vocal lane audio. Is the backend running?'); return null; }
    const ext = (url.match(/\.(wav|mp3|flac|m4a|ogg)/i)?.[1] || 'wav').toLowerCase();
    const prepared = await rvcHandoffPrepare(`${track.title}-vocal.${ext}`, bytes);
    if (!prepared) { props.onNotify('Handoff failed (desktop app required).'); return null; }
    return { path: prepared.path, outDir: prepared.handoff_out };
  }, [lane, props, track]);

  const convert = useCallback(async (): Promise<StemTrack | null> => {
    const prepared = await prepareLane();
    if (!prepared) return null;
    if (!suspended && !(await enter())) return null;
    const list = models.length ? models : await loadModels();
    const chosen = list.find((m) => m.id === modelId) || list[0];
    if (!chosen) { props.onNotify('No clone model registered in RVC yet.'); return null; }
    setPhase((p) => rvcTransition(p, 'convert'));
    setProgress(0);
    const body = buildRvcConvertBody({
      model: chosen, speakerId: chosen.speakers[0]?.id ?? 0,
      inputAudioPath: prepared.path, outputDir: prepared.outDir,
      settings: { pitchSemitones: pitch, indexRate, protect },
    });
    const started = await rvcRequest('POST', '/api/inference/convert', body);
    if (!started.ok) {
      setPhase('active');
      const msg = `RVC conversion did not start: ${JSON.stringify(started.data).slice(0, 300)}`;
      say(msg); props.onNotify(msg);
      return null;
    }
    say(`Converting dry vocal with clone "${chosen.name}" inside isolated RVC…`);
    return await new Promise<StemTrack | null>((resolve) => {
      const tick = async () => {
        const res = await rvcRequest('GET', '/api/tasks');
        const task = parseRvcTask(res.data);
        if (task.percent != null) setProgress(task.percent);
        if (task.state === 'running' || task.state === 'unknown') return;
        if (pollRef.current) window.clearInterval(pollRef.current);
        setProgress(null);
        setPhase((p) => rvcTransition(p, task.state === 'done' ? 'converted' : 'cancel-convert'));
        if (task.state !== 'done') {
          say(task.error || `RVC conversion ${task.state}.`);
          resolve(null);
          return;
        }
        const decision = handoffImportDecision(task.outputPath, prepared.outDir);
        if (!decision.ok || !task.outputPath) { say(decision.reason || 'Import refused.'); resolve(null); return; }
        const dry: StemTrack = {
          id: `rvc-dry-${Date.now()}`,
          name: `${chosen.name} Clone (Dry)`,
          instrument: 'PeDitX RVC Studio · dry clone vocal',
          trackClass: 'vocals', color: '#67CE9A', volume: 0.9, pan: 0,
          muted: false, solo: false,
          clips: [{
            id: `rvc-clip-${Date.now()}`, label: `${chosen.name} dry`,
            startBar: 1, endBar: Math.max(2, Math.round(track.duration / 2)),
            waveform: [], sourceStartSec: 0, sourceEndSec: track.duration || undefined,
            timelineStartSec: 0,
          }],
          customAudioUrl: localFileUrl(task.outputPath),
          localAudioPath: task.outputPath,
          origin: 'rvc',
        };
        setDryLaneId(dry.id);
        say('Dry clone vocal returned. Makeup happens here in Music Studio.');
        resolve(dry);
      };
      pollRef.current = window.setInterval(() => void tick(), 1500);
      void tick();
    });
  }, [enter, indexRate, loadModels, modelId, models, pitch, prepareLane, props, protect, say, suspended, track]);

  const cancelConvert = useCallback(async () => {
    await rvcRequest('POST', '/api/inference/convert/cancel', {});
    if (pollRef.current) window.clearInterval(pollRef.current);
    setProgress(null);
    setPhase((p) => rvcTransition(p, 'cancel-convert'));
    say('Conversion cancelled; RVC process tree stopped by RVC itself.');
  }, [say]);

  /** Makeup + fit + pocket mix + master on the dry clone, A/B + undo. */
  const makeup = useCallback(async (dry: StemTrack, baseStems: StemTrack[]) => {
    say('Makeup in Music Studio: cleanup, autotune to song key, fit to song map, layers, pocket mix, master…');
    let map = props.songMap;
    if (!map) {
      map = await analyzeTrackSongMap(track);
      props.onSongMapChange(map);
    }
    const styleText = `${track.genre} ${props.styleProfileNames.join(' ')}`;
    const chosenPreset = presetId || presetForStyle(styleText);
    const result = await runMakeItFit({
      track: { ...track, stems: baseStems },
      vocal: dry,
      map,
      options: {
        ...DEFAULT_VOCAL_OPTIONS,
        autotune: true,
        double: layers.double,
        harmonyUp: layers.harmony,
        harmonyDown: false,
        backing: layers.harmony,
        adlibs: layers.adlibs,
        pocket: true,
        presetId: chosenPreset || undefined,
        styleMakeup: props.styleMakeup || undefined,
        targetLufs: -14,
      },
      fxBus: props.fxBus,
      master: props.master,
    });
    setUndoStems(baseStems);
    props.onApplyStems(result.stems, result.fxBus, result.master);
    result.lines.forEach(say);
    say('Complete song ready: finished clone vocal seated in the mix. Dry lane kept muted for A/B.');
  }, [layers, presetId, props, say, track]);

  /** One flow: RVC clone (isolated) -> makeup/fit/mix/master -> export. */
  const finishSong = useCallback(async (exportAfter: boolean) => {
    try {
      const dry = await convert();
      if (!dry) return;
      await exit();
      let vocalForMakeup = dry;
      const decision = nimDecision({
        config: { endpoint: props.nimEndpoint, enabled: nimEnabled },
        healthy: nimHealthy, vramGb: props.vramGb, hasApiKey: nimHasKey,
      });
      say(decision.reason);
      if (decision.use && dry.customAudioUrl) {
        const dryBytes = await audioEngine.fetchAudioBytes(dry.customAudioUrl);
        if (dryBytes) {
          const enhanced = await nimEnhance(props.nimEndpoint, 'dry-clone.wav', dryBytes);
          say(enhanced.message);
          if (enhanced.ok && enhanced.bytes) {
            const saved = await rvcHandoffPrepare('nim-enhanced-clone.wav', enhanced.bytes);
            if (saved) {
              vocalForMakeup = {
                ...dry, id: `nim-enhanced-${Date.now()}`,
                name: `${dry.name} + Studio Voice NIM`,
                instrument: 'NVIDIA Studio Voice NIM enhanced clone vocal',
                customAudioUrl: localFileUrl(saved.path), localAudioPath: saved.path,
              };
            }
          }
        }
      }
      const base = vocalForMakeup === dry
        ? [...track.stems, dry]
        : [...track.stems, { ...dry, muted: true }, vocalForMakeup];
      props.onApplyStems(base);
      await makeup(vocalForMakeup, base);
      if (exportAfter) {
        say('Exporting the complete song with cover…');
        props.onExportComplete();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      say(msg); props.onNotify(msg);
      if (musicSuspended(phaseRef.current)) await exit().catch(() => undefined);
    }
  }, [convert, exit, makeup, nimEnabled, nimHasKey, nimHealthy, props, say, track.stems]);

  /** Export categorized voice samples as an RVC-ready handoff package. */
  const exportDataset = useCallback(async () => {
    const lanes = track.stems.filter((s) => s.customAudioUrl
      && (s.origin === 'recording' || s.trackClass === 'vocals'));
    if (!lanes.length) { props.onNotify('No recording/vocal lanes to package. Record or import categorized samples first.'); return; }
    const paths: string[] = [];
    for (const [i, s] of lanes.entries()) {
      const bytes = await audioEngine.fetchAudioBytes(s.customAudioUrl as string);
      if (!bytes) continue;
      const prepared = await rvcHandoffPrepare(
        `voice-dataset/${voiceName}/${voiceProject}/${voiceCategory}/take-${i + 1}.wav`, bytes);
      if (prepared) paths.push(prepared.path);
    }
    if (!paths.length) { props.onNotify('Dataset package failed: no readable samples.'); return; }
    setDatasetPaths(paths);
    say(`Voice dataset package ready in handoff: ${paths.length} ${voiceProject} sample(s), category "${voiceCategory}". Singing and speaking are never mixed.`);
  }, [props, say, track.stems, voiceCategory, voiceName, voiceProject]);

  /** Hand the package to RVC: profile -> import -> dataset -> train there. */
  const trainInRvc = useCallback(async () => {
    if (!datasetPaths.length) { props.onNotify('Export the voice dataset package first.'); return; }
    if (!suspended && !(await enter())) return;
    try {
      const profilesRes = await rvcRequest('GET', '/api/profiles');
      const data = (profilesRes.data as { data?: { profiles?: { id: string; name: string }[] } })?.data;
      let profile = data?.profiles?.find((p) => p.name.toLowerCase() === voiceName.toLowerCase());
      if (!profile) {
        const created = await rvcRequest('POST', '/api/profiles', { name: voiceName });
        profile = (created.data as { data?: { profile?: { id: string; name: string } } })?.data?.profile
          || (created.data as { data?: { id: string; name: string } })?.data;
      }
      if (!profile?.id) throw new Error('RVC did not return a voice profile.');
      const imported = await rvcRequest('POST', '/api/recordings/import', {
        paths: datasetPaths, project: voiceProject, category: voiceCategory,
        mode: 'copy', profileId: profile.id,
      });
      if (!imported.ok) throw new Error(`RVC import failed: ${JSON.stringify(imported.data).slice(0, 300)}`);
      const sent = await rvcRequest('POST', '/api/recordings/send-to-dataset', {
        expName: '', category: '', project: voiceProject, allProject: true, profileId: profile.id,
      });
      const sentData = (sent.data as { data?: { expName?: string; datasetDir?: string } })?.data;
      if (!sent.ok || !sentData?.datasetDir || !sentData.expName) {
        throw new Error(`RVC dataset step failed: ${JSON.stringify(sent.data).slice(0, 300)}`);
      }
      say(`Dataset handed to RVC: ${sentData.expName} (${voiceProject} only). Training runs in RVC, not here.`);
      const train = await rvcRequest('POST', '/api/training/one-click', {
        expName: sentData.expName, sampleRate: '40k', version: 'v2', ifF0: true,
        trainsetDir: sentData.datasetDir, cpuProcesses: 4, normalizeLoudness: true,
        maxSliceSeconds: 3.7, gpuIndices: '0', speakerId: 0, totalEpoch: 200,
        saveEveryEpoch: 25, batchSize: 0, cacheDataInGpu: false, memoryMode: 'auto',
        halfPrecision: true, saveOnlyLatest: false, saveEveryWeights: true,
        pretrainedGPath: '', pretrainedDPath: '', gpus: '0', baseModelPath: '',
        resumeMode: '', trainingMode: 'single', indexAlgorithm: 'IndexIVFFlat',
      });
      if (!train.ok) throw new Error(`RVC training did not start: ${JSON.stringify(train.data).slice(0, 300)}`);
      setTrainingStatus(`Training "${sentData.expName}" in isolated RVC…`);
      const poll = window.setInterval(async () => {
        const res = await rvcRequest('GET', '/api/tasks');
        const tasks = (res.data as { data?: { tasks?: Record<string, { state?: string; progress?: { percent?: number; detail?: string }; messageEn?: string }> } })?.data?.tasks || {};
        const task = Object.entries(tasks).find(([k]) => k.includes(sentData.expName as string))?.[1];
        if (!task) return;
        setTrainingStatus(`RVC training ${sentData.expName}: ${task.state}${task.progress?.percent != null ? ` · ${Math.round(task.progress.percent)}%` : ''}${task.progress?.detail ? ` · ${task.progress.detail}` : ''}`);
        if (task.state && task.state !== 'running') {
          window.clearInterval(poll);
          if (task.state === 'completed' || task.state === 'done') {
            say('Clone trained in RVC. Registering it here by name…');
            await loadModels();
          } else {
            say(task.messageEn || `RVC training ${task.state}.`);
          }
        }
      }, 4000);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setTrainingStatus(msg); say(msg); props.onNotify(msg);
    }
  }, [datasetPaths, enter, loadModels, props, say, suspended, voiceCategory, voiceName, voiceProject]);

  const pickFolderFlow = async () => {
    const dir = await pickFolder();
    if (!dir) return;
    props.onSavedDir(dir);
    await runDetect(dir);
  };

  return (
    <div className="space-y-3 text-zinc-200">
      <div>
        <h3 className="text-sm font-bold flex items-center gap-2"><Mic2 className="w-4 h-4 text-[#67CE9A]" /> My Voice / RVC</h3>
        <p className="text-xs text-zinc-400 mt-1">
          RVC returns a dry clone vocal with no settings — cleanup, autotune, fit, layers,
          pocket mix and master happen here, so you get a complete song. Entering RVC
          suspends Music Studio completely and frees the GPU; RVC runs isolated in its
          own folders. Voice-clone training also belongs to RVC; here we only prepare
          the categorized dataset.
        </p>
      </div>

      <div className="flex flex-wrap gap-1 text-[11px]">
        {['1 Generate', '2 Poster', '3 RVC clone (isolated)', '4 Makeup · fit · mix · master', '5 Export complete song'].map((s) => (
          <span key={s} className="px-2 py-1 rounded-full bg-white/[0.05] border border-white/10">{s}</span>
        ))}
      </div>

      {suspended && (
        <div className="rounded-lg border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-xs text-amber-200">
          Music Studio is suspended — ACE backend stopped, GPU handed to isolated RVC.
          Exit RVC to resume music exactly where it was.
        </div>
      )}

      {phase === 'setup' || !detect?.ready ? (
        <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3 space-y-2">
          <p className="text-xs">{detect?.setup_message || 'PeDitX RVC Studio was not found on this machine.'}</p>
          <p className="text-[11px] text-zinc-500">Nothing downloads automatically. Pick its folder if it is installed, or open the download page and install it yourself.</p>
          <div className="flex flex-wrap gap-2">
            <button className={btnCls} onClick={() => void pickFolderFlow()}><FolderOpen className="w-3.5 h-3.5" /> Pick RVC folder</button>
            <button className={btnCls} onClick={() => void rvcOpenSetup(detect?.install_dir).then((r) => props.onNotify(r.message))}>
              <Download className="w-3.5 h-3.5" /> {detect?.exe_path ? 'Open RVC Studio setup' : 'Open RVC download page'}
            </button>
            <button className={btnCls} onClick={() => void runDetect()}>Check again</button>
          </div>
          {detect?.candidates_checked?.length ? (
            <p className="text-[10px] text-zinc-600">Checked: {detect.candidates_checked.slice(0, 6).join(' · ')}</p>
          ) : null}
        </div>
      ) : (
        <p className="text-[11px] text-zinc-500">RVC found: {detect.install_dir} · data: {detect.data_dir}</p>
      )}

      <div className="grid gap-2">
        <label className="text-[11px] text-zinc-400">Vocal lane to clone
          <select className={`${inputCls} w-full mt-1`} value={lane?.id || ''} onChange={(e) => setLaneId(e.target.value)}>
            {vocalLanes.length === 0 && <option value="">No lane audio yet</option>}
            {vocalLanes.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
        <label className="text-[11px] text-zinc-400">Clone model (registered in RVC)
          <select className={`${inputCls} w-full mt-1`} value={model?.id || ''} onChange={(e) => setModelId(e.target.value)} disabled={!models.length}>
            {models.length === 0 && <option value="">Enter RVC to list clone models</option>}
            {models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        </label>
        <div className="grid grid-cols-3 gap-2 text-[11px] text-zinc-400">
          <label>Pitch (semitones)<input type="number" min={-24} max={24} className={`${inputCls} w-full mt-1`} value={pitch} onChange={(e) => setPitch(Number(e.target.value))} /></label>
          <label>Index rate<input type="number" min={0} max={1} step={0.05} className={`${inputCls} w-full mt-1`} value={indexRate} onChange={(e) => setIndexRate(Number(e.target.value))} /></label>
          <label>Protect<input type="number" min={0} max={0.5} step={0.01} className={`${inputCls} w-full mt-1`} value={protect} onChange={(e) => setProtect(Number(e.target.value))} /></label>
        </div>
        <label className="text-[11px] text-zinc-400">Makeup artist preset (optional, style-inspired)
          <select className={`${inputCls} w-full mt-1`} value={presetId} onChange={(e) => setPresetId(e.target.value)}>
            <option value="">{props.styleMakeup ? `Style DNA makeup: ${props.styleMakeup.name}` : 'Auto from song style / training profile'}</option>
            {VOCAL_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <div className="flex flex-wrap gap-3 text-xs">
          {(['double', 'harmony', 'adlibs'] as const).map((k) => (
            <label key={k} className="flex items-center gap-1.5">
              <input type="checkbox" checked={layers[k]} onChange={(e) => setLayers({ ...layers, [k]: e.target.checked })} />
              {k === 'double' ? 'Chorus double' : k === 'harmony' ? 'Harmony + backing' : 'Adlibs'}
            </label>
          ))}
        </div>
      </div>

      {progress != null && (
        <div className="h-2 rounded bg-white/10 overflow-hidden">
          <div className="h-full bg-[#67CE9A] transition-all" style={{ width: `${Math.min(100, progress)}%` }} />
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        {!suspended ? (
          <button className={btnCls} disabled={!detect?.ready} onClick={() => void enter()}>
            <Mic2 className="w-3.5 h-3.5" /> Enter RVC (suspend music)
          </button>
        ) : (
          <button className={btnCls} onClick={() => void exit()}><Square className="w-3.5 h-3.5" /> Exit RVC &amp; resume music</button>
        )}
        <button className={primaryCls} disabled={!detect?.ready || phase === 'converting'} onClick={() => void finishSong(false)}>
          {phase === 'converting' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wand2 className="w-3.5 h-3.5" />}
          Finish my song
        </button>
        <button className={btnCls} disabled={!detect?.ready || phase === 'converting'} onClick={() => void finishSong(true)}>
          <Sparkles className="w-3.5 h-3.5" /> Finish + export with cover
        </button>
        {phase === 'converting' && (
          <button className={btnCls} onClick={() => void cancelConvert()}>Cancel — I changed my mind</button>
        )}
        {undoStems && (
          <button className={btnCls} onClick={() => { props.onApplyStems(undoStems); setUndoStems(null); say('Makeup undone. Dry clone lane kept.'); }}>
            <Undo2 className="w-3.5 h-3.5" /> Undo makeup
          </button>
        )}
      </div>
      {dryLaneId && <p className="text-[11px] text-zinc-500">A/B: dry clone lane is kept muted next to the finished vocal — unmute it to compare.</p>}

      <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3 space-y-2">
        <h4 className="text-xs font-bold">NVIDIA NIM enhancement (optional)</h4>
        <p className="text-[11px] text-zinc-500">{NIM_EXPLANATION}</p>
        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={nimEnabled} onChange={(e) => setNimEnabled(e.target.checked)} />
          Enhance dry clone with Studio Voice NIM before makeup (A/B vs DSP kept)
        </label>
        <input className={`${inputCls} w-full`} value={props.nimEndpoint}
          onChange={(e) => { props.onNimEndpoint(e.target.value); setNimHealthy(null); }}
          placeholder="NIM endpoint, e.g. http://127.0.0.1:9000 (your Linux container) or NVIDIA API" />
        <div className="flex gap-2">
          <input className={`${inputCls} flex-1`} type="password" value={nimKeyInput}
            onChange={(e) => setNimKeyInput(e.target.value)}
            placeholder="NVIDIA API key (session only, never stored)" />
          <button className={btnCls} onClick={() => void nimSetApiKey(nimKeyInput).then((has) => { setNimHasKey(has); setNimKeyInput(''); say(has ? 'API key held in memory for this session only.' : 'API key cleared.'); })}>
            Set key
          </button>
          <button className={btnCls} onClick={() => void nimHealth(props.nimEndpoint).then((r) => { setNimHealthy(r.ok); say(r.message); })}>
            Health check
          </button>
        </div>
        {nimHealthy != null && (
          <p className="text-[11px]">{nimHealthy ? 'NIM reachable — enhancement will run, DSP chain stays as A/B.' : 'NIM unreachable — built-in DSP makeup will be used.'}</p>
        )}
      </div>

      <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3 space-y-2">
        <div role="status" className="rounded-lg border border-white/10 bg-white/[0.03] p-3 text-[11px] leading-relaxed">
          <b>Voice training, step by step:</b>{' '}
          1) Choose Singing or Speaking (never mixed) → 2) pick category + samples from a vocal lane →
          3) Export dataset package ({datasetPaths.length} sample(s) ready) → 4) Hand to RVC &amp; train there
          {detect?.ready ? '' : ' (first pick the RVC folder above)'} → 5) clone returns here by name for conversion + makeup.
          {trainingStatus ? <span className="block mt-1 text-[#67CE9A]">{trainingStatus}</span> : null}
        </div>
        <h4 className="text-xs font-bold flex items-center gap-1.5"><Package className="w-3.5 h-3.5" /> Voice dataset → train clone in RVC</h4>
        <p className="text-[11px] text-zinc-500">
          Record/import categorized samples here; the package is handed to RVC, which owns
          clone training. Singing and speaking stay separate, never mixed.
        </p>
        <div className="grid grid-cols-3 gap-2">
          <input className={inputCls} value={voiceName} onChange={(e) => setVoiceName(e.target.value)} placeholder="Voice profile name" />
          <select className={inputCls} value={voiceProject} onChange={(e) => setVoiceProject(e.target.value as 'singing' | 'speaking')}>
            <option value="singing">Singing</option>
            <option value="speaking">Speaking</option>
          </select>
          <input className={inputCls} value={voiceCategory} onChange={(e) => setVoiceCategory(e.target.value)} placeholder="Category" />
        </div>
        <div className="flex flex-wrap gap-2">
          <button className={btnCls} onClick={() => void exportDataset()}>Export dataset package to handoff</button>
          <button className={btnCls} disabled={!datasetPaths.length || !detect?.ready} onClick={() => void trainInRvc()}>
            Hand to RVC &amp; train clone there
          </button>
        </div>
        {trainingStatus && <p className="text-[11px] text-zinc-400">{trainingStatus}</p>}
      </div>

      {status.length > 0 && (
        <ul className="space-y-1 text-[11px] text-zinc-400">
          {status.map((line, i) => <li key={i}>· {line}</li>)}
        </ul>
      )}
    </div>
  );
};
