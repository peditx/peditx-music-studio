import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Circle, Mic, Square } from 'lucide-react';
import { TRACK_CLASSES } from '../data/aceCatalog';
import type { AceTrackClass, StemTrack, StudioTrack } from '../types/studio';
import { audioEngine } from '../lib/audioEngine';
import { localFileUrl } from '../lib/audioImport';
import {
  addCompSegment,
  clampLatencyMs,
  compDurationSec,
  countInClicks,
  countInDurationSec,
  listMicDevices,
  micErrorMessage,
  MicCapture,
  newTakeId,
  punchRange,
  renderCompChannels,
  takePlacementSec,
  takeToStem,
  takeWaveform,
  type CompSegment,
  type MicDevice,
  type RecordedTake,
} from '../lib/recording';
import { encodeWav } from '../lib/wavEncode';
import { isDesktopRuntime, saveRecordingFile } from '../lib/tauriBridge';
import { normalizeClips, syncClipBars } from '../lib/clipEdit';

interface RecordPanelProps {
  activeTrack: StudioTrack;
  selection: { start: number; end: number } | null;
  currentTime: number;
  isPlaying: boolean;
  secPerBar: number;
  onSeek: (seconds: number) => void;
  onTogglePlay: () => void;
  onCommitStems: (stems: StemTrack[]) => void;
  onNotify: (msg: string) => void;
}

type Phase = 'idle' | 'countin' | 'recording';

export const RecordPanel: React.FC<RecordPanelProps> = ({
  activeTrack,
  selection,
  currentTime,
  isPlaying,
  secPerBar,
  onSeek,
  onTogglePlay,
  onCommitStems,
  onNotify,
}) => {
  const [devices, setDevices] = useState<MicDevice[]>([]);
  const [deviceId, setDeviceId] = useState('');
  const [micOpen, setMicOpen] = useState(false);
  const [level, setLevel] = useState(0);
  const [monitoring, setMonitoring] = useState(false);
  const [countInBeats, setCountInBeats] = useState(4);
  const [punchEnabled, setPunchEnabled] = useState(false);
  const [role, setRole] = useState<AceTrackClass>('vocals');
  const [latencyMs, setLatencyMs] = useState(0);
  const [phase, setPhase] = useState<Phase>('idle');
  const [takes, setTakes] = useState<RecordedTake[]>([]);
  const [compSegments, setCompSegments] = useState<CompSegment[]>([]);
  const [ranges, setRanges] = useState<Record<string, { start: string; end: string }>>({});
  const [busy, setBusy] = useState(false);
  const captureRef = useRef<MicCapture | null>(null);
  const meterRef = useRef<number | null>(null);
  const timersRef = useRef<number[]>([]);
  const recordStartRef = useRef(0);
  const punchRef = useRef<{ start: number; end: number } | null>(null);
  const phaseRef = useRef<Phase>('idle');
  phaseRef.current = phase;
  const currentTimeRef = useRef(currentTime);
  currentTimeRef.current = currentTime;

  const punch = punchEnabled ? punchRange(selection, activeTrack.duration) : null;

  const refreshDevices = useCallback(async () => {
    try {
      const list = await listMicDevices();
      setDevices(list);
      if (!list.length) {
        onNotify('No microphone found. Connect one and refresh the device list.');
      }
    } catch (err) {
      onNotify(micErrorMessage(err));
    }
  }, [onNotify]);

  useEffect(() => {
    void refreshDevices();
    return () => {
      timersRef.current.forEach((t) => window.clearTimeout(t));
      if (meterRef.current) cancelAnimationFrame(meterRef.current);
      captureRef.current?.close();
      captureRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const startMeter = () => {
    const tick = () => {
      const cap = captureRef.current;
      if (cap) setLevel(cap.level().peak);
      meterRef.current = requestAnimationFrame(tick);
    };
    tick();
  };

  const openMic = async (): Promise<MicCapture | null> => {
    if (captureRef.current && micOpen) return captureRef.current;
    const cap = new MicCapture();
    try {
      await cap.open(deviceId);
    } catch (err) {
      onNotify(micErrorMessage(err));
      return null;
    }
    captureRef.current = cap;
    setMicOpen(true);
    cap.setMonitoring(monitoring);
    startMeter();
    // Device labels appear after permission is granted.
    void refreshDevices();
    onNotify(
      `Microphone open${cap.deviceLabel ? `: ${cap.deviceLabel}` : ''} (${cap.sampleRate} Hz).`
    );
    return cap;
  };

  const closeMic = () => {
    if (phaseRef.current !== 'idle') return;
    captureRef.current?.close();
    captureRef.current = null;
    setMicOpen(false);
    setLevel(0);
    if (meterRef.current) cancelAnimationFrame(meterRef.current);
  };

  const finishTake = useCallback(async () => {
    const cap = captureRef.current;
    if (!cap || phaseRef.current !== 'recording') return;
    setPhase('idle');
    const samples = cap.stopCapture();
    const sampleRate = cap.sampleRate;
    const durationSec = samples.length / sampleRate;
    if (durationSec < 0.2) {
      onNotify('Take discarded — shorter than 0.2 seconds.');
      return;
    }
    setBusy(true);
    try {
      const takeNumber =
        Math.max(
          0,
          ...takes.map((t) => t.takeNumber),
          ...activeTrack.stems.map((s) => s.takeNumber || 0)
        ) + 1;
      const roleLabel =
        TRACK_CLASSES.find((c) => c.id === role)?.label || 'Vocals';
      const name = `${roleLabel} Take ${takeNumber}`;
      const wav = encodeWav([samples], sampleRate, 16, { title: name });
      let audioUrl: string;
      let localAudioPath: string | undefined;
      let persisted = false;
      if (isDesktopRuntime()) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const saved = await saveRecordingFile(
          `${activeTrack.title}-${name}-${stamp}.wav`,
          wav
        ).catch(() => null);
        if (saved) {
          localAudioPath = saved.path;
          audioUrl = localFileUrl(saved.path);
          persisted = true;
        } else {
          audioUrl = URL.createObjectURL(new Blob([wav.buffer as ArrayBuffer], { type: 'audio/wav' }));
        }
      } else {
        audioUrl = URL.createObjectURL(new Blob([wav.buffer as ArrayBuffer], { type: 'audio/wav' }));
      }
      const take: RecordedTake = {
        id: newTakeId(),
        takeNumber,
        stemId: `rec-${Date.now()}-${takeNumber}`,
        name,
        trackClass: role,
        audioUrl,
        localAudioPath,
        startSec: takePlacementSec(recordStartRef.current, clampLatencyMs(latencyMs)),
        durationSec,
        sampleRate,
        deviceLabel: cap.deviceLabel || undefined,
        latencyMs: clampLatencyMs(latencyMs),
        punchInSec: punchRef.current?.start,
        punchOutSec: punchRef.current?.end,
        recordedAt: new Date().toISOString(),
        waveform: takeWaveform([samples]),
      };
      setTakes((prev) => [...prev, take]);
      const color =
        TRACK_CLASSES.find((c) => c.id === role)?.color || '#F6B73C';
      const lane = takeToStem(take, color, secPerBar);
      // Previous takes of the same role mute so takes do not stack;
      // nothing is deleted and unmuting is one click.
      const nextStems = activeTrack.stems.map((s) =>
        s.origin === 'recording' && s.trackClass === role
          ? { ...s, muted: true }
          : s
      );
      onCommitStems([...nextStems, lane]);
      onNotify(
        persisted
          ? `${name} saved to recordings/ and added as a lane at ${take.startSec.toFixed(2)}s. Previous ${roleLabel} takes muted.`
          : `${name} added as a lane (browser preview: session only, not saved to disk).`
      );
    } finally {
      setBusy(false);
    }
  }, [activeTrack, latencyMs, onCommitStems, onNotify, role, secPerBar, takes]);

  // Punch-out: stop automatically at the selection end.
  useEffect(() => {
    if (phase !== 'recording' || !punchRef.current) return;
    if (currentTime >= punchRef.current.end) void finishTake();
  }, [currentTime, phase, finishTake]);

  const startRecording = async () => {
    if (phase !== 'idle' || busy) return;
    if (punchEnabled && !punch) {
      onNotify('Punch-in needs a selection: drag on the timeline first, then record.');
      return;
    }
    const cap = await openMic();
    if (!cap) return;
    const startSec = punch ? punch.start : currentTimeRef.current;
    punchRef.current = punch;
    recordStartRef.current = startSec;
    const beatsPerBar =
      activeTrack.timeSignature === '3/4' ? 3 : activeTrack.timeSignature === '6/8' ? 6 : 4;
    const clicks = countInClicks(activeTrack.bpm, countInBeats, beatsPerBar);
    setPhase('countin');
    onSeek(startSec);
    clicks.forEach((click) => {
      const timer = window.setTimeout(() => cap.click(click.accent), click.atSec * 1000);
      timersRef.current.push(timer);
    });
    const countInSec = countInDurationSec(activeTrack.bpm, countInBeats);
    const begin = window.setTimeout(() => {
      if (phaseRef.current !== 'countin') return;
      setPhase('recording');
      cap.startCapture();
      if (!isPlaying) onTogglePlay();
    }, countInSec * 1000);
    timersRef.current.push(begin);
  };

  const cancelCountIn = () => {
    timersRef.current.forEach((t) => window.clearTimeout(t));
    timersRef.current = [];
    setPhase('idle');
  };

  const addToComp = (take: RecordedTake) => {
    const range = ranges[take.id];
    const start = Math.max(0, Number(range?.start) || 0);
    const end = Math.min(
      take.durationSec,
      range?.end ? Number(range.end) : take.durationSec
    );
    if (end - start < 0.05) {
      onNotify('Comp range is empty — set a start/end inside the take.');
      return;
    }
    setCompSegments((prev) =>
      addCompSegment(prev, {
        id: `comp-${Date.now()}-${prev.length}`,
        takeId: take.id,
        sourceStartSec: start,
        sourceEndSec: end,
        timelineStartSec: take.startSec + start,
      })
    );
    onNotify(`Added ${take.name} ${start.toFixed(1)}–${end.toFixed(1)}s to the comp.`);
  };

  const buildComp = async () => {
    if (!compSegments.length || busy) return;
    setBusy(true);
    try {
      const sampleRate = 44100;
      const takeChannels = new Map<string, Float32Array[]>();
      for (const seg of compSegments) {
        if (takeChannels.has(seg.takeId)) continue;
        const take = takes.find((t) => t.id === seg.takeId);
        if (!take) continue;
        const decoded = await audioEngine.decodeChannels(take.audioUrl);
        if (!decoded) {
          onNotify(`Could not decode ${take.name} for the comp.`);
          return;
        }
        // Comp render is at 44.1 kHz; takes recorded at another rate
        // are resampled linearly (documented in the panel note).
        const ratio = sampleRate / decoded.sampleRate;
        takeChannels.set(
          seg.takeId,
          decoded.channels.map((ch) => {
            if (ratio === 1) return ch;
            const out = new Float32Array(Math.round(ch.length * ratio));
            for (let i = 0; i < out.length; i++) {
              const pos = i / ratio;
              const idx = Math.floor(pos);
              const frac = pos - idx;
              out[i] =
                (ch[Math.min(idx, ch.length - 1)] || 0) * (1 - frac) +
                (ch[Math.min(idx + 1, ch.length - 1)] || 0) * frac;
            }
            return out;
          })
        );
      }
      const channels = renderCompChannels(compSegments, takeChannels, sampleRate, 1);
      const roleLabel =
        TRACK_CLASSES.find((c) => c.id === role)?.label || 'Vocals';
      const name = `${roleLabel} Comp`;
      const wav = encodeWav(channels, sampleRate, 16, { title: name });
      let audioUrl: string;
      let localAudioPath: string | undefined;
      if (isDesktopRuntime()) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const saved = await saveRecordingFile(
          `${activeTrack.title}-${name}-${stamp}.wav`,
          wav
        ).catch(() => null);
        if (!saved) {
          onNotify('Comp render could not be saved to recordings/.');
          return;
        }
        localAudioPath = saved.path;
        audioUrl = localFileUrl(saved.path);
      } else {
        audioUrl = URL.createObjectURL(new Blob([wav.buffer as ArrayBuffer], { type: 'audio/wav' }));
      }
      const durationSec = compDurationSec(compSegments);
      const lane: StemTrack = {
        id: `comp-${Date.now()}`,
        name,
        instrument: 'Comp of recorded takes',
        trackClass: role,
        color: TRACK_CLASSES.find((c) => c.id === role)?.color || '#F6B73C',
        volume: 0.85,
        pan: 0,
        muted: false,
        solo: false,
        clips: normalizeClips([], durationSec).map((c) => syncClipBars(c, secPerBar)),
        customAudioUrl: audioUrl,
        localAudioPath,
        origin: 'comp',
      };
      // Mute the take lanes so comp + takes do not double up.
      const takeStemIds = new Set(takes.map((t) => t.stemId));
      onCommitStems([
        ...activeTrack.stems.map((s) =>
          takeStemIds.has(s.id) ? { ...s, muted: true } : s
        ),
        lane,
      ]);
      onNotify(
        `Comp lane built from ${compSegments.length} segment(s), saved to recordings/. Take lanes muted; originals untouched.`
      );
    } finally {
      setBusy(false);
    }
  };

  const inputCls =
    'bg-[#1C1C20] border border-white/[0.1] rounded-md px-2 py-1 text-xs text-white';
  const btnCls =
    'px-2.5 py-1.5 rounded-md text-xs font-medium bg-white/[0.07] hover:bg-white/[0.12] disabled:opacity-40 whitespace-nowrap';

  return (
    <div className="px-4 py-3 bg-[#101013] border-b border-white/[0.08] shrink-0 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1.5 font-semibold text-white">
          <Mic className="w-3.5 h-3.5" /> Record
        </span>
        <select
          value={deviceId}
          onChange={(e) => setDeviceId(e.target.value)}
          disabled={micOpen}
          aria-label="Microphone device"
          className={`${inputCls} max-w-[220px]`}
        >
          <option value="">System default microphone</option>
          {devices.map((d) => (
            <option key={d.deviceId} value={d.deviceId}>
              {d.label}
            </option>
          ))}
        </select>
        <button type="button" className={btnCls} onClick={() => void refreshDevices()}>
          Refresh devices
        </button>
        {!micOpen ? (
          <button type="button" className={btnCls} onClick={() => void openMic()}>
            Open microphone
          </button>
        ) : (
          <button type="button" className={btnCls} onClick={closeMic} disabled={phase !== 'idle'}>
            Close microphone
          </button>
        )}
        {/* Input level meter */}
        <div
          className="w-32 h-2.5 rounded bg-white/[0.08] overflow-hidden"
          role="meter"
          aria-label="Microphone input level"
          aria-valuenow={Math.round(level * 100)}
        >
          <div
            className={`h-full transition-[width] duration-75 ${
              level > 0.9 ? 'bg-[#E5484D]' : level > 0.6 ? 'bg-[#F5B544]' : 'bg-[#30A46C]'
            }`}
            style={{ width: `${Math.min(100, level * 100)}%` }}
          />
        </div>
        <label className="inline-flex items-center gap-1.5">
          Role
          <select
            value={role}
            onChange={(e) => setRole(e.target.value as AceTrackClass)}
            className={inputCls}
            aria-label="Recorded lane role"
          >
            {TRACK_CLASSES.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
        <label className="inline-flex items-center gap-1.5">
          Count-in
          <select
            value={countInBeats}
            onChange={(e) => setCountInBeats(Number(e.target.value))}
            className={inputCls}
            aria-label="Count-in beats"
          >
            <option value={0}>Off</option>
            <option value={2}>2 beats</option>
            <option value={4}>4 beats</option>
            <option value={8}>8 beats</option>
          </select>
          <span className="text-[#7E7E87]">at {activeTrack.bpm} BPM</span>
        </label>
        <label className="inline-flex items-center gap-1.5">
          <input
            type="checkbox"
            checked={punchEnabled}
            onChange={(e) => setPunchEnabled(e.target.checked)}
          />
          Punch in/out on selection
          {punchEnabled &&
            (punch ? (
              <span className="text-[#A1A1AA]">
                {punch.start.toFixed(1)}–{punch.end.toFixed(1)}s
              </span>
            ) : (
              <span className="text-[#F5B544]">no selection yet</span>
            ))}
        </label>
        <label className="inline-flex items-center gap-1.5" title="Input latency calibration: takes are placed this many ms earlier">
          Latency
          <input
            type="number"
            value={latencyMs}
            min={-500}
            max={1000}
            step={5}
            onChange={(e) => setLatencyMs(Number(e.target.value) || 0)}
            className={`${inputCls} w-20`}
            aria-label="Latency offset milliseconds"
          />
          ms
        </label>
        <label className="inline-flex items-center gap-1.5">
          <input
            type="checkbox"
            checked={monitoring}
            onChange={(e) => {
              setMonitoring(e.target.checked);
              captureRef.current?.setMonitoring(e.target.checked);
            }}
          />
          Monitor
        </label>
        {phase === 'idle' && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void startRecording()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold bg-[#E5484D] hover:bg-[#F2555A] text-white disabled:opacity-40"
          >
            <Circle className="w-3 h-3 fill-current" /> Record take
          </button>
        )}
        {phase === 'countin' && (
          <button type="button" className={btnCls} onClick={cancelCountIn}>
            Counting in… cancel
          </button>
        )}
        {phase === 'recording' && (
          <button
            type="button"
            onClick={() => void finishTake()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold bg-white text-black"
          >
            <Square className="w-3 h-3 fill-current" /> Stop take
          </button>
        )}
      </div>
      {monitoring && (
        <p className="mt-2 text-[#F5B544]">
          Monitoring is on: use headphones — speakers will feed back into the
          microphone and can howl.
        </p>
      )}
      <p className="mt-2 text-[#7E7E87]">
        Takes save as WAV in the install folder&apos;s recordings/ and land as
        lanes (previous takes of the same role mute). If a take sits late
        against the track, raise the latency offset and re-record, or nudge
        the clip.
      </p>

      {takes.length > 0 && (
        <div className="mt-3 space-y-1.5">
          <div className="font-medium text-white">Takes &amp; comping</div>
          {takes.map((take) => (
            <div key={take.id} className="flex flex-wrap items-center gap-2">
              <span className="text-white">{take.name}</span>
              <span className="text-[#A1A1AA]">
                {take.durationSec.toFixed(1)}s at {take.startSec.toFixed(1)}s
                {take.punchInSec !== undefined &&
                  ` · punch ${take.punchInSec.toFixed(1)}–${(take.punchOutSec ?? 0).toFixed(1)}s`}
              </span>
              <label className="inline-flex items-center gap-1">
                from
                <input
                  type="number"
                  min={0}
                  step={0.1}
                  placeholder="0"
                  value={ranges[take.id]?.start ?? ''}
                  onChange={(e) =>
                    setRanges((prev) => ({
                      ...prev,
                      [take.id]: { start: e.target.value, end: prev[take.id]?.end ?? '' },
                    }))
                  }
                  className={`${inputCls} w-20`}
                  aria-label={`${take.name} comp start seconds`}
                />
              </label>
              <label className="inline-flex items-center gap-1">
                to
                <input
                  type="number"
                  min={0}
                  step={0.1}
                  placeholder={take.durationSec.toFixed(1)}
                  value={ranges[take.id]?.end ?? ''}
                  onChange={(e) =>
                    setRanges((prev) => ({
                      ...prev,
                      [take.id]: { start: prev[take.id]?.start ?? '', end: e.target.value },
                    }))
                  }
                  className={`${inputCls} w-20`}
                  aria-label={`${take.name} comp end seconds`}
                />
                s
              </label>
              <button type="button" className={btnCls} onClick={() => addToComp(take)}>
                Use range in comp
              </button>
            </div>
          ))}
          {compSegments.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <span className="text-[#A1A1AA]">
                Comp:{' '}
                {compSegments
                  .map((s) => {
                    const take = takes.find((t) => t.id === s.takeId);
                    return `${take?.name || 'take'} ${s.sourceStartSec.toFixed(1)}–${s.sourceEndSec.toFixed(1)}s @${s.timelineStartSec.toFixed(1)}s`;
                  })
                  .join(' · ')}
              </span>
              <button
                type="button"
                className={btnCls}
                disabled={busy}
                onClick={() => void buildComp()}
              >
                Build comp lane
              </button>
              <button type="button" className={btnCls} onClick={() => setCompSegments([])}>
                Clear comp
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
