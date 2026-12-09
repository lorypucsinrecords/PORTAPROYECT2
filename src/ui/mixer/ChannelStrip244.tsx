import React, { useRef } from 'react';
import {
  UNIVERSAL_PROCESSOR_CATALOG,
  UniversalProcessorType,
} from '../../dsp/effects/UniversalProcessorCatalog';
import { RecordingMode } from '../../machines/Machine';
import type { PortastudioHardwareConfig } from '../../machines/MachineHardwareConfig';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { canAssignChannelToBus } from '../../machines/tascam244/Tascam244Routing';
import { ChannelMixerState } from '../../session/Session';
import { LinearFader } from '../controls/LinearFader';
import { RotaryKnob } from '../controls/RotaryKnob';

interface ChannelStrip244Props {
  channelIndex: number;
  state: ChannelMixerState;
  allChannels: readonly [ChannelMixerState, ChannelMixerState, ChannelMixerState, ChannelMixerState];
  recordingMode: RecordingMode;
  availablePhysicalInputs: number;
  accessInsert: UniversalProcessorType;
  overloadLedLit: boolean;
  isArmedForRec: boolean;
  isActivelyRecording: boolean;
  hasRecordedAudio: boolean;
  hardwareConfig?: PortastudioHardwareConfig;
  onChange: (next: ChannelMixerState) => void;
  onAccessInsertChange: (insert: UniversalProcessorType) => void;
  onImportAudioFile: (file: File) => void;
}

const INPUT_OPTIONS: Array<{ value: ChannelMixerState['inputSelect']; label: string }> = [
  { value: 'mic-line', label: 'MIC/LINE' },
  { value: 'off', label: 'OFF' },
  { value: 'tape', label: 'TAPE' },
];

const AUX_MODES: Array<{ value: ChannelMixerState['auxMode']; label: string }> = [
  { value: 'pre', label: 'PRE' },
  { value: 'off', label: 'OFF' },
  { value: 'post', label: 'POST' },
];

const INSERT_OPTIONS: Array<{ value: UniversalProcessorType; label: string }> =
  UNIVERSAL_PROCESSOR_CATALOG.map((p) => ({
    value: p.type,
    label: p.name,
  }));

export const ChannelStrip244: React.FC<ChannelStrip244Props> = ({
  channelIndex,
  state,
  allChannels,
  recordingMode,
  availablePhysicalInputs,
  accessInsert,
  overloadLedLit,
  isArmedForRec,
  isActivelyRecording,
  hasRecordedAudio,
  hardwareConfig = TASCAM_244_HARDWARE_CONFIG,
  onChange,
  onAccessInsertChange,
  onImportAudioFile,
}) => {
  const fileRef = useRef<HTMLInputElement>(null);
  const patch = (partial: Partial<ChannelMixerState>) => onChange({ ...state, ...partial });

  const inputAvailable = channelIndex < availablePhysicalInputs;
  const trimMaxDb = hardwareConfig.preamp.trimRangeDb.value;
  const overloadDb = hardwareConfig.preamp.overloadLedAboveNominalDb.value;
  const isTwoBandShelving = hardwareConfig.equalizer.topology === 'two-band-shelving';
  const eqGainLimit = hardwareConfig.equalizer.gainRangeDb.value;
  const lowShelfHz = hardwareConfig.equalizer.lowShelfCornerHz?.value ?? 100;
  const highShelfHz = hardwareConfig.equalizer.highShelfCornerHz?.value ?? 10000;
  const isMonoAux = hardwareConfig.busesAndInserts.auxFormat === 'mono';

  const canBusL1 = canAssignChannelToBus(allChannels, channelIndex, 'L', 1);
  const canBusL3 = canAssignChannelToBus(allChannels, channelIndex, 'L', 3);
  const canBusR2 = canAssignChannelToBus(allChannels, channelIndex, 'R', 2);
  const canBusR4 = canAssignChannelToBus(allChannels, channelIndex, 'R', 4);

  const toggleBusL = (target: 1 | 3) => {
    if (recordingMode !== 'sync') return;
    if (state.busLAssign === target) {
      patch({ busLAssign: 'off' });
      return;
    }
    const allowed = target === 1 ? canBusL1.allowed : canBusL3.allowed;
    if (!allowed) return;
    patch({ busLAssign: target });
  };

  const toggleBusR = (target: 2 | 4) => {
    if (recordingMode !== 'sync') return;
    if (state.busRAssign === target) {
      patch({ busRAssign: 'off' });
      return;
    }
    const allowed = target === 2 ? canBusR2.allowed : canBusR4.allowed;
    if (!allowed) return;
    patch({ busRAssign: target });
  };

  return (
    <section
      aria-label={`Canal ${state.id}`}
      className="flex flex-col items-center justify-between px-2 py-2.5 border-r border-[#9399a3] last:border-r-0 min-w-[144px]"
    >
      {/* Header strip + Armed status text */}
      <div className="w-full flex items-center justify-between pb-1.5 mb-1.5 border-b border-[#8e949e]/70">
        <span className="font-display font-bold text-sm tracking-wider text-[#17191e]">
          CH {state.id}
        </span>
        <div className="flex items-center gap-1.5 text-[10px] font-mono tabular-nums">
          <span
            className={`font-bold ${
              isActivelyRecording
                ? 'text-red-700'
                : isArmedForRec
                ? 'text-amber-800'
                : hasRecordedAudio
                ? 'text-[#2b303a]'
                : 'text-[#5b616d]'
            }`}
          >
            {isActivelyRecording ? 'REC' : isArmedForRec ? 'ARM' : hasRecordedAudio ? 'CINTA' : 'VACÍO'}
          </span>
        </div>
      </div>

      {/* Input Select Switch (MIC/LINE - OFF - TAPE) */}
      <div className="w-full flex flex-col items-center mb-2">
        <div className="grid grid-cols-3 w-full rounded-[3px] bg-[#1c1f24] p-[2px] border border-black/50">
          {INPUT_OPTIONS.map((opt) => {
            const active = state.inputSelect === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => patch({ inputSelect: opt.value })}
                className={`py-1 text-[8.5px] font-display font-bold tracking-wider rounded-[2px] transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? opt.value === 'tape'
                      ? 'bg-[#d89328] text-[#14161a]'
                      : opt.value === 'mic-line'
                      ? 'bg-[#e3e7ed] text-[#14161a]'
                      : 'bg-[#4e5460] text-white'
                    : 'text-stone-400 hover:text-stone-200'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {state.inputSelect === 'mic-line' && !inputAvailable && (
          <span className="mt-1 text-[9px] font-mono text-amber-900 text-center leading-tight">
            Sin entrada física Ch {state.id}
          </span>
        )}
      </div>

      {/* TRIM + OVERLOAD LED */}
      <div className="w-full flex items-center justify-around py-1.5 border-y border-[#8d939e]/50">
        <RotaryKnob
          label="TRIM"
          value={Math.min(trimMaxDb, state.trimDb)}
          min={0}
          max={trimMaxDb}
          defaultValue={0}
          step={1}
          capColor="silver"
          size="sm"
          disabled={state.inputSelect !== 'mic-line'}
          formatValue={(v) => (v === 0 ? 'LINE (0dB)' : `+${v.toFixed(0)} dB`)}
          onChange={(v) => patch({ trimDb: v })}
        />

        <div className="flex flex-col items-center gap-1">
          <div className="flex flex-col items-center">
            <span
              aria-label={overloadLedLit ? `Sobrecarga activa +${overloadDb} dB` : 'Sin sobrecarga'}
              className={`w-3 h-3 rounded-full border border-black/60 transition-colors duration-75 ${
                overloadLedLit
                  ? 'bg-red-500 shadow-[0_0_8px_2px_rgba(239,68,68,0.85)]'
                  : 'bg-[#461919]'
              }`}
            />
            <span className="mt-0.5 text-[8px] font-display font-bold text-[#3f1616] tracking-wider">
              OL +{overloadDb}
            </span>
          </div>

          <input
            ref={fileRef}
            type="file"
            accept="audio/*"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onImportAudioFile(file);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            title={`Grabar audio externo directamente en Pista ${state.id}`}
            className="px-1.5 py-0.5 text-[8.5px] font-mono font-semibold bg-[#20232a] text-stone-200 rounded-[2px] hover:bg-[#313640] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            WAV→P{state.id}
          </button>
        </div>
      </div>

      {/* ACCESS Send / Return Insert (or Virtual Patch on TEAC 144) */}
      <div className="w-full py-1.5 border-b border-[#8d939e]/50 flex flex-col gap-1">
        <div className="flex items-center justify-between">
          <span className="text-[8.5px] font-display font-bold tracking-wider text-[#2c3038]">
            {hardwareConfig.controls.hasDirectAccessJacks ? 'ACCESS INSERT' : 'PATCH EXTERNO'}
          </span>
        </div>
        <select
          aria-label={`${hardwareConfig.controls.hasDirectAccessJacks ? 'Access insert' : 'Patch externo'} canal ${state.id}`}
          value={accessInsert}
          onChange={(e) => onAccessInsertChange(e.target.value as UniversalProcessorType)}
          className="w-full px-1.5 py-1 text-[10px] font-mono bg-[#1d2026] text-stone-100 rounded-[2px] border border-black/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 cursor-pointer"
        >
          {INSERT_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>

      {/* EQ Section: Dual Sweep Parametric (244) vs Fixed 2-Band Baxandall Shelving (144) */}
      <div className="w-full py-1.5 border-b border-[#8d939e]/50">
        {isTwoBandShelving ? (
          <>
            <div className="text-center text-[8.5px] font-display font-bold tracking-wider text-[#262a31]">
              BAXANDALL EQ
            </div>
            <div className="text-center text-[7.5px] font-mono text-[#424752] mb-1.5">
              {lowShelfHz} Hz / {(highShelfHz / 1000).toFixed(0)} kHz · ±{eqGainLimit} dB
            </div>
            <div className="grid grid-cols-2 gap-1 place-items-center py-1">
              <RotaryKnob
                label="TREBLE 10k"
                value={Math.max(-eqGainLimit, Math.min(eqGainLimit, state.eqMidHighGainDb))}
                min={-eqGainLimit}
                max={eqGainLimit}
                defaultValue={0}
                step={0.5}
                capColor="blue"
                size="sm"
                centerDetent
                formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`}
                onChange={(v) => patch({ eqMidHighGainDb: v, eqMidHighFreqHz: highShelfHz })}
              />
              <RotaryKnob
                label="BASS 100"
                value={Math.max(-eqGainLimit, Math.min(eqGainLimit, state.eqLowMidGainDb))}
                min={-eqGainLimit}
                max={eqGainLimit}
                defaultValue={0}
                step={0.5}
                capColor="blue"
                size="sm"
                centerDetent
                formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`}
                onChange={(v) => patch({ eqLowMidGainDb: v, eqLowMidFreqHz: lowShelfHz })}
              />
            </div>
          </>
        ) : (
          <>
            <div className="text-center text-[8.5px] font-display font-bold tracking-wider text-[#262a31] mb-1">
              PARAMETRIC EQ
            </div>
            <div className="grid grid-cols-2 gap-1 place-items-center">
              <RotaryKnob
                label="HI FREQ"
                value={state.eqMidHighFreqHz}
                min={1000}
                max={8000}
                defaultValue={3000}
                step={50}
                capColor="ivory"
                size="sm"
                formatValue={(v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${v}Hz`)}
                onChange={(v) => patch({ eqMidHighFreqHz: v })}
              />
              <RotaryKnob
                label="HI ±15"
                value={state.eqMidHighGainDb}
                min={-15}
                max={15}
                defaultValue={0}
                step={0.5}
                capColor="blue"
                size="sm"
                centerDetent
                formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`}
                onChange={(v) => patch({ eqMidHighGainDb: v })}
              />
              <RotaryKnob
                label="LO FREQ"
                value={state.eqLowMidFreqHz}
                min={62}
                max={1500}
                defaultValue={250}
                step={10}
                capColor="ivory"
                size="sm"
                formatValue={(v) => (v >= 1000 ? `${(v / 1000).toFixed(2)}k` : `${v.toFixed(0)} Hz`)}
                onChange={(v) => patch({ eqLowMidFreqHz: v })}
              />
              <RotaryKnob
                label="LO ±15"
                value={state.eqLowMidGainDb}
                min={-15}
                max={15}
                defaultValue={0}
                step={0.5}
                capColor="blue"
                size="sm"
                centerDetent
                formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`}
                onChange={(v) => patch({ eqLowMidGainDb: v })}
              />
            </div>
          </>
        )}
      </div>

      {/* AUX PRE / OFF / POST + Gain (& Pan on Stereo 244) */}
      <div className="w-full py-1.5 border-b border-[#8d939e]/50 flex flex-col items-center gap-1.5">
        <div className="grid grid-cols-3 w-full rounded-[3px] bg-[#1c1f24] p-[2px] border border-black/50">
          {AUX_MODES.map((m) => {
            const active = state.auxMode === m.value;
            return (
              <button
                key={m.value}
                type="button"
                onClick={() => patch({ auxMode: m.value })}
                className={`py-0.5 text-[8.5px] font-display font-bold rounded-[2px] transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active ? 'bg-amber-500 text-[#14161a]' : 'text-stone-400 hover:text-stone-200'
                }`}
              >
                {m.label}
              </button>
            );
          })}
        </div>
        <div
          className={`grid ${isMonoAux ? 'grid-cols-1' : 'grid-cols-2'} gap-1 place-items-center w-full`}
        >
          <RotaryKnob
            label={isMonoAux ? 'AUX (MONO)' : 'AUX LVL'}
            value={state.auxGain}
            min={0}
            max={1}
            defaultValue={0}
            step={0.02}
            capColor="dark"
            size="sm"
            disabled={state.auxMode === 'off'}
            formatValue={(v) => `${Math.round(v * 100)}%`}
            onChange={(v) => patch({ auxGain: v })}
          />
          {!isMonoAux && (
            <RotaryKnob
              label="AUX PAN"
              value={state.auxPan}
              min={-1}
              max={1}
              defaultValue={0}
              step={0.05}
              capColor="dark"
              size="sm"
              centerDetent
              disabled={state.auxMode === 'off'}
              formatValue={(v) => (Math.abs(v) < 0.04 ? 'C' : v < 0 ? `L${Math.round(-v * 10)}` : `R${Math.round(v * 10)}`)}
              onChange={(v) => patch({ auxPan: v })}
            />
          )}
        </div>
      </div>

      {/* PAN + BUS L (1/3) & BUS R (2/4) Record Routing */}
      <div className="w-full py-1.5 border-b border-[#8d939e]/50 flex flex-col items-center gap-1.5">
        <RotaryKnob
          label="PAN"
          value={state.pan}
          min={-1}
          max={1}
          defaultValue={0}
          step={0.04}
          capColor="amber"
          size="sm"
          centerDetent
          formatValue={(v) => (Math.abs(v) < 0.04 ? 'C' : v < 0 ? `L${Math.round(-v * 10)}` : `R${Math.round(v * 10)}`)}
          onChange={(v) => patch({ pan: v })}
        />

        {recordingMode === 'sync' ? (
          <div className="w-full flex flex-col gap-1">
            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                disabled={state.busLAssign !== 1 && !canBusL1.allowed}
                title={canBusL1.reason || 'Asignar BUS L → Pista 1'}
                onClick={() => toggleBusL(1)}
                className={`py-1 text-[9px] font-mono font-bold rounded-[2px] border transition-colors whitespace-nowrap ${
                  state.busLAssign === 1
                    ? 'bg-[#b92e20] text-white border-[#61160e]'
                    : canBusL1.allowed
                    ? 'bg-[#202329] text-stone-300 border-black/40 hover:bg-[#2d323b] cursor-pointer'
                    : 'bg-[#7b818c]/40 text-[#41454e] border-transparent cursor-not-allowed'
                }`}
              >
                L → P1
              </button>
              <button
                type="button"
                disabled={state.busLAssign !== 3 && !canBusL3.allowed}
                title={canBusL3.reason || 'Asignar BUS L → Pista 3'}
                onClick={() => toggleBusL(3)}
                className={`py-1 text-[9px] font-mono font-bold rounded-[2px] border transition-colors whitespace-nowrap ${
                  state.busLAssign === 3
                    ? 'bg-[#b92e20] text-white border-[#61160e]'
                    : canBusL3.allowed
                    ? 'bg-[#202329] text-stone-300 border-black/40 hover:bg-[#2d323b] cursor-pointer'
                    : 'bg-[#7b818c]/40 text-[#41454e] border-transparent cursor-not-allowed'
                }`}
              >
                L → P3
              </button>
            </div>
            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                disabled={state.busRAssign !== 2 && !canBusR2.allowed}
                title={canBusR2.reason || 'Asignar BUS R → Pista 2'}
                onClick={() => toggleBusR(2)}
                className={`py-1 text-[9px] font-mono font-bold rounded-[2px] border transition-colors whitespace-nowrap ${
                  state.busRAssign === 2
                    ? 'bg-[#b92e20] text-white border-[#61160e]'
                    : canBusR2.allowed
                    ? 'bg-[#202329] text-stone-300 border-black/40 hover:bg-[#2d323b] cursor-pointer'
                    : 'bg-[#7b818c]/40 text-[#41454e] border-transparent cursor-not-allowed'
                }`}
              >
                R → P2
              </button>
              <button
                type="button"
                disabled={state.busRAssign !== 4 && !canBusR4.allowed}
                title={canBusR4.reason || 'Asignar BUS R → Pista 4'}
                onClick={() => toggleBusR(4)}
                className={`py-1 text-[9px] font-mono font-bold rounded-[2px] border transition-colors whitespace-nowrap ${
                  state.busRAssign === 4
                    ? 'bg-[#b92e20] text-white border-[#61160e]'
                    : canBusR4.allowed
                    ? 'bg-[#202329] text-stone-300 border-black/40 hover:bg-[#2d323b] cursor-pointer'
                    : 'bg-[#7b818c]/40 text-[#41454e] border-transparent cursor-not-allowed'
                }`}
              >
                R → P4
              </button>
            </div>
          </div>
        ) : (
          <div className="w-full py-1.5 px-1 rounded-[2px] bg-[#1d2026] text-center border border-black/50">
            <span className="text-[9.5px] font-mono font-bold text-red-400">
              {inputAvailable ? `DIRECTO → P${state.id}` : 'BLOQUEADO (SIN IN)'}
            </span>
          </div>
        )}
      </div>

      {/* 60mm Linear Fader */}
      <div className="w-full pt-1.5">
        <LinearFader
          label={`CH ${state.id}`}
          value={state.fader}
          defaultValue={0.7}
          onChange={(v) => patch({ fader: v })}
        />
      </div>
    </section>
  );
};
