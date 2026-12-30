import React, { useEffect, useRef } from 'react';
import { audioEngine } from '../lib/audioEngine';

interface SpectrumAnalyzerProps {
  isPlaying: boolean;
}

export const SpectrumAnalyzer: React.FC<SpectrumAnalyzerProps> = ({ isPlaying }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    const render = () => {
      const bins = audioEngine.getSpectrumData();
      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      // Subtle reference horizontal lines
      ctx.fillStyle = 'rgba(255,255,255,0.05)';
      ctx.fillRect(0, h * 0.33, w, 1);
      ctx.fillRect(0, h * 0.66, w, 1);

      const barCount = 34;
      const gap = 3;
      const barW = (w - gap * (barCount - 1)) / barCount;

      for (let i = 0; i < barCount; i++) {
        const raw = bins[Math.min(bins.length - 1, Math.floor((i / barCount) * bins.length))] || 0;
        const norm = isPlaying ? Math.max(0.08, raw / 255) : Math.max(0.05, raw / 255);
        const barH = Math.max(3, norm * (h - 6));
        const x = i * (barW + gap);
        const y = h - barH;

        // Clean titanium meter bars with signal-red peak cap when hot
        ctx.fillStyle = norm > 0.84 ? '#E5484D' : norm > 0.6 ? '#E4E4E7' : '#A1A1AA';
        ctx.fillRect(x, y, barW, barH);
      }

      rafId = window.requestAnimationFrame(render);
    };

    rafId = window.requestAnimationFrame(render);
    return () => window.cancelAnimationFrame(rafId);
  }, [isPlaying]);

  return (
    <div className="w-full">
      <canvas
        ref={canvasRef}
        width={240}
        height={64}
        className="w-full h-16 rounded-sm bg-[#09090A] border border-white/[0.08]"
      />
      <div className="flex justify-between mt-1 text-[10px] font-mono tabular-nums text-[#71717A]">
        <span>60Hz</span>
        <span>250Hz</span>
        <span>1kHz</span>
        <span>4kHz</span>
        <span>12kHz</span>
      </div>
    </div>
  );
};
