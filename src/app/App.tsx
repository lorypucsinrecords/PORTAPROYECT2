import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AudioEngine, EngineUiSnapshot } from '../engine/AudioEngine';
import { MachineId } from '../machines/Machine';
import { listRegisteredMachines } from '../machines/MachineRegistry';
import { ChannelMixerState } from '../session/Session';
import { CassetteBay244 } from '../ui/cassette/CassetteBay244';
import { BounceDialog } from '../ui/dialogs/BounceDialog';
import { CassetteSessionDialog } from '../ui/dialogs/CassetteSessionDialog';
import { ConfirmFourChEraseModal } from '../ui/dialogs/ConfirmFourChEraseModal';
import { MixdownDialog } from '../ui/dialogs/MixdownDialog';
import { TechnicalAuditDialog } from '../ui/dialogs/TechnicalAuditDialog';
import { UniversalRoutingDialog } from '../ui/dialogs/UniversalRoutingDialog';
import { MeterBridge244 } from '../ui/meters/MeterBridge244';
import { ChannelStrip244 } from '../ui/mixer/ChannelStrip244';
import { MasterCuePanel244 } from '../ui/mixer/MasterCuePanel244';
import { TransportPanel244 } from '../ui/transport/TransportPanel244';

type MobileModuleTab = 'mixer' | 'transport' | 'master';

export const App: React.FC = () => {
  const engineRef = useRef<AudioEngine | null>(null);
  if (!engineRef.current) {
    engineRef.current = new AudioEngine();
  }
  const engine = engineRef.current;

  const [snapshot, setSnapshot] = useState<EngineUiSnapshot>(() => engine.getSnapshot());
  const [mobileTab, setMobileTab] = useState<MobileModuleTab>('mixer');
  const [recordingError, setRecordingError] = useState<string | null>(null);

  const [confirmEraseState, setConfirmEraseState] = useState<{
    open: boolean;
    message: string;
    pendingAction: 'record' | 'ready' | 'punch';
  }>({ open: false, message: '', pendingAction: 'record' });

  const [openDialog, setOpenDialog] = useState<
    null | 'cassettes' | 'bounce' | 'mixdown' | 'audit' | 'routing'
  >(null);

  const refreshSnapshot = useCallback(() => {
    setSnapshot(engine.getSnapshot());
  }, [engine]);

  // Continuous 60fps UI telemetry refresh when audio context / transport is active
  useEffect(() => {
    let rafId = 0;
    let lastUiTick = 0;

    const loop = (ts: number) => {
      const s = engine.getSnapshot();
      const tState = s.session.transport.state;
      const anyMeterActive =
        s.telemetry.masterLevelL > 0.004 ||
        s.telemetry.masterLevelR > 0.004 ||
        s.telemetry.trackLevels.some((v) => v > 0.004);

      if (tState !== 'STOP' || anyMeterActive) {
        if (ts - lastUiTick >= 32) {
          lastUiTick = ts;
          setSnapshot(s);
        }
      }
      rafId = requestAnimationFrame(loop);
    };

    rafId = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(rafId);
      engine.dispose();
    };
  }, [engine]);

  const handleRecordAction = useCallback(
    async (kind: 'record' | 'ready' | 'punch', destructiveConfirmed = false) => {
      setRecordingError(null);
      if (kind === 'ready') {
        const res = engine.pressRecordReady(destructiveConfirmed);
        if (!res.ok) {
          if (res.requiresDestructiveConfirmation && res.warningMessage) {
            setConfirmEraseState({
              open: true,
              message: res.warningMessage,
              pendingAction: 'ready',
            });
          } else {
            setRecordingError(res.errorMessage ?? 'No se pudo armar la grabación.');
          }
        }
        refreshSnapshot();
        return;
      }

      const res =
        kind === 'punch'
          ? await engine.togglePunchInOut(destructiveConfirmed)
          : await engine.startOrPunchInRecord(destructiveConfirmed);

      if (!res.ok) {
        if (res.requiresDestructiveConfirmation && res.warningMessage) {
          setConfirmEraseState({
            open: true,
            message: res.warningMessage,
            pendingAction: kind,
          });
        } else {
          setRecordingError(res.errorMessage ?? 'No se pudo iniciar la grabación.');
        }
      }
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  // Keyboard shortcut [P] + optional Web MIDI Sustain Pedal footswitch for Punch In/Out (Spec 15 & 16.2)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if (e.code === 'KeyP' && !e.repeat && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        void handleRecordAction('punch');
      }
    };
    window.addEventListener('keydown', onKeyDown);

    let midiAccessRef: MIDIAccess | null = null;
    if (typeof navigator !== 'undefined' && 'requestMIDIAccess' in navigator) {
      void navigator
        .requestMIDIAccess()
        .then((access) => {
          midiAccessRef = access;
          for (const input of access.inputs.values()) {
            input.onmidimessage = (ev: MIDIMessageEvent) => {
              const data = ev.data;
              if (!data || data.length < 3) return;
              const status = data[0] & 0xf0;
              const cc = data[1];
              const val = data[2];
              // CC64 sustain footswitch pressed
              if (status === 0xb0 && cc === 64 && val >= 64) {
                void handleRecordAction('punch');
              }
            };
          }
        })
        .catch(() => {
          // Web MIDI optional in browser
        });
    }

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (midiAccessRef) {
        for (const input of midiAccessRef.inputs.values()) {
          input.onmidimessage = null;
        }
      }
    };
  }, [handleRecordAction]);

  const { session, cassette, reelGeometry, telemetry, hardwareConfig } = snapshot;
  const availableMachines = listRegisteredMachines().filter((m) => m.implementationStatus === 'full-dsp');
  const activeMachineId = hardwareConfig.identity.machineId;

  const handleSelectMachine = useCallback(
    (targetId: MachineId) => {
      if (targetId === activeMachineId) return;
      engine.selectMachine(targetId);
      setRecordingError(null);
      refreshSnapshot();
    },
    [activeMachineId, engine, refreshSnapshot]
  );

  // Determine which tracks are currently armed by mixer routing
  const isTrackArmed = (trackIdx: number): boolean => {
    if (session.recordingMode === 'four-channel') {
      return trackIdx < snapshot.availablePhysicalInputs;
    }
    const targetTrackNum = trackIdx + 1;
    return session.mixer.channels.some(
      (c) => c.busLAssign === targetTrackNum || c.busRAssign === targetTrackNum
    );
  };

  return (
    <div className="min-h-screen bg-[#101114] text-stone-100 flex flex-col">
      {/* Top Bar Contract: 3 zones (wordmark + model switch, concise nav links, 1 primary CTA) */}
      <header className="border-b border-white/10 bg-[#14161a] px-4 sm:px-6 py-3 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <span className="font-display font-bold text-base sm:text-lg tracking-wider text-stone-100 whitespace-nowrap shrink-0">
            {hardwareConfig.identity.displayName.toUpperCase()} PORTASTUDIO
          </span>
          <div
            role="group"
            aria-label="Selector de modelo de portaestudio"
            className="hidden sm:flex items-center bg-[#0d0f13] p-0.5 rounded-[3px] border border-white/15 shrink-0"
          >
            {availableMachines.map((m) => {
              const active = m.machineId === activeMachineId;
              return (
                <button
                  key={m.machineId}
                  type="button"
                  aria-pressed={active}
                  onClick={() => handleSelectMachine(m.machineId)}
                  className={`px-2.5 py-1 text-[10.5px] font-display font-bold tracking-wider rounded-[2px] transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-amber-500 text-[#14161a]'
                      : 'text-stone-400 hover:text-stone-100'
                  }`}
                >
                  {m.displayName.toUpperCase()}
                </button>
              );
            })}
          </div>
        </div>

        <nav className="hidden md:flex items-center gap-5 text-xs font-medium text-stone-300">
          <button
            type="button"
            onClick={() => setOpenDialog('cassettes')}
            className="hover:text-white hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Cassettes y Sesiones
          </button>
          <button
            type="button"
            onClick={() => setOpenDialog('bounce')}
            className="hover:text-white hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Bounce
          </button>
          <button
            type="button"
            onClick={() => setOpenDialog('mixdown')}
            className="hover:text-white hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Soporte Externo
          </button>
          <button
            type="button"
            onClick={() => setOpenDialog('routing')}
            className="hover:text-white hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Ruteo y FX
          </button>
          <button
            type="button"
            onClick={() => setOpenDialog('audit')}
            className="hover:text-white hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Cinta y Parámetros
          </button>
        </nav>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setOpenDialog('mixdown')}
            className="px-4 py-2 text-xs font-display font-bold bg-amber-500 text-[#14161a] rounded-[3px] hover:bg-amber-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Exportar Mixdown
          </button>
        </div>
      </header>

      {/* Mobile secondary navigation bar & Machine Switcher */}
      <div className="md:hidden border-b border-white/10 bg-[#17191e] px-3 py-2 flex items-center justify-between gap-2 overflow-x-auto">
        <div
          role="group"
          aria-label="Selector de modelo móvil"
          className="sm:hidden flex items-center bg-[#0d0f13] p-0.5 rounded-[3px] border border-white/15 shrink-0"
        >
          {availableMachines.map((m) => {
            const active = m.machineId === activeMachineId;
            return (
              <button
                key={m.machineId}
                type="button"
                aria-pressed={active}
                onClick={() => handleSelectMachine(m.machineId)}
                className={`px-2 py-0.5 text-[10px] font-display font-bold rounded-[2px] whitespace-nowrap cursor-pointer ${
                  active ? 'bg-amber-500 text-[#14161a]' : 'text-stone-400'
                }`}
              >
                {m.displayName}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          onClick={() => setOpenDialog('cassettes')}
          className="text-[11px] font-medium text-stone-300 whitespace-nowrap"
        >
          Cassettes
        </button>
        <button
          type="button"
          onClick={() => setOpenDialog('bounce')}
          className="text-[11px] font-medium text-stone-300 whitespace-nowrap"
        >
          Bounce
        </button>
        <button
          type="button"
          onClick={() => setOpenDialog('routing')}
          className="text-[11px] font-medium text-amber-300 whitespace-nowrap"
        >
          Ruteo y FX
        </button>
        <button
          type="button"
          onClick={() => setOpenDialog('audit')}
          className="text-[11px] font-medium text-stone-300 whitespace-nowrap"
        >
          Cinta
        </button>
      </div>

      <div className="lg:hidden px-3 pt-3">
        <div className="grid grid-cols-3 gap-1 p-1 bg-[#181b20] rounded-[4px] border border-white/10">
          {(
            [
              { id: 'mixer', label: 'Mixer 1–4' },
              { id: 'transport', label: 'Cassette y Deck' },
              { id: 'master', label: 'Cue y Master' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setMobileTab(t.id)}
              className={`py-2 text-xs font-display font-bold rounded-[3px] whitespace-nowrap cursor-pointer ${
                mobileTab === t.id ? 'bg-amber-500 text-[#14161a]' : 'text-stone-300'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* Main Physical TASCAM 244 Chassis (Spec 16.1: Left Mixer + Upper/Lower Right Deck & Master) */}
      <main className="flex-1 w-full max-w-[1440px] mx-auto p-3 sm:p-4 flex items-stretch">
        <div className="w-full flex rounded-[6px] overflow-hidden border border-black/80 shadow-[0_24px_60px_rgba(0,0,0,0.65)] bg-[#191b20]">
          {/* Left Side Cheek */}
          <div className="hidden sm:block w-3 tascam-cheek border-r border-black/70 shrink-0" />

          {/* Console Interior */}
          <div className="flex-1 grid grid-cols-1 lg:grid-cols-[590px_1fr] min-w-0">
            {/* LEFT ZONE: Brushed Aluminum 4-Channel Mixer */}
            <div
              className={`tascam-aluminum border-b lg:border-b-0 lg:border-r border-[#121418] overflow-x-auto ${
                mobileTab === 'mixer' ? 'block' : 'hidden lg:block'
              }`}
            >
              <div className="px-3 py-1.5 bg-[#20232a] border-b border-black/50 flex items-center justify-between gap-2 text-[10px] font-mono text-stone-300">
                <span>SECCIÓN DE MEZCLA · 4 CANALES</span>
                <span className="text-amber-300 whitespace-nowrap">
                  {hardwareConfig.equalizer.topology === 'two-band-shelving'
                    ? 'BAXANDALL ±10dB · DOLBY B'
                    : 'PARAMÉTRICO ±15dB · DBX II'}
                  {' · '}
                  {session.recordingMode === 'sync' ? 'SYNC (BUS L/R)' : '4 CH REC'}
                </span>
              </div>

              <div className="grid grid-cols-4 min-w-[576px]">
                {session.mixer.channels.map((ch, idx) => (
                  <ChannelStrip244
                    key={ch.id}
                    channelIndex={idx}
                    state={ch}
                    allChannels={session.mixer.channels}
                    recordingMode={session.recordingMode}
                    availablePhysicalInputs={snapshot.availablePhysicalInputs}
                    accessInsert={snapshot.accessInserts[idx]}
                    overloadLedLit={telemetry.channelOverloadLeds[idx]}
                    isArmedForRec={isTrackArmed(idx)}
                    isActivelyRecording={
                      session.transport.state === 'RECORD' && isTrackArmed(idx)
                    }
                    hasRecordedAudio={session.tracks[idx].recordings.length > 0}
                    hardwareConfig={hardwareConfig}
                    onChange={(next: ChannelMixerState) => {
                      engine.updateChannel(idx, next);
                      refreshSnapshot();
                    }}
                    onAccessInsertChange={(ins) => {
                      engine.setChannelAccessInsert(idx, ins);
                      refreshSnapshot();
                    }}
                    onImportAudioFile={async (file) => {
                      await engine.importAudioFileToTrack(idx as 0 | 1 | 2 | 3, file);
                      refreshSnapshot();
                    }}
                  />
                ))}
              </div>
            </div>

            {/* RIGHT ZONE: Upper Meter Bridge & Cassette Deck + Lower Transport & Master/Cue */}
            <div className="p-3 flex flex-col gap-3 bg-[#17191e]">
              {/* Upper-Right: Meter Bridge + Cassette Well */}
              <div
                className={`flex flex-col gap-3 ${
                  mobileTab === 'transport' ? 'flex' : 'hidden lg:flex'
                }`}
              >
                <MeterBridge244
                  telemetry={telemetry}
                  dbxEnabled={session.mixer.dbxGlobalEnabled}
                  recordingMode={session.recordingMode}
                  externalSourceMode={snapshot.externalSourceMode}
                  micConnected={snapshot.micConnected}
                  availablePhysicalInputs={snapshot.availablePhysicalInputs}
                  hardwareConfig={hardwareConfig}
                  onToggleDbx={(enabled) => {
                    engine.setDbxEnabled(enabled);
                    refreshSnapshot();
                  }}
                  onChangeRecordingMode={(mode) => {
                    engine.setRecordingMode(mode);
                    setRecordingError(null);
                    refreshSnapshot();
                  }}
                  onConnectMicrophone={async () => {
                    const res = await engine.connectMicrophone();
                    if (!res.ok && res.error) {
                      setRecordingError(res.error);
                    }
                    refreshSnapshot();
                  }}
                  onSetSourceMode={async (mode) => {
                    await engine.setExternalSourceMode(mode);
                    refreshSnapshot();
                  }}
                  onSetPhysicalInputs={(count) => {
                    engine.setAvailablePhysicalInputs(count);
                    refreshSnapshot();
                  }}
                  onTriggerSynthNote={async (freq) => {
                    await engine.triggerTestSynthNote(freq, 0.45);
                  }}
                />

                <CassetteBay244
                  cassette={cassette}
                  transport={session.transport}
                  reelGeometry={reelGeometry}
                  tracks={session.tracks}
                  hardwareConfig={hardwareConfig}
                  onResetCounter={() => {
                    engine.resetZeroCounter();
                    refreshSnapshot();
                  }}
                  onZeroReturn={() => {
                    engine.zeroReturn();
                    refreshSnapshot();
                  }}
                  onChangePitch={(frac) => {
                    engine.setPitch(frac);
                    refreshSnapshot();
                  }}
                  onChangeFormulation={(formId) => {
                    engine.setCassetteFormulation(formId);
                    refreshSnapshot();
                  }}
                />
              </div>

              {/* Lower-Right: 13-State Transport + Tape Cue / Monitor / Master */}
              <div
                className={`flex flex-col gap-3 ${
                  mobileTab === 'transport' ? 'flex' : 'hidden lg:flex'
                }`}
              >
                <TransportPanel244
                  transport={session.transport}
                  pedalArmed={snapshot.pedalArmed}
                  recordingError={recordingError}
                  onPlay={async () => {
                    setRecordingError(null);
                    await engine.play();
                    refreshSnapshot();
                  }}
                  onStop={() => {
                    setRecordingError(null);
                    engine.stop();
                    refreshSnapshot();
                  }}
                  onPause={() => {
                    engine.pause();
                    refreshSnapshot();
                  }}
                  onRewind={() => {
                    engine.rewind();
                    refreshSnapshot();
                  }}
                  onFastForward={() => {
                    engine.fastForward();
                    refreshSnapshot();
                  }}
                  onRecordReady={() => {
                    void handleRecordAction('ready');
                  }}
                  onRecordOrPunchIn={() => {
                    const kind = session.transport.state === 'RECORD' || session.transport.state === 'PLAY' ? 'punch' : 'record';
                    void handleRecordAction(kind);
                  }}
                />
              </div>

              <div className={mobileTab === 'master' ? 'block' : 'hidden lg:block'}>
                <MasterCuePanel244
                  channels={session.mixer.channels}
                  monitoringMode={session.monitoringMode}
                  masterFader={session.mixer.masterFader}
                  auxReturnGain={snapshot.auxReturnGain}
                  auxLoopback={snapshot.auxLoopback}
                  phonesLevel={snapshot.phonesLevel}
                  hardwareConfig={hardwareConfig}
                  onUpdateChannelCue={(idx, patch) => {
                    engine.updateChannel(idx, { ...session.mixer.channels[idx], ...patch });
                    refreshSnapshot();
                  }}
                  onChangeMonitoringMode={(mode) => {
                    engine.setMonitoringMode(mode);
                    refreshSnapshot();
                  }}
                  onChangeMasterFader={(val) => {
                    engine.setMasterFader(val);
                    refreshSnapshot();
                  }}
                  onChangeAuxReturnGain={(val) => {
                    engine.setAuxReturnGain(val);
                    refreshSnapshot();
                  }}
                  onToggleAuxLoopback={(enabled) => {
                    engine.setAuxLoopback(enabled);
                    refreshSnapshot();
                  }}
                  onChangePhonesLevel={(val) => {
                    engine.setPhonesLevel(val);
                    refreshSnapshot();
                  }}
                />
              </div>
            </div>
          </div>

          {/* Right Side Cheek */}
          <div className="hidden sm:block w-3 tascam-cheek border-l border-black/70 shrink-0" />
        </div>
      </main>

      {/* Modals & Secondary Studio Workflows */}
      <ConfirmFourChEraseModal
        open={confirmEraseState.open}
        message={confirmEraseState.message}
        onCancel={() => setConfirmEraseState((prev) => ({ ...prev, open: false }))}
        onConfirmEraseAndRecord={() => {
          const action = confirmEraseState.pendingAction;
          setConfirmEraseState((prev) => ({ ...prev, open: false }));
          void handleRecordAction(action, true);
        }}
      />

      <BounceDialog
        open={openDialog === 'bounce'}
        tracks={session.tracks}
        recordingMode={session.recordingMode}
        history={session.history}
        hardwareConfig={hardwareConfig}
        onClose={() => setOpenDialog(null)}
        onExecuteBounce={(sources, target) => {
          const res = engine.bounceTracks(sources, target);
          refreshSnapshot();
          return res;
        }}
      />

      <MixdownDialog
        open={openDialog === 'mixdown'}
        hardwareConfig={hardwareConfig}
        onClose={() => setOpenDialog(null)}
        onRenderMixdown={(deviceUsed) => {
          const res = engine.renderStereoMixdown(deviceUsed);
          refreshSnapshot();
          return res;
        }}
        onReRecordExternalToTracks={(support, pair) => {
          const res = engine.importExternalMixdownToTrackPair(support, pair);
          refreshSnapshot();
          return res;
        }}
      />

      <CassetteSessionDialog
        open={openDialog === 'cassettes'}
        currentSession={session}
        currentCassette={cassette}
        hardwareConfig={hardwareConfig}
        getCurrentCassetteBundle={() => engine.getCassetteBundle()}
        exportCurrentCassetteJson={() => engine.exportPortableCassetteJson()}
        onClose={() => setOpenDialog(null)}
        onInsertNewBlankCassette={(params) => {
          engine.insertNewBlankCassette(params);
          refreshSnapshot();
        }}
        onInsertCassetteBundle={(bundle) => {
          const res = engine.insertCassetteBundle(bundle);
          refreshSnapshot();
          return res;
        }}
        onLoadFullSession={(sess, bundle) => {
          engine.loadFullSession(sess, bundle);
          refreshSnapshot();
        }}
        onResetToDemo={() => {
          engine.resetToDemoCassette();
          refreshSnapshot();
        }}
      />

      <TechnicalAuditDialog
        open={openDialog === 'audit'}
        cassette={cassette}
        currentPositionMeters={session.transport.positionMeters}
        hardwareConfig={snapshot.hardwareConfig}
        onClose={() => setOpenDialog(null)}
        onSimulateStorageAging={(years, tempC, humidityPct) => {
          const res = engine.simulateStorageAging(years, tempC, humidityPct);
          refreshSnapshot();
          return res;
        }}
        onAddPhysicalDefect={(params) => {
          engine.addPhysicalDefectAtCurrentPosition(params);
          refreshSnapshot();
        }}
        onRemovePhysicalDefect={(id) => {
          engine.removePhysicalDefect(id);
          refreshSnapshot();
        }}
      />

      <UniversalRoutingDialog
        open={openDialog === 'routing'}
        routing={snapshot.universalRouting}
        machineProfile={snapshot.machineProfile}
        telemetry={telemetry}
        channels={session.mixer.channels}
        recordingMode={session.recordingMode}
        onClose={() => setOpenDialog(null)}
        onChangeRouting={(next) => {
          engine.updateUniversalRouting(next);
          refreshSnapshot();
        }}
        onUpdateSlotParams={(slotId, params, bypassed) => {
          engine.updateUniversalSlotParams(slotId, params, bypassed);
          refreshSnapshot();
        }}
        onUpdateConnectionParams={(connId, patch) => {
          engine.updateUniversalConnectionParams(connId, patch);
          refreshSnapshot();
        }}
        onUpdateReturnState={(retId, patch) => {
          engine.updateUniversalReturnState(retId, patch);
          refreshSnapshot();
        }}
        onResetRouting={() => {
          engine.resetUniversalRouting();
          refreshSnapshot();
        }}
      />
    </div>
  );
};

export default App;
