import {
  DspProcessorInstance,
  DspProcessorRegistry,
  StereoSamplePair,
  universalProcessorRegistry,
} from '../dsp/effects/ProcessorRegistry';
import { ensureBuiltinUniversalProcessorsRegistered } from '../dsp/effects/UniversalProcessorCatalog';
import { MachineCapabilityProfile } from '../machines/Machine';
import { TASCAM_244_CAPABILITIES } from '../machines/tascam244/Tascam244Config';
import { sanitizeRoutingGraph, validateRoutingConnection } from './RoutingGraphValidator';
import {
  ChannelConversionMode,
  ProcessorRackSlotConfig,
  RoutingConnection,
  RoutingEngineOutputConfig,
  RoutingNodeDescriptor,
  SendInsertTap,
  SignalChannelFormat,
  UniversalBusConfig,
  UniversalReturnChannelConfig,
  UniversalRoutingGraphConfig,
} from './UniversalRoutingTypes';

const MAX_PDC_DELAY_SAMPLES = 2048;

/**
 * Pre-allocated ring-buffer delay line for parallel path latency compensation (PDC).
 */
class StereoDelayCompensator {
  private readonly bufL: Float32Array;
  private readonly bufR: Float32Array;
  private writeIdx = 0;
  private delaySamples = 0;

  constructor(maxSamples = MAX_PDC_DELAY_SAMPLES) {
    this.bufL = new Float32Array(maxSamples);
    this.bufR = new Float32Array(maxSamples);
  }

  public setDelaySamples(samples: number): void {
    const clamped = Math.max(0, Math.min(this.bufL.length - 1, Math.round(samples)));
    this.delaySamples = clamped;
  }

  public getDelaySamples(): number {
    return this.delaySamples;
  }

  public reset(): void {
    this.bufL.fill(0);
    this.bufR.fill(0);
    this.writeIdx = 0;
  }

  public process(inL: number, inR: number, out: StereoSamplePair): void {
    if (this.delaySamples === 0) {
      out.left = inL;
      out.right = inR;
      return;
    }
    const len = this.bufL.length;
    this.bufL[this.writeIdx] = inL;
    this.bufR[this.writeIdx] = inR;
    let readIdx = this.writeIdx - this.delaySamples;
    if (readIdx < 0) readIdx += len;
    out.left = this.bufL[readIdx];
    out.right = this.bufR[readIdx];
    this.writeIdx = (this.writeIdx + 1) % len;
  }
}

/**
 * Safety limiter against NaN/Inf and runaway summing gain (> +25 dB above 0 VU)
 * while remaining 100% transparent across normal analog studio headroom.
 */
export function applyStabilityGuard(x: number): number {
  if (!Number.isFinite(x)) return 0;
  const knee = 1.8;
  const ceil = 2.5;
  const ax = Math.abs(x);
  if (ax <= knee) return x;
  return Math.sign(x) * (knee + (ceil - knee) * Math.tanh((ax - knee) / (ceil - knee)));
}

/**
 * Explicit mono <-> stereo channel format conversion (Spec Section 1).
 */
export function convertChannelFormat(
  inL: number,
  inR: number,
  sourceFormat: SignalChannelFormat,
  targetFormat: SignalChannelFormat,
  conversionMode: ChannelConversionMode,
  pan: number,
  out: StereoSamplePair
): void {
  if (sourceFormat === 'mono' && targetFormat === 'mono') {
    out.left = inL;
    out.right = inL;
    return;
  }

  if (sourceFormat === 'mono' && targetFormat === 'stereo') {
    if (conversionMode === 'left-only') {
      out.left = inL;
      out.right = 0;
      return;
    }
    if (conversionMode === 'right-only') {
      out.left = 0;
      out.right = inL;
      return;
    }
    const clampedPan = Math.max(-1, Math.min(1, pan));
    const angle = ((clampedPan + 1) * Math.PI) / 4;
    out.left = inL * Math.cos(angle);
    out.right = inL * Math.sin(angle);
    return;
  }

  if (sourceFormat === 'stereo' && targetFormat === 'mono') {
    let mono: number;
    if (conversionMode === 'left-only') mono = inL;
    else if (conversionMode === 'right-only') mono = inR;
    else mono = 0.5 * (inL + inR);
    out.left = mono;
    out.right = mono;
    return;
  }

  if (conversionMode === 'left-only') {
    out.left = inL;
    out.right = 0;
  } else if (conversionMode === 'right-only') {
    out.left = 0;
    out.right = inR;
  } else if (Math.abs(pan) > 0.005) {
    const clampedPan = Math.max(-1, Math.min(1, pan));
    const angle = ((clampedPan + 1) * Math.PI) / 4;
    const gL = Math.cos(angle) * Math.SQRT2;
    const gR = Math.sin(angle) * Math.SQRT2;
    out.left = inL * gL;
    out.right = inR * gR;
  } else {
    out.left = inL;
    out.right = inR;
  }
}

export function createDefaultUniversalRoutingConfig(
  profile: MachineCapabilityProfile = TASCAM_244_CAPABILITIES,
  registry: DspProcessorRegistry = universalProcessorRegistry
): UniversalRoutingGraphConfig {
  const processorSlots: ProcessorRackSlotConfig[] = [
    {
      id: 'slot-fx1-reverb',
      label: 'Rack 1 · Reverb Muelles',
      processorType: 'spring-reverb',
      bypassed: false,
      params: { ...registry.getDefaultParams('spring-reverb'), mix: 1.0 },
    },
    {
      id: 'slot-fx2-delay',
      label: 'Rack 2 · Delay BBD Cinta',
      processorType: 'bbd-delay',
      bypassed: false,
      params: { ...registry.getDefaultParams('bbd-delay'), mix: 1.0 },
    },
    {
      id: 'slot-sub1-comp',
      label: 'Rack 3 · Compresor Óptico Bus',
      processorType: 'opto-compressor',
      bypassed: true,
      params: registry.getDefaultParams('opto-compressor'),
    },
    {
      id: 'slot-master-eq',
      label: 'Rack 4 · EQ Master 2 Bandas',
      processorType: 'parametric-bus-eq',
      bypassed: true,
      params: registry.getDefaultParams('parametric-bus-eq'),
    },
    {
      id: 'slot-master-sat',
      label: 'Rack 5 · Saturador Cinta/Válvula',
      processorType: 'tape-saturator',
      bypassed: true,
      params: registry.getDefaultParams('tape-saturator'),
    },
  ];

  for (let ch = 1; ch <= profile.channelCount; ch++) {
    processorSlots.push({
      id: `slot-ch${ch}-access`,
      label: `CH ${ch} · Inserción Access`,
      processorType: 'bypass',
      bypassed: false,
      params: {},
    });
  }

  const buses: UniversalBusConfig[] = [
    ...profile.machineBuses.map((mb) => ({
      id: mb.id,
      label: mb.label,
      category: 'machine' as const,
      channelFormat: mb.channelFormat,
      assignToRecordTrack: null,
      targetNodeId: 'master-bus',
      gain: 1,
      pan: 0,
      muted: false,
      chainBypassed: false,
      insertSlotIds: [],
      virtualExternal: false,
    })),
    {
      id: 'aux-bus-1',
      label: 'AUX BUS A (Universal)',
      category: 'auxiliary',
      channelFormat: 'stereo',
      assignToRecordTrack: null,
      targetNodeId: 'fx-bus-1',
      gain: 1,
      pan: 0,
      muted: false,
      chainBypassed: false,
      insertSlotIds: [],
      virtualExternal: true,
    },
    {
      id: 'subgroup-1',
      label: 'SUBGRUPO A (Estéreo)',
      category: 'subgroup',
      channelFormat: 'stereo',
      assignToRecordTrack: null,
      targetNodeId: 'master-bus',
      gain: 1,
      pan: 0,
      muted: false,
      chainBypassed: false,
      insertSlotIds: ['slot-sub1-comp'],
      virtualExternal: true,
    },
    {
      id: 'fx-bus-1',
      label: 'FX BUS 1 (Reverb Compartida)',
      category: 'fx',
      channelFormat: 'stereo',
      assignToRecordTrack: null,
      targetNodeId: 'return-1',
      gain: 1,
      pan: 0,
      muted: false,
      chainBypassed: false,
      insertSlotIds: ['slot-fx1-reverb'],
      virtualExternal: true,
    },
    {
      id: 'fx-bus-2',
      label: 'FX BUS 2 (Delay Compartido)',
      category: 'fx',
      channelFormat: 'stereo',
      assignToRecordTrack: null,
      targetNodeId: 'return-2',
      gain: 1,
      pan: 0,
      muted: false,
      chainBypassed: false,
      insertSlotIds: ['slot-fx2-delay'],
      virtualExternal: true,
    },
  ];

  const returns: UniversalReturnChannelConfig[] = [
    {
      id: 'return-1',
      label: 'RTN 1 · Reverb',
      sourceBusId: 'fx-bus-1',
      destinationNodeId: 'master-bus',
      channelFormat: 'stereo',
      volume: 0.72,
      pan: 0,
      mute: false,
      solo: false,
      chainBypassed: false,
      insertSlotIds: [],
    },
    {
      id: 'return-2',
      label: 'RTN 2 · Delay',
      sourceBusId: 'fx-bus-2',
      destinationNodeId: 'master-bus',
      channelFormat: 'stereo',
      volume: 0.65,
      pan: 0,
      mute: false,
      solo: false,
      chainBypassed: false,
      insertSlotIds: [],
    },
  ];

  const connections: RoutingConnection[] = [];

  for (let ch = 1; ch <= profile.channelCount; ch++) {
    connections.push({
      id: `conn-insert-ch${ch}-post-preamp`,
      type: 'insert',
      sourceNodeId: `ch-${ch}:post-preamp`,
      destinationNodeId: `ch-${ch}:post-preamp`,
      signalType: 'insert-chain',
      channelFormat: 'mono',
      conversionMode: 'auto',
      enabled: true,
      chainBypassed: false,
      virtualExternal: false,
      params: { gain: 1, pan: 0 },
      processorSlotIds: [`slot-ch${ch}-access`],
    });
  }

  connections.push(
    {
      id: 'conn-send-machine-aux-fx1',
      type: 'send',
      sourceNodeId: 'machine-aux-send',
      destinationNodeId: 'fx-bus-1',
      signalType: 'aux-feed',
      channelFormat: 'stereo',
      conversionMode: 'auto',
      enabled: false,
      virtualExternal: true,
      params: { gain: 1.0, pan: 0, preFader: false, insertTap: 'post-insert' },
    },
    {
      id: 'conn-send-machine-aux-fx2',
      type: 'send',
      sourceNodeId: 'machine-aux-send',
      destinationNodeId: 'fx-bus-2',
      signalType: 'aux-feed',
      channelFormat: 'stereo',
      conversionMode: 'auto',
      enabled: false,
      virtualExternal: true,
      params: { gain: 0.75, pan: 0, preFader: false, insertTap: 'post-insert' },
    },
    {
      id: 'conn-insert-master',
      type: 'insert',
      sourceNodeId: 'master:master-bus',
      destinationNodeId: 'master:master-bus',
      signalType: 'insert-chain',
      channelFormat: 'stereo',
      conversionMode: 'auto',
      enabled: true,
      chainBypassed: false,
      virtualExternal: true,
      params: { gain: 1, pan: 0 },
      processorSlotIds: ['slot-master-eq', 'slot-master-sat'],
    },
    {
      id: 'conn-return-1-master',
      type: 'return',
      sourceNodeId: 'return-1',
      destinationNodeId: 'master-bus',
      signalType: 'fx-return',
      channelFormat: 'stereo',
      conversionMode: 'auto',
      enabled: true,
      virtualExternal: true,
      params: { gain: 1, pan: 0 },
    },
    {
      id: 'conn-return-2-master',
      type: 'return',
      sourceNodeId: 'return-2',
      destinationNodeId: 'master-bus',
      signalType: 'fx-return',
      channelFormat: 'stereo',
      conversionMode: 'auto',
      enabled: true,
      virtualExternal: true,
      params: { gain: 1, pan: 0 },
    },
    {
      id: 'conn-output-line',
      type: 'output',
      sourceNodeId: 'master-bus',
      destinationNodeId: 'output-line',
      signalType: 'master-feed',
      channelFormat: 'stereo',
      conversionMode: 'auto',
      enabled: true,
      virtualExternal: false,
      params: { gain: 1, pan: 0 },
    },
    {
      id: 'conn-output-offline',
      type: 'output',
      sourceNodeId: 'master-bus',
      destinationNodeId: 'output-offline-render',
      signalType: 'master-feed',
      channelFormat: 'stereo',
      conversionMode: 'auto',
      enabled: true,
      virtualExternal: false,
      params: { gain: 1, pan: 0 },
    }
  );

  return {
    machineId: profile.machineId,
    processorSlots,
    buses,
    returns,
    connections,
  };
}

export function buildRoutingNodesForMachine(
  profile: MachineCapabilityProfile,
  config: UniversalRoutingGraphConfig
): RoutingNodeDescriptor[] {
  const nodes: RoutingNodeDescriptor[] = [];

  for (let ch = 1; ch <= profile.channelCount; ch++) {
    nodes.push(
      {
        id: `in-${ch}`,
        kind: 'input',
        label: `Entrada Física ${ch}`,
        channelFormat: 'mono',
        virtualExternal: false,
        physicalHardware: true,
      },
      {
        id: `ch-${ch}`,
        kind: 'channel',
        label: `Canal ${ch}`,
        channelFormat: 'mono',
        virtualExternal: false,
        physicalHardware: true,
      }
    );
  }

  for (let t = 1; t <= profile.trackCount; t++) {
    nodes.push({
      id: `tape-${t}`,
      kind: 'tape-track',
      label: `Pista Cinta ${t}`,
      channelFormat: 'mono',
      virtualExternal: false,
      physicalHardware: true,
    });
  }

  for (const ip of profile.insertionPoints) {
    if (!ip.availableInSignalPath) continue;
    nodes.push({
      id: ip.id,
      kind: 'insert-point',
      label: ip.label,
      channelFormat: ip.channelFormat,
      virtualExternal: ip.virtualExternal,
      machineInsertionLocation: ip.location,
      physicalHardware: ip.physicalHardwareJack,
    });
  }

  nodes.push({
    id: 'machine-aux-send',
    kind: 'aux-send',
    label: 'AUX SEND Consola',
    channelFormat: 'stereo',
    virtualExternal: false,
    physicalHardware: true,
  });

  for (const bus of config.buses) {
    nodes.push({
      id: bus.id,
      kind: 'bus',
      label: bus.label,
      channelFormat: bus.channelFormat,
      busCategory: bus.category,
      virtualExternal: bus.virtualExternal,
      physicalHardware: bus.category === 'machine',
    });
  }

  for (const ret of config.returns) {
    nodes.push({
      id: ret.id,
      kind: 'fx-return',
      label: ret.label,
      channelFormat: ret.channelFormat,
      virtualExternal: true,
      physicalHardware: false,
    });
  }

  nodes.push(
    {
      id: 'master-bus',
      kind: 'master',
      label: 'Bus Master L/R',
      channelFormat: 'stereo',
      virtualExternal: false,
      physicalHardware: true,
    },
    {
      id: 'output-line',
      kind: 'output',
      label: 'Salida Física LINE OUT L/R',
      channelFormat: 'stereo',
      virtualExternal: false,
      physicalHardware: true,
    },
    {
      id: 'output-phones',
      kind: 'output',
      label: 'Monitorización PHONES',
      channelFormat: 'stereo',
      virtualExternal: false,
      physicalHardware: true,
    },
    {
      id: 'output-offline-render',
      kind: 'output',
      label: 'Render Offline / Mixdown WAV',
      channelFormat: 'stereo',
      virtualExternal: false,
      physicalHardware: false,
    }
  );

  return nodes;
}

export function canBusAssignToRecordTrack(
  profile: MachineCapabilityProfile,
  bus: UniversalBusConfig,
  allBuses: readonly UniversalBusConfig[],
  targetTrack: number | null
): { allowed: boolean; reason?: string } {
  if (targetTrack === null) return { allowed: true };
  if (targetTrack < 1 || targetTrack > profile.trackCount) {
    return {
      allowed: false,
      reason: `Pista ${targetTrack} fuera del rango físico de ${profile.displayName} (1–${profile.trackCount}).`,
    };
  }

  if (bus.category === 'machine') {
    const machineDef = profile.machineBuses.find((b) => b.id === bus.id);
    if (machineDef && !machineDef.recordAssignableTracks.includes(targetTrack)) {
      return {
        allowed: false,
        reason: `${bus.label} no puede asignarse a Pista ${targetTrack} según el esquema de ${profile.displayName}.`,
      };
    }
  }

  const assignedTracks = new Set<number>([targetTrack]);
  for (const other of allBuses) {
    if (other.id !== bus.id && other.assignToRecordTrack !== null) {
      assignedTracks.add(other.assignToRecordTrack);
    }
  }
  const maxAnyCap = Math.max(
    profile.maxSimultaneousRecordings.sync,
    profile.maxSimultaneousRecordings['four-channel']
  );
  if (assignedTracks.size > maxAnyCap) {
    return {
      allowed: false,
      reason: `${profile.displayName} admite un máximo físico de ${maxAnyCap} pistas grabables simultáneas (SYNC: ${profile.maxSimultaneousRecordings.sync}).`,
    };
  }

  return { allowed: true };
}

/**
 * Pure TypeScript, zero-runtime-allocation Universal Audio Routing Engine.
 * Supports:
 * - Registry-decoupled DSP plugin instances (zero routing rewrites to add effects)
 * - Cycle/invalid connection sanitization
 * - Pre/post-insert & pre/post-fader sends
 * - Chain bypass, reordering, multiple instances
 * - Click-free ~12ms connection & mute/solo gain ramps
 * - Parallel Delay Compensation (PDC)
 * - Runaway feedback safety ceiling & resource pruning
 */
export class UniversalRoutingEngine {
  public readonly sampleRate: number;
  private readonly registry: DspProcessorRegistry;
  private profile: MachineCapabilityProfile;
  private config: UniversalRoutingGraphConfig;
  private lastWarnings: string[] = [];

  private readonly processorPool = new Map<string, DspProcessorInstance>();
  private readonly insertChainsByPoint = new Map<string, DspProcessorInstance[]>();
  private readonly chainLatencyByPoint = new Map<string, number>();
  private readonly chainBypassedByPoint = new Map<string, boolean>();
  private readonly sendConnsBySource = new Map<string, RoutingConnection[]>();
  private readonly busIndexById = new Map<string, number>();
  private readonly returnIndexById = new Map<string, number>();
  private graphEvalOrder: Array<{ kind: 'bus' | 'return'; idx: number }> = [];

  // Click-free gain rampers keyed by connection / bus / return id
  private readonly connGainSmooth = new Map<string, number>();
  private readonly busGainSmooth = new Map<string, number>();
  private readonly returnGainSmooth = new Map<string, number>();
  private readonly rampAlpha: number;

  // Parallel latency delay compensators
  private readonly mainBusCompensator = new StereoDelayCompensator();
  private readonly busCompensators = new Map<string, StereoDelayCompensator>();
  private readonly returnCompensators = new Map<string, StereoDelayCompensator>();
  private maxMasterBranchLatency = 0;

  // Pre-allocated sample buffers (0 heap allocations in audio loop)
  private busAccumL: Float64Array = new Float64Array(16);
  private busAccumR: Float64Array = new Float64Array(16);
  private busOutL: Float64Array = new Float64Array(16);
  private busOutR: Float64Array = new Float64Array(16);
  private busLatencyAccum: Int32Array = new Int32Array(16);
  private returnOutL: Float64Array = new Float64Array(16);
  private returnOutR: Float64Array = new Float64Array(16);
  private trackBusRecAccum: Float64Array = new Float64Array(8);
  private trackBusRecArmed: boolean[] = [false, false, false, false, false, false, false, false];
  private outputConfig: RoutingEngineOutputConfig = {
    printReturnsToMixdown: true,
    printMasterInsertsToMixdown: true,
    printChannelInsertsToRecord: true,
  };

  private masterExtraL = 0;
  private masterExtraR = 0;
  private masterRetAccumL = 0;
  private masterRetAccumR = 0;
  private auxReturnContributionL = 0;
  private auxReturnContributionR = 0;
  private anyReturnSoloed = false;

  private masterInRmsL = 0;
  private masterInRmsR = 0;
  private masterOutRmsL = 0;
  private masterOutRmsR = 0;

  private cachedOutputLineGain: { enabled: boolean; gain: number } = { enabled: true, gain: 1 };
  private cachedOutputOfflineGain: { enabled: boolean; gain: number } = { enabled: true, gain: 1 };
  private busKeyByIdx: string[] = [];
  private returnKeyByIdx: string[] = [];
  private readonly univBusOutScratch = {
    auxReturnL: 0,
    auxReturnR: 0,
    subgroupMasterL: 0,
    subgroupMasterR: 0,
  };

  private readonly pairScratch: StereoSamplePair = { left: 0, right: 0 };
  private readonly convScratch: StereoSamplePair = { left: 0, right: 0 };
  private readonly pdcScratch: StereoSamplePair = { left: 0, right: 0 };

  constructor(
    sampleRate: number,
    profile: MachineCapabilityProfile = TASCAM_244_CAPABILITIES,
    initialConfig?: UniversalRoutingGraphConfig,
    registry: DspProcessorRegistry = universalProcessorRegistry
  ) {
    this.sampleRate = sampleRate;
    this.profile = profile;
    this.registry = registry;
    if (registry === universalProcessorRegistry) {
      ensureBuiltinUniversalProcessorsRegistered();
    }
    this.rampAlpha = 1 - Math.exp(-1 / (0.012 * sampleRate)); // ~12ms click-free ramp

    const raw = initialConfig
      ? (JSON.parse(JSON.stringify(initialConfig)) as UniversalRoutingGraphConfig)
      : createDefaultUniversalRoutingConfig(profile, registry);
    const sanitized = sanitizeRoutingGraph(profile, raw);
    this.config = sanitized.config;
    this.lastWarnings = sanitized.warnings;
    this.rebuildCompiledGraph(true);
  }

  public getValidationWarnings(): readonly string[] {
    return this.lastWarnings;
  }

  public setMachineProfile(profile: MachineCapabilityProfile): void {
    this.profile = profile;
    this.config.machineId = profile.machineId;
    const sanitized = sanitizeRoutingGraph(this.profile, this.config);
    this.config = sanitized.config;
    this.lastWarnings = sanitized.warnings;
    this.rebuildCompiledGraph(false);
  }

  public getMachineProfile(): MachineCapabilityProfile {
    return this.profile;
  }

  public getConfig(): UniversalRoutingGraphConfig {
    return this.config;
  }

  public getMaxParallelLatencySamples(): number {
    return this.maxMasterBranchLatency;
  }

  public applyConfig(next: UniversalRoutingGraphConfig, immediate = false): void {
    const sanitized = sanitizeRoutingGraph(
      this.profile,
      JSON.parse(JSON.stringify(next)) as UniversalRoutingGraphConfig
    );
    this.config = sanitized.config;
    this.lastWarnings = sanitized.warnings;
    this.rebuildCompiledGraph(immediate);
  }

  public setOutputConfig(patch: Partial<RoutingEngineOutputConfig>): void {
    this.outputConfig = { ...this.outputConfig, ...patch };
  }

  public getOutputConfig(): RoutingEngineOutputConfig {
    return this.outputConfig;
  }

  /**
   * Incremental O(1) update for a single processor slot's parameters or bypass state
   * without tearing down or rebuilding the rest of the routing graph.
   */
  public updateSlotParameters(
    slotId: string,
    params: Record<string, number>,
    bypassed?: boolean,
    immediate = false
  ): boolean {
    const slot = this.config.processorSlots.find((s) => s.id === slotId);
    if (!slot) return false;
    slot.params = { ...slot.params, ...params };
    if (bypassed !== undefined) slot.bypassed = bypassed;

    const inst = this.processorPool.get(slotId);
    if (!inst) return false;
    const prevLat = inst.getLatencySamples();
    inst.configure(slot.processorType, slot.params, slot.bypassed, immediate);
    const nextLat = inst.getLatencySamples();
    if (prevLat !== nextLat) {
      this.rebuildCompiledGraph(false);
    }
    return true;
  }

  /**
   * Incremental O(1) update for a single connection's mix/tap/enable/bypass state.
   */
  public updateConnectionParams(
    connId: string,
    patch: {
      enabled?: boolean;
      gain?: number;
      pan?: number;
      preFader?: boolean;
      insertTap?: SendInsertTap;
      chainBypassed?: boolean;
    }
  ): boolean {
    const conn = this.config.connections.find((c) => c.id === connId);
    if (!conn) return false;

    if (patch.enabled === true && !conn.enabled && conn.type !== 'insert') {
      const check = validateRoutingConnection(this.profile, this.config, {
        ...conn,
        enabled: true,
      });
      if (!check.valid) return false;
    }

    const topologyChanged =
      (patch.enabled !== undefined && patch.enabled !== conn.enabled) ||
      (patch.chainBypassed !== undefined && patch.chainBypassed !== conn.chainBypassed);

    if (patch.enabled !== undefined) conn.enabled = patch.enabled;
    if (patch.chainBypassed !== undefined) conn.chainBypassed = patch.chainBypassed;
    if (patch.gain !== undefined) conn.params.gain = patch.gain;
    if (patch.pan !== undefined) conn.params.pan = patch.pan;
    if (patch.preFader !== undefined) conn.params.preFader = patch.preFader;
    if (patch.insertTap !== undefined) conn.params.insertTap = patch.insertTap;

    if (conn.type === 'output') {
      this.refreshCachedOutputGains();
    }

    if (topologyChanged) {
      if (conn.type === 'insert') {
        this.chainBypassedByPoint.set(
          conn.sourceNodeId,
          !conn.enabled || Boolean(conn.chainBypassed)
        );
      }
      this.rebuildTopologicalEvalOrder();
      this.recomputeParallelLatencyCompensation();
    }
    return true;
  }

  private refreshCachedOutputGains(): void {
    let lineEnabled = true;
    let lineGain = 1;
    let offlineEnabled = true;
    let offlineGain = 1;
    for (let i = 0; i < this.config.connections.length; i++) {
      const c = this.config.connections[i];
      if (c.type !== 'output') continue;
      if (c.destinationNodeId === 'output-line') {
        lineEnabled = c.enabled;
        lineGain = c.params.gain;
      } else if (c.destinationNodeId === 'output-offline-render') {
        offlineEnabled = c.enabled;
        offlineGain = c.params.gain;
      }
    }
    this.cachedOutputLineGain = { enabled: lineEnabled, gain: lineGain };
    this.cachedOutputOfflineGain = { enabled: offlineEnabled, gain: offlineGain };
  }

  /**
   * Incremental O(1) update for Return volume/pan/mute/solo/chainBypassed without graph rebuild.
   */
  public updateReturnState(
    retId: string,
    patch: {
      volume?: number;
      pan?: number;
      mute?: boolean;
      solo?: boolean;
      chainBypassed?: boolean;
    }
  ): boolean {
    const ret = this.config.returns.find((r) => r.id === retId);
    if (!ret) return false;
    if (patch.volume !== undefined) ret.volume = patch.volume;
    if (patch.pan !== undefined) ret.pan = patch.pan;
    if (patch.mute !== undefined) ret.mute = patch.mute;
    if (patch.solo !== undefined) ret.solo = patch.solo;
    if (patch.chainBypassed !== undefined) {
      ret.chainBypassed = patch.chainBypassed;
      this.chainBypassedByPoint.set(`return:${ret.id}`, ret.chainBypassed);
      this.recomputeParallelLatencyCompensation();
    }
    this.anyReturnSoloed = this.config.returns.some((r) => r.solo);
    return true;
  }

  /**
   * Incremental O(1) update for Bus gain/pan/muted/chainBypassed without graph rebuild.
   */
  public updateBusState(
    busId: string,
    patch: {
      gain?: number;
      pan?: number;
      muted?: boolean;
      chainBypassed?: boolean;
    }
  ): boolean {
    const bus = this.config.buses.find((b) => b.id === busId);
    if (!bus) return false;
    if (patch.gain !== undefined) bus.gain = patch.gain;
    if (patch.pan !== undefined) bus.pan = patch.pan;
    if (patch.muted !== undefined) bus.muted = patch.muted;
    if (patch.chainBypassed !== undefined) {
      bus.chainBypassed = patch.chainBypassed;
      this.chainBypassedByPoint.set(`bus:${bus.id}`, bus.chainBypassed);
      this.recomputeParallelLatencyCompensation();
    }
    return true;
  }

  public setChannelAccessInsertProcessor(channelNumber: number, processorType: string): void {
    const slotId = `slot-ch${channelNumber}-access`;
    let slot = this.config.processorSlots.find((s) => s.id === slotId);
    if (!slot) {
      slot = {
        id: slotId,
        label: `CH ${channelNumber} · Inserción Access`,
        processorType,
        bypassed: false,
        params: this.registry.getDefaultParams(processorType),
      };
      this.config.processorSlots.push(slot);
    } else if (slot.processorType !== processorType) {
      slot.processorType = processorType;
      slot.bypassed = false;
      slot.params = this.registry.getDefaultParams(processorType);
    }

    const pointId = `ch-${channelNumber}:post-preamp`;
    let conn = this.config.connections.find(
      (c) => c.type === 'insert' && c.sourceNodeId === pointId
    );
    if (!conn) {
      conn = {
        id: `conn-insert-ch${channelNumber}-post-preamp`,
        type: 'insert',
        sourceNodeId: pointId,
        destinationNodeId: pointId,
        signalType: 'insert-chain',
        channelFormat: 'mono',
        conversionMode: 'auto',
        enabled: true,
        chainBypassed: false,
        virtualExternal: false,
        params: { gain: 1, pan: 0 },
        processorSlotIds: [slotId],
      };
      this.config.connections.push(conn);
    } else {
      if (!conn.processorSlotIds) conn.processorSlotIds = [];
      if (!conn.processorSlotIds.includes(slotId)) {
        conn.processorSlotIds.unshift(slotId);
      }
      conn.enabled = true;
    }

    this.rebuildCompiledGraph(false);
  }

  public getChannelAccessInsertProcessor(channelNumber: number): string {
    const slot = this.config.processorSlots.find((s) => s.id === `slot-ch${channelNumber}-access`);
    return slot?.processorType ?? 'bypass';
  }

  public getActiveProcessorPoolCount(): number {
    return this.processorPool.size;
  }

  public resetAllStates(): void {
    for (const proc of this.processorPool.values()) {
      proc.reset();
    }
    this.mainBusCompensator.reset();
    for (const comp of this.busCompensators.values()) comp.reset();
    for (const comp of this.returnCompensators.values()) comp.reset();

    this.busAccumL.fill(0);
    this.busAccumR.fill(0);
    this.busOutL.fill(0);
    this.busOutR.fill(0);
    this.returnOutL.fill(0);
    this.returnOutR.fill(0);
    this.trackBusRecAccum.fill(0);
    this.masterExtraL = 0;
    this.masterExtraR = 0;
    this.auxReturnContributionL = 0;
    this.auxReturnContributionR = 0;
    this.masterInRmsL = 0;
    this.masterInRmsR = 0;
    this.masterOutRmsL = 0;
    this.masterOutRmsR = 0;
  }

  /**
   * Removes disconnected processor instances, dead delay compensators, and stale rampers.
   */
  public pruneDisconnectedResources(): void {
    const referencedSlots = new Set<string>();
    for (const c of this.config.connections) {
      if (c.processorSlotIds) {
        for (const sid of c.processorSlotIds) referencedSlots.add(sid);
      }
    }
    for (const b of this.config.buses) {
      for (const sid of b.insertSlotIds) referencedSlots.add(sid);
    }
    for (const r of this.config.returns) {
      for (const sid of r.insertSlotIds) referencedSlots.add(sid);
    }

    for (const existingId of Array.from(this.processorPool.keys())) {
      if (!referencedSlots.has(existingId)) {
        this.processorPool.delete(existingId);
      }
    }

    const activeBusIds = new Set(this.config.buses.map((b) => b.id));
    for (const bid of Array.from(this.busCompensators.keys())) {
      if (!activeBusIds.has(bid)) this.busCompensators.delete(bid);
    }
    for (const bid of Array.from(this.busGainSmooth.keys())) {
      if (!activeBusIds.has(bid)) this.busGainSmooth.delete(bid);
    }

    const activeRetIds = new Set(this.config.returns.map((r) => r.id));
    for (const rid of Array.from(this.returnCompensators.keys())) {
      if (!activeRetIds.has(rid)) this.returnCompensators.delete(rid);
    }
    for (const rid of Array.from(this.returnGainSmooth.keys())) {
      if (!activeRetIds.has(rid)) this.returnGainSmooth.delete(rid);
    }

    const activeConnIds = new Set(this.config.connections.map((c) => c.id));
    for (const cid of Array.from(this.connGainSmooth.keys())) {
      if (!activeConnIds.has(cid)) this.connGainSmooth.delete(cid);
    }
  }

  private rebuildCompiledGraph(immediate: boolean): void {
    // 1. Create/update processor instances WITHOUT resetting existing state unless type changed
    for (const slot of this.config.processorSlots) {
      let inst = this.processorPool.get(slot.id);
      if (!inst || inst.getType() !== slot.processorType) {
        inst = this.registry.create(slot.processorType, this.sampleRate, slot.params);
        this.processorPool.set(slot.id, inst);
      }
      inst.configure(slot.processorType, slot.params, slot.bypassed, immediate);
    }
    this.pruneDisconnectedResources();

    // 2. Compile insert chains & latencies
    this.insertChainsByPoint.clear();
    this.chainLatencyByPoint.clear();
    this.chainBypassedByPoint.clear();

    for (const conn of this.config.connections) {
      if (conn.type !== 'insert') continue;
      const pointId = conn.sourceNodeId;
      const bypassedChain = !conn.enabled || Boolean(conn.chainBypassed);
      this.chainBypassedByPoint.set(pointId, bypassedChain);

      const chain: DspProcessorInstance[] = this.insertChainsByPoint.get(pointId) ?? [];
      const slotIds = conn.processorSlotIds ?? [];
      let totalLat = 0;
      for (let i = 0; i < slotIds.length; i++) {
        const inst = this.processorPool.get(slotIds[i]);
        if (inst) {
          chain.push(inst);
          if (!bypassedChain) totalLat += inst.getLatencySamples();
        }
      }
      this.insertChainsByPoint.set(pointId, chain);
      this.chainLatencyByPoint.set(pointId, totalLat);
    }

    // 3. Index buses & smoothers
    this.busIndexById.clear();
    this.busKeyByIdx = new Array(this.config.buses.length);
    for (let i = 0; i < this.config.buses.length; i++) {
      const bus = this.config.buses[i];
      this.busIndexById.set(bus.id, i);

      const targetGain = bus.muted ? 0 : bus.gain;
      if (immediate) {
        this.busGainSmooth.set(bus.id, targetGain);
      } else if (!this.busGainSmooth.has(bus.id)) {
        this.busGainSmooth.set(bus.id, 0);
      }
      if (!this.busCompensators.has(bus.id)) {
        this.busCompensators.set(bus.id, new StereoDelayCompensator());
      }

      const chain: DspProcessorInstance[] = [];
      let lat = 0;
      for (const sid of bus.insertSlotIds) {
        const inst = this.processorPool.get(sid);
        if (inst) {
          chain.push(inst);
          if (!bus.chainBypassed) lat += inst.getLatencySamples();
        }
      }
      const key = `bus:${bus.id}`;
      this.busKeyByIdx[i] = key;
      this.insertChainsByPoint.set(key, chain);
      this.chainLatencyByPoint.set(key, lat);
      this.chainBypassedByPoint.set(key, Boolean(bus.chainBypassed));
    }

    const busLen = Math.max(8, this.config.buses.length);
    if (this.busAccumL.length < busLen) {
      this.busAccumL = new Float64Array(busLen);
      this.busAccumR = new Float64Array(busLen);
      this.busOutL = new Float64Array(busLen);
      this.busOutR = new Float64Array(busLen);
      this.busLatencyAccum = new Int32Array(busLen);
    }

    // 4. Index returns & smoothers
    this.anyReturnSoloed = this.config.returns.some((r) => r.solo);
    this.returnIndexById.clear();
    this.returnKeyByIdx = new Array(this.config.returns.length);
    for (let i = 0; i < this.config.returns.length; i++) {
      const ret = this.config.returns[i];
      this.returnIndexById.set(ret.id, i);

      const muted = ret.mute || (this.anyReturnSoloed && !ret.solo);
      const targetVol = muted ? 0 : ret.volume;
      if (immediate) {
        this.returnGainSmooth.set(ret.id, targetVol);
      } else if (!this.returnGainSmooth.has(ret.id)) {
        this.returnGainSmooth.set(ret.id, 0);
      }
      if (!this.returnCompensators.has(ret.id)) {
        this.returnCompensators.set(ret.id, new StereoDelayCompensator());
      }

      const chain: DspProcessorInstance[] = [];
      let lat = 0;
      for (const sid of ret.insertSlotIds) {
        const inst = this.processorPool.get(sid);
        if (inst) {
          chain.push(inst);
          if (!ret.chainBypassed) lat += inst.getLatencySamples();
        }
      }
      const key = `return:${ret.id}`;
      this.returnKeyByIdx[i] = key;
      this.insertChainsByPoint.set(key, chain);
      this.chainLatencyByPoint.set(key, lat);
      this.chainBypassedByPoint.set(key, Boolean(ret.chainBypassed));
    }

    const retLen = Math.max(8, this.config.returns.length);
    if (this.returnOutL.length < retLen) {
      this.returnOutL = new Float64Array(retLen);
      this.returnOutR = new Float64Array(retLen);
    }

    const trackCap = Math.max(8, this.profile.trackCount + 1);
    if (this.trackBusRecAccum.length < trackCap) {
      this.trackBusRecAccum = new Float64Array(trackCap);
    }
    if (this.trackBusRecArmed.length < trackCap) {
      this.trackBusRecArmed = new Array<boolean>(trackCap).fill(false);
    } else {
      this.trackBusRecArmed.fill(false);
    }
    for (const bus of this.config.buses) {
      if (
        !bus.muted &&
        bus.assignToRecordTrack !== null &&
        bus.assignToRecordTrack >= 1 &&
        bus.assignToRecordTrack < this.trackBusRecArmed.length
      ) {
        this.trackBusRecArmed[bus.assignToRecordTrack] = true;
      }
    }

    // 5. Compile send/bus connections & smoothers
    this.sendConnsBySource.clear();
    for (const conn of this.config.connections) {
      if (conn.type === 'send' || conn.type === 'bus' || conn.type === 'output') {
        const tgt = conn.enabled ? conn.params.gain : 0;
        if (immediate) {
          this.connGainSmooth.set(conn.id, tgt);
        } else if (!this.connGainSmooth.has(conn.id)) {
          this.connGainSmooth.set(conn.id, 0);
        }
      }
      if (conn.type === 'send' || conn.type === 'bus') {
        const list = this.sendConnsBySource.get(conn.sourceNodeId) ?? [];
        list.push(conn);
        this.sendConnsBySource.set(conn.sourceNodeId, list);
      }
    }

    // 5.5 Cache output gains for O(1) per-sample access
    this.refreshCachedOutputGains();

    // 6. Precompute single-pass topological evaluation order for Buses & Returns (so stateful DSP ticks exactly once per sample)
    this.rebuildTopologicalEvalOrder();

    // 7. Compute Parallel Latency Compensation (PDC) for branches merging at Master
    this.recomputeParallelLatencyCompensation();
  }

  private rebuildTopologicalEvalOrder(): void {
    interface TopoNode {
      key: string;
      kind: 'bus' | 'return';
      idx: number;
    }
    const nodes = new Map<string, TopoNode>();
    const adj = new Map<string, string[]>();
    const inDegree = new Map<string, number>();

    for (let i = 0; i < this.config.buses.length; i++) {
      const k = `bus:${this.config.buses[i].id}`;
      nodes.set(k, { key: k, kind: 'bus', idx: i });
      adj.set(k, []);
      inDegree.set(k, 0);
    }
    for (let i = 0; i < this.config.returns.length; i++) {
      const k = `ret:${this.config.returns[i].id}`;
      nodes.set(k, { key: k, kind: 'return', idx: i });
      adj.set(k, []);
      inDegree.set(k, 0);
    }

    const addEdge = (fromKey: string, toKey: string) => {
      if (fromKey === toKey || !nodes.has(fromKey) || !nodes.has(toKey)) return;
      const list = adj.get(fromKey)!;
      if (!list.includes(toKey)) {
        list.push(toKey);
        inDegree.set(toKey, (inDegree.get(toKey) ?? 0) + 1);
      }
    };

    for (const bus of this.config.buses) {
      if ((bus.category === 'auxiliary' || bus.category === 'subgroup') && bus.targetNodeId) {
        addEdge(`bus:${bus.id}`, `bus:${bus.targetNodeId}`);
      }
    }
    for (const ret of this.config.returns) {
      addEdge(`bus:${ret.sourceBusId}`, `ret:${ret.id}`);
      if (ret.destinationNodeId && ret.destinationNodeId !== 'master-bus') {
        addEdge(`ret:${ret.id}`, `bus:${ret.destinationNodeId}`);
      }
    }
    for (const conn of this.config.connections) {
      if (!conn.enabled || (conn.type !== 'send' && conn.type !== 'bus')) continue;
      const fromKey = this.busIndexById.has(conn.sourceNodeId)
        ? `bus:${conn.sourceNodeId}`
        : this.returnIndexById.has(conn.sourceNodeId)
        ? `ret:${conn.sourceNodeId}`
        : '';
      const toKey = this.busIndexById.has(conn.destinationNodeId)
        ? `bus:${conn.destinationNodeId}`
        : '';
      if (fromKey && toKey) addEdge(fromKey, toKey);
    }

    const queue: string[] = [];
    for (const [k, deg] of inDegree.entries()) {
      if (deg === 0) queue.push(k);
    }

    const order: Array<{ kind: 'bus' | 'return'; idx: number }> = [];
    const visited = new Set<string>();
    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (visited.has(cur)) continue;
      visited.add(cur);
      const node = nodes.get(cur)!;
      order.push({ kind: node.kind, idx: node.idx });
      for (const nxt of adj.get(cur) ?? []) {
        const nextDeg = (inDegree.get(nxt) ?? 0) - 1;
        inDegree.set(nxt, nextDeg);
        if (nextDeg <= 0 && !visited.has(nxt)) {
          queue.push(nxt);
        }
      }
    }

    for (const [k, node] of nodes.entries()) {
      if (!visited.has(k)) {
        order.push({ kind: node.kind, idx: node.idx });
      }
    }

    this.graphEvalOrder = order;
  }

  private recomputeParallelLatencyCompensation(): void {
    // Compute channel insert latency (max across active channel insert points feeding main/parallel)
    let maxChInsertLat = 0;
    for (let ch = 1; ch <= this.profile.channelCount; ch++) {
      const chLat =
        (this.chainLatencyByPoint.get(`ch-${ch}:pre-preamp`) ?? 0) +
        (this.chainLatencyByPoint.get(`ch-${ch}:post-preamp`) ?? 0) +
        (this.chainLatencyByPoint.get(`ch-${ch}:pre-eq`) ?? 0) +
        (this.chainLatencyByPoint.get(`ch-${ch}:post-eq`) ?? 0) +
        (this.chainLatencyByPoint.get(`ch-${ch}:pre-fader`) ?? 0) +
        (this.chainLatencyByPoint.get(`ch-${ch}:post-fader`) ?? 0);
      if (chLat > maxChInsertLat) maxChInsertLat = chLat;
    }

    const busLatL = this.chainLatencyByPoint.get('machine-bus-l:pre-record-bus') ?? 0;
    const busLatR = this.chainLatencyByPoint.get('machine-bus-r:pre-record-bus') ?? 0;
    const mainDirectLatency = maxChInsertLat + Math.max(busLatL, busLatR);

    let maxArrival = mainDirectLatency;

    const busLatencies = new Map<string, number>();
    for (const bus of this.config.buses) {
      const lat = maxChInsertLat + (this.chainLatencyByPoint.get(`bus:${bus.id}`) ?? 0);
      busLatencies.set(bus.id, lat);
      if (
        (bus.category === 'subgroup' || bus.category === 'auxiliary') &&
        bus.targetNodeId === 'master-bus' &&
        !bus.muted
      ) {
        if (lat > maxArrival) maxArrival = lat;
      }
    }

    const retLatencies = new Map<string, number>();
    for (const ret of this.config.returns) {
      const srcBusLat = busLatencies.get(ret.sourceBusId) ?? maxChInsertLat;
      const ownLat = this.chainLatencyByPoint.get(`return:${ret.id}`) ?? 0;
      const totalRetLat = srcBusLat + ownLat;
      retLatencies.set(ret.id, totalRetLat);
      if (ret.destinationNodeId === 'master-bus' && !ret.mute) {
        if (totalRetLat > maxArrival) maxArrival = totalRetLat;
      }
    }

    this.maxMasterBranchLatency = maxArrival;
    this.mainBusCompensator.setDelaySamples(maxArrival - mainDirectLatency);

    for (const bus of this.config.buses) {
      const comp = this.busCompensators.get(bus.id);
      if (!comp) continue;
      if (
        (bus.category === 'subgroup' || bus.category === 'auxiliary') &&
        bus.targetNodeId === 'master-bus'
      ) {
        const bLat = busLatencies.get(bus.id) ?? 0;
        comp.setDelaySamples(maxArrival - bLat);
      } else {
        comp.setDelaySamples(0);
      }
    }

    for (const ret of this.config.returns) {
      const comp = this.returnCompensators.get(ret.id);
      if (!comp) continue;
      if (ret.destinationNodeId === 'master-bus') {
        const rLat = retLatencies.get(ret.id) ?? 0;
        comp.setDelaySamples(maxArrival - rLat);
      } else {
        comp.setDelaySamples(0);
      }
    }
  }

  public beginSampleFrame(): void {
    const nBuses = this.config.buses.length;
    for (let i = 0; i < nBuses; i++) {
      this.busAccumL[i] = 0;
      this.busAccumR[i] = 0;
      this.busOutL[i] = 0;
      this.busOutR[i] = 0;
    }
    for (let i = 0; i < this.config.returns.length; i++) {
      this.returnOutL[i] = 0;
      this.returnOutR[i] = 0;
    }
    for (let t = 0; t < this.trackBusRecAccum.length; t++) {
      this.trackBusRecAccum[t] = 0;
    }
    this.masterExtraL = 0;
    this.masterExtraR = 0;
    this.auxReturnContributionL = 0;
    this.auxReturnContributionR = 0;
  }

  public processInsertionPointSample(
    pointId: string,
    inL: number,
    inR: number,
    out: StereoSamplePair
  ): void {
    const chain = this.insertChainsByPoint.get(pointId);
    const bypassed = this.chainBypassedByPoint.get(pointId);
    if (!chain || chain.length === 0 || bypassed) {
      out.left = inL;
      out.right = inR;
      return;
    }

    let curL = inL;
    let curR = inR;
    for (let i = 0; i < chain.length; i++) {
      chain[i].processStereo(curL, curR, this.pairScratch);
      curL = applyStabilityGuard(this.pairScratch.left);
      curR = applyStabilityGuard(this.pairScratch.right);
    }
    out.left = curL;
    out.right = curR;
  }

  public processMonoInsertionPoint(pointId: string, sample: number): number {
    const chain = this.insertChainsByPoint.get(pointId);
    const bypassed = this.chainBypassedByPoint.get(pointId);
    if (!chain || chain.length === 0 || bypassed) return sample;
    let cur = sample;
    for (let i = 0; i < chain.length; i++) {
      chain[i].processStereo(cur, cur, this.pairScratch);
      cur = applyStabilityGuard(0.5 * (this.pairScratch.left + this.pairScratch.right));
    }
    return cur;
  }

  /**
   * Emits SEND or BUS signals from a source node with click-free gain smoothing
   * and support for pre-fader / post-fader & pre-insert / post-insert channel taps.
   */
  public emitSourceSignalSample(
    sourceNodeId: string,
    postFaderPostInsertL: number,
    postFaderPostInsertR: number,
    sourceFormat: SignalChannelFormat,
    preFaderPostInsert = postFaderPostInsertL,
    preFaderPreInsert = preFaderPostInsert,
    postFaderPreInsert = postFaderPostInsertL
  ): void {
    const conns = this.sendConnsBySource.get(sourceNodeId);
    if (!conns || conns.length === 0) return;

    for (let i = 0; i < conns.length; i++) {
      const c = conns[i];
      const targetGain = c.enabled ? c.params.gain : 0;
      const curGain = this.connGainSmooth.get(c.id) ?? targetGain;
      const nextGain = curGain + (targetGain - curGain) * this.rampAlpha;
      this.connGainSmooth.set(c.id, nextGain);

      if (nextGain <= 1e-6) continue;

      const isPreFader = Boolean(c.params.preFader);
      const isPreInsert = c.params.insertTap === 'pre-insert';

      let srcL = postFaderPostInsertL;
      let srcR = postFaderPostInsertR;
      if (isPreFader && isPreInsert) {
        srcL = preFaderPreInsert;
        srcR = preFaderPreInsert;
      } else if (isPreFader && !isPreInsert) {
        srcL = preFaderPostInsert;
        srcR = preFaderPostInsert;
      } else if (!isPreFader && isPreInsert) {
        srcL = postFaderPreInsert;
        srcR = postFaderPreInsert;
      }

      convertChannelFormat(
        srcL * nextGain,
        srcR * nextGain,
        sourceFormat,
        c.channelFormat,
        c.conversionMode,
        c.params.pan,
        this.convScratch
      );

      this.routeSignalToDestination(
        c.destinationNodeId,
        this.convScratch.left,
        this.convScratch.right
      );
    }
  }

  private routeSignalToDestination(destId: string, sL: number, sR: number): void {
    const safeL = applyStabilityGuard(sL);
    const safeR = applyStabilityGuard(sR);

    if (destId === 'master-bus') {
      this.masterExtraL = applyStabilityGuard(this.masterExtraL + safeL);
      this.masterExtraR = applyStabilityGuard(this.masterExtraR + safeR);
      return;
    }

    const busIdx = this.busIndexById.get(destId);
    if (busIdx !== undefined) {
      this.busAccumL[busIdx] = applyStabilityGuard(this.busAccumL[busIdx] + safeL);
      this.busAccumR[busIdx] = applyStabilityGuard(this.busAccumR[busIdx] + safeR);
    }
  }

  public compensateMainBusPair(inL: number, inR: number, out: StereoSamplePair): void {
    this.mainBusCompensator.process(inL, inR, out);
  }

  public processUniversalBusesAndReturnsSample(): {
    auxReturnL: number;
    auxReturnR: number;
    subgroupMasterL: number;
    subgroupMasterR: number;
  } {
    this.masterRetAccumL = 0;
    this.masterRetAccumR = 0;

    for (let k = 0; k < this.graphEvalOrder.length; k++) {
      const step = this.graphEvalOrder[k];
      if (step.kind === 'bus') {
        this.processSingleBus(step.idx, this.config.buses[step.idx]);
      } else {
        this.processSingleReturn(step.idx, this.config.returns[step.idx]);
      }
    }

    this.auxReturnContributionL = this.masterRetAccumL;
    this.auxReturnContributionR = this.masterRetAccumR;

    const out = this.univBusOutScratch;
    out.auxReturnL = this.masterRetAccumL;
    out.auxReturnR = this.masterRetAccumR;
    out.subgroupMasterL = this.masterExtraL;
    out.subgroupMasterR = this.masterExtraR;
    return out;
  }

  private processSingleBus(idx: number, bus: UniversalBusConfig): void {
    const targetGain = bus.muted ? 0 : bus.gain;
    const curGain = this.busGainSmooth.get(bus.id) ?? targetGain;
    const nextGain = curGain + (targetGain - curGain) * this.rampAlpha;
    this.busGainSmooth.set(bus.id, nextGain);

    if (nextGain <= 1e-6) {
      this.busOutL[idx] = 0;
      this.busOutR[idx] = 0;
      return;
    }

    let sigL = this.busAccumL[idx];
    let sigR = this.busAccumR[idx];

    if (bus.channelFormat === 'mono') {
      const mono = 0.5 * (sigL + sigR);
      sigL = mono;
      sigR = mono;
    }

    const busKey = this.busKeyByIdx[idx];
    const chain = busKey ? this.insertChainsByPoint.get(busKey) : undefined;
    const chainBypassed = busKey ? this.chainBypassedByPoint.get(busKey) : true;
    if (chain && chain.length > 0 && !chainBypassed) {
      for (let p = 0; p < chain.length; p++) {
        chain[p].processStereo(sigL, sigR, this.pairScratch);
        sigL = applyStabilityGuard(this.pairScratch.left);
        sigR = applyStabilityGuard(this.pairScratch.right);
      }
    }

    convertChannelFormat(
      sigL * nextGain,
      sigR * nextGain,
      bus.channelFormat,
      bus.channelFormat,
      'auto',
      bus.pan,
      this.convScratch
    );

    const comp = this.busCompensators.get(bus.id);
    if (comp) {
      comp.process(this.convScratch.left, this.convScratch.right, this.pdcScratch);
      this.busOutL[idx] = this.pdcScratch.left;
      this.busOutR[idx] = this.pdcScratch.right;
    } else {
      this.busOutL[idx] = this.convScratch.left;
      this.busOutR[idx] = this.convScratch.right;
    }

    if (
      bus.assignToRecordTrack !== null &&
      bus.assignToRecordTrack >= 1 &&
      bus.assignToRecordTrack < this.trackBusRecAccum.length
    ) {
      this.trackBusRecAccum[bus.assignToRecordTrack] = applyStabilityGuard(
        this.trackBusRecAccum[bus.assignToRecordTrack] +
          0.5 * (this.busOutL[idx] + this.busOutR[idx])
      );
    }

    if (bus.category === 'auxiliary' || bus.category === 'subgroup') {
      const conns = this.sendConnsBySource.get(bus.id);
      let hasExplicitBusConn = false;
      if (conns && conns.length > 0) {
        for (let c = 0; c < conns.length; c++) {
          const conn = conns[c];
          if (conn.type === 'bus' && conn.enabled) hasExplicitBusConn = true;
          const targetConnGain = conn.enabled ? conn.params.gain : 0;
          const curConnGain = this.connGainSmooth.get(conn.id) ?? targetConnGain;
          const nextConnGain = curConnGain + (targetConnGain - curConnGain) * this.rampAlpha;
          this.connGainSmooth.set(conn.id, nextConnGain);
          if (nextConnGain <= 1e-6) continue;

          convertChannelFormat(
            this.busOutL[idx] * nextConnGain,
            this.busOutR[idx] * nextConnGain,
            bus.channelFormat,
            conn.channelFormat,
            conn.conversionMode,
            conn.params.pan,
            this.pairScratch
          );
          this.routeSignalToDestination(
            conn.destinationNodeId,
            this.pairScratch.left,
            this.pairScratch.right
          );
        }
      }
      if (!hasExplicitBusConn && bus.targetNodeId && bus.targetNodeId !== bus.id) {
        this.routeSignalToDestination(
          bus.targetNodeId,
          this.busOutL[idx],
          this.busOutR[idx]
        );
      }
    }
  }

  private processSingleReturn(idx: number, ret: UniversalReturnChannelConfig): void {
    const isMuted = ret.mute || (this.anyReturnSoloed && !ret.solo);
    const targetVol = isMuted ? 0 : ret.volume;
    const curVol = this.returnGainSmooth.get(ret.id) ?? targetVol;
    const nextVol = curVol + (targetVol - curVol) * this.rampAlpha;
    this.returnGainSmooth.set(ret.id, nextVol);

    if (nextVol <= 1e-6) {
      this.returnOutL[idx] = 0;
      this.returnOutR[idx] = 0;
      return;
    }

    const busIdx = this.busIndexById.get(ret.sourceBusId);
    if (busIdx === undefined) {
      this.returnOutL[idx] = 0;
      this.returnOutR[idx] = 0;
      return;
    }

    let sL = this.busOutL[busIdx];
    let sR = this.busOutR[busIdx];

    const retKey = this.returnKeyByIdx[idx];
    const retChain = retKey ? this.insertChainsByPoint.get(retKey) : undefined;
    const retChainBypassed = retKey ? this.chainBypassedByPoint.get(retKey) : true;
    if (retChain && retChain.length > 0 && !retChainBypassed) {
      for (let p = 0; p < retChain.length; p++) {
        retChain[p].processStereo(sL, sR, this.pairScratch);
        sL = applyStabilityGuard(this.pairScratch.left);
        sR = applyStabilityGuard(this.pairScratch.right);
      }
    }

    convertChannelFormat(
      sL * nextVol,
      sR * nextVol,
      ret.channelFormat,
      'stereo',
      'auto',
      ret.pan,
      this.convScratch
    );

    const comp = this.returnCompensators.get(ret.id);
    if (comp) {
      comp.process(this.convScratch.left, this.convScratch.right, this.pdcScratch);
      this.returnOutL[idx] = this.pdcScratch.left;
      this.returnOutR[idx] = this.pdcScratch.right;
    } else {
      this.returnOutL[idx] = this.convScratch.left;
      this.returnOutR[idx] = this.convScratch.right;
    }

    // Parallel sends emitted FROM this Return to other buses (Spec 5)
    if (this.sendConnsBySource.has(ret.id)) {
      this.emitSourceSignalSample(
        ret.id,
        this.returnOutL[idx],
        this.returnOutR[idx],
        'stereo'
      );
    }

    const destId = ret.destinationNodeId || 'master-bus';
    if (destId !== 'master-bus') {
      this.routeSignalToDestination(destId, this.returnOutL[idx], this.returnOutR[idx]);
      return;
    }

    this.masterRetAccumL += this.returnOutL[idx];
    this.masterRetAccumR += this.returnOutR[idx];
  }

  public isTrackFedByRecordBus(trackNumber: number): boolean {
    if (trackNumber < 1 || trackNumber >= this.trackBusRecArmed.length) return false;
    return this.trackBusRecArmed[trackNumber];
  }

  public getTrackRecordBusContribution(trackNumber: number): number {
    if (trackNumber < 1 || trackNumber >= this.trackBusRecAccum.length) return 0;
    return this.trackBusRecAccum[trackNumber];
  }

  public getOutputGain(outputNodeId: 'output-line' | 'output-offline-render'): {
    enabled: boolean;
    gain: number;
  } {
    return outputNodeId === 'output-offline-render'
      ? this.cachedOutputOfflineGain
      : this.cachedOutputLineGain;
  }

  public processMasterChainSample(inL: number, inR: number, out: StereoSamplePair): void {
    const absInL = Math.abs(inL);
    const absInR = Math.abs(inR);
    this.masterInRmsL += (absInL - this.masterInRmsL) * (absInL > this.masterInRmsL ? 0.04 : 0.0015);
    this.masterInRmsR += (absInR - this.masterInRmsR) * (absInR > this.masterInRmsR ? 0.04 : 0.0015);

    this.processInsertionPointSample('master:master-bus', inL, inR, out);

    const absOutL = Math.abs(out.left);
    const absOutR = Math.abs(out.right);
    this.masterOutRmsL +=
      (absOutL - this.masterOutRmsL) * (absOutL > this.masterOutRmsL ? 0.04 : 0.0015);
    this.masterOutRmsR +=
      (absOutR - this.masterOutRmsR) * (absOutR > this.masterOutRmsR ? 0.04 : 0.0015);
  }

  public getMasterTelemetryLevels(): {
    inputL: number;
    inputR: number;
    outputL: number;
    outputR: number;
  } {
    return {
      inputL: this.masterInRmsL,
      inputR: this.masterInRmsR,
      outputL: this.masterOutRmsL,
      outputR: this.masterOutRmsR,
    };
  }
}
