import React from 'react';

interface VuMeterProps {
  label: string;
  level: number; // 0..1.4+ (1.0 = 0 VU nominal)
  peak: boolean;
  compact?: boolean;
}

export const VuMeter: React.FC<VuMeterProps> = ({ label, level, peak, compact = false }) => {
  const clamped = Math.max(0, Math.min(1.45, level));
  const curved = Math.pow(clamped / 1.15, 0.72);
  const angle = -44 + Math.min(1, curved) * 88;

  return (
    <div className="flex flex-col items-center select-none">
      <div
        className={`relative rounded-[4px] bg-[#121418] p-[3px] border border-white/10 shadow-[inset_0_2px_4px_rgba(0,0,0,0.85)] ${
          compact ? 'w-[100px] h-[68px]' : 'w-[114px] h-[74px]'
        }`}
      >
        <div className="relative w-full h-full rounded-[2px] vu-glass overflow-hidden">
          <svg viewBox="0 0 120 76" className="w-full h-full">
            <path
              d="M 18 54 A 56 56 0 0 1 78 24"
              fill="none"
              stroke="#2a2216"
              strokeWidth="2.2"
              strokeLinecap="round"
            />
            <path
              d="M 78 24 A 56 56 0 0 1 102 36"
              fill="none"
              stroke="#b91c1c"
              strokeWidth="3.2"
              strokeLinecap="round"
            />

            {[
              { a: -42, label: '20', red: false },
              { a: -24, label: '10', red: false },
              { a: -8, label: '5', red: false },
              { a: 6, label: '3', red: false },
              { a: 18, label: '0', red: true },
              { a: 36, label: '+3', red: true },
            ].map((t) => {
              const rad = ((t.a - 90) * Math.PI) / 180;
              const cx = 60;
              const cy = 74;
              const x1 = cx + Math.cos(rad) * 46;
              const y1 = cy + Math.sin(rad) * 46;
              const x2 = cx + Math.cos(rad) * 52;
              const y2 = cy + Math.sin(rad) * 52;
              const tx = cx + Math.cos(rad) * 39;
              const ty = cy + Math.sin(rad) * 39;
              return (
                <g key={t.label}>
                  <line
                    x1={x1}
                    y1={y1}
                    x2={x2}
                    y2={y2}
                    stroke={t.red ? '#991b1b' : '#261e13'}
                    strokeWidth={t.red ? '1.6' : '1.2'}
                  />
                  <text
                    x={tx}
                    y={ty}
                    textAnchor="middle"
                    dominantBaseline="middle"
                    fontSize="7"
                    fontWeight="700"
                    fontFamily="JetBrains Mono, monospace"
                    fill={t.red ? '#991b1b' : '#2d2316'}
                  >
                    {t.label}
                  </text>
                </g>
              );
            })}

            <text
              x="60"
              y="52"
              textAnchor="middle"
              fontSize="10"
              fontWeight="700"
              fontFamily="Chakra Petch, sans-serif"
              fill="#2a2114"
              opacity="0.82"
            >
              VU
            </text>

            <g transform={`rotate(${angle}, 60, 74)`}>
              <line
                x1="60"
                y1="74"
                x2="60"
                y2="16"
                stroke="rgba(0,0,0,0.22)"
                strokeWidth="2"
                transform="translate(1.2, 1.2)"
              />
              <line x1="60" y1="74" x2="60" y2="16" stroke="#181410" strokeWidth="1.5" strokeLinecap="round" />
            </g>

            <circle cx="60" cy="74" r="9" fill="#18191d" />
            <circle cx="60" cy="74" r="4" fill="#3a3d45" />
          </svg>

          <div className="absolute top-1.5 right-1.5 flex items-center gap-1">
            <span className="text-[7px] font-mono font-bold text-[#611515] tracking-tighter">PEAK</span>
            <span
              className={`w-2 h-2 rounded-full border border-black/40 transition-colors duration-75 ${
                peak ? 'bg-red-500 shadow-[0_0_8px_2px_rgba(239,68,68,0.9)]' : 'bg-[#4f1d1d]'
              }`}
            />
          </div>

          <div className="pointer-events-none absolute inset-x-0 top-0 h-3 bg-gradient-to-b from-white/25 to-transparent" />
        </div>
      </div>

      <span className="mt-1 text-[10px] font-display font-semibold tracking-[0.1em] text-stone-300 uppercase whitespace-nowrap">
        {label}
      </span>
    </div>
  );
};
