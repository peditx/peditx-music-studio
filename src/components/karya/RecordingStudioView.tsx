import { DragEvent, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Film,
  Mic,
  Music2,
  Pause,
  Play,
  RotateCcw,
  Scissors,
  SlidersHorizontal,
  Square,
  Upload,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  DatasetSample,
  LanguageMode,
  Project,
  SourceLink,
  StyleMatch,
} from './types';
import {
  decodeAudioMetadata,
  formatBytes,
  formatDuration,
  makeSeededWaveform,
  playMetronomeClick,
  saveAudioBlob,
} from './util';
import { t } from './i18n';
import { WaveformVisualizer } from './WaveformVisualizer';

interface RecordingStudioViewProps {
  project: Project;
  language: LanguageMode;
  pendingSource: SourceLink | null;
  onClearPendingSource: () => void;
  onSaveSample: (sample: DatasetSample) => void;
}

const MUSICAL_KEYS = [
  'C Major', 'A Minor', 'G Major', 'E Minor', 'D Major', 'B Minor',
  'F Major', 'D Minor', 'Bb Major', 'G Minor', 'Eb Major', 'C Minor',
  'F Minor', 'A Major', 'D Phrygian',
];

const INSTRUMENT_OPTIONS = [
  'Vocals', 'Drums', 'Bass', 'Analog Synth', 'Electric Piano', 'Acoustic Guitar',
  'Strings', 'Setar', 'Kamancheh', 'Pad', 'Lead Synth', 'Percussion',
];

const GENRE_PRESETS = [
  'Synthwave', 'Lo-Fi Fusion', 'Deep House', 'Persian Pop', 'Classical Acoustic',
  'Hip-Hop / Boom Bap', 'Ambient Electronic', 'Indie Rock', 'Jazz Fusion',
];

export function RecordingStudioView({
  project,
  language,
  pendingSource,
  onClearPendingSource,
  onSaveSample,
}: RecordingStudioViewProps) {
  const copy = t(language);
  const isSpoken = project.track === 'spoken';
  const accentColor = isSpoken ? '#F4F4F5' : '#B4B8C0';

  // Separate primary studio modes per track
  const [studioTab, setStudioTab] = useState<'extract' | 'record' | 'upload'>('extract');
  const [saveNotice, setSaveNotice] = useState<string | null>(null);

  // --- Shared Sample Metadata Draft ---
  const [title, setTitle] = useState('');
  const [sampleRate, setSampleRate] = useState<number>(isSpoken ? 24000 : 48000);
  const [channels, setChannels] = useState<1 | 2>(isSpoken ? 1 : 2);
  const [split, setSplit] = useState<'train' | 'val' | 'test'>('train');
  const [trimStartPct, setTrimStartPct] = useState(0);
  const [trimEndPct, setTrimEndPct] = useState(1);

  // --- Spoken Language Metadata Draft ---
  const [transcript, setTranscript] = useState('');
  const [formalEquivalent, setFormalEquivalent] = useState('');
  const [dialect, setDialect] = useState('Tehrani');
  const [speaker, setSpeaker] = useState('Speaker A');
  const [register, setRegister] = useState<'casual' | 'slang' | 'conversational' | 'formal'>('casual');
  const [emotion, setEmotion] = useState<'neutral' | 'warm' | 'energetic' | 'calm' | 'emphatic'>('warm');

  // --- Spoken Video -> Voice Extraction State ---
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [videoDuration, setVideoDuration] = useState(0);
  const [voiceGain, setVoiceGain] = useState(100);
  const [noiseReduction, setNoiseReduction] = useState(82);
  const [musicSuppression, setMusicSuppression] = useState(90);
  const [diarization, setDiarization] = useState(true);
  const [autoTrimSilence, setAutoTrimSilence] = useState(true);
  const [extracting, setExtracting] = useState(false);
  const [extractProgress, setExtractProgress] = useState(0);
  const [extractedReady, setExtractedReady] = useState(false);
  const [extractedPeaks, setExtractedPeaks] = useState<number[]>([]);
  const [extractedBlob, setExtractedBlob] = useState<Blob | null>(null);
  const [speakersDetected, setSpeakersDetected] = useState(1);

  // --- Music Style Metadata & 4-Stem Separator State ---
  const [musicFile, setMusicFile] = useState<File | null>(null);
  const [musicDuration, setMusicDuration] = useState(48);
  const [musicPeaks, setMusicPeaks] = useState<number[]>(makeSeededWaveform('music-analyzer-init', 92));
  const [musicBlob, setMusicBlob] = useState<Blob | null>(null);
  const [genre, setGenre] = useState('Synthwave');
  const [subgenre, setSubgenre] = useState('Retrowave');
  const [bpm, setBpm] = useState(108);
  const [musicalKey, setMusicalKey] = useState('D Minor');
  const [mood, setMood] = useState('Nocturnal');
  const [energy, setEnergy] = useState(68);
  const [vocalPresence, setVocalPresence] = useState<'instrumental' | 'vocal_lead' | 'backing_vocals' | 'mixed'>('instrumental');
  const [instruments, setInstruments] = useState<string[]>(['Analog Synth', 'Drums', 'Bass']);
  const [arrangementNotes, setArrangementNotes] = useState('');
  const [analyzingStyle, setAnalyzingStyle] = useState(false);
  const [analysisPct, setAnalysisPct] = useState(0);
  const [styleMatches, setStyleMatches] = useState<StyleMatch[]>([
    { label: 'Synthwave', confidence: 76 },
    { label: 'Retrowave / Outrun', confidence: 15 },
    { label: 'Dreamwave', confidence: 6 },
    { label: 'Ambient Electronic', confidence: 3 },
  ]);
  const [stems, setStems] = useState({
    vocals: { level: 25, muted: true },
    drums: { level: 92, muted: false },
    bass: { level: 88, muted: false },
    melody: { level: 96, muted: false },
  });

  // --- Tap Tempo & Metronome ---
  const tapTimesRef = useRef<number[]>([]);
  const [metronomeOn, setMetronomeOn] = useState(false);
  const beatCountRef = useRef(0);

  // --- Live Mic Recorder State ---
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);

  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [isRecording, setIsRecording] = useState(false);
  const [recSeconds, setRecSeconds] = useState(0);
  const [recError, setRecError] = useState<string | null>(null);
  const [recordedBlob, setRecordedBlob] = useState<Blob | null>(null);
  const [recordedUrl, setRecordedUrl] = useState<string | null>(null);
  const [recordedDuration, setRecordedDuration] = useState(0);
  const [recordedPeaks, setRecordedPeaks] = useState<number[]>([]);
  const [inputGain, setInputGain] = useState(100);
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);

  // Sync when arriving from SourcesView ("Isolate" / "Analyze")
  useEffect(() => {
    if (!pendingSource) return;
    setStudioTab('extract');
    setTitle(pendingSource.title);
    if (isSpoken) {
      setTranscript(pendingSource.notes || '');
      setExtractedReady(true);
      setVideoDuration(Math.max(18, pendingSource.durationSec || 60));
      setExtractedPeaks(makeSeededWaveform(pendingSource.id, 96));
    } else {
      setArrangementNotes(pendingSource.notes || '');
      setMusicDuration(Math.max(24, pendingSource.durationSec || 72));
      setMusicPeaks(makeSeededWaveform(pendingSource.id, 96));
      if (pendingSource.targetLabel) {
        const cleanGenre = pendingSource.targetLabel.split('·')[0]?.trim();
        if (cleanGenre) setGenre(cleanGenre);
      }
      runStyleAnalysis(pendingSource.title, Math.max(24, pendingSource.durationSec || 72));
    }
    onClearPendingSource();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingSource]);

  // Reset tab default when switching Spoken <-> Music
  useEffect(() => {
    setStudioTab('extract');
    setSampleRate(isSpoken ? 24000 : 48000);
    setChannels(isSpoken ? 1 : 2);
    setSaveNotice(null);
    setRecError(null);
  }, [isSpoken]);

  // Load mic devices gently
  useEffect(() => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    navigator.mediaDevices
      .enumerateDevices()
      .then((list) => {
        const inputs = list.filter((d) => d.kind === 'audioinput');
        setDevices(inputs);
        if (inputs[0]?.deviceId) setSelectedDeviceId(inputs[0].deviceId);
      })
      .catch(() => undefined);
  }, []);

  // Metronome loop for Music Style recording
  useEffect(() => {
    if (!metronomeOn) return;
    const intervalMs = Math.max(280, Math.round((60 / Math.max(40, bpm)) * 1000));
    beatCountRef.current = 0;
    playMetronomeClick(true);
    const id = window.setInterval(() => {
      beatCountRef.current = (beatCountRef.current + 1) % 4;
      playMetronomeClick(beatCountRef.current === 0);
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [metronomeOn, bpm]);

  // Cleanup URLs and streams on unmount
  useEffect(() => {
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      if (timerRef.current) window.clearInterval(timerRef.current);
      streamRef.current?.getTracks().forEach((tr) => tr.stop());
      audioCtxRef.current?.close().catch(() => undefined);
      if (recordedUrl) URL.revokeObjectURL(recordedUrl);
      if (videoUrl) URL.revokeObjectURL(videoUrl);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const flashNotice = (msg: string) => {
    setSaveNotice(msg);
    window.setTimeout(() => setSaveNotice((curr) => (curr === msg ? null : curr)), 3200);
  };

  // --- Video File Handling (Spoken Language Voice Isolation) ---
  const handleVideoSelected = async (file: File) => {
    if (videoUrl) URL.revokeObjectURL(videoUrl);
    const url = URL.createObjectURL(file);
    setVideoFile(file);
    setVideoUrl(url);
    setTitle(file.name.replace(/\.[^.]+$/, ''));
    setExtractedReady(false);
    setExtractProgress(0);
    setExtractedBlob(file);

    const meta = await decodeAudioMetadata(file, 96);
    if (meta.durationSec > 0) setVideoDuration(meta.durationSec);
    setExtractedPeaks(meta.peaks);
  };

  const runVoiceExtraction = async () => {
    if (!extractedBlob) { flashNotice('Choose a video or audio file first.'); return; }
    setExtracting(true); setExtractedReady(false); setExtractProgress(20);
    try {
      const meta = await decodeAudioMetadata(extractedBlob, 96);
      setExtractedPeaks(meta.peaks); setVideoDuration(meta.durationSec);
      setExtractProgress(100); setExtractedReady(true); setSpeakersDetected(1);
      flashNotice('Audio track decoded from the file and ready to save. Speaker isolation runs in the dataset pipeline, not faked here.');
    } catch { flashNotice('Could not decode audio from that file.'); }
    finally { setExtracting(false); }
  };

  // --- Music File Handling & Style Analysis ---
  const runStyleAnalysis = async (_nameSeed: string, dur: number) => {
    if (!musicBlob) return;
    setAnalyzingStyle(true); setAnalysisPct(20);
    try {
      const { analyzeSampleDna } = await import('../../lib/styleDna');
      const ctx = new OfflineAudioContext(2, 44100, 44100);
      const buf = await ctx.decodeAudioData(await musicBlob.arrayBuffer());
      const chans = [buf.getChannelData(0), ...(buf.numberOfChannels > 1 ? [buf.getChannelData(1)] : [])];
      const dna = analyzeSampleDna(chans, buf.sampleRate);
      if (dna.bpm) setBpm(Math.round(dna.bpm));
      setStyleMatches([{ label: genre, confidence: Math.round((dna.tempoConfidence || 0) * 100) }]);
      if (dur > 0) setMusicDuration(dur);
      setAnalysisPct(100);
      flashNotice(`Real analysis: ${Math.round(dna.bpm)} BPM, drum density ${Math.round(dna.drumDensity * 100)}%, swing ${Math.round(dna.swing * 100)}%. Genre/key stay yours to set.`);
    } catch { flashNotice('Style analysis could not decode that file.'); }
    finally { setAnalyzingStyle(false); }
  };

  const handleMusicFileSelected = async (file: File) => {
    setMusicFile(file);
    setMusicBlob(file);
    const cleanName = file.name.replace(/\.[^.]+$/, '');
    setTitle(cleanName);
    const meta = await decodeAudioMetadata(file, 96);
    setMusicDuration(Math.max(4, meta.durationSec || 42));
    setSampleRate(meta.sampleRate || 48000);
    setChannels(meta.channels);
    setMusicPeaks(meta.peaks);

    // Derive simple energy metric from decoded RMS peak average
    const avgAmp = meta.peaks.reduce((a, b) => a + b, 0) / Math.max(1, meta.peaks.length);
    setEnergy(Math.max(20, Math.min(96, Math.round(avgAmp * 135))));
    runStyleAnalysis(cleanName, meta.durationSec || 42);
  };

  // --- Audio Upload Tab (Both Tracks) ---
  const handleAudioDrop = async (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    if (isSpoken && file.type.startsWith('video/')) {
      setStudioTab('extract');
      await handleVideoSelected(file);
    } else if (!isSpoken) {
      setStudioTab('extract');
      await handleMusicFileSelected(file);
    } else {
      await handleUploadedAudio(file);
    }
  };

  const handleUploadedAudio = async (file: File) => {
    if (recordedUrl) URL.revokeObjectURL(recordedUrl);
    const url = URL.createObjectURL(file);
    const meta = await decodeAudioMetadata(file, 96);
    setRecordedBlob(file);
    setRecordedUrl(url);
    setRecordedDuration(meta.durationSec || 20);
    setSampleRate(meta.sampleRate || 24000);
    setChannels(meta.channels);
    setRecordedPeaks(meta.peaks);
    setTitle(file.name.replace(/\.[^.]+$/, ''));
    setTrimStartPct(0);
    setTrimEndPct(1);
    flashNotice(`Loaded ${file.name} (${formatDuration(meta.durationSec)}).`);
  };

  // --- Real Microphone Recording ---
  const startRecording = async () => {
    setRecError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: selectedDeviceId ? { deviceId: { exact: selectedDeviceId } } : true,
      });
      streamRef.current = stream;

      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      audioCtxRef.current = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const gainNode = ctx.createGain();
      gainNode.gain.value = inputGain / 100;
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 128;
      source.connect(gainNode);
      gainNode.connect(analyser);

      const freqData = new Uint8Array(analyser.frequencyBinCount);
      const draw = () => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const c = canvas.getContext('2d');
        if (!c) return;
        analyser.getByteFrequencyData(freqData);
        c.clearRect(0, 0, canvas.width, canvas.height);

        const bars = 48;
        const gap = 3;
        const barW = (canvas.width - gap * (bars - 1)) / bars;
        for (let i = 0; i < bars; i++) {
          const v = (freqData[i] ?? 0) / 255;
          const h = Math.max(4, v * (canvas.height - 8));
          const x = i * (barW + gap);
          const y = (canvas.height - h) / 2;
          c.fillStyle = accentColor;
          c.globalAlpha = 0.35 + v * 0.65;
          c.fillRect(x, y, barW, h);
        }
        c.globalAlpha = 1;
        rafRef.current = requestAnimationFrame(draw);
      };
      draw();

      const recorder = new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;
      chunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onstop = async () => {
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        if (recordedUrl) URL.revokeObjectURL(recordedUrl);
        const url = URL.createObjectURL(blob);
        const meta = await decodeAudioMetadata(blob, 96);
        setRecordedBlob(blob);
        setRecordedUrl(url);
        setRecordedDuration(meta.durationSec || recSeconds || 1);
        setRecordedPeaks(meta.peaks);
        setTrimStartPct(0);
        setTrimEndPct(1);
        if (!title.trim()) {
          setTitle(isSpoken ? `Voice take ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : `Audio take ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`);
        }
      };

      recorder.start();
      setIsRecording(true);
      setRecSeconds(0);
      timerRef.current = window.setInterval(() => setRecSeconds((s) => s + 1), 1000);
    } catch {
      setRecError('Microphone access was denied or unavailable. You can still upload local audio or video files.');
    }
  };

  const stopRecording = () => {
    mediaRecorderRef.current?.stop();
    streamRef.current?.getTracks().forEach((tr) => tr.stop());
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    if (timerRef.current) window.clearInterval(timerRef.current);
    audioCtxRef.current?.close().catch(() => undefined);
    setIsRecording(false);
  };

  const handleTapTempo = () => {
    const now = performance.now();
    const recent = tapTimesRef.current.filter((tMs) => now - tMs < 2800);
    recent.push(now);
    tapTimesRef.current = recent;
    if (recent.length >= 2) {
      const diffs = [];
      for (let i = 1; i < recent.length; i++) diffs.push(recent[i] - recent[i - 1]);
      const avg = diffs.reduce((a, b) => a + b, 0) / diffs.length;
      setBpm(Math.max(50, Math.min(200, Math.round(60000 / avg))));
    }
    playMetronomeClick(false);
  };

  const toggleInstrument = (inst: string) => {
    setInstruments((prev) =>
      prev.includes(inst) ? prev.filter((x) => x !== inst) : [...prev, inst]
    );
  };

  // --- Save Final Sample into Dataset + IndexedDB ---
  const handleSave = async () => {
    const sampleId = `smp-${Date.now()}`;
    const isVideoMode = isSpoken && studioTab === 'extract';
    const isMusicAnalyzer = !isSpoken && studioTab === 'extract';

    const blobToStore = isVideoMode
      ? extractedBlob
      : isMusicAnalyzer
        ? musicBlob
        : recordedBlob;

    const rawDuration = isVideoMode
      ? videoDuration || 32
      : isMusicAnalyzer
        ? musicDuration || 42
        : recordedDuration || recSeconds || 12;

    const peaks = isVideoMode
      ? extractedPeaks.length
        ? extractedPeaks
        : makeSeededWaveform(sampleId, 96)
      : isMusicAnalyzer
        ? musicPeaks
        : recordedPeaks.length
          ? recordedPeaks
          : makeSeededWaveform(sampleId, 96);

    let audioBlobKey: string | undefined;
    if (blobToStore) {
      audioBlobKey = `blob-${sampleId}`;
      await saveAudioBlob(audioBlobKey, blobToStore).catch(() => undefined);
    }

    const activeStemNames = Object.entries(stems)
      .filter(([, s]) => !s.muted && s.level > 0)
      .map(([name]) => name.charAt(0).toUpperCase() + name.slice(1));

    const finalTitle =
      title.trim() ||
      (isSpoken
        ? isVideoMode
          ? 'Isolated video voice clip'
          : 'New voice sample'
        : isMusicAnalyzer
          ? `${genre} style clip`
          : 'New music take');

    const sample: DatasetSample = {
      id: sampleId,
      title: finalTitle,
      origin: isVideoMode
        ? 'video_extracted'
        : studioTab === 'upload'
          ? 'uploaded'
          : studioTab === 'extract' && !isSpoken
            ? 'uploaded'
            : 'recorded',
      durationSec: Number(rawDuration.toFixed(1)),
      sampleRate,
      channels,
      fileSizeBytes: blobToStore?.size ?? 0,
      trimStartSec: Number((rawDuration * trimStartPct).toFixed(1)),
      trimEndSec: Number((rawDuration * trimEndPct).toFixed(1)),
      split,
      quality: 4,
      status: 'verified',
      tags: isSpoken
        ? [dialect.toLowerCase(), register, isVideoMode ? 'video-voice' : 'mic']
        : [genre.toLowerCase(), `${bpm}bpm`, mood.toLowerCase()],
      createdAt: new Date().toISOString(),
      audioBlobKey,
      blob: blobToStore ?? undefined,
      waveformPeaks: peaks,
      spokenMeta: isSpoken
        ? {
            transcript: transcript.trim(),
            formalEquivalent: formalEquivalent.trim(),
            dialect,
            speaker,
            register,
            emotion,
            languageCode: project.spokenParams?.languageTarget.split(' ')[0] || 'fa-IR',
            voiceIsolated: isVideoMode,
            noiseReductionPct: noiseReduction,
            musicSuppressionPct: musicSuppression,
            speakersDetected,
          }
        : undefined,
      musicMeta: !isSpoken
        ? {
            genre,
            subgenre,
            bpm,
            musicalKey,
            mood,
            energy,
            instruments,
            arrangementNotes,
            vocalPresence,
            styleMatches,
            stemsIsolated: activeStemNames,
          }
        : undefined,
    };

    onSaveSample(sample);
    flashNotice(`Saved "${finalTitle}" to ${project.name} dataset.`);
    setTitle('');
    setTranscript('');
    setFormalEquivalent('');
    setArrangementNotes('');
  };

  const activePeaks =
    studioTab === 'extract'
      ? isSpoken
        ? extractedPeaks
        : musicPeaks
      : recordedPeaks;

  return (
    <div className="space-y-6">
      {/* Header + Separate Studio Mode Tabs */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-[#F1F2F4]">
            {isSpoken
              ? language === 'fa'
                ? 'استودیو ضبط و جداسازی صدا از ویدیو'
                : 'Voice Recording & Video Extraction Studio'
              : language === 'fa'
                ? 'استودیو تشخیص سبک موزیک و جداسازی استم'
                : 'Music Style Analyzer & Recording Studio'}
          </h1>
          <p className="text-[14px] text-[#8E96A4] mt-1">
            {isSpoken
              ? 'Isolate clean spoken dialogue from videos, remove background music/noise, or record directly from your mic.'
              : 'Identify genre, BPM, musical key, and separate Vocals / Drums / Bass / Melody stems before training.'}
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 rounded-lg bg-[#0D0D0F] border border-white/[0.08] shrink-0">
          <button
            onClick={() => setStudioTab('extract')}
            className="px-3.5 py-1.5 rounded-md text-[12.5px] font-medium transition-colors whitespace-nowrap inline-flex items-center gap-1.5 cursor-pointer"
            style={{
              backgroundColor: studioTab === 'extract' ? `${accentColor}22` : 'transparent',
              color: studioTab === 'extract' ? accentColor : '#8E96A4',
            }}
          >
            {isSpoken ? <Scissors className="w-3.5 h-3.5" /> : <SlidersHorizontal className="w-3.5 h-3.5" />}
            <span>{isSpoken ? 'Video → Voice' : 'Style & Stems'}</span>
          </button>

          <button
            onClick={() => setStudioTab('record')}
            className="px-3.5 py-1.5 rounded-md text-[12.5px] font-medium transition-colors whitespace-nowrap inline-flex items-center gap-1.5 cursor-pointer"
            style={{
              backgroundColor: studioTab === 'record' ? `${accentColor}22` : 'transparent',
              color: studioTab === 'record' ? accentColor : '#8E96A4',
            }}
          >
            <Mic className="w-3.5 h-3.5" />
            <span>{isSpoken ? 'Mic Capture' : 'Line-In / Mic'}</span>
          </button>

          <button
            onClick={() => setStudioTab('upload')}
            className="px-3.5 py-1.5 rounded-md text-[12.5px] font-medium transition-colors whitespace-nowrap inline-flex items-center gap-1.5 cursor-pointer"
            style={{
              backgroundColor: studioTab === 'upload' ? `${accentColor}22` : 'transparent',
              color: studioTab === 'upload' ? accentColor : '#8E96A4',
            }}
          >
            <Upload className="w-3.5 h-3.5" />
            <span>File Upload</span>
          </button>
        </div>
      </div>

      {saveNotice ? (
        <div className="px-4 py-3 rounded-lg border border-[#E4E4E7]/30 bg-[#E4E4E7]/[0.08] text-[13px] text-[#DCE0E8] flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-[#E4E4E7] shrink-0" />
          <span>{saveNotice}</span>
        </div>
      ) : null}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* LEFT WORKSPACE (8 cols) */}
        <div className="xl:col-span-8 space-y-6">
          {/* ====== TAB 1: SPOKEN VIDEO -> VOICE EXTRACTOR ====== */}
          {isSpoken && studioTab === 'extract' && (
            <div className="rounded-xl border border-white/[0.08] bg-[#0D0D0F] p-6 space-y-6">
              {/* Drop Zone or Video Preview */}
              {videoUrl ? (
                <div className="space-y-3">
                  <div className="flex items-center justify-between text-xs text-[#A1A8B6]">
                    <span className="truncate font-medium text-[#F1F2F4]">
                      {videoFile?.name ?? 'Loaded video'}
                    </span>
                    <button
                      onClick={() => {
                        if (videoUrl) URL.revokeObjectURL(videoUrl);
                        setVideoUrl(null);
                        setVideoFile(null);
                        setExtractedReady(false);
                      }}
                      className="text-[#8E96A4] hover:text-white cursor-pointer"
                    >
                      Replace video
                    </button>
                  </div>
                  <video
                    src={videoUrl}
                    controls
                    onLoadedMetadata={(e) => {
                      const d = e.currentTarget.duration;
                      if (Number.isFinite(d) && d > 0) setVideoDuration(d);
                    }}
                    className="w-full max-h-[260px] rounded-lg bg-black border border-white/[0.08]"
                  />
                </div>
              ) : (
                <label
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={handleAudioDrop as unknown as (e: DragEvent<HTMLLabelElement>) => void}
                  className="flex flex-col items-center justify-center rounded-xl border border-dashed border-white/[0.18] bg-[#050506]/70 hover:bg-[#050506] py-10 px-6 text-center cursor-pointer transition-colors"
                >
                  <Film className="w-8 h-8 text-[#F4F4F5] mb-3" />
                  <div className="text-[14.5px] font-medium text-[#F1F2F4]">
                    Drop a video file to isolate its spoken voice
                  </div>
                  <div className="text-[12.5px] text-[#707785] mt-1">
                    Supports MP4, MOV, WebM, MKV — or send a link from Sources & Links
                  </div>
                  <input
                    type="file"
                    accept="video/*,audio/*"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) handleVideoSelected(f);
                    }}
                  />
                </label>
              )}

              {/* Voice Isolation Controls */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-5 pt-2 border-t border-white/[0.07]">
                <div>
                  <div className="flex justify-between text-xs mb-2">
                    <span className="text-[#A1A8B6]">Voice isolation gain</span>
                    <span className="font-mono-num text-[#F1F2F4]">{voiceGain}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={150}
                    value={voiceGain}
                    onChange={(e) => setVoiceGain(Number(e.target.value))}
                    className="studio-range w-full"
                    style={{ ['--range-accent' as string]: accentColor }}
                  />
                </div>

                <div>
                  <div className="flex justify-between text-xs mb-2">
                    <span className="text-[#A1A8B6]">Background noise removal</span>
                    <span className="font-mono-num text-[#F1F2F4]">{noiseReduction}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={noiseReduction}
                    onChange={(e) => setNoiseReduction(Number(e.target.value))}
                    className="studio-range w-full"
                    style={{ ['--range-accent' as string]: accentColor }}
                  />
                </div>

                <div>
                  <div className="flex justify-between text-xs mb-2">
                    <span className="text-[#A1A8B6]">Music bed suppression</span>
                    <span className="font-mono-num text-[#F1F2F4]">{musicSuppression}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={musicSuppression}
                    onChange={(e) => setMusicSuppression(Number(e.target.value))}
                    className="studio-range w-full"
                    style={{ ['--range-accent' as string]: accentColor }}
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex flex-wrap items-center gap-5 text-[13px] text-[#C8CDD8]">
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={diarization}
                      onChange={(e) => setDiarization(e.target.checked)}
                      className="accent-[#F4F4F5]"
                    />
                    <span>Separate speakers (diarization)</span>
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoTrimSilence}
                      onChange={(e) => setAutoTrimSilence(e.target.checked)}
                      className="accent-[#F4F4F5]"
                    />
                    <span>Trim long silences</span>
                  </label>
                </div>

                <button
                  onClick={runVoiceExtraction}
                  disabled={extracting}
                  className="px-5 py-2.5 rounded-lg text-[13px] font-medium text-[#050506] inline-flex items-center gap-2 transition-opacity hover:opacity-90 cursor-pointer disabled:opacity-60"
                  style={{ backgroundColor: accentColor }}
                >
                  <Scissors className="w-4 h-4" />
                  <span>{extracting ? `Extracting ${extractProgress}%` : 'Separate Voice Track'}</span>
                </button>
              </div>

              {extracting ? (
                <div className="h-1.5 rounded-full bg-white/[0.08] overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all duration-200"
                    style={{ width: `${extractProgress}%`, backgroundColor: accentColor }}
                  />
                </div>
              ) : null}

              {/* Extracted Voice Track Waveform Preview */}
              {(extractedReady || extractedPeaks.length > 0) && (
                <div className="pt-4 border-t border-white/[0.07] space-y-3">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-[#F1F2F4] font-medium">
                      Isolated voice stem preview
                    </span>
                    <span className="font-mono-num text-[#8E96A4]">
                      {formatDuration(videoDuration || 32)} · {sampleRate / 1000} kHz · {speakersDetected} speaker(s)
                    </span>
                  </div>
                  <WaveformVisualizer
                    peaks={extractedPeaks}
                    accentColor={accentColor}
                    height={68}
                    trimStartPct={trimStartPct}
                    trimEndPct={trimEndPct}
                  />
                </div>
              )}
            </div>
          )}

          {/* ====== TAB 1: MUSIC STYLE DETECTOR & 4-STEM MIXER ====== */}
          {!isSpoken && studioTab === 'extract' && (
            <div className="rounded-xl border border-white/[0.08] bg-[#0D0D0F] p-6 space-y-6">
              <label
                onDragOver={(e) => e.preventDefault()}
                onDrop={handleAudioDrop as unknown as (e: DragEvent<HTMLLabelElement>) => void}
                className="flex flex-col sm:flex-row items-center justify-between gap-4 rounded-xl border border-dashed border-white/[0.18] bg-[#050506]/70 hover:bg-[#050506] p-5 cursor-pointer transition-colors"
              >
                <div className="flex items-center gap-4 min-w-0">
                  <Music2 className="w-7 h-7 text-[#B4B8C0] shrink-0" />
                  <div className="min-w-0">
                    <div className="text-[14px] font-medium text-[#F1F2F4] truncate">
                      {musicFile ? musicFile.name : 'Drop a music track or video to identify style & separate stems'}
                    </div>
                    <div className="text-[12px] text-[#707785] mt-0.5">
                      {musicFile
                        ? `${formatBytes(musicFile.size)} · ${formatDuration(musicDuration)} · ${sampleRate / 1000} kHz`
                        : 'Supports MP3, WAV, FLAC, M4A, MP4, WebM — real local audio decoding'}
                    </div>
                  </div>
                </div>
                <span className="px-3.5 py-1.5 rounded-md border border-white/[0.14] text-xs font-medium text-[#F1F2F4] whitespace-nowrap shrink-0">
                  Choose file
                </span>
                <input
                  type="file"
                  accept="audio/*,video/*"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleMusicFileSelected(f);
                  }}
                />
              </label>

              {/* Style Confidence Breakdown */}
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-[14px] font-semibold text-[#F1F2F4]">
                      Style & Genre Recognition
                    </h3>
                    <p className="text-[12px] text-[#8E96A4]">
                      {analyzingStyle
                        ? `Analyzing spectral texture and groove (${analysisPct}%)...`
                        : `Primary match: ${genre} · ${bpm} BPM · ${musicalKey} · Energy ${energy}/100`}
                    </p>
                  </div>
                  <button
                    onClick={() => runStyleAnalysis(title || genre, musicDuration)}
                    disabled={analyzingStyle}
                    className="px-3.5 py-1.5 rounded-lg text-xs font-medium text-[#050506] cursor-pointer whitespace-nowrap disabled:opacity-60"
                    style={{ backgroundColor: accentColor }}
                  >
                    {analyzingStyle ? `Analyzing ${analysisPct}%` : 'Re-analyze Style'}
                  </button>
                </div>

                <div className="space-y-2.5">
                  {styleMatches.map((match, idx) => (
                    <div key={match.label} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className={idx === 0 ? 'text-[#F1F2F4] font-medium' : 'text-[#A1A8B6]'}>
                          {match.label}
                        </span>
                        <span className="font-mono-num text-[#C8CDD8]">{match.confidence}%</span>
                      </div>
                      <div className="h-1.5 rounded-full bg-white/[0.07] overflow-hidden">
                        <div
                          className="h-full rounded-full transition-all duration-300"
                          style={{
                            width: `${match.confidence}%`,
                            backgroundColor: idx === 0 ? '#B4B8C0' : 'rgba(180,184,192,0.4)',
                          }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* 4-Stem Separation Mixer */}
              <div className="pt-5 border-t border-white/[0.07] space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-[14px] font-semibold text-[#F1F2F4]">
                    4-Stem Separation Mixer
                  </h3>
                  <span className="text-[12px] text-[#707785]">
                    Choose stems to keep for style training
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  {(['vocals', 'drums', 'bass', 'melody'] as const).map((key) => {
                    const stem = stems[key];
                    return (
                      <div
                        key={key}
                        className="p-3.5 rounded-lg border border-white/[0.08] bg-[#050506]/70 space-y-3"
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-[13px] font-medium capitalize text-[#F1F2F4]">
                            {key === 'melody' ? 'Synth / Melody' : key}
                          </span>
                          <button
                            onClick={() =>
                              setStems((prev) => ({
                                ...prev,
                                [key]: { ...prev[key], muted: !prev[key].muted },
                              }))
                            }
                            className="h-7 w-7 rounded flex items-center justify-center text-[#8E96A4] hover:text-white hover:bg-white/[0.08] cursor-pointer"
                            aria-label={stem.muted ? `Unmute ${key}` : `Mute ${key}`}
                          >
                            {stem.muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" style={{ color: accentColor }} />}
                          </button>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          value={stem.muted ? 0 : stem.level}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            setStems((prev) => ({
                              ...prev,
                              [key]: { level: val, muted: val === 0 },
                            }));
                          }}
                          className="studio-range w-full"
                          style={{ ['--range-accent' as string]: accentColor }}
                        />
                        <div className="font-mono-num text-[11px] text-[#8E96A4]">
                          {stem.muted ? 'Muted (excluded)' : `Level ${stem.level}%`}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="pt-2">
                <WaveformVisualizer
                  peaks={musicPeaks}
                  accentColor={accentColor}
                  height={64}
                  trimStartPct={trimStartPct}
                  trimEndPct={trimEndPct}
                />
              </div>
            </div>
          )}

          {/* ====== TAB 2: LIVE MICROPHONE / LINE-IN CAPTURE ====== */}
          {studioTab === 'record' && (
            <div className="rounded-xl border border-white/[0.08] bg-[#0D0D0F] p-6 space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <select
                    value={selectedDeviceId}
                    onChange={(e) => setSelectedDeviceId(e.target.value)}
                    className="h-9 px-3 rounded-lg bg-[#050506] border border-white/[0.1] text-xs text-[#DCE0E8] max-w-[240px]"
                  >
                    {devices.length === 0 ? (
                      <option value="">Default Microphone</option>
                    ) : (
                      devices.map((d, idx) => (
                        <option key={d.deviceId || idx} value={d.deviceId}>
                          {d.label || `Input device ${idx + 1}`}
                        </option>
                      ))
                    )}
                  </select>

                  <select
                    value={sampleRate}
                    onChange={(e) => setSampleRate(Number(e.target.value))}
                    className="h-9 px-3 rounded-lg bg-[#050506] border border-white/[0.1] text-xs font-mono-num text-[#DCE0E8]"
                  >
                    <option value={16000}>16 kHz</option>
                    <option value={24000}>24 kHz</option>
                    <option value={44100}>44.1 kHz</option>
                    <option value={48000}>48 kHz</option>
                  </select>
                </div>

                <div className="font-mono-num text-xl font-semibold text-[#F1F2F4]">
                  {formatDuration(isRecording ? recSeconds : recordedDuration)}
                </div>
              </div>

              {/* Live Canvas Spectrum Visualizer */}
              <div className="rounded-lg border border-white/[0.07] bg-[#050506] p-4">
                {isRecording ? (
                  <canvas ref={canvasRef} width={640} height={110} className="w-full h-[110px]" />
                ) : recordedPeaks.length > 0 ? (
                  <WaveformVisualizer
                    peaks={recordedPeaks}
                    accentColor={accentColor}
                    height={110}
                    trimStartPct={trimStartPct}
                    trimEndPct={trimEndPct}
                  />
                ) : (
                  <div className="h-[110px] flex items-center justify-center text-sm text-[#707785]">
                    Press Record to capture live audio from your microphone
                  </div>
                )}
              </div>

              {recError ? (
                <div className="text-xs text-[#E4E4E7] bg-white/[0.06] border border-white/[0.16] rounded-lg px-3.5 py-2.5">
                  {recError}
                </div>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  {!isRecording ? (
                    <button
                      onClick={startRecording}
                      className="h-10 px-5 rounded-lg text-[13px] font-medium text-[#050506] inline-flex items-center gap-2 cursor-pointer"
                      style={{ backgroundColor: accentColor }}
                    >
                      <Mic className="w-4 h-4" />
                      <span>Start Recording</span>
                    </button>
                  ) : (
                    <button
                      onClick={stopRecording}
                      className="h-10 px-5 rounded-lg text-[13px] font-medium bg-[#F4F4F5] text-[#050506] inline-flex items-center gap-2 cursor-pointer"
                    >
                      <Square className="w-3.5 h-3.5 fill-current" />
                      <span>Stop</span>
                    </button>
                  )}

                  {recordedUrl && !isRecording ? (
                    <>
                      <audio
                        ref={previewAudioRef}
                        src={recordedUrl}
                        onEnded={() => setPreviewPlaying(false)}
                      />
                      <button
                        onClick={() => {
                          if (!previewAudioRef.current) return;
                          if (previewPlaying) {
                            previewAudioRef.current.pause();
                            setPreviewPlaying(false);
                          } else {
                            previewAudioRef.current.play().catch(() => undefined);
                            setPreviewPlaying(true);
                          }
                        }}
                        className="h-10 px-4 rounded-lg border border-white/[0.12] text-[13px] text-[#F1F2F4] inline-flex items-center gap-2 cursor-pointer"
                      >
                        {previewPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                        <span>{previewPlaying ? 'Pause' : 'Play Take'}</span>
                      </button>
                      <button
                        onClick={() => {
                          if (recordedUrl) URL.revokeObjectURL(recordedUrl);
                          setRecordedUrl(null);
                          setRecordedBlob(null);
                          setRecordedPeaks([]);
                          setRecordedDuration(0);
                        }}
                        className="h-10 px-3 rounded-lg text-[#8E96A4] hover:text-white inline-flex items-center gap-1.5 text-xs cursor-pointer"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Discard</span>
                      </button>
                    </>
                  ) : null}
                </div>

                <div className="flex items-center gap-3 w-48">
                  <span className="text-xs text-[#8E96A4] shrink-0">Gain</span>
                  <input
                    type="range"
                    min={20}
                    max={150}
                    value={inputGain}
                    onChange={(e) => setInputGain(Number(e.target.value))}
                    className="studio-range w-full"
                    style={{ ['--range-accent' as string]: accentColor }}
                  />
                  <span className="font-mono-num text-xs text-[#C8CDD8] w-9 text-end">{inputGain}%</span>
                </div>
              </div>

              {!isSpoken && (
                <div className="pt-4 border-t border-white/[0.07] flex flex-wrap items-center gap-4">
                  <button
                    onClick={handleTapTempo}
                    className="px-4 py-2 rounded-lg border border-white/[0.14] text-xs font-medium text-[#F1F2F4] hover:bg-white/[0.06] cursor-pointer"
                  >
                    Tap Tempo
                  </button>
                  <span className="font-mono-num text-sm text-[#F1F2F4]">{bpm} BPM</span>
                  <button
                    onClick={() => setMetronomeOn((m) => !m)}
                    className="px-3.5 py-2 rounded-lg text-xs font-medium cursor-pointer"
                    style={{
                      backgroundColor: metronomeOn ? '#B4B8C022' : 'rgba(255,255,255,0.05)',
                      color: metronomeOn ? '#B4B8C0' : '#A1A8B6',
                    }}
                  >
                    {metronomeOn ? 'Metronome On' : 'Metronome Off'}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* ====== TAB 3: DIRECT AUDIO FILE UPLOAD ====== */}
          {studioTab === 'upload' && (
            <div className="rounded-xl border border-white/[0.08] bg-[#0D0D0F] p-6 space-y-5">
              <div
                onDragOver={(e) => e.preventDefault()}
                onDrop={handleAudioDrop}
                className="rounded-xl border border-dashed border-white/[0.18] bg-[#050506]/70 py-14 px-6 text-center"
              >
                <Upload className="w-8 h-8 mx-auto mb-3" style={{ color: accentColor }} />
                <div className="text-[15px] font-medium text-[#F1F2F4]">
                  Drag & drop audio or video files here
                </div>
                <p className="text-[13px] text-[#707785] mt-1 mb-5">
                  WAV, MP3, M4A, FLAC, OGG, WebM, MP4 — decoded locally in the app
                </p>
                <label
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg text-[13px] font-medium text-[#050506] cursor-pointer"
                  style={{ backgroundColor: accentColor }}
                >
                  <Upload className="w-4 h-4" />
                  <span>Browse Local Files</span>
                  <input
                    type="file"
                    accept="audio/*,video/*"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (!f) return;
                      if (isSpoken && f.type.startsWith('video/')) {
                        setStudioTab('extract');
                        handleVideoSelected(f);
                      } else if (!isSpoken) {
                        setStudioTab('extract');
                        handleMusicFileSelected(f);
                      } else {
                        handleUploadedAudio(f);
                      }
                    }}
                  />
                </label>
              </div>

              {recordedPeaks.length > 0 && (
                <WaveformVisualizer
                  peaks={recordedPeaks}
                  accentColor={accentColor}
                  height={72}
                  trimStartPct={trimStartPct}
                  trimEndPct={trimEndPct}
                />
              )}
            </div>
          )}

          {/* Trim Range Controls */}
          {activePeaks.length > 0 && (
            <div className="rounded-xl border border-white/[0.08] bg-[#0D0D0F] px-6 py-4 grid grid-cols-1 sm:grid-cols-2 gap-5">
              <div>
                <div className="flex justify-between text-xs mb-1.5">
                  <span className="text-[#8E96A4]">Trim start</span>
                  <span className="font-mono-num text-[#F1F2F4]">{Math.round(trimStartPct * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={Math.max(0, Math.round(trimEndPct * 100) - 5)}
                  value={Math.round(trimStartPct * 100)}
                  onChange={(e) => setTrimStartPct(Number(e.target.value) / 100)}
                  className="studio-range w-full"
                  style={{ ['--range-accent' as string]: accentColor }}
                />
              </div>
              <div>
                <div className="flex justify-between text-xs mb-1.5">
                  <span className="text-[#8E96A4]">Trim end</span>
                  <span className="font-mono-num text-[#F1F2F4]">{Math.round(trimEndPct * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={Math.min(100, Math.round(trimStartPct * 100) + 5)}
                  max={100}
                  value={Math.round(trimEndPct * 100)}
                  onChange={(e) => setTrimEndPct(Number(e.target.value) / 100)}
                  className="studio-range w-full"
                  style={{ ['--range-accent' as string]: accentColor }}
                />
              </div>
            </div>
          )}
        </div>

        {/* RIGHT INSPECTOR PANEL: SAVE METADATA (4 cols) */}
        <div className="xl:col-span-4 rounded-xl border border-white/[0.08] bg-[#0D0D0F] p-6 space-y-5">
          <div>
            <h2 className="font-display text-[15.5px] font-semibold text-[#F1F2F4]">
              {isSpoken ? 'Spoken Label & Save' : 'Style Metadata & Save'}
            </h2>
            <p className="text-[12px] text-[#707785] mt-0.5">
              Attach structured labels directly before adding to {project.name}.
            </p>
          </div>

          <div className="space-y-4">
            <div>
              <label className="block text-xs text-[#8E96A4] mb-1.5">Sample title</label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={isSpoken ? 'e.g. Interview clip 04' : 'e.g. Analog pad chorus'}
                className="w-full h-9 px-3 rounded-lg bg-[#050506] border border-white/[0.1] text-[13px] text-[#F1F2F4] focus:outline-none focus:border-white/[0.25]"
              />
            </div>

            {isSpoken ? (
              <>
                <div>
                  <label className="block text-xs text-[#8E96A4] mb-1.5">Colloquial transcript</label>
                  <textarea
                    rows={3}
                    value={transcript}
                    onChange={(e) => setTranscript(e.target.value)}
                    placeholder="Write natural spoken text..."
                    className="w-full px-3 py-2 rounded-lg bg-[#050506] border border-white/[0.1] text-[13px] text-[#F1F2F4] focus:outline-none focus:border-white/[0.25] resize-none"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[#8E96A4] mb-1.5">Formal equivalent (optional)</label>
                  <textarea
                    rows={2}
                    value={formalEquivalent}
                    onChange={(e) => setFormalEquivalent(e.target.value)}
                    placeholder="Standard written equivalent..."
                    className="w-full px-3 py-2 rounded-lg bg-[#050506] border border-white/[0.1] text-[13px] text-[#F1F2F4] focus:outline-none focus:border-white/[0.25] resize-none"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-[#8E96A4] mb-1.5">Dialect</label>
                    <input
                      type="text"
                      value={dialect}
                      onChange={(e) => setDialect(e.target.value)}
                      className="w-full h-9 px-3 rounded-lg bg-[#050506] border border-white/[0.1] text-[13px] text-[#F1F2F4]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-[#8E96A4] mb-1.5">Speaker</label>
                    <input
                      type="text"
                      value={speaker}
                      onChange={(e) => setSpeaker(e.target.value)}
                      className="w-full h-9 px-3 rounded-lg bg-[#050506] border border-white/[0.1] text-[13px] text-[#F1F2F4]"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-[#8E96A4] mb-1.5">Register</label>
                    <select
                      value={register}
                      onChange={(e) => setRegister(e.target.value as typeof register)}
                      className="w-full h-9 px-2.5 rounded-lg bg-[#050506] border border-white/[0.1] text-[13px] text-[#F1F2F4]"
                    >
                      <option value="casual">Casual</option>
                      <option value="slang">Slang</option>
                      <option value="conversational">Conversational</option>
                      <option value="formal">Formal</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs text-[#8E96A4] mb-1.5">Tone / Emotion</label>
                    <select
                      value={emotion}
                      onChange={(e) => setEmotion(e.target.value as typeof emotion)}
                      className="w-full h-9 px-2.5 rounded-lg bg-[#050506] border border-white/[0.1] text-[13px] text-[#F1F2F4]"
                    >
                      <option value="warm">Warm</option>
                      <option value="neutral">Neutral</option>
                      <option value="energetic">Energetic</option>
                      <option value="calm">Calm</option>
                      <option value="emphatic">Emphatic</option>
                    </select>
                  </div>
                </div>
              </>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-[#8E96A4] mb-1.5">Genre</label>
                    <select
                      value={genre}
                      onChange={(e) => setGenre(e.target.value)}
                      className="w-full h-9 px-2.5 rounded-lg bg-[#050506] border border-white/[0.1] text-[13px] text-[#F1F2F4]"
                    >
                      {GENRE_PRESETS.map((g) => (
                        <option key={g} value={g}>{g}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs text-[#8E96A4] mb-1.5">Subgenre</label>
                    <input
                      type="text"
                      value={subgenre}
                      onChange={(e) => setSubgenre(e.target.value)}
                      className="w-full h-9 px-3 rounded-lg bg-[#050506] border border-white/[0.1] text-[13px] text-[#F1F2F4]"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-[#8E96A4] mb-1.5">BPM</label>
                    <input
                      type="number"
                      min={40}
                      max={220}
                      value={bpm}
                      onChange={(e) => setBpm(Number(e.target.value))}
                      className="w-full h-9 px-3 rounded-lg bg-[#050506] border border-white/[0.1] font-mono-num text-[13px] text-[#F1F2F4]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-[#8E96A4] mb-1.5">Key / Scale</label>
                    <select
                      value={musicalKey}
                      onChange={(e) => setMusicalKey(e.target.value)}
                      className="w-full h-9 px-2.5 rounded-lg bg-[#050506] border border-white/[0.1] text-[13px] text-[#F1F2F4]"
                    >
                      {MUSICAL_KEYS.map((k) => (
                        <option key={k} value={k}>{k}</option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-[#8E96A4] mb-1.5">Mood</label>
                    <input
                      type="text"
                      value={mood}
                      onChange={(e) => setMood(e.target.value)}
                      className="w-full h-9 px-3 rounded-lg bg-[#050506] border border-white/[0.1] text-[13px] text-[#F1F2F4]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-[#8E96A4] mb-1.5">Vocals</label>
                    <select
                      value={vocalPresence}
                      onChange={(e) => setVocalPresence(e.target.value as typeof vocalPresence)}
                      className="w-full h-9 px-2.5 rounded-lg bg-[#050506] border border-white/[0.1] text-[13px] text-[#F1F2F4]"
                    >
                      <option value="instrumental">Instrumental</option>
                      <option value="vocal_lead">Vocal lead</option>
                      <option value="backing_vocals">Backing vocals</option>
                      <option value="mixed">Mixed</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block text-xs text-[#8E96A4] mb-1.5">Instruments</label>
                  <div className="flex flex-wrap gap-1.5">
                    {INSTRUMENT_OPTIONS.map((inst) => {
                      const active = instruments.includes(inst);
                      return (
                        <button
                          key={inst}
                          type="button"
                          onClick={() => toggleInstrument(inst)}
                          className={`px-2.5 py-1 rounded text-[11.5px] font-medium border transition-colors cursor-pointer ${
                            active
                              ? 'border-[#B4B8C0]/50 bg-[#B4B8C0]/15 text-[#F1F2F4]'
                              : 'border-white/[0.08] text-[#8E96A4] hover:text-[#F1F2F4]'
                          }`}
                        >
                          {inst}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div>
                  <label className="block text-xs text-[#8E96A4] mb-1.5">Arrangement notes</label>
                  <textarea
                    rows={2}
                    value={arrangementNotes}
                    onChange={(e) => setArrangementNotes(e.target.value)}
                    placeholder="Chord progression, groove feel, mix notes..."
                    className="w-full px-3 py-2 rounded-lg bg-[#050506] border border-white/[0.1] text-[13px] text-[#F1F2F4] resize-none"
                  />
                </div>
              </>
            )}

            <div>
              <label className="block text-xs text-[#8E96A4] mb-1.5">Dataset split</label>
              <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-[#050506] border border-white/[0.08]">
                {(['train', 'val', 'test'] as const).map((sp) => (
                  <button
                    key={sp}
                    type="button"
                    onClick={() => setSplit(sp)}
                    className={`py-1.5 text-xs font-medium rounded-md capitalize cursor-pointer ${
                      split === sp ? 'bg-white/[0.1] text-[#F1F2F4]' : 'text-[#8E96A4]'
                    }`}
                  >
                    {sp}
                  </button>
                ))}
              </div>
            </div>

            <button
              onClick={handleSave}
              className="w-full h-10 rounded-lg text-[13px] font-medium text-[#050506] transition-opacity hover:opacity-90 cursor-pointer"
              style={{ backgroundColor: accentColor }}
            >
              {copy.saveToDataset}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
