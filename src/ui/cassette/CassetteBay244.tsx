import React, { useEffect, useRef } from 'react';
import { CassetteState } from '../../cassette/Cassette';
import { ReelGeometry } from '../../cassette/TapePosition';
import { TapeFormulationId } from '../../dsp/tape/TapeProfiles';
import type { PortastudioHardwareConfig } from '../../machines/MachineHardwareConfig';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { TransportSnapshot } from '../../session/Session';
import { TrackState } from '../../session/Track';
import { RotaryKnob } from '../controls/RotaryKnob';

interface CassetteBay244Props {
  cassette: CassetteState;
  transport: TransportSnapshot;
  reelGeometry: ReelGeometry;
  tracks: readonly TrackState[];
  hardwareConfig?: PortastudioHardwareConfig;
  onResetCounter: () => void;
  onZeroReturn: () => void;
  onChangePitch: (pitchFraction: number) => void;
  onChangeFormulation: (formulationId: 'tdk-sa' | 'maxell-udxl-ii') => void;
}

export const CassetteBay244: React.FC<CassetteBay244Props> = ({
  cassette,
  transport,
  reelGeometry,
  tracks,
  hardwareConfig = TASCAM_244_HARDWARE_CONFIG,
  onResetCounter,
  onZeroReturn,
  onChangePitch,
  onChangeFormulation,
}) => {
  const leftSpoolRef = useRef<SVGGElement>(null);
  const rightSpoolRef = useRef<SVGGElement>(null);
  const angleLRef = useRef(0);
  const angleRRef = useRef(0);

  // Rotate left and right spools smoothly using genuine physical angular velocity (rad/s)
  useEffect(() => {
    let rafId = 0;
    let lastTs = performance.now();

    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - lastTs) / 1000);
      lastTs = now;

      const radToDeg = 180 / Math.PI;
      angleLRef.current = (angleLRef.current - reelGeometry.supplyAngularVelocityRadPerSec * dt * radToDeg) % 360;
      angleRRef.current = (angleRRef.current - reelGeometry.takeUpAngularVelocityRadPerSec * dt * radToDeg) % 360;

      if (leftSpoolRef.current) {
        leftSpoolRef.current.setAttribute('transform', `rotate(${angleLRef.current.toFixed(1)} 72 64)`);
      }
      if (rightSpoolRef.current) {
        rightSpoolRef.current.setAttribute('transform', `rotate(${angleRRef.current.toFixed(1)} 208 64)`);
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [reelGeometry.supplyAngularVelocityRadPerSec, reelGeometry.takeUpAngularVelocityRadPerSec]);

  // Mechanical 3-digit counter calibrated relative to zero reference (~2.5 counts/sec at nominal speed)
  const nominalSpeedIps = hardwareConfig.tapeSpeed.nominalSpeedIps;
  const nominalSpeedMetersPerSec = hardwareConfig.tapeSpeed.nominalSpeedMetersPerSec;
  const speedLabel = Math.abs(nominalSpeedIps - 1.875) < 0.05 ? '1⅞ ips' : '3¾ ips';
  const pitchPctLimit = Math.round(hardwareConfig.transport.pitchRangeFraction.value * 100);
  const relMeters = transport.positionMeters - transport.zeroReferenceMeters;
  const rawCounts = Math.round((relMeters / Math.max(0.001, nominalSpeedMetersPerSec)) * 2.5);
  const absCounts = Math.abs(rawCounts) % 1000;
  const counterText = `${rawCounts < 0 ? '-' : ''}${String(absCounts).padStart(3, '0')}`;

  const tapeProgressPct = Math.max(
    0,
    Math.min(100, (transport.positionMeters / Math.max(1, cassette.totalLengthMeters)) * 100)
  );

  // Convert physical tape radius (0.011m..0.025m) to SVG radius (19..38px)
  const mapPackR = (rMeters: number) => 19 + Math.max(0, Math.min(1, (rMeters - 0.011) / 0.014)) * 19;
  const supplyPackPx = mapPackR(reelGeometry.supplyRadiusMeters);
  const takeUpPackPx = mapPackR(reelGeometry.takeUpRadiusMeters);

  const formId: TapeFormulationId = cassette.formulationId;

  return (
    <div className="tascam-graphite rounded-[4px] border border-white/10 p-3 flex flex-col gap-3">
      {/* Cassette Window & Spools */}
      <div className="grid grid-cols-1 lg:grid-cols-[1fr_196px] gap-3 items-stretch">
        <div className="relative rounded-[4px] bg-[#0e1014] border border-white/12 p-2.5 hardware-well flex flex-col justify-between">
          {/* Top identity line */}
          <div className="flex items-center justify-between gap-2 text-[10px] font-mono text-stone-400 pb-1.5 border-b border-white/10">
            <span className="text-stone-200 font-semibold truncate">{cassette.shellState.label}</span>
            <span className="whitespace-nowrap shrink-0">
              {cassette.lengthCode} · {speedLabel} · Type II CrO₂
            </span>
          </div>

          {/* Cassette Shell SVG */}
          <div className="relative my-1.5 flex items-center justify-center">
            <svg viewBox="0 0 280 128" className="w-full max-w-[290px] h-auto" aria-label={`Cassette ${hardwareConfig.identity.shortName}`}>
              {/* Outer shell */}
              <rect x="8" y="8" width="264" height="112" rx="7" fill="#1d2026" stroke="#3c424e" strokeWidth="1.5" />
              {/* Label area */}
              <rect x="22" y="18" width="236" height="68" rx="3" fill="#e4dcc8" />
              <rect x="22" y="18" width="236" height="14" rx="2" fill={formId === 'tdk-sa' ? '#203b66' : '#7c2b1e'} />
              <text x="30" y="28" fontSize="8" fontWeight="700" fontFamily="Chakra Petch, sans-serif" fill="#f7f4eb">
                {formId === 'tdk-sa' ? 'TDK SA HIGH BIAS 70µs' : 'MAXELL UDXL-II EPITAXIAL'}
              </text>
              <text x="250" y="28" textAnchor="end" fontSize="8" fontWeight="700" fontFamily="JetBrains Mono, monospace" fill="#f7f4eb">
                {cassette.lengthCode}
              </text>

              {/* Acrylic viewing bridge */}
              <rect x="44" y="38" width="192" height="44" rx="4" fill="#121419" stroke="#535966" strokeWidth="1" />

              {/* Tape pack circles */}
              <circle cx="72" cy="64" r={supplyPackPx} fill="#1f1714" stroke="#332620" strokeWidth="1" />
              <circle cx="208" cy="64" r={takeUpPackPx} fill="#1f1714" stroke="#332620" strokeWidth="1" />

              {/* Left Supply Hub */}
              <g ref={leftSpoolRef} transform="rotate(0 72 64)">
                <circle cx="72" cy="64" r="14" fill="#d9dde4" stroke="#1b1d22" strokeWidth="1.5" />
                <circle cx="72" cy="64" r="7" fill="#121419" />
                {[0, 60, 120, 180, 240, 300].map((deg) => (
                  <rect
                    key={deg}
                    x="70.5"
                    y="51"
                    width="3"
                    height="5"
                    fill="#262930"
                    transform={`rotate(${deg} 72 64)`}
                  />
                ))}
              </g>

              {/* Right Take-Up Hub */}
              <g ref={rightSpoolRef} transform="rotate(0 208 64)">
                <circle cx="208" cy="64" r="14" fill="#d9dde4" stroke="#1b1d22" strokeWidth="1.5" />
                <circle cx="208" cy="64" r="7" fill="#121419" />
                {[0, 60, 120, 180, 240, 300].map((deg) => (
                  <rect
                    key={deg}
                    x="206.5"
                    y="51"
                    width="3"
                    height="5"
                    fill="#262930"
                    transform={`rotate(${deg} 208 64)`}
                  />
                ))}
              </g>

              {/* Center progress window */}
              <rect x="96" y="54" width="88" height="20" rx="2" fill="#0b0c0f" stroke="#2c313b" strokeWidth="1" />
              <line x1="100" y1="64" x2="180" y2="64" stroke="#42332c" strokeWidth="2" />
              <line
                x1="100"
                y1="64"
                x2={100 + tapeProgressPct * 0.8}
                y2="64"
                stroke="#c97d32"
                strokeWidth="2.5"
              />

              {/* Bottom capstan/pinch guide bridge */}
              <path d="M 46 120 L 58 94 L 222 94 L 234 120 Z" fill="#17191e" stroke="#363b45" strokeWidth="1" />
              <circle cx="70" cy="108" r="4" fill="#0d0e11" />
              <circle cx="210" cy="108" r="4" fill="#0d0e11" />
              <circle cx="140" cy="107" r="3" fill="#8b929e" />
            </svg>
          </div>

          {/* 4-track physical tape map (non-interactive monitor of regions & defects) */}
          <div className="flex flex-col gap-1 pt-1 border-t border-white/10">
            <div className="flex items-center justify-between text-[9px] font-mono tabular-nums text-stone-400">
              <span>{transport.positionMeters.toFixed(2)} m / {cassette.totalLengthMeters.toFixed(1)} m</span>
              <span>
                CABEZAL:{' '}
                {transport.headEngagement > 0.9
                  ? 'ACOPLADO'
                  : transport.headEngagement > 0.3
                  ? 'PAUSA'
                  : 'RETIRADO'}
              </span>
            </div>
            <div className="relative flex flex-col gap-[2px] bg-[#090a0d] p-1 rounded-[2px] border border-white/10">
              {tracks.map((tr) => (
                <div key={tr.id} className="relative h-1.5 w-full bg-[#1a1d24] rounded-[1px] overflow-hidden">
                  {tr.recordings.map((reg) => {
                    const leftPct = (reg.startPosition / Math.max(1, cassette.totalLengthMeters)) * 100;
                    const widthPct = Math.max(
                      0.8,
                      ((reg.endPosition - reg.startPosition) / Math.max(1, cassette.totalLengthMeters)) * 100
                    );
                    return (
                      <div
                        key={reg.id}
                        style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                        className={`absolute top-0 bottom-0 ${
                          reg.generation > 1 ? 'bg-amber-500/80' : 'bg-emerald-500/75'
                        }`}
                      />
                    );
                  })}
                </div>
              ))}
              {/* Physical playhead line */}
              <div
                style={{ left: `${tapeProgressPct}%` }}
                className="pointer-events-none absolute top-0 bottom-0 w-[1.5px] bg-red-500"
              />
            </div>
          </div>
        </div>

        {/* Right Side of Bay: Mechanical Counter, Zero Return, Formulation, Pitch ±15% */}
        <div className="flex flex-col justify-between gap-2.5 bg-[#13151a] rounded-[4px] border border-white/10 p-2.5">
          {/* Mechanical Counter + 000 + Zero Return */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[9px] font-display font-bold tracking-wider text-stone-400">
                CONTADOR
              </span>
              <button
                type="button"
                onClick={onResetCounter}
                className="px-2 py-0.5 text-[9px] font-mono font-bold bg-[#272b34] text-stone-200 rounded-[2px] hover:bg-[#343944] cursor-pointer"
              >
                000 RESET
              </button>
            </div>
            <div className="w-full py-1.5 px-3 rounded-[3px] bg-[#08090c] border border-white/15 hardware-well text-center">
              <span className="font-mono tabular-nums text-xl font-bold tracking-[0.18em] text-amber-300">
                {counterText}
              </span>
            </div>
            {hardwareConfig.controls.hasZeroReturn && (
              <button
                type="button"
                onClick={onZeroReturn}
                className={`w-full py-1.5 text-[10px] font-display font-bold tracking-wider rounded-[3px] border transition-colors cursor-pointer ${
                  transport.state === 'ZERO_RETURN'
                    ? 'bg-amber-600 text-white border-amber-400'
                    : 'bg-[#21252d] text-stone-200 border-white/10 hover:bg-[#2c313b]'
                }`}
              >
                ZERO RETURN
              </button>
            )}
          </div>

          {/* Formulation Profile Selector (CrO2) */}
          <div className="flex flex-col gap-1 border-t border-white/10 pt-2">
            <span className="text-[9px] font-display font-bold tracking-wider text-stone-400">
              FORMULACIÓN CrO₂
            </span>
            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                onClick={() => onChangeFormulation('tdk-sa')}
                className={`py-1 text-[9.5px] font-mono font-bold rounded-[2px] border transition-colors cursor-pointer ${
                  formId === 'tdk-sa'
                    ? 'bg-[#2a4d85] text-white border-blue-400/50'
                    : 'bg-[#1c1f26] text-stone-400 border-white/10 hover:text-stone-200'
                }`}
              >
                TDK SA
              </button>
              <button
                type="button"
                onClick={() => onChangeFormulation('maxell-udxl-ii')}
                className={`py-1 text-[9.5px] font-mono font-bold rounded-[2px] border transition-colors cursor-pointer ${
                  formId === 'maxell-udxl-ii'
                    ? 'bg-[#8d3324] text-white border-red-400/50'
                    : 'bg-[#1c1f26] text-stone-400 border-white/10 hover:text-stone-200'
                }`}
              >
                UDXL-II
              </button>
            </div>
          </div>

          {/* Pitch ±15% Physical Capstan Control */}
          <div className="flex items-center justify-between border-t border-white/10 pt-2">
            <RotaryKnob
              label={`PITCH ±${pitchPctLimit}%`}
              value={transport.pitchFraction * 100}
              min={-pitchPctLimit}
              max={pitchPctLimit}
              defaultValue={0}
              step={0.5}
              capColor="amber"
              size="sm"
              centerDetent
              darkPanel
              formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}%`}
              onChange={(pct) => onChangePitch(pct / 100)}
            />
            <div className="flex flex-col items-end text-[9.5px] font-mono tabular-nums text-stone-400">
              <span>VELOCIDAD</span>
              <span className="text-stone-200 font-semibold">
                {(nominalSpeedIps * (1 + transport.pitchFraction)).toFixed(2)} ips
              </span>
              <span className="text-[8.5px] text-stone-500">
                {transport.pitchFraction === 0 ? 'NOMINAL' : 'VARI-SPEED'}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
