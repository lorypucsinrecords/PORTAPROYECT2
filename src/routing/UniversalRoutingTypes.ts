import {
  InsertionPointLocation,
  MachineCapabilityProfile,
  MachineId,
} from '../machines/Machine';

export type SignalChannelFormat = 'mono' | 'stereo';

export type ChannelConversionMode =
  | 'auto'
  | 'mono-to-stereo-pan'
  | 'stereo-to-mono-sum'
  | 'left-only'
  | 'right-only';

export type RoutingConnectionType = 'insert' | 'send' | 'return' | 'bus' | 'output';

export type RoutingSignalType =
  | 'audio'
  | 'insert-chain'
  | 'aux-feed'
  | 'fx-return'
  | 'bus-sum'
  | 'master-feed';

export type BusCategory = 'machine' | 'auxiliary' | 'subgroup' | 'fx';

export type RoutingNodeKind =
  | 'input'
  | 'channel'
  | 'tape-track'
  | 'insert-point'
  | 'aux-send'
  | 'bus'
  | 'fx-return'
  | 'master'
  | 'output';

export interface RoutingNodeDescriptor {
  readonly id: string;
  readonly kind: RoutingNodeKind;
  readonly label: string;
  readonly channelFormat: SignalChannelFormat;
  readonly busCategory?: BusCategory;
  readonly virtualExternal: boolean;
  readonly machineInsertionLocation?: InsertionPointLocation;
  readonly physicalHardware?: boolean;
}

export interface ProcessorRackSlotConfig {
  id: string;
  label: string;
  /** Registry-decoupled processor type identifier. */
  processorType: string;
  bypassed: boolean;
  params: Record<string, number>;
}

export interface UniversalBusConfig {
  id: string;
  label: string;
  category: BusCategory;
  channelFormat: SignalChannelFormat;
  /** Optional recordable tape track (1..N). Null means no tape track is consumed! */
  assignToRecordTrack: number | null;
  targetNodeId: string; // e.g., 'master-bus', 'fx-bus-1', 'return-1', etc.
  gain: number; // 0..1.5
  pan: number; // -1..1
  muted: boolean;
  chainBypassed?: boolean;
  insertSlotIds: string[];
  virtualExternal: boolean;
}

export interface UniversalReturnChannelConfig {
  id: string;
  label: string;
  sourceBusId: string;
  destinationNodeId: string; // e.g. 'master-bus', subgroup, or another bus (cycle-checked)
  channelFormat: SignalChannelFormat;
  volume: number; // 0..1.5
  pan: number; // -1..1
  mute: boolean;
  solo: boolean;
  chainBypassed?: boolean;
  insertSlotIds: string[];
}

export type SendInsertTap = 'pre-insert' | 'post-insert';

export interface RoutingConnectionParams {
  gain: number; // 0..1.5
  pan: number; // -1..1
  preFader?: boolean;
  insertTap?: SendInsertTap;
  wetMix?: number;
}

export interface RoutingConnection {
  id: string;
  type: RoutingConnectionType;
  sourceNodeId: string;
  destinationNodeId: string;
  signalType: RoutingSignalType;
  channelFormat: SignalChannelFormat;
  conversionMode: ChannelConversionMode;
  enabled: boolean;
  chainBypassed?: boolean;
  virtualExternal: boolean;
  params: RoutingConnectionParams;
  processorSlotIds?: string[];
}

export interface UniversalRoutingGraphConfig {
  machineId: MachineId;
  processorSlots: ProcessorRackSlotConfig[];
  buses: UniversalBusConfig[];
  returns: UniversalReturnChannelConfig[];
  connections: RoutingConnection[];
}

export interface RoutingEngineOutputConfig {
  printReturnsToMixdown: boolean;
  printMasterInsertsToMixdown: boolean;
  printChannelInsertsToRecord: boolean;
}
