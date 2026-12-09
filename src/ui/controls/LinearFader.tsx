import React, { useRef, useState } from 'react';

interface LinearFaderProps {
  label: string;
  value: number; // 0 to 1
  defaultValue?: number;
  variant?: 'channel' | 'master';
  onChange: (value: number) => void;
}

const SCALE_MARKS = [
  { pos: 1.0, text: '10', major: true },
  { pos: 0.85, text: '8', major: false },
  { pos: 0.7, text: '7', major: true, unity: true },
  { pos: 0.5, text: '5', major: true },
  { pos: 0.3, text: '3', major: false },
  { pos: 0.15, text: '1', major: false },
  { pos: 0.0, text: '0', major: true },
];

export const LinearFader: React.FC<LinearFaderProps> = ({
  label,
  value,
  defaultValue = 0.7,
  variant = 'channel',
  onChange,
}) => {
  const trackRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);

  const updateFromClientY = (clientY: number) => {
    const el = trackRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const usableHeight = rect.height;
    const raw = 1 - (clientY - rect.top) / usableHeight;
    const clamped = Math.max(0, Math.min(1, raw));
    const snapped = Math.abs(clamped - 0.7) < 0.018 ? 0.7 : clamped;
    onChange(Number(snapped.toFixed(3)));
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    updateFromClientY(e.clientY);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    updateFromClientY(e.clientY);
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

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
      e.preventDefault();
      onChange(Math.min(1, Number((value + 0.03).toFixed(3))));
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
      e.preventDefault();
      onChange(Math.max(0, Number((value - 0.03).toFixed(3))));
    }
  };

  const isMaster = variant === 'master';
  const dbText =
    value <= 0.01
      ? '-∞ dB'
      : `${(20 * Math.log10(Math.pow(value / 0.7, 1.8))).toFixed(1)} dB`;

  return (
    <div className="flex flex-col items-center select-none w-full">
      <div className="relative flex items-center justify-center w-full h-[148px] px-1">
        <div className="relative w-full h-[126px] flex items-center justify-center">
          <div
            className={`absolute left-1/2 -translate-x-1/2 w-10 rounded-xs pointer-events-none ${
              isMaster ? 'bg-amber-500/15' : 'bg-[#252930]/12'
            }`}
            style={{
              bottom: '64%',
              height: '12%',
            }}
          />

          {SCALE_MARKS.map((m) => (
            <div
              key={m.text}
              className="pointer-events-none absolute left-0 right-0 flex items-center justify-between px-1"
              style={{ bottom: `calc(${m.pos * 100}% - 5px)` }}
            >
              <div className="flex items-center gap-1">
                <span
                  className={`text-[9px] font-mono tabular-nums leading-none ${
                    m.unity
                      ? isMaster
                        ? 'text-amber-300 font-bold'
                        : 'text-[#14161a] font-bold'
                      : isMaster
                      ? 'text-stone-400'
                      : 'text-[#42464f]'
                  }`}
                >
                  {m.text}
                </span>
                <span
                  className={`block h-[1px] ${m.major ? 'w-2.5' : 'w-1.5'} ${
                    isMaster ? 'bg-stone-500' : 'bg-[#464b54]'
                  }`}
                />
              </div>
              <span
                className={`block h-[1px] ${m.major ? 'w-2.5' : 'w-1.5'} ${
                  isMaster ? 'bg-stone-500' : 'bg-[#464b54]'
                }`}
              />
            </div>
          ))}

          <div
            ref={trackRef}
            role="slider"
            tabIndex={0}
            aria-label={label}
            aria-valuemin={0}
            aria-valuemax={10}
            aria-valuenow={Number((value * 10).toFixed(1))}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            onKeyDown={handleKeyDown}
            onDoubleClick={() => onChange(defaultValue)}
            title={`${label}: ${(value * 10).toFixed(1)} (${dbText}) — Doble clic para unidad (7)`}
            className="relative w-10 h-full flex items-center justify-center cursor-ns-resize focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 rounded"
          >
            <div className="w-[5px] h-full rounded-full bg-[#0d0e11] shadow-[inset_0_1px_3px_rgba(0,0,0,0.9)] border-x border-white/10" />

            <div
              style={{
                bottom: `calc(${value * 100}% - 15px)`,
              }}
              className={`absolute left-1/2 -translate-x-1/2 w-[30px] h-[30px] rounded-[3px] border shadow-[0_4px_6px_rgba(0,0,0,0.45),inset_0_1px_0_rgba(255,255,255,0.4)] flex items-center justify-center pointer-events-none ${
                isMaster
                  ? 'bg-gradient-to-b from-[#d94a38] via-[#b83222] to-[#8f2216] border-[#59130b]'
                  : 'bg-gradient-to-b from-[#eef0f3] via-[#c7ccd4] to-[#989ea8] border-[#5f6570]'
              }`}
            >
              <div
                className={`w-full h-[10px] border-y flex items-center justify-center ${
                  isMaster
                    ? 'bg-[#9c2719] border-black/30'
                    : 'bg-[#b5bac2] border-[#828894]/60'
                }`}
              >
                <div className={`w-5 h-[2px] ${isMaster ? 'bg-white' : 'bg-[#16181c]'}`} />
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="flex flex-col items-center mt-0.5">
        <span
          className={`text-[10px] font-mono tabular-nums leading-none mb-0.5 ${
            isMaster ? 'text-amber-300/90' : 'text-[#31353d]'
          }`}
        >
          {dbText}
        </span>
        <span
          className={`text-[10px] font-display font-bold tracking-[0.08em] uppercase whitespace-nowrap ${
            isMaster ? 'text-stone-200' : 'text-[#1c1f24]'
          }`}
        >
          {label}
        </span>
      </div>
    </div>
  );
};
