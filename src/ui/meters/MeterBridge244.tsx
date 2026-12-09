import React from 'react';
import { KernelTelemetrySnapshot } from '../../dsp/tape/TapeCoreKernel';
import { RecordingMode } from '../../machines/Machine';
import type { PortastudioHardwareConfig } from '../../machines/MachineHardwareConfig';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { VuMeter } from './VuMeter';

interface MeterBridge244Props {
  telemetry: KernelTelemetrySnapshot;
  dbxEnabled: boolean;
  recordingMode: RecordingMode;
  externalSourceMode: 'microphone' | 'test-synth';
  micConnected: boolean;
  availablePhysicalInputs: number;
  hardwareConfig?: PortastudioHardwareConfig;
  onToggleDbx: (enabled: boolean) => void;
  onChangeRecordingMode: (mode: RecordingMode) => void;
  onConnectMicrophone: () => void;
  onSetSourceMode: (mode: 'microphone' | 'test-synth') => void;
  onSetPhysicalInputs: (count: number) => void;
  onTriggerSynthNote: (freqHz: number) => void;
}

const SYNTH_NOTES = [
  { label: 'C3', freq: 130.81 },
  { label: 'E3', freq: 164.81 },
  { label: 'G3', freq: 196.0 },
  { label: 'A3', freq: 220.0 },
  { label: 'C4', freq: 261.63 },
  { label: 'D4', freq: 293.66 },
  { label: 'E4', freq: 329.63 },
  { label: 'G4', freq: 392.0 },
];

export const MeterBridge244: React.FC<MeterBridge244Props> = ({
  telemetry,
  dbxEnabled,
  recordingMode,
  externalSourceMode,
  micConnected,
  availablePhysicalInputs,
  hardwareConfig = TASCAM_244_HARDWARE_CONFIG,
  onToggleDbx,
  onChangeRecordingMode,
  onConnectMicrophone,
  onSetSourceMode,
  onSetPhysicalInputs,
  onTriggerSynthNote,
}) => {
  const showDbxSwitch =
    hardwareConfig.controls.hasDbxSwitch &&
    hardwareConfig.noiseReduction.system === 'dbx-type-ii';
  const isDolbyB = hardwareConfig.noiseReduction.system === 'dolby-b';
  const showFourChRec = hardwareConfig.controls.hasFourChannelRecMode;

  return (
    <div className="tascam-graphite rounded-[4px] border border-white/10 p-3 flex flex-col gap-3">
      {/* 4 Track VU Meters + 2 Master VU Meters */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-white/10">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {telemetry.trackLevels.map((lvl, idx) => (
            <VuMeter
              key={idx}
              label={`PISTA ${idx + 1}`}
              level={lvl}
              peak={lvl > 1.05 || telemetry.channelOverloadLeds[idx]}
              compact
            />
          ))}
        </div>

        <div className="flex items-center gap-2 pl-2 border-l border-white/10">
          <VuMeter label="MASTER L" level={telemetry.masterLevelL} peak={telemetry.busOverloadL || telemetry.masterLevelL > 1.08} compact />
          <VuMeter label="MASTER R" level={telemetry.masterLevelR} peak={telemetry.busOverloadR || telemetry.masterLevelR > 1.08} compact />
        </div>
      </div>

      {/* Hardware Switches Bar: NR System (DBX II switch vs Dolby B fixed), Recording Mode, BUS Overload LEDs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          {/* Noise Reduction Block */}
          {showDbxSwitch ? (
            <div className="flex items-center gap-2 bg-[#121418] px-2.5 py-1.5 rounded-[3px] border border-white/10">
              <span className="text-[10px] font-display font-bold tracking-wider text-stone-300 whitespace-nowrap">
                DBX TYPE II
              </span>
              <button
                type="button"
                onClick={() => onToggleDbx(!dbxEnabled)}
                className={`px-2.5 py-1 text-[10px] font-mono font-bold rounded-[2px] transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  dbxEnabled
                    ? 'bg-emerald-600 text-white'
                    : 'bg-[#2a2e37] text-stone-400 hover:text-stone-200'
                }`}
              >
                {dbxEnabled ? 'ON (NR)' : 'BYPASS'}
              </button>
            </div>
          ) : isDolbyB ? (
            <div
              className="flex items-center gap-2 bg-[#121418] px-2.5 py-1.5 rounded-[3px] border border-white/10"
              title="Dolby Type B integrado permanente en TEAC 144: 2 encoders (grabación L/R) y 4 decoders (reproducción 1–4)"
            >
              <span className="text-[10px] font-display font-bold tracking-wider text-stone-300 whitespace-nowrap">
                DOLBY B NR
              </span>
              <span className="px-2 py-1 text-[10px] font-mono font-bold rounded-[2px] bg-emerald-950/70 border border-emerald-600/50 text-emerald-200 whitespace-nowrap shrink-0">
                FIJO (2 ENC / 4 DEC)
              </span>
            </div>
          ) : (
            <div className="flex items-center gap-2 bg-[#121418] px-2.5 py-1.5 rounded-[3px] border border-white/10">
              <span className="text-[10px] font-display font-bold tracking-wider text-stone-400 whitespace-nowrap">
                SIN NR INTEGRADO
              </span>
            </div>
          )}

          {/* SYNC / 4 CH REC Mode Switch */}
          <div className="flex items-center gap-1 bg-[#121418] p-1 rounded-[3px] border border-white/10">
            <button
              type="button"
              onClick={() => onChangeRecordingMode('sync')}
              className={`px-2.5 py-1 text-[10px] font-display font-bold rounded-[2px] transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                recordingMode === 'sync'
                  ? 'bg-[#e2e6ed] text-[#14161a]'
                  : 'text-stone-400 hover:text-stone-200'
              }`}
            >
              {showFourChRec ? 'SYNC' : 'SYNC (MÁX 2 PISTAS)'}
            </button>
            {showFourChRec && (
              <button
                type="button"
                onClick={() => onChangeRecordingMode('four-channel')}
                title="4 CH REC: 1→1, 2→2, 3→3, 4→4 sin overdubbing; borra las 4 pistas"
                className={`px-2.5 py-1 text-[10px] font-display font-bold rounded-[2px] transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  recordingMode === 'four-channel'
                    ? 'bg-red-600 text-white'
                    : 'text-stone-400 hover:text-stone-200'
                }`}
              >
                4 CH REC
              </button>
            )}
          </div>
        </div>

        {/* Bus Overload Indicators */}
        <div className="flex items-center gap-3 text-[10px] font-mono text-stone-400">
          <span className="flex items-center gap-1.5 whitespace-nowrap">
            <span
              className={`w-2.5 h-2.5 rounded-full border border-black/50 ${
                telemetry.busOverloadL ? 'bg-red-500 shadow-[0_0_8px_rgba(239,68,68,0.85)]' : 'bg-[#461a1a]'
              }`}
            />
            BUS L OL
          </span>
          <span className="flex items-center gap-1.5 whitespace-nowrap">
            <span
              className={`w-2.5 h-2.5 rounded-full border border-black/50 ${
                telemetry.busOverloadR ? 'bg-red-500 shadow-[0_0_8px_rgba(239,68,68,0.85)]' : 'bg-[#461a1a]'
              }`}
            />
            BUS R OL
          </span>
        </div>
      </div>

      {/* Physical Audio Input & Test Tone Source */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/10">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 bg-[#121418] p-0.5 rounded-[3px] border border-white/10">
            <button
              type="button"
              onClick={() => onSetSourceMode('microphone')}
              className={`px-2 py-1 text-[10px] font-sans font-medium rounded-[2px] transition-colors whitespace-nowrap cursor-pointer ${
                externalSourceMode === 'microphone'
                  ? 'bg-[#2f3540] text-white'
                  : 'text-stone-400 hover:text-stone-200'
              }`}
            >
              Mic / Línea
            </button>
            <button
              type="button"
              onClick={() => onSetSourceMode('test-synth')}
              className={`px-2 py-1 text-[10px] font-sans font-medium rounded-[2px] transition-colors whitespace-nowrap cursor-pointer ${
                externalSourceMode === 'test-synth'
                  ? 'bg-amber-600 text-white'
                  : 'text-stone-400 hover:text-stone-200'
              }`}
            >
              Sinte de Prueba
            </button>
          </div>

          {externalSourceMode === 'microphone' && (
            <button
              type="button"
              onClick={onConnectMicrophone}
              className={`px-2.5 py-1 text-[10px] font-sans font-medium rounded-[2px] border transition-colors whitespace-nowrap cursor-pointer ${
                micConnected
                  ? 'bg-emerald-950/60 border-emerald-600/60 text-emerald-300'
                  : 'bg-[#22262e] border-white/15 text-stone-200 hover:bg-[#2d323c]'
              }`}
            >
              {micConnected ? 'Entrada Conectada' : 'Conectar Mic / Interfaz'}
            </button>
          )}

          <label className="flex items-center gap-1.5 text-[10px] font-mono text-stone-400 whitespace-nowrap">
            <span>Entradas físicas:</span>
            <select
              aria-label="Cantidad de entradas físicas conectadas"
              value={availablePhysicalInputs}
              onChange={(e) => onSetPhysicalInputs(Number(e.target.value))}
              className="bg-[#121418] text-stone-200 border border-white/15 rounded-[2px] px-1.5 py-0.5 text-[10px] font-mono cursor-pointer"
            >
              <option value={1}>1 canal</option>
              <option value={2}>2 canales</option>
              <option value={3}>3 canales</option>
              <option value={4}>4 canales</option>
            </select>
          </label>
        </div>

        {externalSourceMode === 'test-synth' && (
          <div className="flex items-center gap-1 overflow-x-auto">
            {SYNTH_NOTES.map((n) => (
              <button
                key={n.label}
                type="button"
                onMouseDown={() => onTriggerSynthNote(n.freq)}
                className="px-2 py-1 text-[10px] font-mono font-semibold bg-[#e9ecef] text-[#15171c] rounded-[2px] hover:bg-amber-200 active:bg-amber-400 transition-colors cursor-pointer whitespace-nowrap"
              >
                {n.label}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
