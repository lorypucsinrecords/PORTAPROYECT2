import React, { useCallback, useRef, useState } from 'react';

export type KnobCapColor = 'silver' | 'blue' | 'red' | 'ivory' | 'amber' | 'dark';

interface RotaryKnobProps {
  label: string;
  value: number;
  min: number;
  max: number;
  defaultValue: number;
  step?: number;
  capColor?: KnobCapColor;
  size?: 'sm' | 'md';
  centerDetent?: boolean;
  darkPanel?: boolean;
  disabled?: boolean;
  formatValue?: (val: number) => string;
  onChange: (value: number) => void;
}

const CAP_STYLES: Record<KnobCapColor, string> = {
  silver: 'bg-gradient-to-b from-[#eceff3] via-[#c7ccd4] to-[#989fa9] border-[#7b818c]',
  blue: 'bg-gradient-to-b from-[#4992d6] via-[#2b6ca8] to-[#1d4e7d] border-[#163b5e]',
  red: 'bg-gradient-to-b from-[#df5949] via-[#b83728] to-[#872419] border-[#611810]',
  ivory: 'bg-gradient-to-b from-[#f5efe0] via-[#ddd2b8] to-[#b8ac8e] border-[#8c8167]',
  amber: 'bg-gradient-to-b from-[#f5b449] via-[#d28820] to-[#9c6112] border-[#6d430b]',
  dark: 'bg-gradient-to-b from-[#4a4e57] via-[#2d3037] to-[#1b1d22] border-[#111317]',
};

export const RotaryKnob: React.FC<RotaryKnobProps> = ({
  label,
  value,
  min,
  max,
  defaultValue,
  step,
  capColor = 'silver',
  size = 'md',
  centerDetent = false,
  darkPanel = false,
  disabled = false,
  formatValue,
  onChange,
}) => {
  const [dragging, setDragging] = useState(false);
  const startYRef = useRef(0);
  const startValRef = useRef(value);

  const normalized = Math.max(0, Math.min(1, (value - min) / (max - min)));
  const angleDeg = -135 + normalized * 270;

  const clampAndStep = useCallback(
    (raw: number) => {
      let next = Math.max(min, Math.min(max, raw));
      if (centerDetent) {
        const mid = (min + max) / 2;
        if (Math.abs(next - mid) < (max - min) * 0.025) {
          next = mid;
        }
      }
      if (step) {
        next = Math.round(next / step) * step;
      }
      return Number(next.toFixed(4));
    },
    [min, max, step, centerDetent]
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (disabled) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    startYRef.current = e.clientY;
    startValRef.current = value;
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging || disabled) return;
    const dy = startYRef.current - e.clientY;
    const sensitivity = e.shiftKey ? 320 : 145;
    const delta = (dy / sensitivity) * (max - min);
    onChange(clampAndStep(startValRef.current + delta));
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    setDragging(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (disabled) return;
    e.preventDefault();
    const dir = e.deltaY < 0 ? 1 : -1;
    const inc = (max - min) * (e.shiftKey ? 0.01 : 0.04);
    onChange(clampAndStep(value + dir * inc));
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const inc = (max - min) * 0.04;
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
      e.preventDefault();
      onChange(clampAndStep(value + inc));
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
      e.preventDefault();
      onChange(clampAndStep(value - inc));
    }
  };

  const outerPx = size === 'sm' ? 34 : 42;
  const capPx = size === 'sm' ? 20 : 26;
  const tickColor = darkPanel ? '#8a919e' : '#3d424b';
  const labelColor = darkPanel ? 'text-stone-300' : 'text-[#23262c]';
  const displayVal = formatValue ? formatValue(value) : value.toFixed(1);

  return (
    <div className={`relative flex flex-col items-center select-none group ${disabled ? 'opacity-45' : ''}`}>
      <div className="relative flex items-center justify-center" style={{ width: outerPx + 12, height: outerPx + 8 }}>
        <svg
          width={outerPx + 12}
          height={outerPx + 8}
          viewBox="0 0 60 54"
          className="pointer-events-none absolute inset-0"
          aria-hidden="true"
        >
          {Array.from({ length: 11 }).map((_, idx) => {
            const tickAngle = ((-135 + idx * 27 - 90) * Math.PI) / 180;
            const r1 = 22.5;
            const r2 = idx === 5 && centerDetent ? 26.5 : idx === 0 || idx === 10 ? 26 : 25;
            const x1 = 30 + Math.cos(tickAngle) * r1;
            const y1 = 28 + Math.sin(tickAngle) * r1;
            const x2 = 30 + Math.cos(tickAngle) * r2;
            const y2 = 28 + Math.sin(tickAngle) * r2;
            return (
              <line
                key={idx}
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                stroke={tickColor}
                strokeWidth={idx === 5 && centerDetent ? 1.5 : 1}
                opacity={0.75}
              />
            );
          })}
        </svg>

        <div
          role="slider"
          tabIndex={disabled ? -1 : 0}
          aria-label={label}
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuenow={value}
          aria-disabled={disabled}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onWheel={handleWheel}
          onKeyDown={handleKeyDown}
          onDoubleClick={() => {
            if (!disabled) onChange(defaultValue);
          }}
          title={`${label}: ${displayVal} (Doble clic para restablecer)`}
          style={{ width: outerPx, height: outerPx }}
          className={`relative flex items-center justify-center rounded-full bg-gradient-to-b from-[#2f333a] via-[#1c1e23] to-[#101215] border border-black/80 shadow-[0_3px_5px_rgba(0,0,0,0.45),inset_0_1px_1px_rgba(255,255,255,0.2)] focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
            disabled ? 'cursor-not-allowed' : 'cursor-ns-resize'
          }`}
        >
          <div
            style={{
              width: capPx,
              height: capPx,
              transform: `rotate(${angleDeg}deg)`,
            }}
            className={`relative rounded-full border shadow-[0_1px_2px_rgba(0,0,0,0.5)] ${CAP_STYLES[capColor]}`}
          >
            <div
              className={`absolute left-1/2 top-[2px] -translate-x-1/2 w-[2.5px] h-[8px] rounded-full ${
                capColor === 'silver' || capColor === 'ivory' ? 'bg-[#17191d]' : 'bg-white'
              }`}
            />
          </div>
        </div>

        <div
          className={`pointer-events-none absolute -top-6 left-1/2 -translate-x-1/2 px-1.5 py-0.5 rounded bg-[#14161a] text-[10px] font-mono tabular-nums text-amber-300 border border-white/15 shadow-md whitespace-nowrap z-30 transition-opacity duration-100 ${
            dragging ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
          }`}
        >
          {displayVal}
        </div>
      </div>

      <span
        className={`mt-0.5 text-[9.5px] font-display font-semibold tracking-[0.06em] uppercase leading-none whitespace-nowrap ${labelColor}`}
      >
        {label}
      </span>
    </div>
  );
};
