import {
  ImmutableSourceAsset,
  PROJECT_PCM_BIT_DEPTH,
  PROJECT_SAMPLE_RATE,
  resampleFloat32Sinc,
  StreamingCubicResampler,
} from '../audio/AudioStandard';
import { generateDemoFourTrackSession } from '../audio/demoStems';
import { encodePcmWav } from '../audio/wavEncoder';
import {
  CassetteState,
  createCassetteState,
  SparseTapeMedium,
  TAPE_CHUNK_SAMPLES,
  TapeDefect,
} from '../cassette/Cassette';
import { addPhysicalTapeDefect, applyStorageAging, applyTransportStress } from '../cassette/CassetteAging';
import { CassetteLengthCode, isCassetteCompatibleWithMachine } from '../cassette/CassetteFormat';
import {
  base64ToFloat32,
  exportPortableCassettePackage,
  restoreTapeMediumFromChunks,
  SerializedSparseChunk,
  serializeTapeMediumToChunks,
  StoredCassetteBundle,
} from '../cassette/CassetteLibrary';
import { computeReelGeometry, metersToNominalSeconds, nominalSecondsToMeters, ReelGeometry } from '../cassette/TapePosition';
import { DbxTypeIIEncoder } from '../dsp/noise-reduction/DbxTypeII';
import { DolbyBEncoder } from '../dsp/noise-reduction/DolbyB';
import { NOMINAL_0VU_INTERNAL } from '../dsp/preamps/TascamPreamp';
import { MagneticTapeStage } from '../dsp/tape/MagneticTapeStage';
import { KernelTelemetrySnapshot, Tascam244DspKernel } from '../dsp/tape/TapeCoreKernel';
import { TapeFormulationId } from '../dsp/tape/TapeProfiles';
import { UniversalProcessorType } from '../dsp/effects/UniversalProcessorCatalog';
import { Machine, MachineCapabilityProfile, MachineId, MonitoringMode, RecordingMode } from '../machines/Machine';
import type { PortastudioHardwareConfig } from '../machines/MachineHardwareConfig';
import { resolveMachineHardwareConfig } from '../machines/MachineRegistry';
import { AccessInsertType } from '../mixer/Channel';
import { createDefaultUniversalRoutingConfig } from '../routing/UniversalRoutingEngine';
import { UniversalRoutingGraphConfig } from '../routing/UniversalRoutingTypes';
import { createExternalStereoSupport, ExternalStereoSupport, StereoTrackPair } from '../session/ExternalMixdown';
import {
  ChannelMixerState,
  createInitialSessionForMachine,
  normalizeLoadedSession,
  Tascam244Session,
} from '../session/Session';
import { renderKernelOffline } from './OfflineRenderer';
import { RecordingEngine } from './RecordingEngine';
import { TransportEngine } from './TransportEngine';
import { WorkletInboundMessage, WorkletOutboundMessage, WorkletTapeChunk } from './WorkletProcessorCore';
import defaultWorkletModuleUrl from './worklets/tascam244Worklet.ts?worker&url';

export type AudioRealtimeBackend = 'uninitialized' | 'audioworklet' | 'scriptprocessor-fallback';

export interface AudioEngineOptions {
  machineId?: MachineId;
  createAudioContext?: (options?: AudioContextOptions) => AudioContext;
  createWorkletNode?: (ctx: AudioContext, name: string, options?: AudioWorkletNodeOptions) => AudioWorkletNode;
  workletModuleUrl?: string;
}

export interface EngineUiSnapshot {
  session: Tascam244Session;
  cassette: CassetteState;
  reelGeometry: ReelGeometry;
  telemetry: KernelTelemetrySnapshot;
  availablePhysicalInputs: number;
  externalSourceMode: 'microphone' | 'test-synth';
  micConnected: boolean;
  pedalArmed: boolean;
  auxReturnGain: number;
  auxLoopback: boolean;
  phonesLevel: number;
  accessInserts: [
    UniversalProcessorType,
    UniversalProcessorType,
    UniversalProcessorType,
    UniversalProcessorType,
  ];
  universalRouting: UniversalRoutingGraphConfig;
  machineProfile: MachineCapabilityProfile;
  hardwareConfig: PortastudioHardwareConfig;
  audioBackend: AudioRealtimeBackend;
  deviceSampleRate: number;
  projectSampleRate: number;
  pcmBitDepth: 24;
  workletError: string | null;
}

/**
 * Coordinates real-time Web Audio execution (AudioWorklet primary engine running
 * Tascam244DspKernel at 48 kHz, with isolated ScriptProcessorNode fallback only when
 * AudioWorklet is unavailable or fails), physical TransportEngine, RecordingEngine,
 * immutable source assets, Cassette lifecycle, and Offline 24-bit rendering.
 */
export class AudioEngine {
  private hardwareConfig: PortastudioHardwareConfig;
  private _machine: Machine;
  public readonly recordingEngine: RecordingEngine;

  public get machine(): Machine {
    return this._machine;
  }

  public getHardwareConfig(): PortastudioHardwareConfig {
    return this.hardwareConfig;
  }

  private ctx: AudioContext | null = null;
  private initPromise: Promise<AudioContext> | null = null;
  private workletNode: AudioWorkletNode | null = null;
  // Compatibility fallback node ONLY (never used when AudioWorklet succeeds)
  private fallbackProcessorNode: ScriptProcessorNode | null = null;
  private fallbackInResamplers: [
    StreamingCubicResampler,
    StreamingCubicResampler,
    StreamingCubicResampler,
    StreamingCubicResampler,
  ] | null = null;
  private fallbackOutResamplerL: StreamingCubicResampler | null = null;
  private fallbackOutResamplerR: StreamingCubicResampler | null = null;
  private fallbackInQueue: [Float32Array, Float32Array, Float32Array, Float32Array] | null = null;
  private fallbackInQueueLen: [number, number, number, number] = [2, 2, 2, 2];
  private fallbackResampIn: [Float32Array, Float32Array, Float32Array, Float32Array] | null = null;
  private fallbackPullScratch: Float32Array | null = null;
  private fallbackOutL: Float32Array | null = null;
  private fallbackOutR: Float32Array | null = null;

  private inputMerger: ChannelMergerNode | null = null;
  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private micSplitter: ChannelSplitterNode | null = null;
  private micInputGain: GainNode | null = null;
  private testSynthGain: GainNode | null = null;
  private captureInputs: [Float32Array, Float32Array, Float32Array, Float32Array] = [
    new Float32Array(2048),
    new Float32Array(2048),
    new Float32Array(2048),
    new Float32Array(2048),
  ];

  private audioBackend: AudioRealtimeBackend = 'uninitialized';
  private deviceSampleRate: number = PROJECT_SAMPLE_RATE;
  private workletTelemetry: KernelTelemetrySnapshot | null = null;
  private workletError: string | null = null;
  private workletErrorCount = 0;
  private pendingTapeSyncResolvers = new Map<string, () => void>();
  private readonly options: AudioEngineOptions;
  private readonly immutableSources = new Map<string, ImmutableSourceAsset>();

  private session: Tascam244Session;
  private cassette: CassetteState;
  private tape: SparseTapeMedium;
  private transport: TransportEngine;
  private kernel: Tascam244DspKernel;

  private availablePhysicalInputs = 1;
  private externalSourceMode: 'microphone' | 'test-synth' = 'microphone';
  private activeRecordStartMeters: number | null = null;
  private activeRecordTracks: Array<0 | 1 | 2 | 3> = [];
  private activeRecordGen = 1;
  private lastShuttleMeters = 0;
  private auxReturnGainState = 0.5;
  private auxLoopbackState = false;
  private phonesLevelState = 0.75;
  private accessInsertsState: [
    UniversalProcessorType,
    UniversalProcessorType,
    UniversalProcessorType,
    UniversalProcessorType,
  ] = ['bypass', 'bypass', 'bypass', 'bypass'];

  private onUpdate?: () => void;

  constructor(onUpdate?: () => void, options: AudioEngineOptions = {}) {
    this.onUpdate = onUpdate;
    this.options = options;
    const sampleRate = PROJECT_SAMPLE_RATE;

    const resolved = resolveMachineHardwareConfig(options.machineId);
    this.hardwareConfig = resolved.hardwareConfig;
    this._machine = resolved.machine;
    this.recordingEngine = new RecordingEngine(this.hardwareConfig);

    this.cassette = createCassetteState({
      id: 'cas-demo-1982',
      label: 'SESIÓN 1982 · TDK SA',
      formulationId: 'tdk-sa',
      lengthCode: this.hardwareConfig.cassette.defaultLengthCode,
      hardwareConfig: this.hardwareConfig,
    });

    this.tape = new SparseTapeMedium(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec,
      sampleRate
    );
    this.transport = new TransportEngine(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.transport,
      this.hardwareConfig.cassette.defaultFormatSpec,
      { hasZeroReturn: this.hardwareConfig.controls.hasZeroReturn }
    );
    this.kernel = new Tascam244DspKernel(
      sampleRate,
      this.tape,
      this.transport,
      this.hardwareConfig
    );
    this.session = createInitialSessionForMachine({
      id: 'sess-initial-244',
      cassetteId: this.cassette.id,
      machineId: this.hardwareConfig.identity.machineId,
      sampleRate,
      title: 'Sesión Demo 1982',
    });

    this.seedDemoCassetteContent();
    this.syncSessionToKernel(true);
  }

  private createActiveRecordNrEncoder(): { processSample: (x: number) => number } | null {
    if (
      this.hardwareConfig.noiseReduction.system === 'dbx-type-ii' &&
      this.session.mixer.dbxGlobalEnabled
    ) {
      return new DbxTypeIIEncoder(this.session.sampleRate);
    }
    if (
      this.hardwareConfig.noiseReduction.system === 'dolby-b' &&
      this.hardwareConfig.noiseReduction.enabledByDefault
    ) {
      return new DolbyBEncoder(this.session.sampleRate);
    }
    return null;
  }

  private seedDemoCassetteContent(): void {
    const stems = generateDemoFourTrackSession(this.session.sampleRate);
    const demoNames = [
      { pan: -0.08, fader: 0.72, lowGain: 2, highGain: 1.5, aux: 0.08, cueGain: 0.75, cuePan: 0 },
      { pan: 0.0, fader: 0.7, lowGain: 2.5, highGain: -1.5, aux: 0, cueGain: 0.75, cuePan: 0 },
      { pan: -0.4, fader: 0.68, lowGain: -1, highGain: 1, aux: 0.3, cueGain: 0.68, cuePan: -0.35 },
      { pan: 0.38, fader: 0.68, lowGain: -2, highGain: 2, aux: 0.4, cueGain: 0.68, cuePan: 0.35 },
    ];

    const endMeters = nominalSecondsToMeters(
      stems[0].length / this.session.sampleRate,
      this.hardwareConfig.tapeSpeed.nominalSpeedMetersPerSec
    );
    const useDbx =
      this.hardwareConfig.noiseReduction.system === 'dbx-type-ii' &&
      this.session.mixer.dbxGlobalEnabled;
    const useDolby =
      this.hardwareConfig.noiseReduction.system === 'dolby-b' &&
      this.hardwareConfig.noiseReduction.enabledByDefault;

    for (let ch = 0; ch < 4; ch++) {
      const encoder = this.createActiveRecordNrEncoder();
      const tapeStage = new MagneticTapeStage(this.session.sampleRate, this.hardwareConfig.tapeStage);
      tapeStage.configure(this.cassette.formulationId, 0.5, 1.0);

      const src = stems[ch];
      for (let i = 0; i < src.length; i++) {
        // Scale demo stems into 0 VU nominal (0.1) -> optional NR encode -> print onto TDK SA tape
        const nominalSample = src[i] * NOMINAL_0VU_INTERNAL;
        const encoded = encoder ? encoder.processSample(nominalSample) : nominalSample;
        const magnetized = tapeStage.processRecordSample(encoded);
        this.tape.writeSample(ch, i, magnetized);
      }

      this.recordingEngine.commitRecordedRegion({
        session: this.session,
        cassette: this.cassette,
        trackIndex: ch as 0 | 1 | 2 | 3,
        startMeters: 0,
        endMeters,
        generation: 1,
        recordingLevel: 0,
        dbxEnabled: useDbx,
        eraseState: 'clean',
        operationType: 'record',
      });

      const d = demoNames[ch];
      this.session.mixer.channels[ch] = {
        ...this.session.mixer.channels[ch],
        inputSelect: 'tape',
        pan: d.pan,
        fader: d.fader,
        eqLowMidGainDb: d.lowGain,
        eqMidHighGainDb: d.highGain,
        auxMode: d.aux > 0 ? 'post' : 'off',
        auxGain: d.aux,
        tapeCueGain: d.cueGain,
        tapeCuePan: d.cuePan,
      };
    }

    // Clear seed history clutter so session starts clean
    this.session.history = [
      {
        id: 'op-init-demo',
        timestampIso: new Date().toISOString(),
        type: 'insert-cassette',
        detail: useDbx
          ? 'Cassette TDK SA C-60 (4 pistas grabadas con DBX) insertado.'
          : useDolby
          ? 'Cassette TDK SA C-60 (4 pistas grabadas con Dolby B) insertado.'
          : 'Cassette TDK SA C-60 (4 pistas grabadas sin NR) insertado.',
      },
    ];
  }

  private ensureUniversalRouting(): UniversalRoutingGraphConfig {
    if (!this.session.universalRouting) {
      this.session.universalRouting = createDefaultUniversalRoutingConfig(
        this.machine.capabilities
      );
    }
    return this.session.universalRouting;
  }

  private syncAccessStateFromRouting(): void {
    const routing = this.ensureUniversalRouting();
    for (let i = 0; i < 4; i++) {
      const slot = routing.processorSlots.find((s) => s.id === `slot-ch${i + 1}-access`);
      this.accessInsertsState[i] = slot?.processorType ?? 'bypass';
    }
  }

  private postWorkletMessage(msg: WorkletInboundMessage): void {
    if (this.workletNode && this.audioBackend === 'audioworklet') {
      try {
        this.workletNode.port.postMessage(msg);
      } catch {
        // Ignore postMessage on detached port during teardown
      }
    }
  }

  private extractBinaryChunksForWorklet(): WorkletTapeChunk[] {
    const out: WorkletTapeChunk[] = [];
    for (let t = 0; t < 4; t++) {
      for (const chunkId of this.tape.getAllocatedChunkIds(t)) {
        const start = chunkId * TAPE_CHUNK_SAMPLES;
        const len = Math.min(TAPE_CHUNK_SAMPLES, this.tape.totalSamplesPerTrack - start);
        if (len <= 0) continue;
        const data = new Float32Array(len);
        this.tape.readBlock(t, start, data, len);
        out.push({ trackIndex: t, chunkId, data });
      }
    }
    return out;
  }

  private buildInitStateMessage(includeTapeChunks = true): Extract<WorkletInboundMessage, { type: 'initState' }> {
    return {
      type: 'initState',
      machineId: this.hardwareConfig.identity.machineId,
      totalLengthMeters: this.cassette.totalLengthMeters,
      channels: this.session.mixer.channels.map((c) => ({ ...c })),
      recordingMode: this.session.recordingMode,
      monitoringMode: this.session.monitoringMode,
      dbxEnabled: this.session.mixer.dbxGlobalEnabled,
      masterFader: this.session.mixer.masterFader,
      auxReturnGain: this.auxReturnGainState,
      auxLoopback: this.auxLoopbackState,
      phonesLevel: this.phonesLevelState,
      availablePhysicalInputs: this.availablePhysicalInputs,
      cassetteProfile: {
        formulationId: this.cassette.formulationId,
        biasOffset: 0.5,
        coercivityRetention: this.cassette.magneticState.coercivityRetention,
        defects: [...this.cassette.defects],
      },
      transportSnapshot: this.transport.getSnapshot(),
      universalRouting: this.ensureUniversalRouting(),
      binaryChunks: includeTapeChunks ? this.extractBinaryChunksForWorklet() : undefined,
    };
  }

  private applySerializedChunksToTape(
    chunks?: readonly SerializedSparseChunk[],
    binaryChunks?: readonly WorkletTapeChunk[]
  ): void {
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

  private handleWorkletOutboundMessage(msg: WorkletOutboundMessage): void {
    if (!msg || typeof msg !== 'object') return;
    switch (msg.type) {
      case 'ready':
        this.deviceSampleRate = msg.deviceSampleRate;
        return;

      case 'telemetry': {
        const prevPos = this.transport.getSnapshot().positionMeters;
        this.workletTelemetry = msg.telemetry;
        this.transport.restoreSnapshot(msg.transport);
        this.session.transport = msg.transport;
        this.cassette.currentPositionMeters = msg.transport.positionMeters;

        const deltaMeters = Math.abs(msg.transport.positionMeters - prevPos);
        if (
          msg.transport.state === 'FAST_FORWARD' ||
          msg.transport.state === 'REWIND' ||
          msg.transport.state === 'ZERO_RETURN'
        ) {
          this.lastShuttleMeters += deltaMeters;
          if (this.lastShuttleMeters > 1.0) {
            applyTransportStress(this.cassette, this.lastShuttleMeters, false);
            this.lastShuttleMeters = 0;
          }
        }

        const isEngagingOrRecording =
          msg.transport.state === 'RECORD' ||
          msg.transport.state === 'STARTING' ||
          msg.transport.state === 'SETTLING';
        if (this.activeRecordStartMeters !== null && !isEngagingOrRecording) {
          this.finalizeActiveRecordingRegion(msg.transport.positionMeters);
        }
        return;
      }

      case 'tapeSync':
        this.applySerializedChunksToTape(msg.chunks, msg.binaryChunks);
        this.transport.restoreSnapshot(msg.transport);
        this.session.transport = msg.transport;
        if (msg.requestId) {
          const resolver = this.pendingTapeSyncResolvers.get(msg.requestId);
          if (resolver) {
            this.pendingTapeSyncResolvers.delete(msg.requestId);
            resolver();
          }
        }
        return;

      case 'error':
        this.workletErrorCount = msg.errorCount;
        this.workletError = msg.message;
        this.onUpdate?.();
        return;
    }
  }

  public async syncWorkletTapeToMain(full = false, timeoutMs = 400): Promise<void> {
    if (!this.workletNode || this.audioBackend !== 'audioworklet') return;
    const requestId = `sync-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingTapeSyncResolvers.delete(requestId);
        resolve();
      }, timeoutMs);
      this.pendingTapeSyncResolvers.set(requestId, () => {
        clearTimeout(timer);
        resolve();
      });
      this.postWorkletMessage({ type: 'requestTapeSync', requestId, full });
    });
  }

  private syncSessionToKernel(immediate = false): void {
    this.kernel.setRecordingMode(this.session.recordingMode);
    this.kernel.setMonitoringMode(this.session.monitoringMode);
    this.kernel.setDbxEnabled(this.session.mixer.dbxGlobalEnabled);
    this.kernel.setMasterFader(this.session.mixer.masterFader, immediate);
    this.kernel.setAvailablePhysicalInputs(this.availablePhysicalInputs);
    this.kernel.setCassetteProfile(
      this.cassette.formulationId,
      0.5,
      this.cassette.magneticState.coercivityRetention,
      this.cassette.defects
    );
    this.kernel.setAuxReturnGain(this.auxReturnGainState, immediate);
    this.kernel.aux.setLoopbackEnabled(this.auxLoopbackState);
    this.kernel.setPhonesLevel(this.phonesLevelState, immediate);
    const routing = this.ensureUniversalRouting();
    this.kernel.setUniversalRoutingConfig(routing, immediate);
    this.syncAccessStateFromRouting();
    for (let i = 0; i < 4; i++) {
      this.kernel.setChannelState(i, this.session.mixer.channels[i], immediate);
    }

    if (this.workletNode && this.audioBackend === 'audioworklet') {
      this.postWorkletMessage(this.buildInitStateMessage(true));
    }
  }

  private createWebAudioContext(): AudioContext {
    if (this.options.createAudioContext) {
      try {
        return this.options.createAudioContext({ sampleRate: PROJECT_SAMPLE_RATE });
      } catch {
        return this.options.createAudioContext();
      }
    }
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    try {
      return new AudioCtx({ sampleRate: PROJECT_SAMPLE_RATE });
    } catch {
      return new AudioCtx();
    }
  }

  /**
   * Primary real-time path: initializes AudioWorkletProcessor module & node
   * executing Tascam244DspKernel at 48,000 Hz without duplicating DSP.
   */
  private async attachAudioWorkletProcessor(ctx: AudioContext): Promise<void> {
    if (!ctx.audioWorklet) {
      throw new Error('AudioWorklet API no disponible en este AudioContext.');
    }
    const workletUrl = this.options.workletModuleUrl ?? defaultWorkletModuleUrl;
    await ctx.audioWorklet.addModule(workletUrl);

    const nodeOptions: AudioWorkletNodeOptions = {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      channelCount: 4,
      channelCountMode: 'explicit',
      channelInterpretation: 'discrete',
    };
    const node = this.options.createWorkletNode
      ? this.options.createWorkletNode(ctx, 'tascam-244-processor', nodeOptions)
      : new AudioWorkletNode(ctx, 'tascam-244-processor', nodeOptions);

    this.workletNode = node;
    this.audioBackend = 'audioworklet';
    this.workletError = null;

    node.port.onmessage = (ev: MessageEvent<WorkletOutboundMessage>) => {
      this.handleWorkletOutboundMessage(ev.data);
    };

    node.onprocessorerror = () => {
      this.workletErrorCount += 1;
      this.workletError = 'Fallo en el hilo de AudioWorklet; cambiando a compatibilidad ScriptProcessor.';
      if (this.workletNode) {
        try {
          this.workletNode.disconnect();
        } catch {
          // ignore
        }
        this.workletNode = null;
      }
      if (this.ctx && !this.fallbackProcessorNode) {
        this.attachScriptProcessorFallback(this.ctx);
      }
      this.onUpdate?.();
    };

    if (this.inputMerger) {
      this.inputMerger.connect(node);
    }
    node.connect(ctx.destination);
    this.postWorkletMessage(this.buildInitStateMessage(true));
  }

  /**
   * Compatibility fallback ONLY (separated from the primary AudioWorklet path).
   * Invoked exclusively when AudioWorklet is unsupported or fails to initialize.
   * Uses StreamingCubicResampler when device sample rate differs from 48,000 Hz so pitch/speed remain locked.
   */
  private attachScriptProcessorFallback(ctx: AudioContext): void {
    const blockLen = 1024;
    const processor = ctx.createScriptProcessor(blockLen, 4, 2);
    this.fallbackProcessorNode = processor;
    this.audioBackend = 'scriptprocessor-fallback';

    const deviceRate = ctx.sampleRate || PROJECT_SAMPLE_RATE;
    const isIdentityRate = Math.abs(deviceRate - PROJECT_SAMPLE_RATE) < 0.5;
    if (!isIdentityRate) {
      this.fallbackInResamplers = [
        new StreamingCubicResampler(deviceRate, PROJECT_SAMPLE_RATE),
        new StreamingCubicResampler(deviceRate, PROJECT_SAMPLE_RATE),
        new StreamingCubicResampler(deviceRate, PROJECT_SAMPLE_RATE),
        new StreamingCubicResampler(deviceRate, PROJECT_SAMPLE_RATE),
      ];
      this.fallbackOutResamplerL = new StreamingCubicResampler(PROJECT_SAMPLE_RATE, deviceRate);
      this.fallbackOutResamplerR = new StreamingCubicResampler(PROJECT_SAMPLE_RATE, deviceRate);
      this.fallbackInQueue = [
        new Float32Array(8192),
        new Float32Array(8192),
        new Float32Array(8192),
        new Float32Array(8192),
      ];
      this.fallbackInQueueLen = [2, 2, 2, 2];
      this.fallbackResampIn = [
        new Float32Array(4096),
        new Float32Array(4096),
        new Float32Array(4096),
        new Float32Array(4096),
      ];
      this.fallbackPullScratch = new Float32Array(4096);
      this.fallbackOutL = new Float32Array(4096);
      this.fallbackOutR = new Float32Array(4096);
    }

    if (this.inputMerger) {
      this.inputMerger.connect(processor);
    }
    processor.connect(ctx.destination);

    processor.onaudioprocess = (ev) => {
      const outL = ev.outputBuffer.getChannelData(0);
      const outR = ev.outputBuffer.getChannelData(1);
      const blockSize = outL.length;

      const inCount = ev.inputBuffer.numberOfChannels;
      for (let ch = 0; ch < 4; ch++) {
        if (this.captureInputs[ch].length < blockSize) {
          this.captureInputs[ch] = new Float32Array(blockSize);
        }
        if (ch < inCount) {
          this.captureInputs[ch].set(ev.inputBuffer.getChannelData(ch).subarray(0, blockSize));
        } else {
          this.captureInputs[ch].fill(0, 0, blockSize);
        }
      }

      const prevPos = this.transport.getSnapshot().positionMeters;
      if (isIdentityRate || !this.fallbackOutResamplerL || !this.fallbackOutResamplerR || !this.fallbackInResamplers || !this.fallbackInQueue || !this.fallbackResampIn || !this.fallbackPullScratch || !this.fallbackOutL || !this.fallbackOutR) {
        this.kernel.processBlock({
          inputs: this.captureInputs,
          outputs: [outL, outR],
          blockSize,
        });
      } else {
        const neededInternal = this.fallbackOutResamplerL.computeRequiredInputAdvance(blockSize);
        void this.fallbackOutResamplerR.computeRequiredInputAdvance(blockSize);
        for (let ch = 0; ch < 4; ch++) {
          const q = this.fallbackInQueue[ch];
          let qLen = this.fallbackInQueueLen[ch];
          if (qLen + blockSize <= q.length) {
            q.set(this.captureInputs[ch].subarray(0, blockSize), qLen);
            qLen += blockSize;
          }
          const reqIn = this.fallbackInResamplers[ch].computeRequiredInputAdvance(neededInternal);
          const pullCount = Math.min(reqIn, qLen);
          this.fallbackPullScratch.set(q.subarray(0, pullCount), 0);
          const rem = qLen - pullCount;
          for (let i = 0; i < rem; i++) q[i] = q[pullCount + i];
          this.fallbackInQueueLen[ch] = rem;
          this.fallbackInResamplers[ch].processBlock(
            this.fallbackPullScratch,
            pullCount,
            this.fallbackResampIn[ch],
            neededInternal
          );
        }
        if (neededInternal > 0) {
          this.kernel.processBlock({
            inputs: this.fallbackResampIn,
            outputs: [this.fallbackOutL, this.fallbackOutR],
            blockSize: neededInternal,
          });
        }
        this.fallbackOutResamplerL.processBlock(this.fallbackOutL, neededInternal, outL, blockSize);
        this.fallbackOutResamplerR.processBlock(this.fallbackOutR, neededInternal, outR, blockSize);
      }

      const nextSnap = this.transport.getSnapshot();
      this.session.transport = nextSnap;
      this.cassette.currentPositionMeters = nextSnap.positionMeters;

      const deltaMeters = Math.abs(nextSnap.positionMeters - prevPos);
      if (nextSnap.state === 'FAST_FORWARD' || nextSnap.state === 'REWIND' || nextSnap.state === 'ZERO_RETURN') {
        this.lastShuttleMeters += deltaMeters;
        if (this.lastShuttleMeters > 1.0) {
          applyTransportStress(this.cassette, this.lastShuttleMeters, false);
          this.lastShuttleMeters = 0;
        }
      }

      const isEngagingOrRecording =
        nextSnap.state === 'RECORD' ||
        nextSnap.state === 'STARTING' ||
        nextSnap.state === 'SETTLING';
      if (this.activeRecordStartMeters !== null && !isEngagingOrRecording) {
        this.finalizeActiveRecordingRegion(nextSnap.positionMeters);
      }
    };
  }

  public async ensureAudioContext(): Promise<AudioContext> {
    if (this.ctx) {
      if (this.initPromise) {
        await this.initPromise;
      }
      if (this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }
      return this.ctx;
    }

    if (this.initPromise) {
      const ctx = await this.initPromise;
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      return ctx;
    }

    this.initPromise = (async () => {
      const ctx = this.createWebAudioContext();
      this.ctx = ctx;
      this.deviceSampleRate = ctx.sampleRate || PROJECT_SAMPLE_RATE;

      this.inputMerger = ctx.createChannelMerger(4);
      this.micInputGain = ctx.createGain();
      this.testSynthGain = ctx.createGain();
      this.micInputGain.connect(this.inputMerger, 0, 0);
      this.testSynthGain.connect(this.inputMerger, 0, 0);

      try {
        await this.attachAudioWorkletProcessor(ctx);
      } catch {
        // Explicit fallback ONLY when AudioWorklet cannot be loaded or is unsupported
        this.attachScriptProcessorFallback(ctx);
      }
      return ctx;
    })();

    try {
      const ctx = await this.initPromise;
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      return ctx;
    } finally {
      this.initPromise = null;
    }
  }

  public async connectMicrophone(): Promise<{ ok: boolean; channels: number; error?: string }> {
    try {
      const ctx = await this.ensureAudioContext();
      if (!this.micStream) {
        this.micStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
        });
        const settings = this.micStream.getAudioTracks()[0]?.getSettings();
        this.availablePhysicalInputs = Math.max(1, Math.min(4, settings?.channelCount ?? 1));
        this.kernel.setAvailablePhysicalInputs(this.availablePhysicalInputs);
        this.postWorkletMessage({
          type: 'availablePhysicalInputs',
          value: this.availablePhysicalInputs,
        });

        this.micSource = ctx.createMediaStreamSource(this.micStream);
        this.micSplitter = ctx.createChannelSplitter(4);
        this.micSource.connect(this.micSplitter);
        if (this.micInputGain) {
          this.micSplitter.connect(this.micInputGain, 0);
        }
        if (this.inputMerger) {
          for (let ch = 1; ch < this.availablePhysicalInputs; ch++) {
            this.micSplitter.connect(this.inputMerger, ch, ch);
          }
        }
      }
      this.externalSourceMode = 'microphone';
      this.onUpdate?.();
      return { ok: true, channels: this.availablePhysicalInputs };
    } catch (err) {
      return {
        ok: false,
        channels: this.availablePhysicalInputs,
        error: err instanceof Error ? err.message : 'No se pudo conectar la entrada de micrófono/línea.',
      };
    }
  }

  public async setExternalSourceMode(mode: 'microphone' | 'test-synth'): Promise<void> {
    this.externalSourceMode = mode;
    if (mode === 'test-synth') {
      await this.ensureAudioContext();
      this.availablePhysicalInputs = 1;
      this.kernel.setAvailablePhysicalInputs(1);
      this.postWorkletMessage({ type: 'availablePhysicalInputs', value: 1 });
    }
    this.onUpdate?.();
  }

  public async triggerTestSynthNote(freqHz: number, durationSec = 0.4): Promise<void> {
    const ctx = await this.ensureAudioContext();
    if (!this.testSynthGain) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const env = ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(freqHz, now);
    osc2.type = 'triangle';
    osc2.frequency.setValueAtTime(freqHz * 1.003, now);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(2200, now);
    filter.frequency.exponentialRampToValueAtTime(480, now + durationSec);

    env.gain.setValueAtTime(0.001, now);
    env.gain.linearRampToValueAtTime(0.55, now + 0.012);
    env.gain.exponentialRampToValueAtTime(0.001, now + durationSec);

    osc.connect(filter);
    osc2.connect(filter);
    filter.connect(env);
    env.connect(this.testSynthGain);
    osc.start(now);
    osc2.start(now);
    osc.stop(now + durationSec + 0.02);
    osc2.stop(now + durationSec + 0.02);
  }

  public getSnapshot(): EngineUiSnapshot {
    const tSnap = this.transport.getSnapshot();
    const activeTelemetry =
      this.audioBackend === 'audioworklet' && this.workletTelemetry
        ? this.workletTelemetry
        : this.kernel.getTelemetrySnapshot();
    return {
      session: this.session,
      cassette: this.cassette,
      reelGeometry: computeReelGeometry(
        tSnap.positionMeters,
        this.cassette.totalLengthMeters,
        tSnap.linearVelocityMetersPerSec,
        this.hardwareConfig.cassette.defaultFormatSpec
      ),
      telemetry: activeTelemetry,
      availablePhysicalInputs: this.availablePhysicalInputs,
      externalSourceMode: this.externalSourceMode,
      micConnected: this.micStream !== null,
      pedalArmed: true,
      auxReturnGain: this.auxReturnGainState,
      auxLoopback: this.auxLoopbackState,
      phonesLevel: this.phonesLevelState,
      accessInserts: [...this.accessInsertsState] as [
        UniversalProcessorType,
        UniversalProcessorType,
        UniversalProcessorType,
        UniversalProcessorType,
      ],
      universalRouting: this.kernel.getUniversalRoutingConfig(),
      machineProfile: this.hardwareConfig.capabilities,
      hardwareConfig: this.hardwareConfig,
      audioBackend: this.audioBackend,
      deviceSampleRate: this.deviceSampleRate,
      projectSampleRate: PROJECT_SAMPLE_RATE,
      pcmBitDepth: PROJECT_PCM_BIT_DEPTH,
      workletError: this.workletError,
    };
  }

  public getAudioBackendStatus(): {
    backend: AudioRealtimeBackend;
    deviceSampleRate: number;
    projectSampleRate: number;
    pcmBitDepth: 24;
    workletErrorCount: number;
    workletError: string | null;
  } {
    return {
      backend: this.audioBackend,
      deviceSampleRate: this.deviceSampleRate,
      projectSampleRate: PROJECT_SAMPLE_RATE,
      pcmBitDepth: PROJECT_PCM_BIT_DEPTH,
      workletErrorCount: this.workletErrorCount,
      workletError: this.workletError,
    };
  }

  public getImmutableSourceAsset(id: string): ImmutableSourceAsset | undefined {
    return this.immutableSources.get(id);
  }

  public listSourceAssets(): ImmutableSourceAsset[] {
    return Array.from(this.immutableSources.values());
  }

  public injectWorkletTestError(message?: string): void {
    this.postWorkletMessage({ type: 'injectTestError', message });
  }

  public setAvailablePhysicalInputs(count: number): void {
    this.availablePhysicalInputs = Math.max(1, Math.min(4, Math.floor(count)));
    this.kernel.setAvailablePhysicalInputs(this.availablePhysicalInputs);
    this.postWorkletMessage({ type: 'availablePhysicalInputs', value: this.availablePhysicalInputs });
    this.onUpdate?.();
  }

  public isDolbyBEnabled(): boolean {
    return this.kernel.isDolbyBEnabled();
  }

  public selectMachine(
    machineId: MachineId,
    options: { seedDemo?: boolean } = {}
  ): {
    ok: boolean;
    resolvedMachineId: MachineId;
    usedFallback: boolean;
    reason?: string;
  } {
    this.stop();
    const resolved = resolveMachineHardwareConfig(machineId);
    this.hardwareConfig = resolved.hardwareConfig;
    this._machine = resolved.machine;
    this.recordingEngine.setHardwareConfig(this.hardwareConfig);

    this.cassette = createCassetteState({
      id: `cas-${Date.now()}`,
      label: `SESIÓN · ${this.hardwareConfig.identity.shortName}`,
      formulationId: 'tdk-sa',
      lengthCode: this.hardwareConfig.cassette.defaultLengthCode,
      hardwareConfig: this.hardwareConfig,
    });
    this.tape = new SparseTapeMedium(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec,
      PROJECT_SAMPLE_RATE
    );
    this.transport = new TransportEngine(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.transport,
      this.hardwareConfig.cassette.defaultFormatSpec,
      { hasZeroReturn: this.hardwareConfig.controls.hasZeroReturn }
    );
    this.kernel = new Tascam244DspKernel(
      PROJECT_SAMPLE_RATE,
      this.tape,
      this.transport,
      this.hardwareConfig
    );
    this.session = createInitialSessionForMachine({
      id: `sess-${Date.now()}`,
      cassetteId: this.cassette.id,
      machineId: this.hardwareConfig.identity.machineId,
      sampleRate: PROJECT_SAMPLE_RATE,
    });
    if (options.seedDemo !== false) {
      this.seedDemoCassetteContent();
    }
    this.syncSessionToKernel(true);
    this.onUpdate?.();

    return {
      ok: !resolved.usedFallback,
      resolvedMachineId: resolved.resolvedMachineId,
      usedFallback: resolved.usedFallback,
      reason: resolved.reason,
    };
  }

  public resetToDemoCassette(): void {
    this.stop();
    this.cassette = createCassetteState({
      id: `cas-demo-1982-${Date.now()}`,
      label: 'SESIÓN 1982 · TDK SA',
      formulationId: 'tdk-sa',
      lengthCode: this.hardwareConfig.cassette.defaultLengthCode,
      hardwareConfig: this.hardwareConfig,
    });
    this.tape = new SparseTapeMedium(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec,
      PROJECT_SAMPLE_RATE
    );
    this.transport = new TransportEngine(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.transport,
      this.hardwareConfig.cassette.defaultFormatSpec,
      { hasZeroReturn: this.hardwareConfig.controls.hasZeroReturn }
    );
    this.kernel = new Tascam244DspKernel(
      PROJECT_SAMPLE_RATE,
      this.tape,
      this.transport,
      this.hardwareConfig
    );
    this.session = createInitialSessionForMachine({
      id: `sess-demo-${Date.now()}`,
      cassetteId: this.cassette.id,
      machineId: this.hardwareConfig.identity.machineId,
      sampleRate: PROJECT_SAMPLE_RATE,
      title: 'Sesión Demo 1982',
    });
    this.seedDemoCassetteContent();
    this.syncSessionToKernel(true);
    this.onUpdate?.();
  }

  public getTapeMedium(): SparseTapeMedium {
    return this.tape;
  }

  public getCassetteBundle(): StoredCassetteBundle {
    return {
      state: this.cassette,
      sampleRate: this.session.sampleRate,
      chunks: serializeTapeMediumToChunks(this.tape, this.cassette.durationMinutes * 60, this.session.sampleRate),
      updatedAtMs: Date.now(),
    };
  }

  public exportPortableCassetteJson(): string {
    return exportPortableCassettePackage(this.cassette, this.tape, this.session.sampleRate);
  }

  public insertCassetteBundle(bundle: StoredCassetteBundle): { ok: boolean; error?: string } {
    const compat = isCassetteCompatibleWithMachine(bundle.state.format, this.hardwareConfig.capabilities);
    if (!compat.compatible) {
      return { ok: false, error: compat.reason };
    }
    this.stop();
    this.cassette = JSON.parse(JSON.stringify(bundle.state)) as CassetteState;
    this.tape = restoreTapeMediumFromChunks(
      this.cassette,
      bundle.chunks,
      this.session.sampleRate,
      this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec
    );
    this.transport = new TransportEngine(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.transport,
      this.hardwareConfig.cassette.defaultFormatSpec,
      { hasZeroReturn: this.hardwareConfig.controls.hasZeroReturn }
    );
    this.kernel = new Tascam244DspKernel(
      this.session.sampleRate,
      this.tape,
      this.transport,
      this.hardwareConfig
    );
    this.session.cassetteId = this.cassette.id;
    this.session.transport = this.transport.getSnapshot();
    this.syncSessionToKernel(true);
    this.onUpdate?.();
    return { ok: true };
  }

  public insertNewBlankCassette(params: {
    label: string;
    formulationId: TapeFormulationId;
    lengthCode: CassetteLengthCode;
  }): void {
    this.stop();
    const form: 'tdk-sa' | 'maxell-udxl-ii' =
      params.formulationId === 'maxell-udxl-ii' ? 'maxell-udxl-ii' : 'tdk-sa';
    this.cassette = createCassetteState({
      id: `cas-${Date.now()}`,
      label: params.label,
      formulationId: form,
      lengthCode: params.lengthCode,
      hardwareConfig: this.hardwareConfig,
    });
    this.tape = new SparseTapeMedium(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec,
      this.session.sampleRate
    );
    this.transport = new TransportEngine(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.transport,
      this.hardwareConfig.cassette.defaultFormatSpec,
      { hasZeroReturn: this.hardwareConfig.controls.hasZeroReturn }
    );
    this.kernel = new Tascam244DspKernel(
      this.session.sampleRate,
      this.tape,
      this.transport,
      this.hardwareConfig
    );
    this.session = createInitialSessionForMachine({
      id: `sess-${Date.now()}`,
      cassetteId: this.cassette.id,
      machineId: this.hardwareConfig.identity.machineId,
      sampleRate: this.session.sampleRate,
      title: params.label,
    });
    this.syncSessionToKernel(true);
    this.onUpdate?.();
  }

  public loadFullSession(
    session: Omit<Tascam244Session, 'machineId'> & { machineId?: MachineId | null },
    bundle?: StoredCassetteBundle
  ): void {
    this.stop();
    const normalized = normalizeLoadedSession(session);
    const resolved = resolveMachineHardwareConfig(normalized.machineId);
    this.hardwareConfig = resolved.hardwareConfig;
    this._machine = resolved.machine;
    this.recordingEngine.setHardwareConfig(this.hardwareConfig);

    const targetRate = normalized.sampleRate || PROJECT_SAMPLE_RATE;
    if (bundle) {
      this.cassette = JSON.parse(JSON.stringify(bundle.state)) as CassetteState;
      this.tape = restoreTapeMediumFromChunks(
        this.cassette,
        bundle.chunks,
        targetRate,
        this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec
      );
    }
    this.transport = new TransportEngine(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.transport,
      this.hardwareConfig.cassette.defaultFormatSpec,
      { hasZeroReturn: this.hardwareConfig.controls.hasZeroReturn }
    );
    this.transport.restoreSnapshot(normalized.transport);
    this.kernel = new Tascam244DspKernel(
      targetRate,
      this.tape,
      this.transport,
      this.hardwareConfig
    );
    this.session = normalized;
    this.session.sampleRate = targetRate;
    this.syncSessionToKernel(true);
    this.session.universalRouting = JSON.parse(
      JSON.stringify(this.kernel.getUniversalRoutingConfig())
    ) as UniversalRoutingGraphConfig;
    this.onUpdate?.();
  }

  public updateChannel(index: number, next: ChannelMixerState): void {
    this.session.mixer.channels[index] = { ...next };
    this.kernel.setChannelState(index, next);
    this.postWorkletMessage({ type: 'channel', index, params: { ...next } });
    this.onUpdate?.();
  }

  public setChannelAccessInsert(index: number, insert: AccessInsertType | UniversalProcessorType): void {
    if (index < 0 || index > 3) return;
    this.accessInsertsState[index] = insert;
    this.kernel.setChannelAccessInsert(index, insert);
    this.postWorkletMessage({ type: 'accessInsert', index, insert });
    this.session.universalRouting = JSON.parse(
      JSON.stringify(this.kernel.getUniversalRoutingConfig())
    ) as UniversalRoutingGraphConfig;
    this.onUpdate?.();
  }

  public updateUniversalSlotParams(
    slotId: string,
    params: Record<string, number>,
    bypassed?: boolean
  ): void {
    const ok = this.kernel.routingEngine.updateSlotParameters(slotId, params, bypassed, false);
    if (ok) {
      this.postWorkletMessage({ type: 'routingSlotParams', slotId, params: { ...params }, bypassed });
      this.session.universalRouting = JSON.parse(
        JSON.stringify(this.kernel.getUniversalRoutingConfig())
      ) as UniversalRoutingGraphConfig;
      this.syncAccessStateFromRouting();
      this.onUpdate?.();
    }
  }

  public updateUniversalConnectionParams(
    connId: string,
    patch: {
      enabled?: boolean;
      gain?: number;
      pan?: number;
      preFader?: boolean;
      insertTap?: 'pre-insert' | 'post-insert';
      chainBypassed?: boolean;
    }
  ): void {
    const ok = this.kernel.routingEngine.updateConnectionParams(connId, patch);
    if (ok) {
      this.postWorkletMessage({ type: 'routingConnParams', connId, patch: { ...patch } });
      this.session.universalRouting = JSON.parse(
        JSON.stringify(this.kernel.getUniversalRoutingConfig())
      ) as UniversalRoutingGraphConfig;
      this.onUpdate?.();
    }
  }

  public updateUniversalReturnState(
    retId: string,
    patch: {
      volume?: number;
      pan?: number;
      mute?: boolean;
      solo?: boolean;
      chainBypassed?: boolean;
    }
  ): void {
    const ok = this.kernel.routingEngine.updateReturnState(retId, patch);
    if (ok) {
      this.postWorkletMessage({ type: 'routingReturnState', retId, patch: { ...patch } });
      this.session.universalRouting = JSON.parse(
        JSON.stringify(this.kernel.getUniversalRoutingConfig())
      ) as UniversalRoutingGraphConfig;
      this.onUpdate?.();
    }
  }

  public updateUniversalRouting(next: UniversalRoutingGraphConfig): void {
    this.session.universalRouting = JSON.parse(JSON.stringify(next)) as UniversalRoutingGraphConfig;
    this.kernel.setUniversalRoutingConfig(this.session.universalRouting, false);
    this.session.universalRouting = JSON.parse(
      JSON.stringify(this.kernel.getUniversalRoutingConfig())
    ) as UniversalRoutingGraphConfig;
    this.postWorkletMessage({ type: 'universalRouting', config: this.session.universalRouting });
    this.syncAccessStateFromRouting();
    this.onUpdate?.();
  }

  public resetUniversalRouting(): void {
    const def = createDefaultUniversalRoutingConfig(this.machine.capabilities);
    this.updateUniversalRouting(def);
  }

  public setRecordingMode(mode: RecordingMode): void {
    const effectiveMode = this.hardwareConfig.recording.supportedModes.includes(mode)
      ? mode
      : this.hardwareConfig.recording.defaultMode;
    this.session.recordingMode = effectiveMode;
    this.kernel.setRecordingMode(effectiveMode);
    this.postWorkletMessage({ type: 'recordingMode', value: effectiveMode });
    this.onUpdate?.();
  }

  public setMonitoringMode(mode: MonitoringMode): void {
    this.session.monitoringMode = mode;
    this.kernel.setMonitoringMode(mode);
    this.postWorkletMessage({ type: 'monitoring', value: mode });
    this.onUpdate?.();
  }

  public setDbxEnabled(enabled: boolean): void {
    const effective =
      this.hardwareConfig.noiseReduction.system === 'dbx-type-ii' &&
      (this.hardwareConfig.noiseReduction.switchable
        ? enabled
        : this.hardwareConfig.noiseReduction.enabledByDefault);
    this.session.mixer.dbxGlobalEnabled = effective;
    this.kernel.setDbxEnabled(effective);
    this.postWorkletMessage({ type: 'dbx', value: effective });
    this.onUpdate?.();
  }

  public setMasterFader(value: number): void {
    this.session.mixer.masterFader = value;
    this.kernel.setMasterFader(value);
    this.postWorkletMessage({ type: 'masterFader', value });
    this.onUpdate?.();
  }

  public setAuxReturnGain(value: number): void {
    this.auxReturnGainState = value;
    this.kernel.setAuxReturnGain(value);
    this.postWorkletMessage({ type: 'auxReturn', value });
    this.onUpdate?.();
  }

  public setAuxLoopback(enabled: boolean): void {
    this.auxLoopbackState = enabled;
    this.kernel.aux.setLoopbackEnabled(enabled);
    this.postWorkletMessage({ type: 'auxLoopback', value: enabled });
    this.onUpdate?.();
  }

  public setPhonesLevel(value: number): void {
    this.phonesLevelState = value;
    this.kernel.setPhonesLevel(value);
    this.postWorkletMessage({ type: 'phonesLevel', value });
    this.onUpdate?.();
  }

  public setPitch(pitchFraction: number): void {
    this.transport.setPitch(pitchFraction);
    this.session.transport = this.transport.getSnapshot();
    this.postWorkletMessage({ type: 'pitch', value: pitchFraction });
    this.onUpdate?.();
  }

  public setCassetteFormulation(formulationId: 'tdk-sa' | 'maxell-udxl-ii'): void {
    this.cassette.formulationId = formulationId;
    this.kernel.setCassetteProfile(
      formulationId,
      0.5,
      this.cassette.magneticState.coercivityRetention,
      this.cassette.defects
    );
    this.postWorkletMessage({
      type: 'cassetteProfile',
      formulationId,
      biasOffset: 0.5,
      coercivityRetention: this.cassette.magneticState.coercivityRetention,
      defects: [...this.cassette.defects],
    });
    this.onUpdate?.();
  }

  public async play(): Promise<void> {
    await this.ensureAudioContext();
    const curState = this.transport.getSnapshot().state;
    if (curState === 'RECORD') {
      // Punch-out seamlessly to playback!
      this.finalizeActiveRecordingRegion(this.transport.getSnapshot().positionMeters);
      this.transport.punchOutToPlay();
      this.postWorkletMessage({ type: 'punchOutToPlay' });
    } else if (curState === 'RECORD_READY' || curState === 'RECORD_PAUSE') {
      const check = this.recordingEngine.validateStartRecording(
        this.session,
        this.availablePhysicalInputs,
        true
      );
      if (check.allowed && check.routing) {
        if (curState === 'RECORD_READY' && this.session.recordingMode === 'four-channel') {
          this.recordingEngine.executeFourChannelPreErase(this.session, this.cassette, this.tape);
          for (let tr = 0; tr < 4; tr++) {
            this.postWorkletMessage({
              type: 'eraseTrackRange',
              trackIndex: tr,
              startSample: 0,
              endSample: this.tape.totalSamplesPerTrack,
              residualAttenuation: 0,
            });
          }
        }
        this.activeRecordStartMeters = this.transport.getSnapshot().positionMeters;
        this.activeRecordTracks = [...check.routing.armedTrackIndices];
        this.activeRecordGen = 1;
      }
      this.transport.pressPlay();
      this.postWorkletMessage({ type: 'play' });
    } else {
      this.transport.pressPlay();
      this.postWorkletMessage({ type: 'play' });
    }
    this.session.transport = this.transport.getSnapshot();
    this.onUpdate?.();
  }

  public pressRecordReady(destructiveEraseConfirmed = false): {
    ok: boolean;
    requiresDestructiveConfirmation?: boolean;
    warningMessage?: string;
    errorMessage?: string;
  } {
    const check = this.recordingEngine.validateStartRecording(
      this.session,
      this.availablePhysicalInputs,
      destructiveEraseConfirmed
    );
    if (!check.allowed) {
      return {
        ok: false,
        requiresDestructiveConfirmation: check.requiresDestructiveConfirmation,
        warningMessage: check.warningMessage,
        errorMessage: check.errorMessage,
      };
    }
    this.transport.pressRecordReady();
    this.session.transport = this.transport.getSnapshot();
    this.postWorkletMessage({ type: 'recordReady' });
    this.onUpdate?.();
    return { ok: true };
  }

  public async startOrPunchInRecord(destructiveEraseConfirmed = false): Promise<{
    ok: boolean;
    requiresDestructiveConfirmation?: boolean;
    warningMessage?: string;
    errorMessage?: string;
  }> {
    await this.ensureAudioContext();

    if (this.externalSourceMode === 'microphone' && !this.micStream) {
      await this.connectMicrophone();
    }

    const check = this.recordingEngine.validateStartRecording(
      this.session,
      this.availablePhysicalInputs,
      destructiveEraseConfirmed
    );

    if (!check.allowed || !check.routing) {
      return {
        ok: false,
        requiresDestructiveConfirmation: check.requiresDestructiveConfirmation,
        warningMessage: check.warningMessage,
        errorMessage: check.errorMessage,
      };
    }

    if (this.session.recordingMode === 'four-channel') {
      this.recordingEngine.executeFourChannelPreErase(this.session, this.cassette, this.tape);
      for (let tr = 0; tr < 4; tr++) {
        this.postWorkletMessage({
          type: 'eraseTrackRange',
          trackIndex: tr,
          startSample: 0,
          endSample: this.tape.totalSamplesPerTrack,
          residualAttenuation: 0,
        });
      }
    }

    this.activeRecordStartMeters = this.transport.getSnapshot().positionMeters;
    this.activeRecordTracks = [...check.routing.armedTrackIndices];
    this.activeRecordGen = 1;
    this.transport.pressRecord();
    this.session.transport = this.transport.getSnapshot();
    this.postWorkletMessage({ type: 'record' });
    this.onUpdate?.();
    return { ok: true };
  }

  public togglePunchInOut(destructiveEraseConfirmed = false): Promise<{
    ok: boolean;
    requiresDestructiveConfirmation?: boolean;
    warningMessage?: string;
    errorMessage?: string;
  }> {
    const state = this.transport.getSnapshot().state;
    if (state === 'RECORD') {
      this.finalizeActiveRecordingRegion(this.transport.getSnapshot().positionMeters);
      this.transport.punchOutToPlay();
      this.session.transport = this.transport.getSnapshot();
      this.postWorkletMessage({ type: 'punchOutToPlay' });
      this.onUpdate?.();
      return Promise.resolve({ ok: true });
    }
    return this.startOrPunchInRecord(destructiveEraseConfirmed);
  }

  private finalizeActiveRecordingRegion(endMeters: number): void {
    if (this.activeRecordStartMeters === null || this.activeRecordTracks.length === 0) return;
    const start = this.activeRecordStartMeters;
    if (endMeters > start + 0.002) {
      for (const idx of this.activeRecordTracks) {
        this.recordingEngine.commitRecordedRegion({
          session: this.session,
          cassette: this.cassette,
          trackIndex: idx,
          startMeters: start,
          endMeters,
          generation: this.activeRecordGen,
          recordingLevel: 0,
          dbxEnabled:
            this.hardwareConfig.noiseReduction.system === 'dbx-type-ii' &&
            this.session.mixer.dbxGlobalEnabled,
          operationType: this.session.recordingMode === 'four-channel' ? 'four-ch-rec' : 'punch-in',
        });
      }
    }
    this.activeRecordStartMeters = null;
    this.activeRecordTracks = [];
  }

  public stop(): void {
    const pos = this.transport.getSnapshot().positionMeters;
    if (this.activeRecordStartMeters !== null) {
      this.finalizeActiveRecordingRegion(pos);
    }
    this.transport.pressStop();
    this.session.transport = this.transport.getSnapshot();
    this.postWorkletMessage({ type: 'stop' });
    this.onUpdate?.();
  }

  public pause(): void {
    const pos = this.transport.getSnapshot().positionMeters;
    if (this.activeRecordStartMeters !== null && this.transport.getSnapshot().state === 'RECORD') {
      this.finalizeActiveRecordingRegion(pos);
    }
    this.transport.pressPause();
    this.session.transport = this.transport.getSnapshot();
    this.postWorkletMessage({ type: 'pause' });
    this.onUpdate?.();
  }

  public rewind(): void {
    if (this.activeRecordStartMeters !== null) {
      this.finalizeActiveRecordingRegion(this.transport.getSnapshot().positionMeters);
    }
    this.transport.pressRewind();
    this.session.transport = this.transport.getSnapshot();
    this.postWorkletMessage({ type: 'rewind' });
    this.onUpdate?.();
  }

  public fastForward(): void {
    if (this.activeRecordStartMeters !== null) {
      this.finalizeActiveRecordingRegion(this.transport.getSnapshot().positionMeters);
    }
    this.transport.pressFastForward();
    this.session.transport = this.transport.getSnapshot();
    this.postWorkletMessage({ type: 'fastForward' });
    this.onUpdate?.();
  }

  public zeroReturn(): void {
    if (!this.hardwareConfig.controls.hasZeroReturn) {
      return;
    }
    if (this.activeRecordStartMeters !== null) {
      this.finalizeActiveRecordingRegion(this.transport.getSnapshot().positionMeters);
    }
    this.transport.pressZeroReturn();
    this.session.transport = this.transport.getSnapshot();
    this.postWorkletMessage({ type: 'zeroReturn' });
    this.onUpdate?.();
  }

  public resetZeroCounter(): void {
    this.transport.resetZeroCounter();
    this.session.transport = this.transport.getSnapshot();
    this.postWorkletMessage({ type: 'resetZeroCounter' });
    this.onUpdate?.();
  }

  /**
   * Executes authentic magnetic bounce (Spec 14.1–14.2) through the complete
   * Playback -> DBX Decoder -> Mixer -> DBX Encoder -> Record Amp/Tape chain.
   */
  public bounceTracks(
    sourceTrackIndices: number[],
    targetTrackIndex: 0 | 1 | 2 | 3
  ): { ok: boolean; error?: string } {
    this.stop();
    const maxEndMeters = this.session.tracks.reduce(
      (acc, tr) => Math.max(acc, ...tr.recordings.map((r) => r.endPosition), 0),
      0
    );
    const durationSec = Math.max(
      4,
      metersToNominalSeconds(maxEndMeters, this.hardwareConfig.tapeSpeed.nominalSpeedMetersPerSec)
    );

    const res = this.recordingEngine.executeMagneticBounce({
      session: this.session,
      cassette: this.cassette,
      tape: this.tape,
      sourceTrackIndices,
      targetTrackIndex,
      durationSeconds: durationSec,
      processBounceAudio: (durationSamples) => {
        // Use isolated offline Transport + Kernel starting at 0 in PLAY mode over source tracks
        const bounceTransport = new TransportEngine(
          this.cassette.totalLengthMeters,
          this.hardwareConfig.transport,
          this.hardwareConfig.cassette.defaultFormatSpec,
          { hasZeroReturn: this.hardwareConfig.controls.hasZeroReturn }
        );
        const bounceKernel = new Tascam244DspKernel(
          this.session.sampleRate,
          this.tape,
          bounceTransport,
          this.hardwareConfig
        );
        bounceKernel.setDbxEnabled(this.session.mixer.dbxGlobalEnabled);
        bounceKernel.setMasterFader(this.session.mixer.masterFader, true);
        bounceKernel.setUniversalRoutingConfig(this.ensureUniversalRouting(), true);
        bounceKernel.setCassetteProfile(
          this.cassette.formulationId,
          0.5,
          this.cassette.magneticState.coercivityRetention,
          this.cassette.defects
        );
        for (let i = 0; i < 4; i++) {
          const isSource = sourceTrackIndices.includes(i);
          bounceKernel.setChannelState(
            i,
            {
              ...this.session.mixer.channels[i],
              inputSelect: isSource ? 'tape' : 'off',
              busLAssign: 'off',
              busRAssign: 'off',
            },
            true
          );
        }

        bounceTransport.pressPlay();
        for (let i = 0; i < 30; i++) bounceTransport.step(0.01);

        const rendered = renderKernelOffline({
          kernel: bounceKernel,
          totalSamples: durationSamples,
          blockSize: 256,
        });

        // Pass summed L+R through target active NR Encoder (DBX / Dolby B) + MagneticTapeStage!
        const encoder = this.createActiveRecordNrEncoder();
        const tapeStage = new MagneticTapeStage(this.session.sampleRate, this.hardwareConfig.tapeStage);
        tapeStage.configure(
          this.cassette.formulationId,
          0.5,
          this.cassette.magneticState.coercivityRetention
        );
        const mono = new Float32Array(durationSamples);
        for (let i = 0; i < durationSamples; i++) {
          const sumInternal = ((rendered.left[i] + rendered.right[i]) * 0.5) / 2.5;
          const enc = encoder ? encoder.processSample(sumInternal) : sumInternal;
          mono[i] = tapeStage.processRecordSample(enc);
        }
        return mono;
      },
    });

    if (res.ok) {
      this.syncSessionToKernel(true);
      this.onUpdate?.();
    }
    return { ok: res.ok, error: res.error };
  }

  /**
   * Renders stereo master mixdown offline via the exact same DSP kernel
   * and returns both downloadable 24-bit PCM 48kHz WAV Blob and ExternalStereoSupport metadata (Spec 14.3).
   */
  public renderStereoMixdown(deviceUsed = 'Grabador Estéreo Externo (CrO₂)'): {
    wavBlob: Blob;
    externalSupport: ExternalStereoSupport;
  } {
    const maxEndMeters = this.session.tracks.reduce(
      (acc, tr) => Math.max(acc, ...tr.recordings.map((r) => r.endPosition), 0),
      0
    );
    const rate = 1 + this.transport.getSnapshot().pitchFraction;
    const durationSec = Math.max(
      2,
      metersToNominalSeconds(maxEndMeters, this.hardwareConfig.tapeSpeed.nominalSpeedMetersPerSec) /
        Math.max(0.75, rate)
    );
    const totalSamples = Math.ceil(durationSec * this.session.sampleRate);

    const offTransport = new TransportEngine(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.transport,
      this.hardwareConfig.cassette.defaultFormatSpec,
      { hasZeroReturn: this.hardwareConfig.controls.hasZeroReturn }
    );
    offTransport.setPitch(this.transport.getSnapshot().pitchFraction);
    const offKernel = new Tascam244DspKernel(
      this.session.sampleRate,
      this.tape,
      offTransport,
      this.hardwareConfig
    );
    offKernel.setMonitoringMode('remix');
    offKernel.setDbxEnabled(this.session.mixer.dbxGlobalEnabled);
    offKernel.setMasterFader(this.session.mixer.masterFader, true);
    offKernel.setAuxReturnGain(this.kernel.aux.getAuxReturnGain(), true);
    offKernel.aux.setLoopbackEnabled(this.auxLoopbackState);
    offKernel.setUniversalRoutingConfig(this.ensureUniversalRouting(), true);
    offKernel.setCassetteProfile(
      this.cassette.formulationId,
      0.5,
      this.cassette.magneticState.coercivityRetention,
      this.cassette.defects
    );
    for (let i = 0; i < 4; i++) {
      offKernel.setChannelState(i, this.session.mixer.channels[i], true);
    }

    offTransport.pressPlay();
    for (let i = 0; i < 30; i++) offTransport.step(0.01);

    const rendered = renderKernelOffline({
      kernel: offKernel,
      totalSamples,
      blockSize: 256,
    });

    const offlineOutCfg = offKernel.routingEngine.getOutputGain('output-offline-render');
    const offlineGain = offlineOutCfg.enabled ? offlineOutCfg.gain : 0;
    if (Math.abs(offlineGain - 1) > 1e-4) {
      for (let i = 0; i < totalSamples; i++) {
        rendered.left[i] *= offlineGain;
        rendered.right[i] *= offlineGain;
      }
    }

    const wavArrayBuffer = encodePcmWav(
      [rendered.left, rendered.right],
      this.session.sampleRate,
      PROJECT_PCM_BIT_DEPTH
    );
    const wavBlob = new Blob([wavArrayBuffer], { type: 'audio/wav' });

    const externalSupport = createExternalStereoSupport({
      id: `ext-${Date.now()}`,
      title: `${this.cassette.shellState.label} — Mix Estéreo`,
      deviceUsed,
      sourceMachineId: this.session.machineId,
      sourceCassetteId: this.cassette.id,
      sampleRate: this.session.sampleRate,
      left: rendered.left,
      right: rendered.right,
    });

    this.session.history.push({
      id: `op-mix-${Date.now()}`,
      timestampIso: new Date().toISOString(),
      type: 'export-mixdown',
      detail: `Mixdown estéreo exportado a soporte externo (${deviceUsed}, 48kHz 24-bit PCM).`,
    });
    this.onUpdate?.();

    return { wavBlob, externalSupport };
  }

  public importExternalMixdownToTrackPair(
    support: ExternalStereoSupport,
    targetPair: StereoTrackPair
  ): { tracksWritten: [number, number] } {
    this.stop();
    const res = this.recordingEngine.rerecordExternalMixdownToTrackPair({
      session: this.session,
      cassette: this.cassette,
      tape: this.tape,
      external: support,
      targetPair,
      processChannelThroughRecordChain: (monoAudio) => {
        const resampled =
          support.sampleRate !== this.session.sampleRate
            ? resampleFloat32Sinc(monoAudio, support.sampleRate, this.session.sampleRate)
            : monoAudio;
        const encoder = this.createActiveRecordNrEncoder();
        const tapeStage = new MagneticTapeStage(this.session.sampleRate, this.hardwareConfig.tapeStage);
        tapeStage.configure(
          this.cassette.formulationId,
          0.5,
          this.cassette.magneticState.coercivityRetention
        );
        const out = new Float32Array(resampled.length);
        for (let i = 0; i < resampled.length; i++) {
          const internal = resampled[i] / 2.5;
          const enc = encoder ? encoder.processSample(internal) : internal;
          out[i] = tapeStage.processRecordSample(enc);
        }
        return out;
      },
    });
    this.syncSessionToKernel(true);
    this.onUpdate?.();
    return res;
  }

  /**
   * Imports raw float32 audio onto a track while:
   * 1) converting sample rate without altering pitch/speed (sinc SRC to 48,000 Hz),
   * 2) storing an untouched immutable canonical 48 kHz float32 source asset,
   * 3) printing destructively onto tape through optional DBX + MagneticTapeStage.
   */
  public importFloat32ToTrack(
    trackIndex: 0 | 1 | 2 | 3,
    monoInput: Float32Array,
    sourceSampleRate: number,
    label = `Pista ${trackIndex + 1} Importada`
  ): ImmutableSourceAsset {
    this.stop();
    const canonicalMono = resampleFloat32Sinc(monoInput, sourceSampleRate, this.session.sampleRate);
    const maxSamples = Math.min(this.tape.totalSamplesPerTrack, canonicalMono.length);
    const clippedMono = canonicalMono.subarray(0, maxSamples);

    const assetId = `src-${Date.now()}-${trackIndex + 1}`;
    const asset: ImmutableSourceAsset = {
      id: assetId,
      label,
      originalSampleRate: sourceSampleRate,
      projectSampleRate: this.session.sampleRate,
      bitDepth: PROJECT_PCM_BIT_DEPTH,
      channels: 1,
      lengthSamples: clippedMono.length,
      createdAtIso: new Date().toISOString(),
      channelData: [new Float32Array(clippedMono)],
    };
    this.immutableSources.set(assetId, asset);
    if (!this.session.sourceAssets) {
      this.session.sourceAssets = {};
    }
    this.session.sourceAssets[assetId] = {
      id: asset.id,
      label: asset.label,
      originalSampleRate: asset.originalSampleRate,
      projectSampleRate: asset.projectSampleRate,
      bitDepth: asset.bitDepth,
      channels: asset.channels,
      lengthSamples: asset.lengthSamples,
      createdAtIso: asset.createdAtIso,
    };

    this.tape.eraseRange(trackIndex, 0, clippedMono.length, 0);
    const useDbx =
      this.hardwareConfig.noiseReduction.system === 'dbx-type-ii' &&
      this.session.mixer.dbxGlobalEnabled;
    const encoder = this.createActiveRecordNrEncoder();
    const tapeStage = new MagneticTapeStage(this.session.sampleRate, this.hardwareConfig.tapeStage);
    tapeStage.configure(
      this.cassette.formulationId,
      0.5,
      this.cassette.magneticState.coercivityRetention
    );

    for (let i = 0; i < clippedMono.length; i++) {
      const internal = clippedMono[i] * NOMINAL_0VU_INTERNAL;
      const enc = encoder ? encoder.processSample(internal) : internal;
      this.tape.writeSample(trackIndex, i, tapeStage.processRecordSample(enc));
    }

    this.recordingEngine.commitRecordedRegion({
      session: this.session,
      cassette: this.cassette,
      trackIndex,
      startMeters: 0,
      endMeters: nominalSecondsToMeters(
        clippedMono.length / this.session.sampleRate,
        this.hardwareConfig.tapeSpeed.nominalSpeedMetersPerSec
      ),
      generation: 1,
      recordingLevel: 0,
      dbxEnabled: useDbx,
      operationType: 'record',
    });

    this.syncSessionToKernel(true);
    this.onUpdate?.();
    return asset;
  }

  public async importAudioFileToTrack(trackIndex: 0 | 1 | 2 | 3, file: File): Promise<void> {
    const ctx = await this.ensureAudioContext();
    const arr = await file.arrayBuffer();
    const decoded = await ctx.decodeAudioData(arr);

    // Sum decoded channels cleanly at original rate, then convert accurately to 48,000 Hz
    const len = decoded.length;
    const monoOrig = new Float32Array(len);
    const numCh = Math.max(1, decoded.numberOfChannels);
    const invCh = 1 / numCh;
    for (let c = 0; c < numCh; c++) {
      const data = decoded.getChannelData(c);
      for (let i = 0; i < len; i++) {
        monoOrig[i] += data[i] * invCh;
      }
    }

    this.importFloat32ToTrack(trackIndex, monoOrig, decoded.sampleRate, file.name);
  }

  public simulateStorageAging(yearsElapsed: number, tempC = 26, humidityPct = 62): { printThroughEvents: number } {
    this.stop();
    const res = applyStorageAging({
      cassette: this.cassette,
      tape: this.tape,
      yearsElapsed,
      ambientTempC: tempC,
      relativeHumidityPct: humidityPct,
      sampleRate: this.session.sampleRate,
      cassetteFormat: this.hardwareConfig.cassette.defaultFormatSpec,
    });
    this.syncSessionToKernel(true);
    this.onUpdate?.();
    return res;
  }

  public addPhysicalDefectAtCurrentPosition(params: {
    type: TapeDefect['type'];
    severity: number;
    lengthMeters: number;
    affectedTracks: Array<1 | 2 | 3 | 4>;
  }): void {
    const pos = this.transport.getSnapshot().positionMeters;
    addPhysicalTapeDefect(this.cassette, {
      type: params.type,
      position: pos,
      length: Math.max(0.01, Math.min(this.cassette.totalLengthMeters - pos, params.lengthMeters)),
      severity: params.severity,
      affectedTracks: params.affectedTracks,
    });
    this.kernel.setCassetteProfile(
      this.cassette.formulationId,
      0.5,
      this.cassette.magneticState.coercivityRetention,
      this.cassette.defects
    );
    this.postWorkletMessage({
      type: 'cassetteProfile',
      formulationId: this.cassette.formulationId,
      biasOffset: 0.5,
      coercivityRetention: this.cassette.magneticState.coercivityRetention,
      defects: [...this.cassette.defects],
    });
    this.onUpdate?.();
  }

  public removePhysicalDefect(defectId: string): void {
    this.cassette.defects = this.cassette.defects.filter((d) => d.id !== defectId);
    this.kernel.setCassetteProfile(
      this.cassette.formulationId,
      0.5,
      this.cassette.magneticState.coercivityRetention,
      this.cassette.defects
    );
    this.postWorkletMessage({
      type: 'cassetteProfile',
      formulationId: this.cassette.formulationId,
      biasOffset: 0.5,
      coercivityRetention: this.cassette.magneticState.coercivityRetention,
      defects: [...this.cassette.defects],
    });
    this.onUpdate?.();
  }

  public dispose(): void {
    this.stop();
    this.postWorkletMessage({ type: 'dispose' });

    for (const resolve of this.pendingTapeSyncResolvers.values()) {
      resolve();
    }
    this.pendingTapeSyncResolvers.clear();

    const safeDisconnect = (node: AudioNode | null) => {
      if (!node) return;
      try {
        node.disconnect();
      } catch {
        // ignore already-disconnected errors
      }
    };

    if (this.workletNode) {
      this.workletNode.port.onmessage = null;
      this.workletNode.onprocessorerror = null;
      safeDisconnect(this.workletNode);
      this.workletNode = null;
    }
    if (this.fallbackProcessorNode) {
      this.fallbackProcessorNode.onaudioprocess = null;
      safeDisconnect(this.fallbackProcessorNode);
      this.fallbackProcessorNode = null;
    }
    safeDisconnect(this.inputMerger);
    safeDisconnect(this.micInputGain);
    safeDisconnect(this.testSynthGain);
    safeDisconnect(this.micSplitter);
    safeDisconnect(this.micSource);
    this.inputMerger = null;
    this.micInputGain = null;
    this.testSynthGain = null;
    this.micSplitter = null;
    this.micSource = null;

    if (this.micStream) {
      this.micStream.getTracks().forEach((t) => t.stop());
      this.micStream = null;
    }
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.audioBackend = 'uninitialized';
    this.onUpdate = undefined;
  }
}
