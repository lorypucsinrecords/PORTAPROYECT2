import { PROJECT_SAMPLE_RATE, StreamingCubicResampler } from '../audio/AudioStandard';
import { SparseTapeMedium, TAPE_CHUNK_SAMPLES, TapeDefect } from '../cassette/Cassette';
import { getCassettePhysicalLengthMetersForFormat } from '../cassette/CassetteFormat';
import {
  base64ToFloat32,
  SerializedSparseChunk,
} from '../cassette/CassetteLibrary';
import { UniversalProcessorType } from '../dsp/effects/UniversalProcessorCatalog';
import { TapeFormulationId } from '../dsp/tape/TapeProfiles';
import { KernelTelemetrySnapshot, Tascam244DspKernel } from '../dsp/tape/TapeCoreKernel';
import { MachineId, MonitoringMode, RecordingMode } from '../machines/Machine';
import type { PortastudioHardwareConfig } from '../machines/MachineHardwareConfig';
import { resolveMachineHardwareConfig } from '../machines/MachineRegistry';
import { AccessInsertType } from '../mixer/Channel';
import { UniversalRoutingGraphConfig } from '../routing/UniversalRoutingTypes';
import { ChannelMixerState, TransportSnapshot } from '../session/Session';
import { TransportEngine } from './TransportEngine';

export interface WorkletTapeChunk {
  trackIndex: number;
  chunkId: number;
  data: Float32Array;
}

export type WorkletInboundMessage =
  | {
      type: 'initState';
      machineId?: MachineId;
      totalLengthMeters: number;
      channels: ChannelMixerState[];
      recordingMode: RecordingMode;
      monitoringMode: MonitoringMode;
      dbxEnabled: boolean;
      masterFader: number;
      auxReturnGain: number;
      auxLoopback: boolean;
      phonesLevel: number;
      availablePhysicalInputs: number;
      cassetteProfile: {
        formulationId: TapeFormulationId;
        biasOffset: number;
        coercivityRetention: number;
        defects: TapeDefect[];
      };
      transportSnapshot: TransportSnapshot;
      universalRouting: UniversalRoutingGraphConfig;
      chunks?: SerializedSparseChunk[];
      binaryChunks?: WorkletTapeChunk[];
    }
  | { type: 'play' }
  | { type: 'stop' }
  | { type: 'pause' }
  | { type: 'record' }
  | { type: 'recordReady' }
  | { type: 'rewind' }
  | { type: 'fastForward' }
  | { type: 'zeroReturn' }
  | { type: 'resetZeroCounter' }
  | { type: 'punchOutToPlay' }
  | { type: 'restoreTransport'; snapshot: TransportSnapshot }
  | { type: 'pitch'; value: number }
  | { type: 'channel'; index: number; params: ChannelMixerState; immediate?: boolean }
  | { type: 'masterFader'; value: number; immediate?: boolean }
  | { type: 'dbx'; value: boolean }
  | { type: 'monitoring'; value: MonitoringMode }
  | { type: 'recordingMode'; value: RecordingMode }
  | { type: 'auxReturn'; value: number; immediate?: boolean }
  | { type: 'auxLoopback'; value: boolean }
  | { type: 'phonesLevel'; value: number; immediate?: boolean }
  | { type: 'availablePhysicalInputs'; value: number }
  | {
      type: 'cassetteProfile';
      formulationId: TapeFormulationId;
      biasOffset: number;
      coercivityRetention: number;
      defects: TapeDefect[];
    }
  | { type: 'accessInsert'; index: number; insert: AccessInsertType | UniversalProcessorType }
  | { type: 'universalRouting'; config: UniversalRoutingGraphConfig; immediate?: boolean }
  | {
      type: 'routingSlotParams';
      slotId: string;
      params: Record<string, number>;
      bypassed?: boolean;
      immediate?: boolean;
    }
  | {
      type: 'routingConnParams';
      connId: string;
      patch: {
        enabled?: boolean;
        gain?: number;
        pan?: number;
        preFader?: boolean;
        insertTap?: 'pre-insert' | 'post-insert';
        chainBypassed?: boolean;
      };
    }
  | {
      type: 'routingReturnState';
      retId: string;
      patch: {
        volume?: number;
        pan?: number;
        mute?: boolean;
        solo?: boolean;
        chainBypassed?: boolean;
      };
    }
  | {
      type: 'routingBusState';
      busId: string;
      patch: {
        gain?: number;
        pan?: number;
        muted?: boolean;
        chainBypassed?: boolean;
      };
    }
  | {
      type: 'loadTapeChunks';
      totalLengthMeters: number;
      chunks?: SerializedSparseChunk[];
      binaryChunks?: WorkletTapeChunk[];
      replaceExisting?: boolean;
    }
  | {
      type: 'eraseTrackRange';
      trackIndex: number;
      startSample: number;
      endSample: number;
      residualAttenuation?: number;
    }
  | { type: 'requestTapeSync'; requestId?: string; full?: boolean }
  | { type: 'setMachine'; machineId: MachineId }
  | { type: 'injectTestError'; message?: string }
  | { type: 'dispose' };

export type WorkletOutboundMessage =
  | {
      type: 'ready';
      deviceSampleRate: number;
      projectSampleRate: number;
      machineId: MachineId;
    }
  | {
      type: 'telemetry';
      telemetry: KernelTelemetrySnapshot;
      transport: TransportSnapshot;
      errorCount: number;
      processedSamples: number;
    }
  | {
      type: 'tapeSync';
      requestId?: string;
      chunks?: SerializedSparseChunk[];
      binaryChunks?: WorkletTapeChunk[];
      transport: TransportSnapshot;
    }
  | {
      type: 'error';
      message: string;
      errorCount: number;
      recovered: boolean;
    };

const INITIAL_SCRATCH_CAP = 8192;
const INPUT_QUEUE_CAP = 16384;

/**
 * Pure, DOM-free AudioWorklet DSP host running Tascam244DspKernel at 48,000 Hz canonical
 * project sample rate with zero-allocation per-block execution, automatic conversion from/to
 * arbitrary physical device sample rates, error isolation/recovery, and throttled telemetry.
 */
export class WorkletProcessorCore {
  public readonly deviceSampleRate: number;
  public readonly projectSampleRate: number = PROJECT_SAMPLE_RATE;

  private hardwareConfig: PortastudioHardwareConfig;
  private tape: SparseTapeMedium;
  private transport: TransportEngine;
  private kernel: Tascam244DspKernel;
  private readonly postOutbound: (msg: WorkletOutboundMessage) => void;

  private disposed = false;
  private errorCount = 0;
  private totalDeviceSamplesProcessed = 0;
  private samplesSinceLastTelemetry = 0;
  private readonly telemetryIntervalSamples: number;
  private simulatedErrorMessage: string | null = null;

  // Resamplers (identity zero-copy when deviceSampleRate === 48000)
  private readonly isIdentityRate: boolean;
  private readonly inResamplers: [
    StreamingCubicResampler,
    StreamingCubicResampler,
    StreamingCubicResampler,
    StreamingCubicResampler,
  ];
  private readonly outResamplerL: StreamingCubicResampler;
  private readonly outResamplerR: StreamingCubicResampler;

  // Pre-allocated audio scratch buffers (0 heap allocations in steady-state process loop)
  private scratchCap = INITIAL_SCRATCH_CAP;
  private resampIn: [Float32Array, Float32Array, Float32Array, Float32Array];
  private kernelOutL: Float32Array;
  private kernelOutR: Float32Array;
  private inPullScratch: Float32Array;
  private emptyIn: Float32Array;
  private readonly inQueue: [Float32Array, Float32Array, Float32Array, Float32Array];
  private readonly inQueueLen: [number, number, number, number] = [2, 2, 2, 2];

  // Track dirty tape chunks during RECORD so tape syncs on punch-out/stop without scanning full cassette
  private wasRecording = false;
  private readonly dirtyChunkFlags: [Set<number>, Set<number>, Set<number>, Set<number>] = [
    new Set(),
    new Set(),
    new Set(),
    new Set(),
  ];

  // Reusable telemetry payload shell
  private readonly telemetryMsg: Extract<WorkletOutboundMessage, { type: 'telemetry' }>;

  constructor(
    deviceSampleRate: number,
    postOutbound: (msg: WorkletOutboundMessage) => void,
    initialLengthMeters?: number,
    machineId?: MachineId
  ) {
    this.deviceSampleRate = Math.max(8000, deviceSampleRate || PROJECT_SAMPLE_RATE);
    this.postOutbound = postOutbound;
    this.isIdentityRate = Math.abs(this.deviceSampleRate - this.projectSampleRate) < 0.5;
    this.telemetryIntervalSamples = Math.max(512, Math.floor(this.deviceSampleRate / 30)); // ~30 Hz UI cadence
    this.hardwareConfig = resolveMachineHardwareConfig(machineId).hardwareConfig;

    const resolvedLengthMeters =
      initialLengthMeters ??
      getCassettePhysicalLengthMetersForFormat(
        this.hardwareConfig.cassette.defaultLengthCode,
        this.hardwareConfig.cassette.defaultFormatSpec
      );

    this.tape = new SparseTapeMedium(
      resolvedLengthMeters,
      this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec,
      this.projectSampleRate
    );
    this.transport = new TransportEngine(
      resolvedLengthMeters,
      this.hardwareConfig.transport,
      this.hardwareConfig.cassette.defaultFormatSpec,
      { hasZeroReturn: this.hardwareConfig.controls.hasZeroReturn }
    );
    this.kernel = new Tascam244DspKernel(
      this.projectSampleRate,
      this.tape,
      this.transport,
      this.hardwareConfig
    );

    this.inResamplers = [
      new StreamingCubicResampler(this.deviceSampleRate, this.projectSampleRate),
      new StreamingCubicResampler(this.deviceSampleRate, this.projectSampleRate),
      new StreamingCubicResampler(this.deviceSampleRate, this.projectSampleRate),
      new StreamingCubicResampler(this.deviceSampleRate, this.projectSampleRate),
    ];
    this.outResamplerL = new StreamingCubicResampler(this.projectSampleRate, this.deviceSampleRate);
    this.outResamplerR = new StreamingCubicResampler(this.projectSampleRate, this.deviceSampleRate);

    this.resampIn = [
      new Float32Array(this.scratchCap),
      new Float32Array(this.scratchCap),
      new Float32Array(this.scratchCap),
      new Float32Array(this.scratchCap),
    ];
    this.kernelOutL = new Float32Array(this.scratchCap);
    this.kernelOutR = new Float32Array(this.scratchCap);
    this.inPullScratch = new Float32Array(this.scratchCap);
    this.emptyIn = new Float32Array(this.scratchCap);
    this.inQueue = [
      new Float32Array(INPUT_QUEUE_CAP),
      new Float32Array(INPUT_QUEUE_CAP),
      new Float32Array(INPUT_QUEUE_CAP),
      new Float32Array(INPUT_QUEUE_CAP),
    ];

    this.telemetryMsg = {
      type: 'telemetry',
      telemetry: this.kernel.getTelemetrySnapshot(),
      transport: this.transport.getSnapshot(),
      errorCount: 0,
      processedSamples: 0,
    };

    this.postOutbound({
      type: 'ready',
      deviceSampleRate: this.deviceSampleRate,
      projectSampleRate: this.projectSampleRate,
      machineId: this.hardwareConfig.identity.machineId,
    });
  }

  public getHardwareConfig(): PortastudioHardwareConfig {
    return this.hardwareConfig;
  }

  public getKernel(): Tascam244DspKernel {
    return this.kernel;
  }

  public getTransport(): TransportEngine {
    return this.transport;
  }

  public getTape(): SparseTapeMedium {
    return this.tape;
  }

  public getErrorCount(): number {
    return this.errorCount;
  }

  public isDisposed(): boolean {
    return this.disposed;
  }

  private ensureScratchCapacity(needed: number): void {
    if (needed <= this.scratchCap) return;
    this.scratchCap = Math.max(needed * 2, this.scratchCap * 2);
    this.resampIn = [
      new Float32Array(this.scratchCap),
      new Float32Array(this.scratchCap),
      new Float32Array(this.scratchCap),
      new Float32Array(this.scratchCap),
    ];
    this.kernelOutL = new Float32Array(this.scratchCap);
    this.kernelOutR = new Float32Array(this.scratchCap);
    this.inPullScratch = new Float32Array(this.scratchCap);
    this.emptyIn = new Float32Array(this.scratchCap);
  }

  private applyChunksToTape(
    totalLengthMeters: number,
    chunks: readonly SerializedSparseChunk[] | undefined,
    binaryChunks: readonly WorkletTapeChunk[] | undefined,
    replaceExisting: boolean
  ): void {
    if (replaceExisting) {
      this.tape = new SparseTapeMedium(
        totalLengthMeters,
        this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec,
        this.projectSampleRate
      );
      this.transport = new TransportEngine(
        totalLengthMeters,
        this.hardwareConfig.transport,
        this.hardwareConfig.cassette.defaultFormatSpec,
        { hasZeroReturn: this.hardwareConfig.controls.hasZeroReturn }
      );
      const prevConfig = this.kernel.getUniversalRoutingConfig();
      this.kernel = new Tascam244DspKernel(
        this.projectSampleRate,
        this.tape,
        this.transport,
        this.hardwareConfig
      );
      this.kernel.setUniversalRoutingConfig(prevConfig, true);
    }
    if (binaryChunks && binaryChunks.length > 0) {
      for (const c of binaryChunks) {
        const baseSample = c.chunkId * TAPE_CHUNK_SAMPLES;
        for (let i = 0; i < c.data.length; i++) {
          this.tape.writeSample(c.trackIndex, baseSample + i, c.data[i]);
        }
      }
    }
    if (chunks && chunks.length > 0) {
      for (const c of chunks) {
        const data = base64ToFloat32(c.base64Float32);
        const baseSample = c.chunkId * TAPE_CHUNK_SAMPLES;
        for (let i = 0; i < data.length; i++) {
          this.tape.writeSample(c.trackIndex, baseSample + i, data[i]);
        }
      }
    }
  }

  private extractBinaryChunks(
    keys: ReadonlyArray<{ trackIndex: number; chunkId: number }>
  ): WorkletTapeChunk[] {
    const out: WorkletTapeChunk[] = [];
    for (const k of keys) {
      const start = k.chunkId * TAPE_CHUNK_SAMPLES;
      if (start >= this.tape.totalSamplesPerTrack) continue;
      const len = Math.min(TAPE_CHUNK_SAMPLES, this.tape.totalSamplesPerTrack - start);
      const data = new Float32Array(len);
      this.tape.readBlock(k.trackIndex, start, data, len);
      out.push({ trackIndex: k.trackIndex, chunkId: k.chunkId, data });
    }
    return out;
  }

  private flushDirtyChunks(requestId?: string, forceFull = false): void {
    let binaryChunks: WorkletTapeChunk[];
    if (forceFull) {
      const keys: Array<{ trackIndex: number; chunkId: number }> = [];
      for (let t = 0; t < 4; t++) {
        for (const chunkId of this.tape.getAllocatedChunkIds(t)) {
          keys.push({ trackIndex: t, chunkId });
        }
      }
      binaryChunks = this.extractBinaryChunks(keys);
    } else {
      const keys: Array<{ trackIndex: number; chunkId: number }> = [];
      for (let t = 0; t < 4; t++) {
        for (const chunkId of this.dirtyChunkFlags[t]) {
          keys.push({ trackIndex: t, chunkId });
        }
        this.dirtyChunkFlags[t].clear();
      }
      binaryChunks = this.extractBinaryChunks(keys);
    }

    this.postOutbound({
      type: 'tapeSync',
      requestId,
      binaryChunks,
      transport: this.transport.getSnapshot(),
    });
  }

  public handleMessage(msg: WorkletInboundMessage | unknown): void {
    if (!msg || typeof msg !== 'object') return;
    const m = msg as WorkletInboundMessage;

    try {
      switch (m.type) {
        case 'dispose':
          this.disposed = true;
          this.kernel.resetAllDspStates();
          return;

        case 'injectTestError':
          this.simulatedErrorMessage = m.message ?? 'Simulated AudioWorklet DSP fault';
          return;

        case 'setMachine': {
          this.hardwareConfig = resolveMachineHardwareConfig(m.machineId).hardwareConfig;
          const totalLen = getCassettePhysicalLengthMetersForFormat(
            this.hardwareConfig.cassette.defaultLengthCode,
            this.hardwareConfig.cassette.defaultFormatSpec
          );
          this.tape = new SparseTapeMedium(
            totalLen,
            this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec,
            this.projectSampleRate
          );
          this.transport = new TransportEngine(
            totalLen,
            this.hardwareConfig.transport,
            this.hardwareConfig.cassette.defaultFormatSpec,
            { hasZeroReturn: this.hardwareConfig.controls.hasZeroReturn }
          );
          this.kernel = new Tascam244DspKernel(
            this.projectSampleRate,
            this.tape,
            this.transport,
            this.hardwareConfig
          );
          return;
        }

        case 'initState': {
          if (m.machineId !== undefined) {
            this.hardwareConfig = resolveMachineHardwareConfig(m.machineId).hardwareConfig;
          }
          this.tape = new SparseTapeMedium(
            m.totalLengthMeters,
            this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec,
            this.projectSampleRate
          );
          if (m.binaryChunks && m.binaryChunks.length > 0) {
            for (const c of m.binaryChunks) {
              const baseSample = c.chunkId * TAPE_CHUNK_SAMPLES;
              for (let i = 0; i < c.data.length; i++) {
                this.tape.writeSample(c.trackIndex, baseSample + i, c.data[i]);
              }
            }
          } else if (m.chunks && m.chunks.length > 0) {
            for (const c of m.chunks) {
              const data = base64ToFloat32(c.base64Float32);
              const baseSample = c.chunkId * TAPE_CHUNK_SAMPLES;
              for (let i = 0; i < data.length; i++) {
                this.tape.writeSample(c.trackIndex, baseSample + i, data[i]);
              }
            }
          }
          this.transport = new TransportEngine(
            m.totalLengthMeters,
            this.hardwareConfig.transport,
            this.hardwareConfig.cassette.defaultFormatSpec,
            { hasZeroReturn: this.hardwareConfig.controls.hasZeroReturn }
          );
          this.transport.restoreSnapshot(m.transportSnapshot);
          this.kernel = new Tascam244DspKernel(
            this.projectSampleRate,
            this.tape,
            this.transport,
            this.hardwareConfig
          );
          this.kernel.setRecordingMode(m.recordingMode);
          this.kernel.setMonitoringMode(m.monitoringMode);
          this.kernel.setDbxEnabled(m.dbxEnabled);
          this.kernel.setMasterFader(m.masterFader, true);
          this.kernel.setAuxReturnGain(m.auxReturnGain, true);
          this.kernel.aux.setLoopbackEnabled(m.auxLoopback);
          this.kernel.setPhonesLevel(m.phonesLevel, true);
          this.kernel.setAvailablePhysicalInputs(m.availablePhysicalInputs);
          this.kernel.setCassetteProfile(
            m.cassetteProfile.formulationId,
            m.cassetteProfile.biasOffset,
            m.cassetteProfile.coercivityRetention,
            m.cassetteProfile.defects
          );
          this.kernel.setUniversalRoutingConfig(m.universalRouting, true);
          for (let i = 0; i < 4 && i < m.channels.length; i++) {
            this.kernel.setChannelState(i, m.channels[i], true);
          }
          for (let i = 0; i < 4; i++) {
            this.inResamplers[i].reset();
            this.dirtyChunkFlags[i].clear();
          }
          this.outResamplerL.reset();
          this.outResamplerR.reset();
          this.wasRecording = this.transport.getSnapshot().state === 'RECORD';
          return;
        }

        case 'play':
          this.transport.pressPlay();
          return;
        case 'stop':
          this.transport.pressStop();
          if (this.wasRecording) {
            this.wasRecording = false;
            this.flushDirtyChunks();
          }
          return;
        case 'pause':
          this.transport.pressPause();
          if (this.wasRecording) {
            this.wasRecording = false;
            this.flushDirtyChunks();
          }
          return;
        case 'record':
          this.transport.pressRecord();
          return;
        case 'recordReady':
          this.transport.pressRecordReady();
          return;
        case 'rewind':
          this.transport.pressRewind();
          if (this.wasRecording) {
            this.wasRecording = false;
            this.flushDirtyChunks();
          }
          return;
        case 'fastForward':
          this.transport.pressFastForward();
          if (this.wasRecording) {
            this.wasRecording = false;
            this.flushDirtyChunks();
          }
          return;
        case 'zeroReturn':
          this.transport.pressZeroReturn();
          if (this.wasRecording) {
            this.wasRecording = false;
            this.flushDirtyChunks();
          }
          return;
        case 'resetZeroCounter':
          this.transport.resetZeroCounter();
          return;
        case 'punchOutToPlay':
          this.transport.punchOutToPlay();
          if (this.wasRecording) {
            this.wasRecording = false;
            this.flushDirtyChunks();
          }
          return;
        case 'restoreTransport':
          this.transport.restoreSnapshot(m.snapshot);
          return;
        case 'pitch':
          this.transport.setPitch(m.value);
          return;

        case 'channel':
          this.kernel.setChannelState(m.index, m.params, Boolean(m.immediate));
          return;
        case 'masterFader':
          this.kernel.setMasterFader(m.value, Boolean(m.immediate));
          return;
        case 'dbx':
          this.kernel.setDbxEnabled(Boolean(m.value));
          return;
        case 'monitoring':
          this.kernel.setMonitoringMode(m.value);
          return;
        case 'recordingMode':
          this.kernel.setRecordingMode(m.value);
          return;
        case 'auxReturn':
          this.kernel.setAuxReturnGain(m.value, Boolean(m.immediate));
          return;
        case 'auxLoopback':
          this.kernel.aux.setLoopbackEnabled(Boolean(m.value));
          return;
        case 'phonesLevel':
          this.kernel.setPhonesLevel(m.value, Boolean(m.immediate));
          return;
        case 'availablePhysicalInputs':
          this.kernel.setAvailablePhysicalInputs(m.value);
          return;
        case 'cassetteProfile':
          this.kernel.setCassetteProfile(
            m.formulationId,
            m.biasOffset,
            m.coercivityRetention,
            m.defects
          );
          return;

        case 'accessInsert':
          this.kernel.setChannelAccessInsert(m.index, m.insert);
          return;
        case 'universalRouting':
          this.kernel.setUniversalRoutingConfig(m.config, Boolean(m.immediate));
          return;
        case 'routingSlotParams':
          this.kernel.routingEngine.updateSlotParameters(
            m.slotId,
            m.params ?? {},
            m.bypassed,
            Boolean(m.immediate)
          );
          return;
        case 'routingConnParams':
          this.kernel.routingEngine.updateConnectionParams(m.connId, m.patch ?? {});
          return;
        case 'routingReturnState':
          this.kernel.routingEngine.updateReturnState(m.retId, m.patch ?? {});
          return;
        case 'routingBusState':
          this.kernel.routingEngine.updateBusState(m.busId, m.patch ?? {});
          return;

        case 'loadTapeChunks':
          this.applyChunksToTape(
            m.totalLengthMeters,
            m.chunks,
            m.binaryChunks,
            Boolean(m.replaceExisting)
          );
          return;
        case 'eraseTrackRange':
          this.tape.eraseRange(
            m.trackIndex,
            m.startSample,
            m.endSample,
            m.residualAttenuation ?? 0
          );
          return;
        case 'requestTapeSync':
          this.flushDirtyChunks(m.requestId, Boolean(m.full));
          return;
      }
    } catch (err) {
      this.errorCount += 1;
      this.postOutbound({
        type: 'error',
        message: err instanceof Error ? err.message : 'Error procesando mensaje en AudioWorklet.',
        errorCount: this.errorCount,
        recovered: true,
      });
    }
  }

  private markRecordedChunkRange(startMeters: number, endMeters: number): void {
    const speed = this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec;
    const minM = Math.min(startMeters, endMeters);
    const maxM = Math.max(startMeters, endMeters);
    const s0 = Math.max(0, Math.floor((minM / speed) * this.projectSampleRate) - 64);
    const s1 = Math.max(s0, Math.ceil((maxM / speed) * this.projectSampleRate) + 64);
    const c0 = Math.floor(s0 / TAPE_CHUNK_SAMPLES);
    const c1 = Math.floor(s1 / TAPE_CHUNK_SAMPLES);
    for (let t = 0; t < 4; t++) {
      for (let cid = c0; cid <= c1; cid++) {
        this.dirtyChunkFlags[t].add(cid);
      }
    }
  }

  /**
   * Executes one real-time audio block of arbitrary size `blockSize` at `deviceSampleRate`.
   * Returns false only after explicit `dispose` to signal AudioWorklet termination.
   */
  public process(
    inBus: readonly (Float32Array | undefined)[],
    outL: Float32Array,
    outR: Float32Array,
    blockSize: number
  ): boolean {
    if (this.disposed) {
      outL.fill(0, 0, blockSize);
      outR.fill(0, 0, blockSize);
      return false;
    }

    if (blockSize <= 0) return true;

    try {
      if (this.simulatedErrorMessage) {
        const msg = this.simulatedErrorMessage;
        this.simulatedErrorMessage = null;
        throw new Error(msg);
      }

      const startMeters = this.transport.getSnapshot().positionMeters;
      const startState = this.transport.getSnapshot().state;

      if (this.isIdentityRate) {
        this.ensureScratchCapacity(blockSize);
        const ch0 = inBus[0] && inBus[0].length >= blockSize ? inBus[0] : this.emptyIn;
        const ch1 = inBus[1] && inBus[1].length >= blockSize ? inBus[1] : this.emptyIn;
        const ch2 = inBus[2] && inBus[2].length >= blockSize ? inBus[2] : this.emptyIn;
        const ch3 = inBus[3] && inBus[3].length >= blockSize ? inBus[3] : this.emptyIn;

        this.kernel.processBlock({
          inputs: [ch0, ch1, ch2, ch3],
          outputs: [outL, outR],
          blockSize,
        });
      } else {
        // Compute exact number of 48 kHz internal samples needed for this blockSize output
        const neededInternal = this.outResamplerL.computeRequiredInputAdvance(blockSize);
        // Keep output L and R phases locked by checking R matches L (same sampleRate -> identical)
        void this.outResamplerR.computeRequiredInputAdvance(blockSize);

        this.ensureScratchCapacity(Math.max(blockSize, neededInternal + 4));

        for (let ch = 0; ch < 4; ch++) {
          const src = inBus[ch];
          const q = this.inQueue[ch];
          let qLen = this.inQueueLen[ch];
          // Append incoming device samples to per-channel FIFO
          if (qLen + blockSize <= INPUT_QUEUE_CAP) {
            if (src && src.length >= blockSize) {
              for (let i = 0; i < blockSize; i++) q[qLen + i] = src[i];
            } else {
              q.fill(0, qLen, qLen + blockSize);
            }
            qLen += blockSize;
          }

          const reqIn = this.inResamplers[ch].computeRequiredInputAdvance(neededInternal);
          const pullCount = Math.min(reqIn, qLen);
          for (let i = 0; i < pullCount; i++) {
            this.inPullScratch[i] = q[i];
          }
          // Shift small remainder (1..3 samples) cleanly
          const rem = qLen - pullCount;
          for (let i = 0; i < rem; i++) {
            q[i] = q[pullCount + i];
          }
          this.inQueueLen[ch] = rem;

          this.inResamplers[ch].processBlock(
            this.inPullScratch,
            pullCount,
            this.resampIn[ch],
            neededInternal
          );
        }

        if (neededInternal > 0) {
          this.kernel.processBlock({
            inputs: this.resampIn,
            outputs: [this.kernelOutL, this.kernelOutR],
            blockSize: neededInternal,
          });
        }

        this.outResamplerL.processBlock(this.kernelOutL, neededInternal, outL, blockSize);
        this.outResamplerR.processBlock(this.kernelOutR, neededInternal, outR, blockSize);
      }

      // Hard NaN / runaway safety clamp at DAC boundary
      for (let i = 0; i < blockSize; i++) {
        if (!Number.isFinite(outL[i])) outL[i] = 0;
        if (!Number.isFinite(outR[i])) outR[i] = 0;
      }

      const endSnap = this.transport.getSnapshot();
      if (startState === 'RECORD' || endSnap.state === 'RECORD') {
        this.wasRecording = true;
        this.markRecordedChunkRange(startMeters, endSnap.positionMeters);
      } else if (this.wasRecording) {
        this.wasRecording = false;
        this.flushDirtyChunks();
      }

      this.totalDeviceSamplesProcessed += blockSize;
      this.samplesSinceLastTelemetry += blockSize;
      if (this.samplesSinceLastTelemetry >= this.telemetryIntervalSamples) {
        this.samplesSinceLastTelemetry = 0;
        this.telemetryMsg.telemetry = this.kernel.getTelemetrySnapshot();
        this.telemetryMsg.transport = endSnap;
        this.telemetryMsg.errorCount = this.errorCount;
        this.telemetryMsg.processedSamples = this.totalDeviceSamplesProcessed;
        this.postOutbound(this.telemetryMsg);
      }
    } catch (err) {
      this.errorCount += 1;
      outL.fill(0, 0, blockSize);
      outR.fill(0, 0, blockSize);
      this.kernel.resetAllDspStates();
      for (let i = 0; i < 4; i++) this.inResamplers[i].reset();
      this.outResamplerL.reset();
      this.outResamplerR.reset();
      this.postOutbound({
        type: 'error',
        message: err instanceof Error ? err.message : 'Fallo interno en AudioWorklet DSP.',
        errorCount: this.errorCount,
        recovered: true,
      });
    }

    return true;
  }
}
