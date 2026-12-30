import React, { useRef } from 'react';

interface RotaryKnobProps {
  label: string;
  value: number; // normalized 0..1
  displayValue: string;
  onChange: (next: number) => void;
  defaultValue?: number;
  size?: number;
  accent?: string;
}

export const RotaryKnob: React.FC<RotaryKnobProps> = ({
  label,
  value,
  displayValue,
  onChange,
  defaultValue = 0.5,
  size = 44,
  accent = '#F4F4F5',
}) => {
  const dragRef = useRef<{ startY: number; startVal: number } | null>(null);

  const clamped = Math.max(0, Math.min(1, value));
  // Sweep from -135deg to +135deg
  const startAngle = -135;
  const endAngle = 135;
  const angle = startAngle + clamped * (endAngle - startAngle);

  const radius = size * 0.39;
  const cx = size / 2;
  const cy = size / 2;
  const circumference = 2 * Math.PI * radius;
  const arcFraction = 270 / 360;
  const dashArray = `${circumference * arcFraction} ${circumference}`;
  const activeLength = circumference * arcFraction * clamped;

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { startY: e.clientY, startVal: clamped };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    const dy = dragRef.current.startY - e.clientY;
    const next = Math.max(0, Math.min(1, dragRef.current.startVal + dy / 140));
    onChange(next);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    dragRef.current = null;
    e.currentTarget.releasePointerCapture(e.pointerId);
  };

  return (
    <div className="flex flex-col items-center gap-1 select-none min-w-[50px]">
      <div
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(clamped * 100)}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onDoubleClick={() => onChange(defaultValue)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
            e.preventDefault();
            onChange(Math.min(1, clamped + 0.05));
          } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
            e.preventDefault();
            onChange(Math.max(0, clamped - 0.05));
          }
        }}
        className="relative cursor-ns-resize rounded-full hover:scale-105 transition-transform duration-150 focus-visible:outline-1 focus-visible:outline-[#E4E4E7]"
        style={{ width: size, height: size }}
        title={`${label}: ${displayValue} (drag up/down, double-click to reset)`}
      >
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
          {/* Track ring */}
          <circle
            cx={cx}
            cy={cy}
            r={radius}
            fill="#141416"
            stroke="rgba(255,255,255,0.14)"
            strokeWidth="3"
            strokeDasharray={dashArray}
            strokeLinecap="round"
            transform={`rotate(135 ${cx} ${cy})`}
          />
          {/* Active arc */}
          <circle
            cx={cx}
            cy={cy}
            r={radius}
            fill="none"
            stroke={accent}
            strokeWidth="3"
            strokeDasharray={`${activeLength} ${circumference}`}
            strokeLinecap="round"
            transform={`rotate(135 ${cx} ${cy})`}
          />
          {/* Pointer line */}
          <g transform={`rotate(${angle} ${cx} ${cy})`}>
            <line
              x1={cx}
              y1={cy - radius + 5}
              x2={cx}
              y2={cy - 4}
              stroke="#F4F4F5"
              strokeWidth="2"
              strokeLinecap="round"
            />
          </g>
        </svg>
      </div>
      <span className="text-[11px] font-medium text-[#A1A1AA] leading-none whitespace-nowrap">
        {label}
      </span>
      <span className="text-[10px] font-mono tabular-nums text-[#71717A] leading-none">
        {displayValue}
      </span>
    </div>
  );
};
