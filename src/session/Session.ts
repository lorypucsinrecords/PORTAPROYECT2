import { ImmutableSourceAssetMetadata, PROJECT_SAMPLE_RATE } from '../audio/AudioStandard';
import { MachineId, MonitoringMode, RecordingMode } from '../machines/Machine';
import { DEFAULT_MACHINE_ID, resolveMachineHardwareConfig } from '../machines/MachineRegistry';
import { createDefaultUniversalRoutingConfig } from '../routing/UniversalRoutingEngine';
import { UniversalRoutingGraphConfig } from '../routing/UniversalRoutingTypes';
import { createInitialTrackStates, TrackState } from './Track';

export type TransportStateName =
  | 'STOP'
  | 'PLAY'
  | 'RECORD'
  | 'RECORD_READY'
  | 'RECORD_PAUSE'
  | 'PAUSE'
  | 'FAST_FORWARD'
  | 'REWIND'
  | 'ZERO_RETURN'
  | 'STARTING'
  | 'DECELERATING'
  | 'BRAKING'
  | 'SETTLING';

export interface TransportSnapshot {
  state: TransportStateName;
  positionMeters: number;
  linearVelocityMetersPerSec: number;
  headEngagement: number; // 0..1 from DC control motor
  pitchFraction: number; // -0.15..+0.15
  zeroReferenceMeters: number;
}

export interface ChannelMixerState {
  id: 1 | 2 | 3 | 4;
  inputSelect: 'mic-line' | 'off' | 'tape';
  trimDb: number; // 0..50 dB range
  eqLowMidFreqHz: number; // 62..1500
  eqLowMidGainDb: number; // -15..+15
  eqMidHighFreqHz: number; // 1000..8000
  eqMidHighGainDb: number; // -15..+15
  auxMode: 'pre' | 'off' | 'post';
  auxGain: number; // 0..1
  auxPan: number; // -1..+1
  fader: number; // 0..1
  pan: number; // -1..+1
  busLAssign: 'off' | 1 | 3;
  busRAssign: 'off' | 2 | 4;
  tapeCueGain: number; // 0..1
  tapeCuePan: number; // -1..+1
}

export interface MixerState {
  channels: [ChannelMixerState, ChannelMixerState, ChannelMixerState, ChannelMixerState];
  masterFader: number;
  dbxGlobalEnabled: boolean;
}

export interface SessionOperation {
  id: string;
  timestampIso: string;
  type: 'record' | 'punch-in' | 'bounce' | 'four-ch-rec' | 'insert-cassette' | 'export-mixdown';
  detail: string;
}

export interface Tascam244Session {
  id: string;
  machineId: MachineId;
  cassetteId: string;
  sampleRate: number;
  tracks: [TrackState, TrackState, TrackState, TrackState];
  mixer: MixerState;
  transport: TransportSnapshot;
  recordingMode: RecordingMode;
  monitoringMode: MonitoringMode;
  universalRouting?: UniversalRoutingGraphConfig;
  sourceAssets?: Record<string, ImmutableSourceAssetMetadata>;
  history: SessionOperation[];
  productionMetadata: {
    title: string;
    notes: string;
    createdAtIso: string;
    updatedAtIso: string;
  };
}

export function createInitialSessionForMachine(params: {
  id: string;
  cassetteId: string;
  machineId?: MachineId;
  sampleRate?: number;
  title?: string;
}): Tascam244Session {
  const resolved = resolveMachineHardwareConfig(params.machineId);
  const hw = resolved.hardwareConfig;

  const isShelvingEq = hw.equalizer.topology === 'two-band-shelving';
  const defaultLowHz = isShelvingEq
    ? hw.equalizer.lowShelfCornerHz?.value ?? 100
    : 250;
  const defaultHighHz = isShelvingEq
    ? hw.equalizer.highShelfCornerHz?.value ?? 10000
    : 3000;

  const makeChannel = (id: 1 | 2 | 3 | 4): ChannelMixerState => ({
    id,
    inputSelect: 'tape',
    trimDb: 0,
    eqLowMidFreqHz: defaultLowHz,
    eqLowMidGainDb: 0,
    eqMidHighFreqHz: defaultHighHz,
    eqMidHighGainDb: 0,
    auxMode: 'off',
    auxGain: 0,
    auxPan: 0,
    fader: 0.7,
    pan: 0,
    busLAssign: 'off',
    busRAssign: 'off',
    tapeCueGain: 0.7,
    tapeCuePan: 0,
  });

  const now = new Date().toISOString();
  const effectiveMachineId: MachineId = params.machineId
    ? resolved.resolvedMachineId
    : hw.identity.machineId;

  return {
    id: params.id,
    machineId: effectiveMachineId,
    cassetteId: params.cassetteId,
    sampleRate: params.sampleRate ?? PROJECT_SAMPLE_RATE,
    tracks: createInitialTrackStates(),
    mixer: {
      channels: [makeChannel(1), makeChannel(2), makeChannel(3), makeChannel(4)],
      masterFader: 0.72,
      dbxGlobalEnabled:
        hw.noiseReduction.system === 'dbx-type-ii' && hw.noiseReduction.enabledByDefault,
    },
    transport: {
      state: 'STOP',
      positionMeters: 0,
      linearVelocityMetersPerSec: 0,
      headEngagement: 0,
      pitchFraction: 0,
      zeroReferenceMeters: 0,
    },
    recordingMode: hw.recording.defaultMode,
    monitoringMode: 'remix',
    universalRouting: createDefaultUniversalRoutingConfig(hw.capabilities),
    sourceAssets: {},
    history: [],
    productionMetadata: {
      title: params.title ?? `Sesión ${hw.identity.shortName}`,
      notes: '',
      createdAtIso: now,
      updatedAtIso: now,
    },
  };
}

export function normalizeLoadedSession(
  rawSession: Omit<Tascam244Session, 'machineId'> & { machineId?: MachineId | null }
): Tascam244Session {
  const cloned = JSON.parse(JSON.stringify(rawSession)) as Tascam244Session & {
    machineId?: MachineId | null;
  };
  const requestedId =
    typeof cloned.machineId === 'string' && cloned.machineId.trim().length > 0
      ? cloned.machineId.trim()
      : DEFAULT_MACHINE_ID;
  const resolved = resolveMachineHardwareConfig(requestedId);
  const hw = resolved.hardwareConfig;

  const validMode = hw.recording.supportedModes.includes(cloned.recordingMode)
    ? cloned.recordingMode
    : hw.recording.defaultMode;
  const validDbx =
    hw.noiseReduction.system === 'dbx-type-ii'
      ? hw.noiseReduction.switchable
        ? Boolean(cloned.mixer?.dbxGlobalEnabled)
        : hw.noiseReduction.enabledByDefault
      : false;

  return {
    ...cloned,
    machineId: requestedId,
    sampleRate: cloned.sampleRate || PROJECT_SAMPLE_RATE,
    recordingMode: validMode,
    mixer: {
      ...cloned.mixer,
      dbxGlobalEnabled: validDbx,
    },
    universalRouting:
      cloned.universalRouting ??
      createDefaultUniversalRoutingConfig(hw.capabilities),
  };
}

export function createInitialTascam244Session(params: {
  id: string;
  cassetteId: string;
  sampleRate?: number;
  title?: string;
}): Tascam244Session {
  return createInitialSessionForMachine({
    ...params,
    machineId: DEFAULT_MACHINE_ID,
    title: params.title ?? 'Sesión TASCAM 244',
  });
}
