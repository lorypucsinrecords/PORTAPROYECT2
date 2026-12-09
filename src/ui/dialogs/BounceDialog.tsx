import React, { useState } from 'react';
import { RecordingMode } from '../../machines/Machine';
import type { PortastudioHardwareConfig } from '../../machines/MachineHardwareConfig';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { SessionOperation } from '../../session/Session';
import { TrackState } from '../../session/Track';

interface BounceDialogProps {
  open: boolean;
  tracks: readonly TrackState[];
  recordingMode: RecordingMode;
  history: readonly SessionOperation[];
  hardwareConfig?: PortastudioHardwareConfig;
  onClose: () => void;
  onExecuteBounce: (sourceIndices: number[], targetIndex: 0 | 1 | 2 | 3) => { ok: boolean; error?: string };
}

export const BounceDialog: React.FC<BounceDialogProps> = ({
  open,
  tracks,
  recordingMode,
  history,
  hardwareConfig = TASCAM_244_HARDWARE_CONFIG,
  onClose,
  onExecuteBounce,
}) => {
  const firstFree = tracks.findIndex((t) => t.recordings.length === 0);
  const [targetTrack, setTargetTrack] = useState<0 | 1 | 2 | 3>(
    (firstFree >= 0 ? firstFree : 3) as 0 | 1 | 2 | 3
  );
  const [selectedSources, setSelectedSources] = useState<number[]>(() =>
    tracks.map((t, i) => (t.recordings.length > 0 && i !== (firstFree >= 0 ? firstFree : 3) ? i : -1)).filter((i) => i >= 0)
  );
  const [feedback, setFeedback] = useState<string | null>(null);

  if (!open) return null;

  const bounceCount = history.filter((h) => h.type === 'bounce').length;
  const nrLabel =
    hardwareConfig.noiseReduction.system === 'dolby-b'
      ? 'Dolby B'
      : hardwareConfig.noiseReduction.system === 'dbx-type-ii'
      ? 'DBX Type II'
      : 'etapa de cinta';

  const toggleSource = (idx: number) => {
    if (idx === targetTrack) return;
    setSelectedSources((prev) =>
      prev.includes(idx) ? prev.filter((x) => x !== idx) : [...prev, idx]
    );
  };

  const handleBounce = () => {
    const res = onExecuteBounce(selectedSources, targetTrack);
    if (!res.ok) {
      setFeedback(res.error ?? 'No se pudo completar el bounce.');
      return;
    }
    setFeedback(`Bounce magnético completado en Pista ${targetTrack + 1}.`);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="bounce-dialog-title"
      className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
    >
      <div className="w-full max-w-lg rounded-[4px] bg-[#191c22] border border-white/15 p-5 shadow-2xl">
        <div className="flex items-center justify-between pb-3 border-b border-white/10">
          <h2 id="bounce-dialog-title" className="text-base font-display font-bold text-stone-100">
            Bounce Magnético (Ping-Pong) · {hardwareConfig.identity.shortName}
          </h2>
          <span className="text-xs font-mono tabular-nums text-stone-400">
            Usos en sesión: {bounceCount} / 3
          </span>
        </div>

        <p className="mt-3 text-xs text-stone-300 leading-relaxed">
          Reproduce las pistas origen por el mixer, decodifica {nrLabel}, suma en el bus analógico, vuelve a codificar ({nrLabel}) y graba físicamente en una pista libre.
        </p>

        {recordingMode !== 'sync' && (
          <div className="mt-3 p-2.5 rounded-[3px] bg-amber-950/50 border border-amber-500/40 text-xs text-amber-200">
            Cambiá el selector principal a modo SYNC para habilitar el bounce entre pistas.
          </div>
        )}

        <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <span className="block text-[11px] font-display font-bold text-stone-300 mb-2">
              Pistas de origen
            </span>
            <div className="flex flex-col gap-1.5">
              {tracks.map((tr, idx) => {
                const hasData = tr.recordings.length > 0;
                const checked = selectedSources.includes(idx);
                return (
                  <button
                    key={tr.id}
                    type="button"
                    disabled={idx === targetTrack || !hasData}
                    onClick={() => toggleSource(idx)}
                    className={`px-3 py-1.5 text-left text-xs font-mono rounded-[3px] border flex items-center justify-between ${
                      idx === targetTrack || !hasData
                        ? 'bg-[#13151a] border-white/5 text-stone-600 cursor-not-allowed'
                        : checked
                        ? 'bg-emerald-900/50 border-emerald-500/60 text-emerald-200 cursor-pointer'
                        : 'bg-[#21252d] border-white/10 text-stone-300 cursor-pointer'
                    }`}
                  >
                    <span>Pista {tr.id}</span>
                    <span>{hasData ? `Gen ${tr.recordings[0].generation}` : 'Vacía'}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <span className="block text-[11px] font-display font-bold text-stone-300 mb-2">
              Pista destino (libre)
            </span>
            <div className="flex flex-col gap-1.5">
              {tracks.map((tr, idx) => {
                const isFree = tr.recordings.length === 0;
                const selected = targetTrack === idx;
                return (
                  <button
                    key={tr.id}
                    type="button"
                    disabled={!isFree}
                    onClick={() => {
                      setTargetTrack(idx as 0 | 1 | 2 | 3);
                      setSelectedSources((prev) => prev.filter((x) => x !== idx));
                    }}
                    className={`px-3 py-1.5 text-left text-xs font-mono rounded-[3px] border flex items-center justify-between ${
                      !isFree
                        ? 'bg-[#13151a] border-white/5 text-stone-600 cursor-not-allowed'
                        : selected
                        ? 'bg-amber-600 border-amber-400 text-[#14161a] font-bold cursor-pointer'
                        : 'bg-[#21252d] border-white/10 text-stone-300 cursor-pointer'
                    }`}
                  >
                    <span>Pista {tr.id}</span>
                    <span>{isFree ? 'Libre' : 'Ocupada'}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {feedback && (
          <p className="mt-3 text-xs font-mono text-amber-300 bg-[#121419] px-3 py-2 rounded-[3px] border border-white/10">
            {feedback}
          </p>
        )}

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-medium bg-[#272b34] text-stone-200 rounded-[3px] hover:bg-[#323844] cursor-pointer"
          >
            Cerrar
          </button>
          <button
            type="button"
            disabled={recordingMode !== 'sync' || selectedSources.length === 0 || bounceCount >= 3}
            onClick={handleBounce}
            className="px-4 py-2 text-xs font-bold bg-amber-500 text-[#14161a] rounded-[3px] hover:bg-amber-400 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            Ejecutar Bounce
          </button>
        </div>
      </div>
    </div>
  );
};
