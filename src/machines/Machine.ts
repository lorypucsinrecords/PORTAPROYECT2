export type ParameterCertainty =
  | 'VERIFIED'
  | 'APPROXIMATION'
  | 'PENDING'
  | 'NOT_APPLICABLE';

export interface CalibratedParam<T> {
  readonly value: T;
  readonly certainty: ParameterCertainty;
  readonly source: string;
  readonly note?: string;
}

export function param<T>(
  value: T,
  certainty: ParameterCertainty,
  source: string,
  note?: string
): CalibratedParam<T> {
  return note ? { value, certainty, source, note } : { value, certainty, source, note: undefined };
}

export type MachineId = 'tascam-244' | 'teac-144' | (string & {});

export type RecordingMode = 'sync' | 'four-channel';

export type MonitoringMode = 'remix' | 'cue' | 'aux';

export type InsertionPointLocation =
  | 'pre-preamp'
  | 'post-preamp'
  | 'pre-eq'
  | 'post-eq'
  | 'pre-fader'
  | 'post-fader'
  | 'pre-record-bus'
  | 'tape-playback'
  | 'mixer-channel'
  | 'aux-bus'
  | 'subgroup-bus'
  | 'fx-return'
  | 'master-bus';

export interface MachineInsertionPointDescriptor {
  readonly id: string;
  readonly location: InsertionPointLocation;
  readonly scope: 'channel' | 'tape-track' | 'machine-bus' | 'auxiliary-bus' | 'subgroup-bus' | 'fx-return' | 'master';
  readonly scopeIndex?: number; // e.g. channel/track 1..N
  readonly label: string;
  readonly signalPositionDescription: string;
  readonly channelFormat: 'mono' | 'stereo';
  /** True when the point is actually implemented in the machine's DSP signal path. */
  readonly availableInSignalPath: boolean;
  /** True if the physical vintage unit actually has hardware jacks here. */
  readonly physicalHardwareJack: boolean;
  /** True when patchable as a virtual external studio rack point without altering historical spec. */
  readonly virtualExternal: boolean;
}

export interface MachineBusDescriptor {
  readonly id: string;
  readonly label: string;
  readonly channelFormat: 'mono' | 'stereo';
  readonly recordAssignableTracks: readonly number[];
  readonly physicalHardwareBus: boolean;
}

export interface MachineCapabilityProfile {
  readonly machineId: MachineId;
  readonly displayName: string;
  readonly releaseYear: number;
  readonly channelCount: number;
  readonly trackCount: number;
  readonly supportedCassetteFormats: readonly string[];
  readonly maxSimultaneousRecordings: Readonly<Record<RecordingMode, number>>;
  readonly machineBuses: readonly MachineBusDescriptor[];
  readonly insertionPoints: readonly MachineInsertionPointDescriptor[];
}

export interface Machine {
  readonly capabilities: MachineCapabilityProfile;
  getMaxSimultaneousRecordings(mode: RecordingMode, availablePhysicalInputs: number): number;
}
