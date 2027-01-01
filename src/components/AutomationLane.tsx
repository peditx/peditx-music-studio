import React, { useMemo, useRef, useState } from 'react';
import type { AutomationEnvelope, AutomationParam } from '../types/studio';
import {
  addAutomationPoint,
  copyAutomationRange,
  curveShape,
  pasteAutomationRange,
  setPointCurve,
  AUTOMATION_RANGES,
  clampAutomationValue,
  deleteAutomationPoint,
  envelopeIsActive,
  formatAutomationValue,
  moveAutomationPoint,
  normalizeEnvelope,
  sampleEnvelope,
  setEnvelopeBypass,
} from '../lib/automation';

interface AutomationLaneProps {
  /** 'masterGain' edits the master envelope; others edit the selected stem. */
  param: AutomationParam | 'masterGain';
  envelope: AutomationEnvelope | undefined;
  /** Static value the envelope replaces/scales (for the flat reference line). */
  staticValue: number;
  durationSec: number;
  timelineWidth: number;
  currentTime: number;
  color: string;
  /** FX-param automation: custom range/label, values in param units. */
  rangeOverride?: { min: number; max: number; label: string };
  /** Live drag preview: update state without pushing undo. */
  onPreview: (envelope: AutomationEnvelope) => void;
  /** Finished edit: push undo (original = envelope before the gesture). */
  onCommit: (envelope: AutomationEnvelope, original: AutomationEnvelope | undefined) => void;
}

const HEIGHT = 92;
const PAD_Y = 10;

/**
 * Breakpoint envelope editor. Click empty space adds a point, drag moves
 * it, right-click / Alt-click deletes, the readout edits the selected
 * point numerically. Linear interpolation, hold before first/after last
 * point — the same math playback and export schedule.
 */
export const AutomationLane: React.FC<AutomationLaneProps> = ({
  param,
  envelope,
  staticValue,
  durationSec,
  timelineWidth,
  currentTime,
  color,
  onPreview,
  onCommit,
  rangeOverride,
}) => {
  const range = rangeOverride
    ? { ...rangeOverride, defaultValue: staticValue }
    : AUTOMATION_RANGES[param];
  const duration = Math.max(1, durationSec);
  const [selectedId, setSelectedId] = useState<string>('');
  const [hover, setHover] = useState<{ timeSec: number; value: number } | null>(null);
  const [clipboard, setClipboard] = useState<import('../types/studio').AutomationPoint[]>([]);
  const dragRef = useRef<{
    pointId: string;
    original: AutomationEnvelope | undefined;
    moved: boolean;
  } | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  const normalized = useMemo(
    () =>
      rangeOverride
        ? {
            bypass: Boolean(envelope?.bypass),
            points: [...(envelope?.points || [])].sort((a, b) => a.timeSec - b.timeSec),
          }
        : normalizeEnvelope(envelope, param),
    [envelope, param, rangeOverride]
  );
  // FX values live in their own units: add/move without gain clamping.
  const addPoint = (timeSec: number, value: number) =>
    rangeOverride
      ? {
          bypass: false,
          points: [
            ...normalized.points.filter((pt) => Math.abs(pt.timeSec - timeSec) > 0.01),
            {
              id: `fx-auto-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
              timeSec: Math.max(0, timeSec),
              value: Math.max(range.min, Math.min(range.max, value)),
            },
          ].sort((a, b) => a.timeSec - b.timeSec),
        }
      : addAutomationPoint(normalized, param, timeSec, value);
  const movePoint = (pointId: string, timeSec: number, value: number) =>
    rangeOverride
      ? {
          ...normalized,
          points: normalized.points
            .map((pt) =>
              pt.id === pointId
                ? {
                    ...pt,
                    timeSec: Math.max(0, timeSec),
                    value: Math.max(range.min, Math.min(range.max, value)),
                  }
                : pt
            )
            .sort((a, b) => a.timeSec - b.timeSec),
        }
      : moveAutomationPoint(normalized, param, pointId, timeSec, value);
  const active = envelopeIsActive(normalized);
  const selected = normalized.points.find((p) => p.id === selectedId);

  const xFor = (timeSec: number) => (timeSec / duration) * timelineWidth;
  const yFor = (value: number) =>
    PAD_Y + (1 - (value - range.min) / (range.max - range.min)) * (HEIGHT - PAD_Y * 2);

  const fromEvent = (e: React.PointerEvent | React.MouseEvent) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return { timeSec: 0, value: staticValue };
    const x = Math.max(0, Math.min(timelineWidth, e.clientX - rect.left));
    const y = Math.max(PAD_Y, Math.min(HEIGHT - PAD_Y, e.clientY - rect.top));
    const timeSec = (x / timelineWidth) * duration;
    const ratio = 1 - (y - PAD_Y) / (HEIGHT - PAD_Y * 2);
    const rawValue = range.min + ratio * (range.max - range.min);
    const value = rangeOverride ? Math.max(range.min, Math.min(range.max, rawValue)) : clampAutomationValue(param, rawValue);
    return { timeSec, value };
  };

  const polyline = useMemo(() => {
    if (!normalized.points.length) {
      const y = yFor(Math.max(range.min, Math.min(range.max, staticValue)));
      return `0,${y} ${timelineWidth},${y}`;
    }
    const pts = normalized.points;
    const parts = [`0,${yFor(pts[0].value)}`];
    for (let i = 0; i < pts.length; i += 1) {
      const p = pts[i];
      parts.push(`${xFor(p.timeSec)},${yFor(p.value)}`);
      const next = pts[i + 1];
      if (next && p.curve && p.curve !== 'linear') {
        for (let k = 1; k < 12; k += 1) {
          const t = k / 12;
          const time = p.timeSec + (next.timeSec - p.timeSec) * t;
          const value = p.value + (next.value - p.value) * curveShape(p.curve, t);
          parts.push(`${xFor(time)},${yFor(value)}`);
        }
      }
    }
    parts.push(`${timelineWidth},${yFor(pts[pts.length - 1].value)}`);
    return parts.join(' ');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [normalized, timelineWidth, duration, staticValue, param]);

  const handleBackgroundPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const { timeSec, value } = fromEvent(e);
    const next = addPoint(timeSec, value);
    const added = next.points.reduce((best, p) =>
      Math.abs(p.timeSec - timeSec) < Math.abs(best.timeSec - timeSec) ? p : best
    );
    setSelectedId(added.id);
    onCommit(next, envelope);
  };

  const handlePointPointerDown = (e: React.PointerEvent, pointId: string) => {
    e.stopPropagation();
    setSelectedId(pointId);
    if (e.button === 2 || e.altKey) {
      onCommit(deleteAutomationPoint(normalized, pointId), envelope);
      return;
    }
    if (e.button !== 0) return;
    dragRef.current = { pointId, original: envelope, moved: false };
    const onMove = (ev: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      drag.moved = true;
      const { timeSec, value } = fromEvent(ev as unknown as React.PointerEvent);
      onPreview(movePoint(drag.pointId, timeSec, value));
    };
    const onUp = (ev: PointerEvent) => {
      const drag = dragRef.current;
      dragRef.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (drag?.moved) {
        const { timeSec, value } = fromEvent(ev as unknown as React.PointerEvent);
        onCommit(movePoint(drag.pointId, timeSec, value), drag.original);
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const patchSelected = (patch: { timeSec?: number; value?: number }) => {
    if (!selected) return;
    onCommit(
      movePoint(selected.id, patch.timeSec ?? selected.timeSec, patch.value ?? selected.value),
      envelope
    );
  };

  const readout = selected
    ? { timeSec: selected.timeSec, value: selected.value }
    : hover || { timeSec: currentTime, value: sampleEnvelope(normalized, currentTime, staticValue) };

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2 text-[11px]">
        <span className="font-semibold text-white">{range.label}</span>
        <span className="text-[#71717A]">
          {normalized.points.length
            ? `${normalized.points.length} point${normalized.points.length > 1 ? 's' : ''}${normalized.bypass ? ' · bypassed' : ''}`
            : 'no points — click the lane to add'}
        </span>
        <span className="font-mono tabular-nums text-[#A1A1AA]">
          {readout.timeSec.toFixed(2)}s · {rangeOverride ? readout.value.toFixed(2) : formatAutomationValue(param, readout.value)}
          {param === 'gain' || param === 'masterGain'
            ? ` (x${readout.value.toFixed(2)})`
            : ''}
        </span>
        {selected && (
          <>
            <label className="flex items-center gap-1 text-[#A1A1AA]">
              t
              <input
                key={`t-${selected.id}-${selected.timeSec}`}
                type="number"
                step={0.1}
                min={0}
                max={duration}
                defaultValue={Number(selected.timeSec.toFixed(2))}
                onBlur={(e) => patchSelected({ timeSec: Number(e.target.value) || 0 })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                }}
                className="w-16 bg-[#09090A] border border-white/10 rounded px-1.5 py-0.5 text-white font-mono"
                aria-label="Automation point time in seconds"
              />
              s
            </label>
            <label className="flex items-center gap-1 text-[#A1A1AA]">
              value
              <input
                key={`v-${selected.id}-${selected.value}`}
                type="number"
                step={0.05}
                min={range.min}
                max={range.max}
                defaultValue={Number(selected.value.toFixed(3))}
                onBlur={(e) => patchSelected({ value: Number(e.target.value) || 0 })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                }}
                className="w-16 bg-[#09090A] border border-white/10 rounded px-1.5 py-0.5 text-white font-mono"
                aria-label="Automation point value"
              />
            </label>
            <label className="flex items-center gap-1 text-[#A1A1AA]">
              curve
              <select
                value={selected.curve || 'linear'}
                onChange={(e) =>
                  onCommit(
                    setPointCurve(normalized, selected.id, e.target.value as typeof selected.curve),
                    envelope
                  )
                }
                className="bg-[#09090A] border border-white/10 rounded px-1.5 py-0.5 text-white"
                aria-label="Segment curve to next point"
              >
                <option value="linear">Linear</option>
                <option value="smooth">Smooth</option>
                <option value="exp">Exp</option>
                <option value="step">Step</option>
              </select>
            </label>
            <button
              type="button"
              onClick={() => {
                onCommit(deleteAutomationPoint(normalized, selected.id), envelope);
                setSelectedId('');
              }}
              className="px-2 py-0.5 rounded bg-[#EF4444]/20 text-[#FCA5A5]"
            >
              Delete point
            </button>
          </>
        )}
        <span className="flex-1" />
        <button
          type="button"
          disabled={!normalized.points.length}
          onClick={() => setClipboard(copyAutomationRange(normalized, 0, duration))}
          className="px-2 py-0.5 rounded bg-white/[0.06] text-[#A1A1AA] disabled:opacity-35"
          title="Copy this envelope"
        >
          Copy
        </button>
        <button
          type="button"
          disabled={!clipboard.length}
          onClick={() => onCommit(pasteAutomationRange(normalized, param, clipboard, currentTime), envelope)}
          className="px-2 py-0.5 rounded bg-white/[0.06] text-[#A1A1AA] disabled:opacity-35"
          title="Paste copied envelope at the playhead"
        >
          Paste at playhead
        </button>
        <button
          type="button"
          disabled={!normalized.points.length}
          onClick={() => onCommit(setEnvelopeBypass(normalized, !normalized.bypass), envelope)}
          className={`px-2 py-0.5 rounded disabled:opacity-35 ${
            normalized.bypass ? 'bg-[#F59E0B] text-black font-semibold' : 'bg-white/[0.06] text-[#A1A1AA]'
          }`}
          title="Bypass this envelope (points kept, static value renders)"
        >
          {normalized.bypass ? 'Bypassed' : 'Bypass'}
        </button>
        <button
          type="button"
          disabled={!normalized.points.length}
          onClick={() => {
            onCommit({ bypass: false, points: [] }, envelope);
            setSelectedId('');
          }}
          className="px-2 py-0.5 rounded bg-white/[0.06] text-[#A1A1AA] disabled:opacity-35"
        >
          Clear
        </button>
      </div>

      <svg
        ref={svgRef}
        width={timelineWidth}
        height={HEIGHT}
        className="block rounded-md bg-[#09090A] border border-white/[0.06] cursor-crosshair select-none"
        onPointerDown={handleBackgroundPointerDown}
        onPointerMove={(e) => setHover(fromEvent(e))}
        onPointerLeave={() => setHover(null)}
        onContextMenu={(e) => e.preventDefault()}
        role="img"
        aria-label={`${range.label} automation envelope`}
      >
        {/* bar grid */}
        {Array.from({ length: Math.floor(duration) + 1 }).map((_, sec) =>
          sec % 5 === 0 ? (
            <line
              key={sec}
              x1={xFor(sec)}
              x2={xFor(sec)}
              y1={0}
              y2={HEIGHT}
              stroke="rgba(255,255,255,0.05)"
            />
          ) : null
        )}
        {/* zero / unity reference */}
        <line
          x1={0}
          x2={timelineWidth}
          y1={yFor(clampAutomationValue(param, param === 'pan' ? 0 : staticValue))}
          y2={yFor(clampAutomationValue(param, param === 'pan' ? 0 : staticValue))}
          stroke="rgba(255,255,255,0.14)"
          strokeDasharray="4 4"
        />
        <polyline
          fill="none"
          stroke={active ? color : '#52525B'}
          strokeWidth={2}
          strokeDasharray={normalized.bypass ? '5 4' : undefined}
          points={polyline}
        />
        {normalized.points.map((point) => (
          <circle
            key={point.id}
            cx={xFor(point.timeSec)}
            cy={yFor(point.value)}
            r={point.id === selectedId ? 6 : 4.5}
            fill={point.id === selectedId ? '#F4F4F5' : color}
            stroke="#0D0D0F"
            strokeWidth={1.5}
            className="cursor-grab"
            onPointerDown={(e) => handlePointPointerDown(e, point.id)}
          >
            <title>
              {point.timeSec.toFixed(2)}s · {formatAutomationValue(param, point.value)} — drag to
              move, right-click to delete
            </title>
          </circle>
        ))}
        {/* playhead */}
        <line
          x1={xFor(Math.min(duration, currentTime))}
          x2={xFor(Math.min(duration, currentTime))}
          y1={0}
          y2={HEIGHT}
          stroke="rgba(255,255,255,0.75)"
          strokeWidth={1.5}
        />
      </svg>
      <p className="text-[10px] text-[#63636C]">
        Click adds a point · drag moves · right-click deletes · linear between points, holds
        before first / after last
        {param === 'gain'
          ? ' · gain multiplies the lane volume'
          : param === 'masterGain'
            ? ' · multiplies the master level'
            : ' · replaces the static lane value while active'}
        {' · rendered identically in playback and export · undoable'}
      </p>
    </div>
  );
};
