import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AudioToMidiMode,
  ChordProgression,
  MidiInstrumentId,
  MidiNote,
  StemTrack,
  StudioTrack,
} from '../types/studio';
import { audioEngine } from '../lib/audioEngine';
import {
  audioToMidi,
  clampNote,
  controllerAction,
  CONTROLLER_TARGETS,
  instrumentForTrackClass,
  learnMapping,
  makeMidiLaneData,
  MIDI_INSTRUMENTS,
  midiGuideSummary,
  midiPitchName,
  modeForTrackClass,
  newMidiNoteId,
  parseMidiMessage,
  parseSmf,
  quantizeNotes,
  renderMidiToChannels,
  sanitizeControllerMappings,
  sortNotes,
  transposeNotes,
  webMidiState,
  writeSmf,
  type ControllerMapping,
  type ControllerTarget,
} from '../lib/midi';
import { encodeWav } from '../lib/wavEncode';
import { peaksFromChannelData } from '../lib/waveform';
import { saveBinaryFile } from '../lib/tauriBridge';

interface MidiPanelProps {
  track: StudioTrack;
  selectedStem?: StemTrack;
  currentTime: number;
  isPlaying: boolean;
  onCommitStems: (stems: StemTrack[]) => void;
  onSelectStem: (id: string) => void;
  onChordProgressionChange: (progression: ChordProgression | undefined) => void;
  onTogglePlay: () => void;
  onStop: () => void;
  onToggleMetronome: () => void;
  onNotify: (msg: string) => void;
}

const btn =
  'px-2.5 py-1.5 rounded-lg text-xs font-medium border border-white/10 bg-white/[0.06] hover:bg-white/[0.12] text-white disabled:opacity-40';
const inputCls =
  'bg-white/[0.06] border border-white/10 rounded-lg px-2 py-1.5 text-xs text-white';

const LANE_COLORS = ['#7C6CF0', '#30A46C', '#E5A13D', '#4CC3FF', '#F0769B', '#9BE15D'];

/** Render a MIDI lane's notes to a WAV blob URL + waveform peaks. */
export function renderMidiLaneAudio(
  notes: MidiNote[],
  instrument: MidiInstrumentId,
  durationSec: number
): { url: string; peaks: number[] } {
  const { channels, sampleRate } = renderMidiToChannels(notes, instrument, {
    durationSec: Math.max(1, durationSec),
  });
  const wav = encodeWav(channels, sampleRate, 16);
  const url = URL.createObjectURL(new Blob([wav.buffer as ArrayBuffer], { type: 'audio/wav' }));
  return { url, peaks: peaksFromChannelData(channels, 512) };
}

export function midiStemFromNotes(
  name: string,
  notes: MidiNote[],
  instrument: MidiInstrumentId,
  track: StudioTrack,
  data: ReturnType<typeof makeMidiLaneData>,
  trackClass: StemTrack['trackClass'] = 'keyboard'
): StemTrack {
  const { url, peaks } = renderMidiLaneAudio(notes, instrument, track.duration || 0);
  const id = `midi-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  return {
    id,
    name,
    instrument: MIDI_INSTRUMENTS.find((i) => i.id === instrument)?.label || instrument,
    trackClass,
    color: LANE_COLORS[Math.floor(Math.random() * LANE_COLORS.length)],
    volume: 0.85,
    pan: 0,
    muted: false,
    solo: false,
    kind: 'midi',
    midi: data,
    customAudioUrl: url,
    originPrompt: data.guideText,
    clips: [
      {
        id: `${id}-clip`,
        label: name,
        startBar: 1,
        endBar: 2,
        waveform: peaks,
        sourceStartSec: 0,
        sourceEndSec: track.duration || 0,
        timelineStartSec: 0,
      },
    ],
  };
}

export const MidiPanel: React.FC<MidiPanelProps> = ({
  track,
  selectedStem,
  currentTime,
  isPlaying,
  onCommitStems,
  onSelectStem,
  onChordProgressionChange,
  onTogglePlay,
  onStop,
  onToggleMetronome,
  onNotify,
}) => {
  const midiLanes = track.stems.filter((s) => s.kind === 'midi' && s.midi);
  const [activeLaneId, setActiveLaneId] = useState<string>('');
  const activeLane =
    midiLanes.find((s) => s.id === activeLaneId) ||
    (selectedStem?.kind === 'midi' ? selectedStem : midiLanes[0]);
  const [mode, setMode] = useState<AudioToMidiMode>('melodic');
  const [busy, setBusy] = useState('');
  const [selectedNoteId, setSelectedNoteId] = useState('');
  const [quantizeDiv, setQuantizeDiv] = useState(4);
  const [abSide, setAbSide] = useState<'original' | 'midi'>('midi');
  const fileRef = useRef<HTMLInputElement | null>(null);
  const rollRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    noteId: string;
    kind: 'move' | 'resize';
    startX: number;
    startY: number;
    original: MidiNote;
  } | null>(null);

  // --- Controller state ---
  const [devices, setDevices] = useState<{ id: string; name: string }[]>([]);
  const [midiStatus, setMidiStatus] = useState(() =>
    webMidiState(typeof navigator !== 'undefined' && 'requestMIDIAccess' in navigator)
  );
  const [mappings, setMappings] = useState<ControllerMapping[]>(() => {
    try {
      return sanitizeControllerMappings(JSON.parse(localStorage.getItem('peditx-midi-mappings') || '[]'));
    } catch {
      return [];
    }
  });
  const [learnTarget, setLearnTarget] = useState<ControllerTarget | ''>('');
  const [liveInstrument, setLiveInstrument] = useState<MidiInstrumentId>('piano');
  const [bend, setBend] = useState(0);
  const [modWheel, setModWheel] = useState(0);
  const [recording, setRecording] = useState(false);
  const [countIn, setCountIn] = useState(0);
  const recordRef = useRef<{ startedAt: number; notes: MidiNote[]; open: Map<number, MidiNote> } | null>(null);
  const liveCtxRef = useRef<AudioContext | null>(null);
  const liveVoicesRef = useRef(new Map<number, { osc: OscillatorNode; gain: GainNode }>());
  const stateRef = useRef({ mappings, learnTarget, liveInstrument, bend, recording });
  stateRef.current = { mappings, learnTarget, liveInstrument, bend, recording };

  const duration = Math.max(4, track.duration || 0);
  const notes = useMemo(() => sortNotes(activeLane?.midi?.notes || []), [activeLane]);
  const pitchRange = useMemo(() => {
    if (!notes.length) return { lo: 48, hi: 84 };
    const lo = Math.min(...notes.map((n) => n.pitch));
    const hi = Math.max(...notes.map((n) => n.pitch));
    return { lo: Math.max(0, lo - 4), hi: Math.min(127, hi + 4) };
  }, [notes]);
  const selectedNote = notes.find((n) => n.id === selectedNoteId);

  const commitNotes = useCallback(
    (nextNotes: MidiNote[], instrument?: MidiInstrumentId) => {
      if (!activeLane?.midi) return;
      const inst = instrument || activeLane.midi.instrument;
      const { url, peaks } = renderMidiLaneAudio(nextNotes, inst, track.duration || 0);
      onCommitStems(
        track.stems.map((s) =>
          s.id === activeLane.id
            ? {
                ...s,
                customAudioUrl: url,
                instrument: MIDI_INSTRUMENTS.find((i) => i.id === inst)?.label || inst,
                midi: { ...s.midi!, notes: sortNotes(nextNotes), instrument: inst },
                clips: s.clips.map((c, i) => (i === 0 ? { ...c, waveform: peaks } : c)),
              }
            : s
        )
      );
    },
    [activeLane, onCommitStems, track.duration, track.stems]
  );

  // --- Audio → MIDI ---
  const convertSelected = async () => {
    const source = selectedStem?.customAudioUrl ? selectedStem : track.stems.find((s) => s.customAudioUrl);
    if (!source?.customAudioUrl) {
      onNotify('Select an audio lane with real audio first, then convert it to MIDI.');
      return;
    }
    setBusy('Listening to the lane and writing notes…');
    try {
      const decoded = await audioEngine.decodeChannelsOrThrow(source.customAudioUrl);
      const useMode = mode;
      const result = audioToMidi(decoded.channels, decoded.sampleRate, useMode);
      if (!result.notes.length) {
        onNotify(`No notes detected in ${source.name} (${useMode} mode). Try another mode or a cleaner stem.`);
        return;
      }
      const instrument =
        useMode === 'drums' ? 'drums' : instrumentForTrackClass(source.trackClass);
      const guide = midiGuideSummary(result.notes, track.bpm);
      const stem = midiStemFromNotes(
        `${source.name} MIDI`,
        result.notes,
        instrument,
        track,
        makeMidiLaneData(result.notes, instrument, 'audio-to-midi', {
          sourceStemId: source.id,
          mode: useMode,
          confidence: result.confidence,
          guideText: guide.text,
        }),
        source.trackClass
      );
      onCommitStems([...track.stems, stem]);
      setActiveLaneId(stem.id);
      onSelectStem(stem.id);
      onNotify(
        `${result.notes.length} notes from ${source.name} (${useMode}, confidence ${Math.round(result.confidence * 100)}%). ` +
          (useMode === 'polyphonic'
            ? 'Polyphonic detection is best-effort — check the piano roll.'
            : 'Edit them in the piano roll; the lane already plays.')
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy('');
    }
  };

  const importMid = async (file: File) => {
    try {
      const parsed = parseSmf(new Uint8Array(await file.arrayBuffer()));
      if (!parsed.notes.length) {
        onNotify('That .mid file contains no notes.');
        return;
      }
      const instrument: MidiInstrumentId = parsed.isDrums ? 'drums' : 'piano';
      const guide = midiGuideSummary(parsed.notes, track.bpm || parsed.bpm);
      const stem = midiStemFromNotes(
        parsed.name || file.name.replace(/\.midi?$/i, ''),
        parsed.notes,
        instrument,
        track,
        makeMidiLaneData(parsed.notes, instrument, 'imported', { guideText: guide.text })
      );
      onCommitStems([...track.stems, stem]);
      setActiveLaneId(stem.id);
      onSelectStem(stem.id);
      onNotify(`Imported ${parsed.notes.length} notes from ${file.name} (${parsed.bpm} BPM in file).`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err));
    }
  };

  const exportMid = async () => {
    if (!activeLane?.midi) return;
    const bytes = writeSmf(notes, {
      bpm: track.bpm || 120,
      instrument: activeLane.midi.instrument,
      name: activeLane.name,
    });
    const filename = `${activeLane.name.replace(/[^\w\- ]+/g, '').trim() || 'midi-lane'}.mid`;
    const saved = await saveBinaryFile(filename, bytes.buffer as ArrayBuffer).catch(() => null);
    if (saved) {
      onNotify(`MIDI saved to ${saved}`);
    } else {
      const url = URL.createObjectURL(new Blob([bytes.buffer as ArrayBuffer], { type: 'audio/midi' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
      onNotify(`MIDI exported: ${filename}`);
    }
  };

  const renderToAudioStem = () => {
    if (!activeLane?.midi) return;
    const { url, peaks } = renderMidiLaneAudio(notes, activeLane.midi.instrument, track.duration || 0);
    const id = `stem-${Date.now()}`;
    const stem: StemTrack = {
      ...activeLane,
      id,
      name: `${activeLane.name} (audio)`,
      kind: 'audio',
      midi: undefined,
      customAudioUrl: url,
      clips: activeLane.clips.map((c) => ({ ...c, id: `${id}-clip`, waveform: peaks })),
    };
    onCommitStems([...track.stems, stem]);
    onSelectStem(id);
    onNotify(`Rendered ${activeLane.name} to an audio stem. A/B it against the MIDI lane with mute/solo.`);
  };

  const useAsGuide = () => {
    if (!activeLane?.midi) return;
    const guide = midiGuideSummary(notes, track.bpm);
    if (!guide.chords.length) {
      onNotify('No pitched notes to guide generation with.');
      return;
    }
    onChordProgressionChange({ enabled: true, bars: guide.chords });
    onCommitStems(
      track.stems.map((s) =>
        s.id === activeLane.id && s.midi
          ? { ...s, midi: { ...s.midi, guideText: guide.text }, originPrompt: guide.text }
          : s
      )
    );
    onNotify(`MIDI guide set: ${guide.text} Lego/Complete will follow these chords.`);
  };

  const playAb = async () => {
    const source = activeLane?.midi?.sourceStemId
      ? track.stems.find((s) => s.id === activeLane.midi!.sourceStemId)
      : undefined;
    const url = abSide === 'original' ? source?.customAudioUrl : activeLane?.customAudioUrl;
    if (!url) {
      onNotify(abSide === 'original' ? 'No original audio lane linked to this MIDI lane.' : 'MIDI lane has no render yet.');
      return;
    }
    const bytes = await audioEngine.fetchAudioBytes(url);
    if (!bytes) return;
    const ctx = liveCtxRef.current || new AudioContext();
    liveCtxRef.current = ctx;
    const buffer = await ctx.decodeAudioData(bytes.slice(0));
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);
    src.start();
    onNotify(`Playing ${abSide === 'original' ? 'original audio (A)' : 'MIDI render (B)'}.`);
  };

  // --- Piano roll editing ---
  const rollGeom = () => {
    const el = rollRef.current;
    const width = el?.clientWidth || 600;
    const rows = pitchRange.hi - pitchRange.lo + 1;
    return { width, rows, rowH: Math.max(10, 220 / rows) };
  };
  const posToNote = (e: React.PointerEvent) => {
    const rect = rollRef.current!.getBoundingClientRect();
    const { rows, rowH } = rollGeom();
    const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    const y = Math.max(0, Math.min(rows * rowH, e.clientY - rect.top));
    return {
      timeSec: (x / rect.width) * duration,
      pitch: pitchRange.hi - Math.floor(y / rowH),
      x,
      width: rect.width,
    };
  };
  const onRollPointerDown = (e: React.PointerEvent) => {
    if (!activeLane) return;
    const { timeSec, pitch } = posToNote(e);
    const hit = notes.find(
      (n) => n.pitch === pitch && timeSec >= n.startSec && timeSec <= n.startSec + n.durationSec
    );
    if (hit) {
      setSelectedNoteId(hit.id);
      const nearEnd = timeSec > hit.startSec + hit.durationSec - Math.max(0.08, duration * 0.015);
      dragRef.current = {
        noteId: hit.id,
        kind: nearEnd ? 'resize' : 'move',
        startX: e.clientX,
        startY: e.clientY,
        original: hit,
      };
      const onMove = (ev: PointerEvent) => {
        const drag = dragRef.current;
        if (!drag || !rollRef.current) return;
        const rect = rollRef.current.getBoundingClientRect();
        const dt = ((ev.clientX - drag.startX) / rect.width) * duration;
        const { rowH } = rollGeom();
        const dPitch = Math.round((drag.startY - ev.clientY) / rowH);
        const next = notes.map((n) => {
          if (n.id !== drag.noteId) return n;
          return drag.kind === 'resize'
            ? clampNote({ ...n, durationSec: drag.original.durationSec + dt })
            : clampNote({
                ...n,
                startSec: drag.original.startSec + dt,
                pitch: drag.original.pitch + dPitch,
              });
        });
        commitNotes(next);
      };
      const onUp = () => {
        dragRef.current = null;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    } else {
      const note: MidiNote = {
        id: newMidiNoteId(),
        pitch,
        startSec: timeSec,
        durationSec: track.bpm > 0 ? 60 / track.bpm : 0.5,
        velocity: 96,
        channel: activeLane.midi?.instrument === 'drums' ? 9 : 0,
      };
      setSelectedNoteId(note.id);
      commitNotes([...notes, note]);
    }
  };

  // --- Live controller ---
  const playLiveNote = useCallback((pitch: number, velocity: number, on: boolean) => {
    const ctx = liveCtxRef.current || new AudioContext();
    liveCtxRef.current = ctx;
    void ctx.resume();
    const existing = liveVoicesRef.current.get(pitch);
    if (!on) {
      if (existing) {
        existing.gain.gain.setTargetAtTime(0, ctx.currentTime, 0.05);
        existing.osc.stop(ctx.currentTime + 0.25);
        liveVoicesRef.current.delete(pitch);
      }
      return;
    }
    if (existing) return;
    const { liveInstrument: inst, bend: bendNow } = stateRef.current;
    if (inst === 'drums') {
      const { channels, sampleRate } = renderMidiToChannels(
        [{ id: 'live', pitch, startSec: 0, durationSec: 0.3, velocity, channel: 9 }],
        'drums',
        { durationSec: 0.6 }
      );
      const buffer = ctx.createBuffer(1, channels[0].length, sampleRate);
      buffer.copyToChannel(new Float32Array(channels[0]), 0);
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(ctx.destination);
      src.start();
      return;
    }
    const osc = ctx.createOscillator();
    osc.type = inst === 'strings' ? 'sawtooth' : inst === 'bass' ? 'sine' : 'triangle';
    osc.frequency.value = 440 * Math.pow(2, (pitch - 69) / 12);
    osc.detune.value = bendNow * 200;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, ctx.currentTime);
    gain.gain.linearRampToValueAtTime((velocity / 127) * 0.25, ctx.currentTime + 0.01);
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = inst === 'santur' ? 5200 : 3200;
    osc.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    liveVoicesRef.current.set(pitch, { osc, gain });
  }, []);

  const applyControllerAction = useCallback(
    (target: ControllerTarget, value: number) => {
      if (target === 'playPause') onTogglePlay();
      else if (target === 'stop') onStop();
      else if (target === 'metronome') onToggleMetronome();
      else if (selectedStem) {
        const patch: Partial<StemTrack> =
          target === 'laneVolume'
            ? { volume: value }
            : target === 'lanePan'
              ? { pan: value }
              : target === 'reverbSend'
                ? { sends: { reverb: value, delay: selectedStem.sends?.delay ?? 0 } }
                : target === 'delaySend'
                  ? { sends: { reverb: selectedStem.sends?.reverb ?? 0, delay: value } }
                  : {
                      sidechain: selectedStem.sidechain
                        ? { ...selectedStem.sidechain, amount: value }
                        : undefined,
                    };
        if (target !== 'sidechainAmount' || selectedStem.sidechain) {
          onCommitStems(track.stems.map((s) => (s.id === selectedStem.id ? { ...s, ...patch } : s)));
        }
      }
    },
    [onCommitStems, onStop, onToggleMetronome, onTogglePlay, selectedStem, track.stems]
  );
  const applyRef = useRef(applyControllerAction);
  applyRef.current = applyControllerAction;

  const connectController = async () => {
    const nav = navigator as Navigator & {
      requestMIDIAccess?: (options?: { sysex?: boolean }) => Promise<{
        inputs: Map<string, { id: string; name?: string; onmidimessage: ((e: { data: Uint8Array }) => void) | null }>;
        onstatechange: (() => void) | null;
      }>;
    };
    if (!nav.requestMIDIAccess) {
      setMidiStatus(webMidiState(false));
      return;
    }
    try {
      const access = await nav.requestMIDIAccess({ sysex: false });
      const refresh = () => {
        const list: { id: string; name: string }[] = [];
        access.inputs.forEach((input) => {
          list.push({ id: input.id, name: input.name || 'MIDI device' });
          input.onmidimessage = (event) => {
            const msg = parseMidiMessage(event.data || new Uint8Array());
            const st = stateRef.current;
            if (st.learnTarget) {
              const next = learnMapping(st.mappings, st.learnTarget, msg);
              if (next) {
                setMappings(next);
                localStorage.setItem('peditx-midi-mappings', JSON.stringify(next));
                setLearnTarget('');
                onNotify(`Mapped ${st.learnTarget} to ${msg.kind === 'cc' ? `CC ${msg.control}` : `note ${msg.note}`}.`);
              }
              return;
            }
            if (msg.kind === 'pitchBend') {
              setBend(msg.bend);
              liveVoicesRef.current.forEach((v) => {
                v.osc.detune.value = msg.bend * 200;
              });
              return;
            }
            if (msg.kind === 'cc' && msg.control === 1) {
              setModWheel(msg.value / 127);
              return;
            }
            const action = controllerAction(st.mappings, msg);
            if (action) {
              applyRef.current(action.target, action.value);
              return;
            }
            if (msg.kind === 'noteOn' || msg.kind === 'noteOff') {
              playLiveNote(msg.note, msg.velocity, msg.kind === 'noteOn');
              const rec = recordRef.current;
              if (rec) {
                const t = (performance.now() - rec.startedAt) / 1000;
                if (msg.kind === 'noteOn') {
                  rec.open.set(msg.note, {
                    id: newMidiNoteId(),
                    pitch: msg.note,
                    startSec: t,
                    durationSec: 0.25,
                    velocity: msg.velocity,
                    channel: st.liveInstrument === 'drums' ? 9 : 0,
                  });
                } else {
                  const open = rec.open.get(msg.note);
                  if (open) {
                    rec.notes.push({ ...open, durationSec: Math.max(0.05, t - open.startSec) });
                    rec.open.delete(msg.note);
                  }
                }
              }
            }
          };
        });
        setDevices(list);
      };
      access.onstatechange = refresh;
      refresh();
      setMidiStatus(webMidiState(true));
      onNotify('MIDI controller access granted. Play your keyboard — it sounds through the selected instrument.');
    } catch (err) {
      setMidiStatus(webMidiState(true, err instanceof Error ? err.message : String(err)));
    }
  };

  const startRecordTake = async () => {
    const ctx = liveCtxRef.current || new AudioContext();
    liveCtxRef.current = ctx;
    await ctx.resume();
    const bpm = track.bpm || 120;
    const beatSec = 60 / bpm;
    for (let beat = 4; beat >= 1; beat -= 1) {
      setCountIn(beat);
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = beat === 4 ? 1568 : 1046;
      gain.gain.setValueAtTime(0.18, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.09);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.1);
      await new Promise((r) => setTimeout(r, beatSec * 1000));
    }
    setCountIn(0);
    recordRef.current = { startedAt: performance.now(), notes: [], open: new Map() };
    setRecording(true);
    onNotify('Recording MIDI take — play your controller, then press Stop take.');
  };

  const stopRecordTake = () => {
    const rec = recordRef.current;
    recordRef.current = null;
    setRecording(false);
    if (!rec) return;
    const t = (performance.now() - rec.startedAt) / 1000;
    for (const open of rec.open.values()) {
      rec.notes.push({ ...open, durationSec: Math.max(0.05, t - open.startSec) });
    }
    if (!rec.notes.length) {
      onNotify('No notes were recorded. Connect a controller and play during the take.');
      return;
    }
    const guide = midiGuideSummary(rec.notes, track.bpm);
    const stem = midiStemFromNotes(
      `Controller take ${new Date().toLocaleTimeString()}`,
      rec.notes,
      liveInstrument,
      track,
      makeMidiLaneData(rec.notes, liveInstrument, 'controller', { guideText: guide.text })
    );
    onCommitStems([...track.stems, stem]);
    setActiveLaneId(stem.id);
    onSelectStem(stem.id);
    onNotify(`Recorded ${rec.notes.length} notes into a new MIDI lane.`);
  };

  useEffect(() => {
    if (selectedStem?.kind === 'midi') setActiveLaneId(selectedStem.id);
    if (selectedStem && selectedStem.kind !== 'midi') {
      setMode(modeForTrackClass(selectedStem.trackClass));
    }
  }, [selectedStem?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const { rows, rowH } = rollGeom();

  return (
    <div className="space-y-3 text-xs">
      <div>
        <div className="font-semibold text-white text-sm">MIDI</div>
        <p className="text-[#94949D] mt-1 leading-5">
          Turn any lane into editable notes, play them with built-in instruments, render back to
          audio, guide Lego with them, or record from a MIDI controller. Polyphonic detection is
          best-effort with a confidence number — check the piano roll.
        </p>
      </div>

      <section className="rounded-lg border border-white/[0.08] bg-white/[0.03] p-3 space-y-2">
        <div className="font-semibold text-white">Audio → MIDI</div>
        <div className="flex flex-wrap gap-1.5 items-center">
          <select
            className={inputCls}
            value={mode}
            onChange={(e) => setMode(e.target.value as AudioToMidiMode)}
            aria-label="Transcription mode"
          >
            <option value="vocal">Vocal (monophonic)</option>
            <option value="melodic">Melodic (monophonic)</option>
            <option value="bass">Bass</option>
            <option value="drums">Drums (kick/snare/hat)</option>
            <option value="polyphonic">Polyphonic (best-effort)</option>
          </select>
          <button type="button" className={btn} disabled={Boolean(busy)} onClick={() => void convertSelected()}>
            Convert selected lane
          </button>
          <button type="button" className={btn} onClick={() => fileRef.current?.click()}>
            Import .mid
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".mid,.midi,audio/midi"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void importMid(f);
              e.target.value = '';
            }}
          />
        </div>
        {busy && <div className="text-[#A1A1AA]">{busy}</div>}
        <div className="text-[#71717A]">
          Source: {selectedStem?.name || 'none selected'} · MIDI lanes: {midiLanes.length}
        </div>
      </section>

      {activeLane?.midi ? (
        <section className="rounded-lg border border-white/[0.08] bg-white/[0.03] p-3 space-y-2">
          <div className="flex flex-wrap gap-1.5 items-center">
            <select
              className={inputCls}
              value={activeLane.id}
              onChange={(e) => {
                setActiveLaneId(e.target.value);
                onSelectStem(e.target.value);
              }}
              aria-label="MIDI lane"
            >
              {midiLanes.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.midi?.notes.length || 0} notes)
                </option>
              ))}
            </select>
            <select
              className={inputCls}
              value={activeLane.midi.instrument}
              onChange={(e) => commitNotes(notes, e.target.value as MidiInstrumentId)}
              aria-label="Instrument"
            >
              {MIDI_INSTRUMENTS.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.label}
                </option>
              ))}
            </select>
            <span className="text-[#71717A]">
              {activeLane.midi.source}
              {activeLane.midi.confidence !== undefined
                ? ` · confidence ${Math.round(activeLane.midi.confidence * 100)}%`
                : ''}
            </span>
          </div>

          <div
            ref={rollRef}
            className="relative w-full overflow-hidden rounded-md border border-white/10 bg-[#0B0B0D] cursor-crosshair select-none"
            style={{ height: rows * rowH }}
            onPointerDown={onRollPointerDown}
            role="application"
            aria-label="Piano roll. Click empty space to add a note, drag to move, drag right edge to resize."
          >
            {Array.from({ length: rows }, (_, i) => {
              const pitch = pitchRange.hi - i;
              const black = [1, 3, 6, 8, 10].includes(((pitch % 12) + 12) % 12);
              return (
                <div
                  key={pitch}
                  className={`absolute left-0 right-0 ${black ? 'bg-white/[0.035]' : ''} border-b border-white/[0.04]`}
                  style={{ top: i * rowH, height: rowH }}
                >
                  {pitch % 12 === 0 && (
                    <span className="absolute left-1 text-[9px] text-[#71717A]">{midiPitchName(pitch)}</span>
                  )}
                </div>
              );
            })}
            {notes.map((n) => (
              <div
                key={n.id}
                className={`absolute rounded-sm ${n.id === selectedNoteId ? 'bg-white' : 'bg-[#7C6CF0]'} border border-black/40`}
                style={{
                  left: `${(n.startSec / duration) * 100}%`,
                  width: `${Math.max(0.6, (n.durationSec / duration) * 100)}%`,
                  top: (pitchRange.hi - n.pitch) * rowH + 1,
                  height: Math.max(6, rowH - 2),
                  opacity: 0.45 + (n.velocity / 127) * 0.55,
                }}
                title={`${midiPitchName(n.pitch)} · vel ${n.velocity}${n.confidence ? ` · ${Math.round(n.confidence * 100)}%` : ''}`}
              />
            ))}
            <div
              className="absolute top-0 bottom-0 w-px bg-[#E5484D]"
              style={{ left: `${Math.min(100, (currentTime / duration) * 100)}%` }}
            />
          </div>
          <div className="text-[#71717A]">
            Click empty = add note · drag = move · drag right edge = resize · {isPlaying ? 'playing' : 'stopped'}
          </div>

          <div className="flex flex-wrap gap-1.5 items-center">
            <select
              className={inputCls}
              value={quantizeDiv}
              onChange={(e) => setQuantizeDiv(Number(e.target.value))}
              aria-label="Quantize grid"
            >
              <option value={1}>1/4</option>
              <option value={2}>1/8</option>
              <option value={4}>1/16</option>
              <option value={8}>1/32</option>
            </select>
            <button type="button" className={btn} onClick={() => commitNotes(quantizeNotes(notes, track.bpm, quantizeDiv, 1, true))}>
              Quantize
            </button>
            <button type="button" className={btn} onClick={() => commitNotes(transposeNotes(notes, 12))}>+8va</button>
            <button type="button" className={btn} onClick={() => commitNotes(transposeNotes(notes, -12))}>−8va</button>
            <button
              type="button"
              className={btn}
              disabled={!selectedNote}
              onClick={() => selectedNote && commitNotes(notes.filter((n) => n.id !== selectedNote.id))}
            >
              Delete note
            </button>
            {selectedNote && (
              <label className="flex items-center gap-1 text-[#A1A1AA]">
                Velocity
                <input
                  type="range"
                  min={1}
                  max={127}
                  value={selectedNote.velocity}
                  onChange={(e) =>
                    commitNotes(
                      notes.map((n) =>
                        n.id === selectedNote.id ? { ...n, velocity: Number(e.target.value) } : n
                      )
                    )
                  }
                  aria-label="Selected note velocity"
                />
                {selectedNote.velocity}
              </label>
            )}
          </div>
          <div className="flex flex-wrap gap-1.5">
            <button type="button" className={btn} onClick={() => void exportMid()}>Export .mid</button>
            <button type="button" className={btn} onClick={renderToAudioStem}>Render to audio stem</button>
            <button type="button" className={btn} onClick={useAsGuide}>Use as Lego guide</button>
            <button
              type="button"
              className={btn}
              onClick={() => {
                setAbSide(abSide === 'original' ? 'midi' : 'original');
              }}
            >
              A/B: {abSide === 'original' ? 'Original (A)' : 'MIDI render (B)'}
            </button>
            <button type="button" className={btn} onClick={() => void playAb()}>Play {abSide === 'original' ? 'A' : 'B'}</button>
          </div>
          {activeLane.midi.guideText && (
            <div className="text-[#A1A1AA] leading-5">{activeLane.midi.guideText}</div>
          )}
        </section>
      ) : (
        <div className="rounded-lg border border-white/[0.08] bg-white/[0.03] p-3 text-[#A1A1AA]">
          No MIDI lane yet. Convert a lane above, import a .mid file, or record from a controller below.
        </div>
      )}

      <section className="rounded-lg border border-white/[0.08] bg-white/[0.03] p-3 space-y-2">
        <div className="font-semibold text-white">MIDI controller</div>
        <div className={midiStatus.ok ? 'text-[#9BE15D]' : 'text-[#E5A13D]'}>{midiStatus.message}</div>
        <div className="flex flex-wrap gap-1.5 items-center">
          <button type="button" className={btn} onClick={() => void connectController()}>
            Connect controller
          </button>
          <select
            className={inputCls}
            value={liveInstrument}
            onChange={(e) => setLiveInstrument(e.target.value as MidiInstrumentId)}
            aria-label="Live instrument"
          >
            {MIDI_INSTRUMENTS.map((i) => (
              <option key={i.id} value={i.id}>
                {i.label}
              </option>
            ))}
          </select>
          {!recording ? (
            <button type="button" className={btn} onClick={() => void startRecordTake()}>
              {countIn ? `Count-in ${countIn}…` : 'Record take (count-in)'}
            </button>
          ) : (
            <button type="button" className={btn} onClick={stopRecordTake}>
              Stop take
            </button>
          )}
        </div>
        <div className="text-[#71717A]">
          Devices: {devices.length ? devices.map((d) => d.name).join(', ') : 'none connected'} ·
          Pitch bend {(bend * 2).toFixed(2)} st · Mod wheel {Math.round(modWheel * 100)}%
        </div>
        <div className="space-y-1">
          {CONTROLLER_TARGETS.map((target) => {
            const mapping = mappings.find((m) => m.target === target.id);
            return (
              <div key={target.id} className="flex items-center gap-2">
                <span className="flex-1 text-[#A1A1AA]">{target.label}</span>
                <span className="text-[#71717A]">
                  {mapping
                    ? `${mapping.kind === 'cc' ? 'CC' : 'Note'} ${mapping.control} · ch ${mapping.channel + 1}`
                    : 'unmapped'}
                </span>
                <button
                  type="button"
                  className={btn}
                  onClick={() => setLearnTarget(learnTarget === target.id ? '' : target.id)}
                >
                  {learnTarget === target.id ? 'Move a control…' : 'Learn'}
                </button>
              </div>
            );
          })}
        </div>
        <p className="text-[#71717A] leading-5">
          Mappings persist on this machine. Learned CCs drive the selected lane (volume, pan,
          sends, sidechain amount); learned notes drive transport. Unmapped keys play the live
          instrument and record into takes.
        </p>
      </section>
    </div>
  );
};
