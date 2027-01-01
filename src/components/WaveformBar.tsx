import React, { useMemo } from 'react';
import { downsamplePeaks } from '../lib/waveform';

interface WaveformBarProps {
  peaks: number[];
  progress: number; // 0..1
  height?: number;
  barCount?: number;
  onSeek?: (ratio: number) => void;
  variant?: 'hero' | 'mini' | 'stem';
  stemColor?: string;
}

function getStudioBarColor(ratio: number, played: boolean): string {
  if (!played) {
    return 'rgba(255, 255, 255, 0.17)';
  }
  // Refined brushed-titanium monochrome sweep
  const v = Math.round(188 + ratio * 58);
  return `rgba(${v}, ${v}, ${Math.min(255, v + 2)}, 0.96)`;
}

export const WaveformBar: React.FC<WaveformBarProps> = ({
  peaks,
  progress,
  height = 76,
  barCount = 120,
  onSeek,
  variant = 'hero',
  stemColor = '#E4E4E7',
}) => {
  const safeCount = Math.max(16, variant === 'mini' ? Math.min(barCount, 72) : barCount);

  const sampled = useMemo(() => {
    // No real peaks decoded yet: flat line, never invented bars.
    if (!peaks.length) return new Array(safeCount).fill(0);
    const pooled = downsamplePeaks(peaks, safeCount);
    // Upsample short peak lists by holding each real peak, never inventing.
    return Array.from({ length: safeCount }, (_, i) =>
      pooled[Math.min(pooled.length - 1, Math.floor((i / safeCount) * pooled.length))] || 0
    );
  }, [peaks, safeCount]);

  const clampedProgress = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0));

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!onSeek) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    onSeek(ratio);
  };

  // Fixed logical coordinate space ensures 0px horizontal overflow at any viewport size
  const vbW = 1000;
  const vbH = 100;
  const slot = vbW / sampled.length;
  const barW = slot * 0.56;
  const offset = (slot - barW) / 2;

  return (
    <div
      role={onSeek ? 'slider' : undefined}
      aria-label={onSeek ? 'Audio waveform seek bar' : undefined}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(clampedProgress * 100)}
      tabIndex={onSeek ? 0 : undefined}
      onClick={handleClick}
      onKeyDown={(e) => {
        if (!onSeek) return;
        if (e.key === 'ArrowRight') onSeek(Math.min(1, clampedProgress + 0.03));
        if (e.key === 'ArrowLeft') onSeek(Math.max(0, clampedProgress - 0.03));
      }}
      className={`relative w-full min-w-0 max-w-full overflow-hidden select-none rounded-sm ${
        onSeek ? 'cursor-pointer' : ''
      }`}
      style={{ height }}
    >
      <svg
        viewBox={`0 0 ${vbW} ${vbH}`}
        preserveAspectRatio="none"
        className="block w-full h-full"
        aria-hidden="true"
      >
        {/* Subtle studio center zero-crossing hairline */}
        <line
          x1="0"
          y1={vbH / 2}
          x2={vbW}
          y2={vbH / 2}
          stroke="rgba(255,255,255,0.06)"
          strokeWidth="1"
        />
        {sampled.map((peak, i) => {
          const ratio = i / Math.max(1, sampled.length - 1);
          const isPlayed = ratio <= clampedProgress;
          const barH = peak <= 0 ? 2 : Math.max(variant === 'mini' ? 12 : 8, Math.min(92, peak * 92));
          const x = i * slot + offset;
          const y = (vbH - barH) / 2;
          const fill =
            variant === 'stem'
              ? isPlayed
                ? stemColor
                : `${stemColor}66`
              : getStudioBarColor(ratio, isPlayed);
          return (
            <rect
              key={i}
              x={x}
              y={y}
              width={barW}
              height={barH}
              rx={1}
              ry={1}
              fill={
                variant === 'mini'
                  ? isPlayed
                    ? '#F4F4F5'
                    : 'rgba(255, 255, 255, 0.24)'
                  : fill
              }
            />
          );
        })}
      </svg>

      {onSeek && variant === 'hero' && (
        <div
          className="absolute top-0 bottom-0 w-[1.5px] bg-[#E5484D] shadow-[0_0_6px_rgba(229,72,77,0.65)] pointer-events-none"
          style={{
            left: `calc(${(clampedProgress * 100).toFixed(2)}% - 0.75px)`,
          }}
        />
      )}
    </div>
  );
};
