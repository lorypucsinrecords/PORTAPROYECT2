import React, { useEffect, useState } from 'react';
import type { PortastudioHardwareConfig } from '../../machines/MachineHardwareConfig';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { ExternalStereoSupport, StereoTrackPair } from '../../session/ExternalMixdown';
import { listExternalMixdownsFromDb, saveExternalMixdownToDb } from '../../session/SessionPersistence';

interface MixdownDialogProps {
  open: boolean;
  hardwareConfig?: PortastudioHardwareConfig;
  onClose: () => void;
  onRenderMixdown: (deviceUsed: string) => {
    wavBlob: Blob;
    externalSupport: ExternalStereoSupport;
  };
  onReRecordExternalToTracks: (support: ExternalStereoSupport, pair: StereoTrackPair) => { tracksWritten: [number, number] };
}

export const MixdownDialog: React.FC<MixdownDialogProps> = ({
  open,
  hardwareConfig = TASCAM_244_HARDWARE_CONFIG,
  onClose,
  onRenderMixdown,
  onReRecordExternalToTracks,
}) => {
  const [deviceUsed, setDeviceUsed] = useState('Grabador Estéreo CrO₂ (Soporte Externo)');
  const [savedSupports, setSavedSupports] = useState<ExternalStereoSupport[]>([]);
  const [targetPair, setTargetPair] = useState<StereoTrackPair>('1-2');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [lastDownloadUrl, setLastDownloadUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    void listExternalMixdownsFromDb().then(setSavedSupports).catch(() => {});
  }, [open]);

  useEffect(() => {
    return () => {
      if (lastDownloadUrl) URL.revokeObjectURL(lastDownloadUrl);
    };
  }, [lastDownloadUrl]);

  if (!open) return null;

  const handleExport = async () => {
    const res = onRenderMixdown(deviceUsed);
    await saveExternalMixdownToDb(res.externalSupport);
    const updated = await listExternalMixdownsFromDb();
    setSavedSupports(updated);

    if (lastDownloadUrl) URL.revokeObjectURL(lastDownloadUrl);
    const url = URL.createObjectURL(res.wavBlob);
    setLastDownloadUrl(url);
    setStatusMsg(
      `Mixdown estéreo exportado (${res.externalSupport.durationSeconds.toFixed(1)} s) y guardado como soporte externo.`
    );
  };

  const handleReimport = (support: ExternalStereoSupport) => {
    const res = onReRecordExternalToTracks(support, targetPair);
    setStatusMsg(
      `Soporte externo "${support.title}" regrabado en pistas mono ${res.tracksWritten[0]} y ${res.tracksWritten[1]} (Gen 2).`
    );
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="mixdown-dialog-title"
      className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
    >
      <div className="w-full max-w-xl rounded-[4px] bg-[#191c22] border border-white/15 p-5 shadow-2xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between pb-3 border-b border-white/10">
          <h2 id="mixdown-dialog-title" className="text-base font-display font-bold text-stone-100">
            Mixdown Estéreo y Soporte Externo
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="text-xs font-mono text-stone-400 hover:text-white cursor-pointer"
          >
            Cerrar
          </button>
        </div>

        <p className="mt-3 text-xs text-stone-300 leading-relaxed">
          Renderizá la mezcla estéreo completa del {hardwareConfig.identity.shortName} (cinta + {hardwareConfig.noiseReduction.system === 'dolby-b' ? 'Dolby B' : 'DBX'} + mixer + EQ + master) a WAV y guardala como soporte estéreo externo para regrabarla luego sobre dos pistas mono (1+2 o 3+4) en otro cassette.
        </p>

        <div className="mt-4 flex flex-col gap-2 bg-[#13151a] p-3 rounded-[3px] border border-white/10">
          <label className="text-xs font-mono text-stone-300">
            Dispositivo externo registrado
            <input
              type="text"
              value={deviceUsed}
              onChange={(e) => setDeviceUsed(e.target.value)}
              className="mt-1 w-full px-2.5 py-1.5 text-xs bg-[#0d0f13] text-stone-100 border border-white/15 rounded-[2px]"
            />
          </label>
          <div className="flex flex-wrap items-center gap-2 mt-1">
            <button
              type="button"
              onClick={handleExport}
              className="px-4 py-2 text-xs font-bold bg-amber-500 text-[#14161a] rounded-[3px] hover:bg-amber-400 cursor-pointer"
            >
              Exportar Mixdown Estéreo
            </button>
            {lastDownloadUrl && (
              <a
                href={lastDownloadUrl}
                download={`${hardwareConfig.identity.machineId}-mixdown.wav`}
                className="px-3 py-2 text-xs font-mono font-semibold bg-emerald-700 text-white rounded-[3px] hover:bg-emerald-600"
              >
                Descargar WAV
              </a>
            )}
          </div>
        </div>

        {/* Saved External Supports */}
        <div className="mt-4 pt-3 border-t border-white/10">
          <div className="flex items-center justify-between gap-2 mb-2">
            <span className="text-xs font-display font-bold text-stone-200">
              Soportes estéreos externos guardados
            </span>
            <label className="flex items-center gap-1.5 text-[11px] font-mono text-stone-300">
              <span>Destino al regrabar:</span>
              <select
                value={targetPair}
                onChange={(e) => setTargetPair(e.target.value as StereoTrackPair)}
                className="bg-[#121418] border border-white/15 rounded-[2px] px-1.5 py-0.5 text-xs"
              >
                <option value="1-2">Pistas 1 + 2</option>
                <option value="3-4">Pistas 3 + 4</option>
              </select>
            </label>
          </div>

          {savedSupports.length === 0 ? (
            <p className="text-xs text-stone-400 py-2">
              Todavía no hay soportes estéreos externos guardados.
            </p>
          ) : (
            <div className="flex flex-col gap-2">
              {savedSupports.map((sup) => (
                <div
                  key={sup.id}
                  className="p-2.5 rounded-[3px] bg-[#13151a] border border-white/10 flex flex-wrap items-center justify-between gap-2"
                >
                  <div>
                    <div className="text-xs font-semibold text-stone-100">{sup.title}</div>
                    <div className="text-[11px] font-mono text-stone-400 tabular-nums">
                      {sup.deviceUsed} · {sup.durationSeconds.toFixed(1)} s
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleReimport(sup)}
                    className="px-3 py-1.5 text-[11px] font-mono font-bold bg-[#28303d] text-amber-300 rounded-[2px] hover:bg-[#354051] cursor-pointer"
                  >
                    Regrabar en {targetPair === '1-2' ? 'P1+P2' : 'P3+P4'}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {statusMsg && (
          <p className="mt-3 text-xs font-mono text-emerald-300 bg-emerald-950/40 px-3 py-2 rounded-[3px] border border-emerald-500/30">
            {statusMsg}
          </p>
        )}
      </div>
    </div>
  );
};
