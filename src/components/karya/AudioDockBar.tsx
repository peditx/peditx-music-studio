import { useEffect, useRef, useState } from 'react';
import { Pause, Play, Volume2, X } from 'lucide-react';
import { DatasetSample } from './types';
import { formatDuration, getAudioBlob } from './util';
import { WaveformVisualizer } from './WaveformVisualizer';

interface AudioDockBarProps {
  sample: DatasetSample | null;
  accentColor: string;
  onClose: () => void;
}

export function AudioDockBar({ sample, accentColor, onClose }: AudioDockBarProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const simTimerRef = useRef<number | null>(null);

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    setPlaying(false);
    setCurrentTime(0);

    if (simTimerRef.current) {
      window.clearInterval(simTimerRef.current);
      simTimerRef.current = null;
    }

    if (!sample) {
      setBlobUrl(null);
      return;
    }

    setDuration(Math.max(1, sample.durationSec || 12));

    if (sample.audioBlobKey) {
      getAudioBlob(sample.audioBlobKey)
        .then((blob) => {
          if (!active) return;
          if (blob) {
            objectUrl = URL.createObjectURL(blob);
            setBlobUrl(objectUrl);
            setPlaying(true);
          } else {
            setBlobUrl(null);
          }
        })
        .catch(() => {
          if (active) setBlobUrl(null);
        });
    } else {
      setBlobUrl(null);
    }

    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      if (simTimerRef.current) window.clearInterval(simTimerRef.current);
    };
  }, [sample]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !blobUrl) return;
    if (playing) {
      audio.play().catch(() => setPlaying(false));
    } else {
      audio.pause();
    }
  }, [playing, blobUrl]);


  if (!sample) return null;

  const progress = duration > 0 ? currentTime / duration : 0;

  const handleSeek = (pct: number) => {
    const next = pct * duration;
    setCurrentTime(next);
    if (audioRef.current && blobUrl) {
      audioRef.current.currentTime = next;
    }
  };

  return (
    <div className="fixed bottom-0 inset-x-0 z-40 border-t border-white/[0.1] bg-[#09090B]/95 backdrop-blur-md">
      {blobUrl ? (
        <audio
          ref={audioRef}
          src={blobUrl}
          onLoadedMetadata={(e) => {
            const d = e.currentTarget.duration;
            if (Number.isFinite(d) && d > 0) setDuration(d);
          }}
          onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
          onEnded={() => {
            setPlaying(false);
            setCurrentTime(0);
          }}
        />
      ) : null}

      <div className="flex items-center gap-4 px-5 py-2.5 max-w-[1680px] mx-auto">
        <button
          disabled={!blobUrl} onClick={() => setPlaying((p) => !p)}
          className="h-9 w-9 shrink-0 rounded-full flex items-center justify-center text-[#050506] transition-transform active:scale-95"
          style={{ backgroundColor: accentColor }}
          aria-label={playing ? 'Pause' : 'Play'}
        >
          {playing ? <Pause className="w-4 h-4 fill-current" /> : <Play className="w-4 h-4 fill-current ml-0.5" />}
        </button>

        <div className="min-w-0 w-56 shrink-0">
          <div className="text-sm font-medium text-[#F1F2F4] truncate">{sample.title}</div>
          <div className="text-[11px] text-[#8E96A4] truncate">
            {blobUrl ? 'Local audio playback' : 'Audio file not found in the profile folder'}
            <span className="mx-1.5" aria-hidden="true">·</span>
            <span className="capitalize">{sample.origin.replace('_', ' ')}</span>
          </div>
        </div>

        <div className="flex-1 min-w-0 flex items-center gap-3">
          <span className="font-mono-num text-[11px] text-[#8E96A4] w-10 text-right shrink-0">
            {formatDuration(currentTime)}
          </span>
          <div className="flex-1 min-w-0">
            <WaveformVisualizer
              peaks={sample.waveformPeaks}
              accentColor={accentColor}
              height={32}
              progress={progress}
              onSeek={handleSeek}
            />
          </div>
          <span className="font-mono-num text-[11px] text-[#8E96A4] w-10 shrink-0">
            {formatDuration(duration)}
          </span>
        </div>

        <Volume2 className="w-4 h-4 text-[#707785] shrink-0 hidden sm:block" />

        <button
          onClick={onClose}
          className="h-8 w-8 rounded-md flex items-center justify-center text-[#8E96A4] hover:text-white hover:bg-white/[0.06] transition-colors shrink-0"
          aria-label="Close audio player"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
