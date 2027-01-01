import { MouseEvent } from 'react';

interface WaveformVisualizerProps {
  peaks: number[];
  accentColor: string;
  height?: number;
  progress?: number; // 0 - 1
  trimStartPct?: number; // 0 - 1
  trimEndPct?: number; // 0 - 1
  onSeek?: (pct: number) => void;
  muted?: boolean;
}

export function WaveformVisualizer({
  peaks,
  accentColor,
  height = 56,
  progress = 0,
  trimStartPct = 0,
  trimEndPct = 1,
  onSeek,
  muted = false,
}: WaveformVisualizerProps) {
  const safePeaks = peaks.length ? peaks : Array.from({ length: 64 }, () => 0.25);

  const handleClick = (e: MouseEvent<HTMLDivElement>) => {
    if (!onSeek) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    onSeek(pct);
  };

  return (
    <div
      className={`relative flex items-center gap-[2px] w-full rounded-md overflow-hidden select-none ${
        onSeek ? 'cursor-pointer' : ''
      }`}
      style={{ height }}
      onClick={handleClick}
      role={onSeek ? 'slider' : undefined}
      aria-label="Audio waveform"
      aria-valuenow={Math.round(progress * 100)}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      {safePeaks.map((amp, i) => {
        const pos = i / Math.max(1, safePeaks.length - 1);
        const insideTrim = pos >= trimStartPct && pos <= trimEndPct;
        const played = progress > 0 && pos <= progress;
        const barH = Math.max(10, Math.round(amp * 100));
        return (
          <div
            key={i}
            className="flex-1 rounded-[1px] transition-opacity duration-150"
            style={{
              height: `${barH}%`,
              backgroundColor: muted
                ? 'rgba(255,255,255,0.16)'
                : played
                  ? accentColor
                  : insideTrim
                    ? 'rgba(255,255,255,0.34)'
                    : 'rgba(255,255,255,0.1)',
            }}
          />
        );
      })}
      {trimStartPct > 0.01 && (
        <div
          className="absolute inset-y-0 left-0 bg-black/50 pointer-events-none border-r border-white/40"
          style={{ width: `${trimStartPct * 100}%` }}
        />
      )}
      {trimEndPct < 0.99 && (
        <div
          className="absolute inset-y-0 right-0 bg-black/50 pointer-events-none border-l border-white/40"
          style={{ width: `${(1 - trimEndPct) * 100}%` }}
        />
      )}
    </div>
  );
}
