import type { CassetteFormatId, CassetteFormatSpec, CassetteLengthCode } from '../cassette/CassetteFormat';
import type { TapeFormulationId } from '../dsp/tape/TapeProfiles';
import type { ChannelMixerState } from '../session/Session';
import type {
  CalibratedParam,
  MachineBusDescriptor,
  MachineCapabilityProfile,
  MachineId,
  MachineInsertionPointDescriptor,
  RecordingMode,
} from './Machine';
import type { RoutingValidationResult } from './tascam244/Tascam244Routing';

export type MachineImplementationStatus = 'full-dsp' | 'capability-profile-only';

export type EqualizerTopology = 'two-band-parametric' | 'two-band-shelving';

export type NoiseReductionSystemType = 'dbx-type-ii' | 'dolby-b' | 'none';

export type RoutingResolutionFn = (
  mode: RecordingMode,
  channels: readonly [ChannelMixerState, ChannelMixerState, ChannelMixerState, ChannelMixerState],
  availablePhysicalInputs: number
) => RoutingValidationResult;

export interface MachineIdentityConfig {
  readonly machineId: MachineId;
  readonly displayName: string;
  readonly shortName: string;
  readonly manufacturer: string;
  readonly releaseYear: number;
  readonly implementationStatus: MachineImplementationStatus;
}

export interface TapeSpeedHardwareConfig {
  readonly nominalSpeedIps: number;
  readonly nominalSpeedCmPerSec: number;
  readonly nominalSpeedMetersPerSec: number;
}

export interface CassetteHardwareConfig {
  readonly supportedFormats: readonly CassetteFormatId[];
  readonly defaultFormatSpec: CassetteFormatSpec;
  readonly supportedLengths: readonly CassetteLengthCode[];
  readonly defaultLengthCode: CassetteLengthCode;
  readonly recommendedFormulations: readonly TapeFormulationId[];
}

export interface TransportHardwareConfig {
  readonly nominalSpeedIps: CalibratedParam<number>;
  readonly nominalSpeedCmPerSec: CalibratedParam<number>;
  readonly pitchRangeFraction: CalibratedParam<number>;
  readonly motorCount: CalibratedParam<number>;
  readonly wowFlutterPeakDinPercent: CalibratedParam<number>;
  readonly wowFlutterRmsJisPercent: CalibratedParam<number>;
  readonly standardSpeed1875Ips: CalibratedParam<number | null>;
  readonly capstanRampSeconds: CalibratedParam<number>;
  readonly shuttleMaxSpeedMultiplier: CalibratedParam<number>;
  readonly shuttleAccelMetersPerSec2: CalibratedParam<number>;
  readonly headActuationSeconds: CalibratedParam<number>;
}

export interface HeadHardwareConfig {
  readonly recPlayMaterial: CalibratedParam<string>;
  readonly eraseMaterial: CalibratedParam<string>;
  readonly tapeEqMicroseconds: CalibratedParam<number>;
  readonly effectiveGapMeters: CalibratedParam<number | null>;
  readonly eraseToRecGapMeters: CalibratedParam<number>;
  readonly crosstalkFloorDb: CalibratedParam<number>;
  readonly headBumpFreqHz?: CalibratedParam<number>;
  readonly headBumpGainDb?: CalibratedParam<number>;
}

export interface TapeStageHardwareConfig {
  readonly hfSplitterHz: CalibratedParam<number>;
  readonly playbackEqCornerHz: CalibratedParam<number>;
  readonly playbackEqShelfDb: CalibratedParam<number>;
  readonly solDriveScale: CalibratedParam<number>;
  readonly noiseScale: CalibratedParam<number>;
}

export interface BiasHardwareConfig {
  readonly oscillatorFrequencyHz: CalibratedParam<number | null>;
  readonly recommendedTapeType: CalibratedParam<string>;
}

export interface PreampHardwareConfig {
  readonly micNominalVolts: CalibratedParam<number>;
  readonly lineNominalVolts: CalibratedParam<number>;
  readonly maxInputVolts: CalibratedParam<number>;
  readonly trimRangeDb: CalibratedParam<number>;
  readonly overloadLedAboveNominalDb: CalibratedParam<number>;
}

export interface EqualizerHardwareConfig {
  readonly topology?: EqualizerTopology;
  readonly lowMidMinHz: CalibratedParam<number>;
  readonly lowMidMaxHz: CalibratedParam<number>;
  readonly midHighMinHz: CalibratedParam<number>;
  readonly midHighMaxHz: CalibratedParam<number>;
  readonly lowShelfCornerHz?: CalibratedParam<number>;
  readonly highShelfCornerHz?: CalibratedParam<number>;
  readonly gainRangeDb: CalibratedParam<number>;
  readonly defaultQ: CalibratedParam<number>;
}

export interface NoiseReductionHardwareConfig {
  readonly system: NoiseReductionSystemType;
  readonly type: CalibratedParam<string>;
  readonly enabledByDefault: boolean;
  readonly switchable: boolean;
  readonly encoderCount: CalibratedParam<number>;
  readonly decoderCount: CalibratedParam<number>;
  readonly measuredCurveCalibration: CalibratedParam<number | null>;
}

export interface BusesAndInsertsHardwareConfig {
  readonly auxFormat: 'mono' | 'stereo';
  readonly machineBuses: readonly MachineBusDescriptor[];
  readonly insertionPoints: readonly MachineInsertionPointDescriptor[];
}

export interface RecordingHardwareConfig {
  readonly supportedModes: readonly RecordingMode[];
  readonly defaultMode: RecordingMode;
  readonly maxSimultaneousRecordings: Readonly<Record<RecordingMode, number>>;
  readonly maxBouncesPerSession: number;
  readonly requireFourChannelPreErase: boolean;
  readonly resolveRouting: RoutingResolutionFn;
}

export interface PhysicalControlsHardwareConfig {
  readonly hasPitchControl: boolean;
  readonly hasZeroReturn: boolean;
  readonly hasDirectAccessJacks: boolean;
  readonly hasDedicatedTapeCueMixer: boolean;
  readonly hasDbxSwitch: boolean;
  readonly hasFourChannelRecMode: boolean;
  readonly meterType: 'vu-mechanical' | 'led-bar';
  readonly channelCount: number;
  readonly trackCount: number;
}

export interface ValidationTargetsHardwareConfig {
  readonly publishedFreqMinHz: CalibratedParam<number>;
  readonly publishedFreqMaxHz: CalibratedParam<number>;
  readonly publishedFreqToleranceDb: CalibratedParam<number>;
  readonly publishedThdPercentAt315Hz0Vu: CalibratedParam<number>;
  readonly publishedSnrDb: CalibratedParam<number>;
  readonly publishedSnrDbxIhfADb: CalibratedParam<number | null>;
}

/**
 * Per-machine hardware specification contract decoupled from universal DSP,
 * transport, recording, tape, and session engines.
 */
export interface PortastudioHardwareConfig {
  readonly identity: MachineIdentityConfig;
  readonly tapeSpeed: TapeSpeedHardwareConfig;
  readonly cassette: CassetteHardwareConfig;
  readonly transport: TransportHardwareConfig;
  readonly heads: HeadHardwareConfig;
  readonly tapeStage?: TapeStageHardwareConfig;
  readonly bias: BiasHardwareConfig;
  readonly preamp: PreampHardwareConfig;
  readonly equalizer: EqualizerHardwareConfig;
  readonly noiseReduction: NoiseReductionHardwareConfig;
  readonly busesAndInserts: BusesAndInsertsHardwareConfig;
  readonly recording: RecordingHardwareConfig;
  readonly controls: PhysicalControlsHardwareConfig;
  readonly capabilities: MachineCapabilityProfile;
  readonly validationTargets: ValidationTargetsHardwareConfig;
}
