import { useMemo, useState } from 'react';
import { TrainingPoint } from './types';

interface ProgressRingProps {
  value: number;
  size?: number;
  strokeWidth?: number;
  accentColor: string;
  label?: string;
}

export function ProgressRing({
  value,
  size = 112,
  strokeWidth = 7,
  accentColor,
  label,
}: ProgressRingProps) {
  const safe = Math.max(0, Math.min(100, value));
  const r = (size - strokeWidth) / 2;
  const c = 2 * Math.PI * r;
  const offset = c - (safe / 100) * c;

  return (
    <div className="relative inline-flex items-center justify-center shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="rgba(255,255,255,0.09)"
          strokeWidth={strokeWidth}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={accentColor}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={offset}
          style={{ transition: 'stroke-dashoffset 280ms cubic-bezier(0.16, 1, 0.3, 1)' }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
        <span className="font-mono-num text-xl font-semibold tracking-tight text-[#F1F2F4]">
          {safe}%
        </span>
        {label ? (
          <span className="text-[11px] text-[#8E96A4] leading-tight mt-0.5">{label}</span>
        ) : null}
      </div>
    </div>
  );
}

interface LossAccuracyChartProps {
  history: TrainingPoint[];
  mode: 'loss' | 'accuracy';
  accentColor: string;
  height?: number;
}

export function LossAccuracyChart({
  history,
  mode,
  accentColor,
  height = 220,
}: LossAccuracyChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const width = 640;
  const padL = 44;
  const padR = 16;
  const padT = 16;
  const padB = 28;
  const chartW = width - padL - padR;
  const chartH = height - padT - padB;

  const { yMin, yMax, primaryPath, secondaryPath, areaPath, ticks } = useMemo(() => {
    if (!history.length) {
      return { yMin: 0, yMax: 1, primaryPath: '', secondaryPath: '', areaPath: '', ticks: [] as number[] };
    }

    let minVal = 0;
    let maxVal = 100;
    if (mode === 'loss') {
      const all = history.flatMap((p) => [p.trainLoss, p.valLoss]);
      minVal = 0;
      maxVal = Math.max(1.2, Math.ceil((Math.max(...all) + 0.15) * 4) / 4);
    } else {
      minVal = 0;
      maxVal = 100;
    }

    const toX = (i: number) =>
      history.length === 1 ? padL + chartW / 2 : padL + (i / (history.length - 1)) * chartW;
    const toY = (v: number) =>
      padT + chartH - ((v - minVal) / Math.max(0.001, maxVal - minVal)) * chartH;

    const pPts = history.map((pt, i) => `${toX(i).toFixed(1)},${toY(mode === 'loss' ? pt.trainLoss : pt.accuracy).toFixed(1)}`);
    const sPts = mode === 'loss'
      ? history.map((pt, i) => `${toX(i).toFixed(1)},${toY(pt.valLoss).toFixed(1)}`)
      : [];

    const firstX = toX(0).toFixed(1);
    const lastX = toX(history.length - 1).toFixed(1);
    const baseY = (padT + chartH).toFixed(1);
    const pPath = `M ${pPts.join(' L ')}`;
    const sPath = sPts.length ? `M ${sPts.join(' L ')}` : '';
    const aPath = `${pPath} L ${lastX},${baseY} L ${firstX},${baseY} Z`;

    const tickCount = 4;
    const tks = Array.from({ length: tickCount + 1 }, (_, i) => minVal + ((maxVal - minVal) / tickCount) * i);
    return { yMin: minVal, yMax: maxVal, primaryPath: pPath, secondaryPath: sPath, areaPath: aPath, ticks: tks };
  }, [history, mode, chartW, chartH]);

  if (!history.length) {
    return (
      <div className="flex items-center justify-center rounded-lg border border-white/[0.06] bg-white/[0.015] text-sm text-[#707785]" style={{ height }}>
        Start training to generate live epoch curves.
      </div>
    );
  }

  const activePoint = hoverIdx !== null ? history[hoverIdx] : history[history.length - 1];
  const activeX =
    hoverIdx !== null
      ? history.length === 1
        ? padL + chartW / 2
        : padL + (hoverIdx / (history.length - 1)) * chartW
      : null;

  const toY = (v: number) =>
    padT + chartH - ((v - yMin) / Math.max(0.001, yMax - yMin)) * chartH;

  return (
    <div className="w-full select-none">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3 text-xs text-[#9AA2B1]">
        <div className="flex items-center gap-4">
          <span className="inline-flex items-center gap-2">
            <span className="h-[2px] w-4 rounded-full" style={{ backgroundColor: accentColor }} />
            <span>{mode === 'loss' ? 'Train Loss' : 'Validation Score'}</span>
          </span>
          {mode === 'loss' ? (
            <span className="inline-flex items-center gap-2">
              <span className="h-[2px] w-4 rounded-full bg-[#CBD5E1]/65" />
              <span>Val Loss</span>
            </span>
          ) : null}
        </div>
        <div className="font-mono-num text-[#F1F2F4] flex items-center gap-3">
          <span>Epoch {activePoint.epoch}</span>
          {mode === 'loss' ? (
            <>
              <span className="text-[#707785]">·</span>
              <span style={{ color: accentColor }}>Train {activePoint.trainLoss.toFixed(3)}</span>
              <span className="text-[#CBD5E1]/80">Val {activePoint.valLoss.toFixed(3)}</span>
            </>
          ) : (
            <>
              <span className="text-[#707785]">·</span>
              <span style={{ color: accentColor }}>{activePoint.accuracy.toFixed(1)}%</span>
            </>
          )}
        </div>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full overflow-visible"
        style={{ height }}
        onMouseLeave={() => setHoverIdx(null)}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const relX = ((e.clientX - rect.left) / rect.width) * width;
          const clamped = Math.max(0, Math.min(chartW, relX - padL));
          const idx = Math.round((clamped / chartW) * Math.max(0, history.length - 1));
          setHoverIdx(idx);
        }}
      >
        <defs>
          <linearGradient id={`grad-${mode}-${accentColor.replace('#', '')}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={accentColor} stopOpacity="0.18" />
            <stop offset="100%" stopColor={accentColor} stopOpacity="0" />
          </linearGradient>
        </defs>

        {ticks.map((tk) => {
          const y = toY(tk);
          return (
            <g key={tk}>
              <line
                x1={padL}
                y1={y}
                x2={width - padR}
                y2={y}
                stroke="rgba(255,255,255,0.06)"
                strokeWidth="1"
              />
              <text
                x={padL - 8}
                y={y + 3.5}
                textAnchor="end"
                fill="#707785"
                fontSize="10"
                fontFamily="JetBrains Mono, monospace"
              >
                {mode === 'loss' ? tk.toFixed(1) : `${Math.round(tk)}%`}
              </text>
            </g>
          );
        })}

        <path d={areaPath} fill={`url(#grad-${mode}-${accentColor.replace('#', '')})`} />

        {secondaryPath ? (
          <path
            d={secondaryPath}
            fill="none"
            stroke="rgba(203,213,225,0.6)"
            strokeWidth="1.6"
            strokeDasharray="4 4"
            strokeLinejoin="round"
          />
        ) : null}

        <path
          d={primaryPath}
          fill="none"
          stroke={accentColor}
          strokeWidth="2.1"
          strokeLinejoin="round"
          strokeLinecap="round"
        />

        {activeX !== null && (
          <g>
            <line
              x1={activeX}
              y1={padT}
              x2={activeX}
              y2={padT + chartH}
              stroke="rgba(255,255,255,0.18)"
              strokeWidth="1"
              strokeDasharray="3 3"
            />
            <circle
              cx={activeX}
              cy={toY(mode === 'loss' ? activePoint.trainLoss : activePoint.accuracy)}
              r="4"
              fill={accentColor}
              stroke="#050506"
              strokeWidth="2"
            />
            {mode === 'loss' ? (
              <circle
                cx={activeX}
                cy={toY(activePoint.valLoss)}
                r="3.5"
                fill="#CBD5E1"
                stroke="#050506"
                strokeWidth="2"
              />
            ) : null}
          </g>
        )}

        <text
          x={padL}
          y={height - 6}
          textAnchor="start"
          fill="#707785"
          fontSize="10"
          fontFamily="JetBrains Mono, monospace"
        >
          Ep {history[0].epoch}
        </text>
        <text
          x={width - padR}
          y={height - 6}
          textAnchor="end"
          fill="#707785"
          fontSize="10"
          fontFamily="JetBrains Mono, monospace"
        >
          Ep {history[history.length - 1].epoch}
        </text>
      </svg>
    </div>
  );
}
