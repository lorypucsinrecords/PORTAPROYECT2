import React from 'react';
import { MonitoringMode } from '../../machines/Machine';
import type { PortastudioHardwareConfig } from '../../machines/MachineHardwareConfig';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { ChannelMixerState } from '../../session/Session';
import { LinearFader } from '../controls/LinearFader';
import { RotaryKnob } from '../controls/RotaryKnob';

interface MasterCuePanel244Props {
  channels: readonly ChannelMixerState[];
  monitoringMode: MonitoringMode;
  masterFader: number;
  auxReturnGain: number;
  auxLoopback: boolean;
  phonesLevel: number;
  hardwareConfig?: PortastudioHardwareConfig;
  onUpdateChannelCue: (index: number, patch: Partial<ChannelMixerState>) => void;
  onChangeMonitoringMode: (mode: MonitoringMode) => void;
  onChangeMasterFader: (value: number) => void;
  onChangeAuxReturnGain: (value: number) => void;
  onToggleAuxLoopback: (enabled: boolean) => void;
  onChangePhonesLevel: (value: number) => void;
}

const MONITOR_MODES: Array<{ value: MonitoringMode; label: string }> = [
  { value: 'remix', label: 'REMIX' },
  { value: 'cue', label: 'CUE' },
  { value: 'aux', label: 'AUX' },
];

export const MasterCuePanel244: React.FC<MasterCuePanel244Props> = ({
  channels,
  monitoringMode,
  masterFader,
  auxReturnGain,
  auxLoopback,
  phonesLevel,
  hardwareConfig = TASCAM_244_HARDWARE_CONFIG,
  onUpdateChannelCue,
  onChangeMonitoringMode,
  onChangeMasterFader,
  onChangeAuxReturnGain,
  onToggleAuxLoopback,
  onChangePhonesLevel,
}) => {
  const hasStereoCueSubmixer = hardwareConfig.controls.hasDedicatedTapeCueMixer;
  const isMonoAux = hardwareConfig.busesAndInserts.auxFormat === 'mono';
  const hasAccessJacks = hardwareConfig.controls.hasDirectAccessJacks;

  return (
    <div className="tascam-graphite rounded-[4px] border border-white/10 p-3 flex flex-col gap-3">
      <div className="grid grid-cols-1 xl:grid-cols-[1fr_116px] gap-3 items-stretch">
        {/* Left: TAPE CUE + MONITOR + AUX RTN + PHONES */}
        <div className="flex flex-col justify-between gap-2.5">
          {/* TAPE CUE Submixer (Stereo Gain/Pan on 244 vs Mono Cue Monitor on 144) */}
          <div className="bg-[#14171c] rounded-[3px] border border-white/10 p-2">
            <div className="flex items-center justify-between mb-1.5 pb-1 border-b border-white/10">
              <span className="text-[10px] font-display font-bold tracking-wider text-stone-300">
                {hasStereoCueSubmixer ? 'TAPE CUE (SUBMEZCLA DE CINTA)' : 'TAPE CUE (MONITOR MONO DE CINTA)'}
              </span>
              <span className="text-[9px] font-mono text-stone-400">
                Independiente de faders
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {channels.map((ch, idx) => (
                <div
                  key={ch.id}
                  className="flex flex-col items-center gap-1 bg-[#1b1f26] rounded-[3px] p-1.5 border border-white/5"
                >
                  <span className="text-[9.5px] font-mono font-bold text-amber-300">
                    PISTA {ch.id}
                  </span>
                  <RotaryKnob
                    label="CUE"
                    value={ch.tapeCueGain}
                    min={0}
                    max={1}
                    defaultValue={0.7}
                    step={0.02}
                    capColor="ivory"
                    size="sm"
                    darkPanel
                    formatValue={(v) => `${Math.round(v * 100)}%`}
                    onChange={(v) => onUpdateChannelCue(idx, { tapeCueGain: v })}
                  />
                  {hasStereoCueSubmixer && (
                    <RotaryKnob
                      label="PAN"
                      value={ch.tapeCuePan}
                      min={-1}
                      max={1}
                      defaultValue={0}
                      step={0.05}
                      capColor="silver"
                      size="sm"
                      centerDetent
                      darkPanel
                      formatValue={(v) => (Math.abs(v) < 0.04 ? 'C' : v < 0 ? `L${Math.round(-v * 10)}` : `R${Math.round(v * 10)}`)}
                      onChange={(v) => onUpdateChannelCue(idx, { tapeCuePan: v })}
                    />
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Monitor Matrix + AUX Return + PHONES */}
          <div className="bg-[#14171c] rounded-[3px] border border-white/10 p-2 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-col gap-1">
              <span className="text-[9.5px] font-display font-bold tracking-wider text-stone-400">
                MONITOR SELECT
              </span>
              <div className="flex items-center gap-1 bg-[#0e1014] p-0.5 rounded-[3px] border border-white/10">
                {MONITOR_MODES.map((m) => (
                  <button
                    key={m.value}
                    type="button"
                    onClick={() => onChangeMonitoringMode(m.value)}
                    className={`px-2.5 py-1 text-[10px] font-display font-bold rounded-[2px] transition-colors whitespace-nowrap cursor-pointer ${
                      monitoringMode === m.value
                        ? 'bg-amber-500 text-[#14161a]'
                        : 'text-stone-400 hover:text-stone-200'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => onToggleAuxLoopback(!auxLoopback)}
                className={`mt-1 px-2 py-0.5 text-[9px] font-mono rounded-[2px] border transition-colors cursor-pointer ${
                  auxLoopback
                    ? 'bg-amber-900/50 border-amber-500/60 text-amber-200'
                    : 'bg-[#1b1e25] border-white/10 text-stone-400 hover:text-stone-200'
                }`}
              >
                Loopback AUX → RTN: {auxLoopback ? 'ACTIVO' : 'DESCONECTADO'}
              </button>
            </div>

            <div className="flex items-center gap-3">
              <RotaryKnob
                label={isMonoAux ? 'AUX RCV' : 'AUX RTN'}
                value={auxReturnGain}
                min={0}
                max={1}
                defaultValue={0.5}
                step={0.02}
                capColor="dark"
                size="sm"
                darkPanel
                formatValue={(v) => `${Math.round(v * 100)}%`}
                onChange={onChangeAuxReturnGain}
              />
              <RotaryKnob
                label="PHONES"
                value={phonesLevel}
                min={0}
                max={1}
                defaultValue={0.75}
                step={0.02}
                capColor="silver"
                size="sm"
                darkPanel
                formatValue={(v) => `${Math.round(v * 100)}%`}
                onChange={onChangePhonesLevel}
              />
            </div>
          </div>
        </div>

        {/* Right: Red Master Fader */}
        <div className="bg-[#14171c] rounded-[3px] border border-white/10 p-2 flex flex-col items-center justify-center">
          <LinearFader
            label="MASTER L/R"
            value={masterFader}
            defaultValue={0.72}
            variant="master"
            onChange={onChangeMasterFader}
          />
        </div>
      </div>

      {/* Physical Rear/Top Panel Connections Summary */}
      <div className="pt-2 border-t border-white/10 flex flex-wrap items-center justify-between gap-2 text-[9.5px] font-mono text-stone-400">
        <span>CONEXIONES:</span>
        <span>MIC/LINE IN 1–4</span>
        <span>·</span>
        <span>{hasAccessJacks ? 'ACCESS SEND/RCV 1–4' : 'DOLBY B (2 ENC / 4 DEC)'}</span>
        <span>·</span>
        <span>{isMonoAux ? 'AUX OUT / RCV (MONO)' : 'AUX OUT / RTN L-R'}</span>
        <span>·</span>
        <span>TAPE OUT 1–4</span>
        <span>·</span>
        <span>LINE OUT L/R</span>
        {hardwareConfig.identity.machineId === 'tascam-244' && (
          <>
            <span>·</span>
            <span>PEDAL PUNCH</span>
          </>
        )}
      </div>
    </div>
  );
};
