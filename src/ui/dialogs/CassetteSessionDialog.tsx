import React, { useEffect, useRef, useState } from 'react';
import { CassetteState } from '../../cassette/Cassette';
import { CassetteLengthCode } from '../../cassette/CassetteFormat';
import { parsePortableCassettePackage, StoredCassetteBundle } from '../../cassette/CassetteLibrary';
import { TapeFormulationId } from '../../dsp/tape/TapeProfiles';
import type { PortastudioHardwareConfig } from '../../machines/MachineHardwareConfig';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { Tascam244Session } from '../../session/Session';
import {
  deleteCassetteFromLibrary,
  deleteSessionFromDb,
  exportPortableSessionPackage,
  listLibraryCassettes,
  listSessionsFromDb,
  parsePortableSessionPackage,
  saveCassetteToLibrary,
  saveSessionToDb,
} from '../../session/SessionPersistence';

interface CassetteSessionDialogProps {
  open: boolean;
  currentSession: Tascam244Session;
  currentCassette: CassetteState;
  hardwareConfig?: PortastudioHardwareConfig;
  getCurrentCassetteBundle: () => StoredCassetteBundle;
  exportCurrentCassetteJson: () => string;
  onClose: () => void;
  onInsertNewBlankCassette: (params: {
    label: string;
    formulationId: TapeFormulationId;
    lengthCode: CassetteLengthCode;
  }) => void;
  onInsertCassetteBundle: (bundle: StoredCassetteBundle) => { ok: boolean; error?: string };
  onLoadFullSession: (session: Tascam244Session, bundle?: StoredCassetteBundle) => void;
  onResetToDemo: () => void;
}

export const CassetteSessionDialog: React.FC<CassetteSessionDialogProps> = ({
  open,
  currentSession,
  currentCassette,
  hardwareConfig = TASCAM_244_HARDWARE_CONFIG,
  getCurrentCassetteBundle,
  exportCurrentCassetteJson,
  onClose,
  onInsertNewBlankCassette,
  onInsertCassetteBundle,
  onLoadFullSession,
  onResetToDemo,
}) => {
  const [tab, setTab] = useState<'cassettes' | 'sessions'>('cassettes');
  const [cassettes, setCassettes] = useState<StoredCassetteBundle[]>([]);
  const [sessions, setSessions] = useState<Tascam244Session[]>([]);
  const [newLabel, setNewLabel] = useState('Cinta CrO₂ Nueva');
  const [newFormulation, setNewFormulation] = useState<'tdk-sa' | 'maxell-udxl-ii'>('tdk-sa');
  const [newLength, setNewLength] = useState<CassetteLengthCode>('C-60');
  const [sessionTitle, setSessionTitle] = useState(currentSession.productionMetadata.title);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const cassetteImportRef = useRef<HTMLInputElement>(null);
  const sessionImportRef = useRef<HTMLInputElement>(null);

  const refreshLists = async () => {
    try {
      const [casList, sessList] = await Promise.all([listLibraryCassettes(), listSessionsFromDb()]);
      setCassettes(casList);
      setSessions(sessList);
    } catch {
      // ignore IndexedDB unavailability in private/sandbox contexts
    }
  };

  useEffect(() => {
    if (!open) return;
    setSessionTitle(currentSession.productionMetadata.title);
    void refreshLists();
  }, [open, currentSession.productionMetadata.title]);

  if (!open) return null;

  const triggerDownload = (filename: string, json: string) => {
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleSaveCurrentCassette = async () => {
    const bundle = getCurrentCassetteBundle();
    await saveCassetteToLibrary(bundle);
    await refreshLists();
    setStatusMsg(`Cassette "${bundle.state.shellState.label}" guardado en la biblioteca local.`);
  };

  const handleSaveCurrentSession = async () => {
    const bundle = getCurrentCassetteBundle();
    await saveCassetteToLibrary(bundle);
    const copy: Tascam244Session = {
      ...currentSession,
      productionMetadata: {
        ...currentSession.productionMetadata,
        title: sessionTitle.trim() || `Sesión ${hardwareConfig.identity.shortName}`,
      },
    };
    await saveSessionToDb(copy);
    await refreshLists();
    setStatusMsg(`Sesión "${copy.productionMetadata.title}" guardada junto a su cassette.`);
  };

  const handleLoadSession = async (sess: Tascam244Session) => {
    const matching = cassettes.find((c) => c.state.id === sess.cassetteId);
    onLoadFullSession(sess, matching);
    setStatusMsg(`Sesión "${sess.productionMetadata.title}" cargada.`);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="cas-sess-title"
      className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
    >
      <div className="w-full max-w-2xl rounded-[4px] bg-[#191c22] border border-white/15 p-5 shadow-2xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between pb-3 border-b border-white/10">
          <h2 id="cas-sess-title" className="text-base font-display font-bold text-stone-100">
            Cassettes y Sesiones
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="text-xs font-mono text-stone-400 hover:text-white cursor-pointer"
          >
            Cerrar
          </button>
        </div>

        {/* Independent Tabs */}
        <div className="mt-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1 bg-[#121418] p-1 rounded-[3px] border border-white/10">
            <button
              type="button"
              onClick={() => setTab('cassettes')}
              className={`px-3 py-1.5 text-xs font-medium rounded-[2px] cursor-pointer ${
                tab === 'cassettes' ? 'bg-amber-500 text-[#14161a] font-bold' : 'text-stone-300'
              }`}
            >
              Biblioteca de Cassettes
            </button>
            <button
              type="button"
              onClick={() => setTab('sessions')}
              className={`px-3 py-1.5 text-xs font-medium rounded-[2px] cursor-pointer ${
                tab === 'sessions' ? 'bg-amber-500 text-[#14161a] font-bold' : 'text-stone-300'
              }`}
            >
              Sesiones de Producción
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              onResetToDemo();
              setStatusMsg('Cassette Demo 1982 (TDK SA C-60) cargado.');
            }}
            className="px-3 py-1.5 text-xs font-mono bg-[#252a34] text-stone-200 rounded-[3px] hover:bg-[#313845] cursor-pointer"
          >
            Restaurar Demo 1982
          </button>
        </div>

        {tab === 'cassettes' ? (
          <div className="mt-4 flex flex-col gap-4">
            {/* Active Cassette Actions */}
            <div className="p-3 rounded-[3px] bg-[#13151a] border border-white/10 flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-xs font-semibold text-stone-100">
                  En bandeja: {currentCassette.shellState.label}
                </div>
                <div className="text-[11px] font-mono text-stone-400">
                  {currentCassette.formulationId.toUpperCase()} · {currentCassette.lengthCode} · {hardwareConfig.identity.shortName} (4 pistas unidireccional)
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleSaveCurrentCassette}
                  className="px-3 py-1.5 text-xs font-bold bg-emerald-700 text-white rounded-[2px] hover:bg-emerald-600 cursor-pointer"
                >
                  Guardar en Biblioteca
                </button>
                <button
                  type="button"
                  onClick={() =>
                    triggerDownload(
                      `${currentCassette.id}.t244-cassette.json`,
                      exportCurrentCassetteJson()
                    )
                  }
                  className="px-3 py-1.5 text-xs font-mono bg-[#262b35] text-stone-200 rounded-[2px] hover:bg-[#323845] cursor-pointer"
                >
                  Exportar .json
                </button>
                <input
                  ref={cassetteImportRef}
                  type="file"
                  accept=".json"
                  className="hidden"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    try {
                      const bundle = parsePortableCassettePackage(await file.text());
                      const res = onInsertCassetteBundle(bundle);
                      setStatusMsg(
                        res.ok
                          ? `Cassette "${bundle.state.shellState.label}" insertado.`
                          : res.error ?? 'Formato incompatible.'
                      );
                    } catch (err) {
                      setStatusMsg(err instanceof Error ? err.message : 'Error al importar cassette.');
                    }
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  onClick={() => cassetteImportRef.current?.click()}
                  className="px-3 py-1.5 text-xs font-mono bg-[#262b35] text-stone-200 rounded-[2px] hover:bg-[#323845] cursor-pointer"
                >
                  Importar .json
                </button>
              </div>
            </div>

            {/* Insert Blank CrO2 Cassette */}
            <div className="p-3 rounded-[3px] bg-[#13151a] border border-white/10">
              <div className="text-xs font-display font-bold text-stone-200 mb-2">
                Insertar Cassette Virgen CrO₂ (Type II)
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-end">
                <label className="sm:col-span-2 text-[11px] font-mono text-stone-400">
                  Etiqueta
                  <input
                    type="text"
                    value={newLabel}
                    onChange={(e) => setNewLabel(e.target.value)}
                    className="mt-1 w-full px-2 py-1.5 text-xs bg-[#0d0f13] text-stone-100 border border-white/15 rounded-[2px]"
                  />
                </label>
                <label className="text-[11px] font-mono text-stone-400">
                  Formulación
                  <select
                    value={newFormulation}
                    onChange={(e) => setNewFormulation(e.target.value as 'tdk-sa' | 'maxell-udxl-ii')}
                    className="mt-1 w-full px-2 py-1.5 text-xs bg-[#0d0f13] text-stone-100 border border-white/15 rounded-[2px]"
                  >
                    <option value="tdk-sa">TDK SA</option>
                    <option value="maxell-udxl-ii">Maxell UDXL-II</option>
                  </select>
                </label>
                <label className="text-[11px] font-mono text-stone-400">
                  Duración
                  <select
                    value={newLength}
                    onChange={(e) => setNewLength(e.target.value as CassetteLengthCode)}
                    className="mt-1 w-full px-2 py-1.5 text-xs bg-[#0d0f13] text-stone-100 border border-white/15 rounded-[2px]"
                  >
                    {Math.abs(hardwareConfig.tapeSpeed.nominalSpeedIps - 1.875) < 0.05 ? (
                      <>
                        <option value="C-60">C-60 (30 min @ 1⅞ ips)</option>
                        <option value="C-90">C-90 (45 min @ 1⅞ ips)</option>
                      </>
                    ) : (
                      <>
                        <option value="C-60">C-60 (15 min @ 3¾ ips)</option>
                        <option value="C-90">C-90 (22.5 min @ 3¾ ips)</option>
                      </>
                    )}
                  </select>
                </label>
              </div>
              <button
                type="button"
                onClick={() => {
                  onInsertNewBlankCassette({
                    label: newLabel.trim() || 'Cinta Virgen CrO₂',
                    formulationId: newFormulation,
                    lengthCode: newLength,
                  });
                  setStatusMsg(`Cassette virgen "${newLabel}" insertado.`);
                }}
                className="mt-2.5 px-3 py-1.5 text-xs font-bold bg-amber-500 text-[#14161a] rounded-[2px] hover:bg-amber-400 cursor-pointer"
              >
                Insertar Cassette Virgen
              </button>
            </div>

            {/* Saved Cassettes List */}
            <div>
              <div className="text-xs font-display font-bold text-stone-300 mb-2">
                Cassettes Guardados ({cassettes.length})
              </div>
              {cassettes.length === 0 ? (
                <p className="text-xs text-stone-400">No hay cassettes guardados en IndexedDB aún.</p>
              ) : (
                <div className="flex flex-col gap-2">
                  {cassettes.map((c) => (
                    <div
                      key={c.state.id}
                      className="p-2.5 rounded-[3px] bg-[#13151a] border border-white/10 flex items-center justify-between gap-2"
                    >
                      <div>
                        <div className="text-xs font-semibold text-stone-100">{c.state.shellState.label}</div>
                        <div className="text-[11px] font-mono text-stone-400 tabular-nums">
                          {c.state.formulationId.toUpperCase()} · {c.state.lengthCode} · {c.chunks.length} bloques de cinta
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            const res = onInsertCassetteBundle(c);
                            setStatusMsg(res.ok ? `Cassette "${c.state.shellState.label}" insertado.` : res.error ?? 'Error');
                          }}
                          className="px-2.5 py-1 text-xs font-mono font-bold bg-[#28303d] text-amber-300 rounded-[2px] hover:bg-[#343e4e] cursor-pointer"
                        >
                          Insertar
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            await deleteCassetteFromLibrary(c.state.id);
                            await refreshLists();
                          }}
                          className="px-2 py-1 text-xs font-mono text-red-400 hover:text-red-300 cursor-pointer"
                        >
                          Borrar
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="mt-4 flex flex-col gap-4">
            <div className="p-3 rounded-[3px] bg-[#13151a] border border-white/10 flex flex-wrap items-end justify-between gap-2">
              <label className="flex-1 min-w-[200px] text-[11px] font-mono text-stone-400">
                Nombre de la sesión
                <input
                  type="text"
                  value={sessionTitle}
                  onChange={(e) => setSessionTitle(e.target.value)}
                  className="mt-1 w-full px-2.5 py-1.5 text-xs bg-[#0d0f13] text-stone-100 border border-white/15 rounded-[2px]"
                />
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleSaveCurrentSession}
                  className="px-3 py-1.5 text-xs font-bold bg-emerald-700 text-white rounded-[2px] hover:bg-emerald-600 cursor-pointer"
                >
                  Guardar Sesión
                </button>
                <button
                  type="button"
                  onClick={() =>
                    triggerDownload(
                      `${currentSession.id}.t244-session.json`,
                      exportPortableSessionPackage(currentSession, getCurrentCassetteBundle())
                    )
                  }
                  className="px-3 py-1.5 text-xs font-mono bg-[#262b35] text-stone-200 rounded-[2px] hover:bg-[#323845] cursor-pointer"
                >
                  Exportar Sesión .json
                </button>
                <input
                  ref={sessionImportRef}
                  type="file"
                  accept=".json"
                  className="hidden"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    try {
                      const pkg = parsePortableSessionPackage(await file.text());
                      onLoadFullSession(pkg.session, pkg.cassette);
                      setStatusMsg(`Sesión "${pkg.session.productionMetadata.title}" importada.`);
                    } catch (err) {
                      setStatusMsg(err instanceof Error ? err.message : 'Error al importar sesión.');
                    }
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  onClick={() => sessionImportRef.current?.click()}
                  className="px-3 py-1.5 text-xs font-mono bg-[#262b35] text-stone-200 rounded-[2px] hover:bg-[#323845] cursor-pointer"
                >
                  Importar Sesión
                </button>
              </div>
            </div>

            <div>
              <div className="text-xs font-display font-bold text-stone-300 mb-2">
                Sesiones Guardadas ({sessions.length})
              </div>
              {sessions.length === 0 ? (
                <p className="text-xs text-stone-400">No hay sesiones guardadas todavía.</p>
              ) : (
                <div className="flex flex-col gap-2">
                  {sessions.map((s) => (
                    <div
                      key={s.id}
                      className="p-2.5 rounded-[3px] bg-[#13151a] border border-white/10 flex items-center justify-between gap-2"
                    >
                      <div>
                        <div className="text-xs font-semibold text-stone-100">{s.productionMetadata.title}</div>
                        <div className="text-[11px] font-mono text-stone-400 tabular-nums">
                          {(s.machineId ?? 'tascam-244').toUpperCase()} · Modo {s.recordingMode.toUpperCase()} · {s.history.length} ops
                          {s.universalRouting
                            ? ` · Ruteo: ${s.universalRouting.buses.length} buses, ${s.universalRouting.returns.length} rtn, ${s.universalRouting.processorSlots.length} FX`
                            : ''}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleLoadSession(s)}
                          className="px-2.5 py-1 text-xs font-mono font-bold bg-[#28303d] text-amber-300 rounded-[2px] hover:bg-[#343e4e] cursor-pointer"
                        >
                          Cargar
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            await deleteSessionFromDb(s.id);
                            await refreshLists();
                          }}
                          className="px-2 py-1 text-xs font-mono text-red-400 hover:text-red-300 cursor-pointer"
                        >
                          Borrar
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {statusMsg && (
          <p className="mt-4 text-xs font-mono text-amber-300 bg-[#121418] px-3 py-2 rounded-[3px] border border-white/10">
            {statusMsg}
          </p>
        )}
      </div>
    </div>
  );
};
