import { describe, expect, it, vi } from 'vitest';
import {
  PROJECT_INTERNAL_FORMAT,
  PROJECT_PCM_BIT_DEPTH,
  PROJECT_SAMPLE_RATE,
  resampleFloat32Sinc,
  StreamingCubicResampler,
} from '../../audio/AudioStandard';
import { encodePcmWav } from '../../audio/wavEncoder';
import { SparseTapeMedium } from '../../cassette/Cassette';
import { TASCAM_244_CASSETTE_FORMAT } from '../../cassette/CassetteFormat';
import { serializeTapeMediumToChunks } from '../../cassette/CassetteLibrary';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { AudioEngine } from '../../engine/AudioEngine';
import { renderKernelOffline } from '../../engine/OfflineRenderer';
import { TransportEngine } from '../../engine/TransportEngine';
import { WorkletOutboundMessage, WorkletProcessorCore } from '../../engine/WorkletProcessorCore';
import { TASCAM_244_CAPABILITIES } from '../../machines/tascam244/Tascam244Config';
import { createDefaultUniversalRoutingConfig } from '../../routing/UniversalRoutingEngine';
import { ChannelMixerState, createInitialTascam244Session } from '../../session/Session';

function makeChannel(id: 1 | 2 | 3 | 4, overrides: Partial<ChannelMixerState> = {}): ChannelMixerState {
  return {
    id,
    inputSelect: 'tape',
    trimDb: 0,
    eqLowMidFreqHz: 250,
    eqLowMidGainDb: 0,
    eqMidHighFreqHz: 3000,
    eqMidHighGainDb: 0,
    auxMode: 'off',
    auxGain: 0,
    auxPan: 0,
    fader: 0.75,
    pan: 0,
    busLAssign: 'off',
    busRAssign: 'off',
    tapeCueGain: 0.75,
    tapeCuePan: 0,
    ...overrides,
  };
}

function estimateDominantFreqZeroCrossing(signal: Float32Array, sampleRate: number, skipStart = 4096): number {
  let crossings = 0;
  let firstIdx = -1;
  let lastIdx = -1;
  for (let i = Math.max(1, skipStart); i < signal.length; i++) {
    if (signal[i - 1] <= 0 && signal[i] > 0) {
      if (firstIdx < 0) firstIdx = i;
      lastIdx = i;
      crossings += 1;
    }
  }
  if (crossings <= 1 || lastIdx <= firstIdx) return 0;
  const periods = crossings - 1;
  const elapsedSec = (lastIdx - firstIdx) / sampleRate;
  return periods / elapsedSec;
}

function rms(buf: Float32Array, start = 0, end = buf.length): number {
  let acc = 0;
  const s = Math.max(0, start);
  const e = Math.min(buf.length, end);
  if (e <= s) return 0;
  for (let i = s; i < e; i++) acc += buf[i] * buf[i];
  return Math.sqrt(acc / (e - s));
}

async function blobToArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') {
    return blob.arrayBuffer();
  }
  return new Response(blob).arrayBuffer();
}

function createMockWebAudioHarness(opts: {
  deviceSampleRate?: number;
  addModuleShouldFail?: boolean;
}) {
  const deviceRate = opts.deviceSampleRate ?? 48000;
  let createdScriptProcessor = false;
  let closed = false;
  let workletCore: WorkletProcessorCore | null = null;
  let activeWorkletNode: {
    port: {
      onmessage: ((ev: MessageEvent<WorkletOutboundMessage>) => void) | null;
      postMessage: (data: unknown) => void;
    };
    onprocessorerror: ((ev: Event) => void) | null;
    connect: () => void;
    disconnect: () => void;
  } | null = null;
  const addModuleCalls: string[] = [];

  const mockNode = () => ({
    connect: vi.fn(),
    disconnect: vi.fn(),
  });

  const fakeCtx = {
    sampleRate: deviceRate,
    state: 'suspended' as AudioContextState,
    destination: mockNode(),
    audioWorklet: {
      addModule: vi.fn(async (url: string) => {
        addModuleCalls.push(url);
        if (opts.addModuleShouldFail) {
          throw new Error('AudioWorklet addModule rejected by test harness');
        }
      }),
    },
    resume: vi.fn(async () => {
      fakeCtx.state = 'running';
    }),
    close: vi.fn(async () => {
      closed = true;
      fakeCtx.state = 'closed';
    }),
    createChannelMerger: vi.fn(() => mockNode()),
    createGain: vi.fn(() => mockNode()),
    createScriptProcessor: vi.fn(() => {
      createdScriptProcessor = true;
      return {
        ...mockNode(),
        onaudioprocess: null,
      };
    }),
  };

  const createWorkletNode = vi.fn((_ctx: AudioContext) => {
    const node = {
      port: {
        onmessage: null as ((ev: MessageEvent<WorkletOutboundMessage>) => void) | null,
        postMessage: (data: unknown) => {
          workletCore?.handleMessage(data);
        },
      },
      onprocessorerror: null as ((ev: Event) => void) | null,
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
    workletCore = new WorkletProcessorCore(deviceRate, (outbound) => {
      node.port.onmessage?.({ data: outbound } as MessageEvent<WorkletOutboundMessage>);
    });
    activeWorkletNode = node;
    return node as unknown as AudioWorkletNode;
  });

  return {
    fakeCtx: fakeCtx as unknown as AudioContext,
    createAudioContext: () => fakeCtx as unknown as AudioContext,
    createWorkletNode,
    getWorkletCore: () => workletCore,
    getActiveWorkletNode: () => activeWorkletNode,
    wasScriptProcessorCreated: () => createdScriptProcessor,
    isClosed: () => closed,
    addModuleCalls,
  };
}

describe('AudioWorklet Migration, 48kHz / 24-bit Standard & Real-Time Validation', () => {
  it('enforces 48,000 Hz sample rate, 24-bit PCM WAV export, float32 internal format, and immutable source asset isolation', async () => {
    expect(PROJECT_SAMPLE_RATE).toBe(48000);
    expect(PROJECT_PCM_BIT_DEPTH).toBe(24);
    expect(PROJECT_INTERNAL_FORMAT).toBe('float32');

    const session = createInitialTascam244Session({ id: 'std-test', cassetteId: 'cas-std' });
    expect(session.sampleRate).toBe(48000);

    // Encode a known 48 kHz stereo sine wave to 24-bit PCM WAV and verify binary header + 24-bit sample integrity
    const n = 4800;
    const chL = new Float32Array(n);
    const chR = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      chL[i] = 0.5 * Math.sin((2 * Math.PI * 1000 * i) / PROJECT_SAMPLE_RATE);
      chR[i] = -0.25 * Math.sin((2 * Math.PI * 1000 * i) / PROJECT_SAMPLE_RATE);
    }
    const buf = encodePcmWav([chL, chR], PROJECT_SAMPLE_RATE, 24);
    const view = new DataView(buf);

    expect(String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3))).toBe('RIFF');
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(2); // Stereo
    expect(view.getUint32(24, true)).toBe(48000); // 48,000 Hz
    expect(view.getUint16(32, true)).toBe(6); // blockAlign = 2 ch * 3 bytes (24-bit)
    expect(view.getUint16(34, true)).toBe(24); // 24 bits/sample
    expect(buf.byteLength).toBe(44 + n * 2 * 3);

    // Check 24-bit signed decoding of a non-zero sample matches ~0.5
    const idx = 12; // 12 samples @ 1kHz/48kHz = 0.25 cycle => sin = 1.0 => +0.5
    const off = 44 + idx * 6;
    const b0 = view.getUint8(off);
    const b1 = view.getUint8(off + 1);
    const b2 = view.getUint8(off + 2);
    let s24 = b0 | (b1 << 8) | (b2 << 16);
    if (s24 & 0x800000) s24 -= 0x1000000;
    const norm = s24 / 8388607;
    expect(norm).toBeCloseTo(chL[idx], 4);

    // Verify AudioEngine.importFloat32ToTrack keeps an untouched immutable source asset
    // converted cleanly from 44.1 kHz to 48 kHz while printing DBX/tape onto the cassette medium
    const engine = new AudioEngine();
    const src441 = new Float32Array(44100);
    for (let i = 0; i < src441.length; i++) {
      src441[i] = 0.6 * Math.sin((2 * Math.PI * 1000 * i) / 44100);
    }
    const asset = engine.importFloat32ToTrack(0, src441, 44100, 'Lead 1kHz 44.1k');
    expect(asset.originalSampleRate).toBe(44100);
    expect(asset.projectSampleRate).toBe(48000);
    expect(asset.bitDepth).toBe(24);
    expect(asset.lengthSamples).toBe(48000); // exact 1.000 s duration preserved!
    expect(estimateDominantFreqZeroCrossing(asset.channelData[0], 48000, 1024)).toBeCloseTo(1000, 0);

    // Tape medium receives magnetized/DBX signal (distinct from raw clean source float32)
    let tapePeak = 0;
    for (let i = 1000; i < 4000; i++) {
      tapePeak = Math.max(tapePeak, Math.abs(engine.getTapeMedium().readSample(0, i)));
    }
    expect(tapePeak).toBeGreaterThan(0.01);

    // Render stereo mixdown WAV & confirm it is 48 kHz 24-bit PCM
    const mix = engine.renderStereoMixdown('Test Mixdown 244');
    const mixBuf = await blobToArrayBuffer(mix.wavBlob);
    const mixView = new DataView(mixBuf);
    expect(mixView.getUint32(24, true)).toBe(48000);
    expect(mixView.getUint16(34, true)).toBe(24);
    engine.dispose();
  }, 15000);

  it('converts between 44.1 kHz, 96 kHz, and canonical 48 kHz in StreamingCubicResampler and WorkletProcessorCore without altering pitch or speed', () => {
    const idResamp = new StreamingCubicResampler(48000, 48000);
    expect(idResamp.isIdentity).toBe(true);

    // Direct streaming cubic SRC precision check (44.1 kHz -> 48 kHz -> 44.1 kHz & 96 kHz -> 48 kHz)
    for (const srcRate of [44100, 96000]) {
      const up = new StreamingCubicResampler(srcRate, 48000);
      const total48k = 24000;
      const out48k = new Float32Array(total48k);
      const srcScratch = new Float32Array(1024);
      const dstScratch = new Float32Array(512);
      let written = 0;
      let srcSampleCursor = 0;
      while (written < total48k) {
        const outCount = Math.min(256, total48k - written);
        const needIn = up.computeRequiredInputAdvance(outCount);
        for (let i = 0; i < needIn; i++) {
          srcScratch[i] = 0.5 * Math.sin((2 * Math.PI * 1000 * (srcSampleCursor + i)) / srcRate);
        }
        srcSampleCursor += needIn;
        up.processBlock(srcScratch, needIn, dstScratch, outCount);
        out48k.set(dstScratch.subarray(0, outCount), written);
        written += outCount;
      }
      expect(estimateDominantFreqZeroCrossing(out48k, 48000, 2048)).toBeCloseTo(1000, 0);
    }

    for (const deviceRate of [44100, 96000]) {
      const outbound: WorkletOutboundMessage[] = [];
      const core = new WorkletProcessorCore(deviceRate, (m) => outbound.push(m));
      // Assign CH1 to Bus L (1) -> Track 1 recording & remix monitoring
      const chs = [
        makeChannel(1, { inputSelect: 'mic-line', busLAssign: 1, fader: 0.78 }),
        makeChannel(2, { inputSelect: 'off' }),
        makeChannel(3, { inputSelect: 'off' }),
        makeChannel(4, { inputSelect: 'off' }),
      ];
      core.handleMessage({
        type: 'initState',
        totalLengthMeters: 15 * 60 * TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec,
        channels: chs,
        recordingMode: 'sync',
        monitoringMode: 'remix',
        dbxEnabled: false,
        masterFader: 0.8,
        auxReturnGain: 0,
        auxLoopback: false,
        phonesLevel: 0.75,
        availablePhysicalInputs: 1,
        cassetteProfile: {
          formulationId: 'tdk-sa',
          biasOffset: 0.5,
          coercivityRetention: 1,
          defects: [],
        },
        transportSnapshot: core.getTransport().getSnapshot(),
        universalRouting: createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES),
      });
      core.handleMessage({ type: 'record' });

      // Feed 0.8 seconds of 1000 Hz sine at deviceRate across variable block sizes
      const totalDeviceSamples = Math.floor(deviceRate * 0.8);
      const renderedMonitor = new Float32Array(totalDeviceSamples);
      const outL = new Float32Array(512);
      const outR = new Float32Array(512);
      const in0 = new Float32Array(512);
      const empty = new Float32Array(512);

      let offset = 0;
      const varBlocks = [128, 256, 173, 384];
      let bIdx = 0;
      while (offset < totalDeviceSamples) {
        const bs = Math.min(varBlocks[bIdx % varBlocks.length], totalDeviceSamples - offset);
        bIdx++;
        for (let i = 0; i < bs; i++) {
          const sampleIdx = offset + i;
          in0[i] = 0.35 * Math.sin((2 * Math.PI * 1000 * sampleIdx) / deviceRate);
        }
        core.process([in0, empty, empty, empty], outL, outR, bs);
        renderedMonitor.set(outL.subarray(0, bs), offset);
        offset += bs;
      }

      // 1) Monitor output at deviceRate must preserve exact 1000 Hz frequency
      const monitorFreq = estimateDominantFreqZeroCrossing(renderedMonitor, deviceRate, Math.floor(deviceRate * 0.15));
      expect(monitorFreq).toBeGreaterThan(994);
      expect(monitorFreq).toBeLessThan(1006);

      // 2) Recorded track on canonical 48,000 Hz sparse tape must ALSO be 1000 Hz (after capstan startup ramp) & ~0.8s long!
      const expected48kSamples = Math.round(0.8 * 48000);
      const tapeSlice = new Float32Array(expected48kSamples);
      const tape = core.getTape();
      for (let i = 0; i < expected48kSamples; i++) {
        tapeSlice[i] = tape.readSample(0, i);
      }
      const tapeFreq = estimateDominantFreqZeroCrossing(tapeSlice, 48000, 18000);
      expect(tapeFreq).toBeGreaterThan(994);
      expect(tapeFreq).toBeLessThan(1006);
      expect(rms(tapeSlice, 18000, 32000)).toBeGreaterThan(0.01);

      // Offline Blackman-sinc SRC also preserves 1000 Hz between 48k -> 44.1k
      const back = resampleFloat32Sinc(tapeSlice.subarray(18000, 31000), 48000, 44100);
      expect(estimateDominantFreqZeroCrossing(back, 44100, 512)).toBeCloseTo(1000, 0);
    }
  });

  it('loads AudioWorklet as primary engine (never ScriptProcessor), recovers from DSP/worklet faults, and disposes resources', async () => {
    // A) Primary AudioWorklet path succeeds & disposes cleanly
    const harness = createMockWebAudioHarness({ deviceSampleRate: 48000 });
    const engine = new AudioEngine(undefined, {
      createAudioContext: harness.createAudioContext,
      createWorkletNode: harness.createWorkletNode,
      workletModuleUrl: '/mock/tascam244Worklet.js',
    });

    await engine.play();
    expect(harness.addModuleCalls).toEqual(['/mock/tascam244Worklet.js']);
    expect(harness.wasScriptProcessorCreated()).toBe(false);
    expect(engine.getAudioBackendStatus().backend).toBe('audioworklet');
    expect(engine.getSnapshot().audioBackend).toBe('audioworklet');

    // Run live worklet DSP blocks from the AudioWorklet thread
    const core = harness.getWorkletCore()!;
    expect(core).not.toBeNull();
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    const zeroIn = new Float32Array(128);
    for (let b = 0; b < 30; b++) {
      expect(core.process([zeroIn, zeroIn, zeroIn, zeroIn], outL, outR, 128)).toBe(true);
    }
    expect(rms(outL) + rms(outR)).toBeGreaterThan(0.005);

    // Inject worklet DSP error -> core isolates, resets DSP, emits recovered error, and continues outputting finite audio
    engine.injectWorkletTestError('Fallo simulado DSP');
    core.process([zeroIn, zeroIn, zeroIn, zeroIn], outL, outR, 128);
    expect(engine.getAudioBackendStatus().workletErrorCount).toBe(1);
    expect(engine.getAudioBackendStatus().workletError).toContain('Fallo simulado DSP');
    expect(core.process([zeroIn, zeroIn, zeroIn, zeroIn], outL, outR, 128)).toBe(true);
    expect(Number.isFinite(outL[0])).toBe(true);

    // Cleanly dispose AudioWorklet engine and verify core stops & resources close
    engine.dispose();
    expect(harness.isClosed()).toBe(true);
    expect(core.isDisposed()).toBe(true);
    expect(core.process([zeroIn, zeroIn, zeroIn, zeroIn], outL, outR, 128)).toBe(false);

    // B) Browser onprocessorerror gracefully transitions to ScriptProcessor compatibility node
    const crashHarness = createMockWebAudioHarness({ deviceSampleRate: 48000 });
    const crashEngine = new AudioEngine(undefined, {
      createAudioContext: crashHarness.createAudioContext,
      createWorkletNode: crashHarness.createWorkletNode,
      workletModuleUrl: '/mock/tascam244Worklet.js',
    });
    await crashEngine.ensureAudioContext();
    expect(crashHarness.wasScriptProcessorCreated()).toBe(false);
    crashHarness.getActiveWorkletNode()?.onprocessorerror?.(new Event('processorerror'));
    expect(crashHarness.wasScriptProcessorCreated()).toBe(true);
    expect(crashEngine.getAudioBackendStatus().backend).toBe('scriptprocessor-fallback');
    crashEngine.dispose();

    // C) Explicit ScriptProcessor fallback ONLY when addModule is rejected
    const fallbackHarness = createMockWebAudioHarness({
      deviceSampleRate: 44100,
      addModuleShouldFail: true,
    });
    const fallbackEngine = new AudioEngine(undefined, {
      createAudioContext: fallbackHarness.createAudioContext,
      createWorkletNode: fallbackHarness.createWorkletNode,
      workletModuleUrl: '/mock/fail.js',
    });
    await fallbackEngine.ensureAudioContext();
    expect(fallbackHarness.wasScriptProcessorCreated()).toBe(true);
    expect(fallbackEngine.getAudioBackendStatus().backend).toBe('scriptprocessor-fallback');
    fallbackEngine.dispose();
  }, 15000);

  it('preserves channel independence, universal routing, shared FX return, PDC, click-free sweeps, and matches renderKernelOffline in WorkletProcessorCore', () => {
    const lengthMeters = 30 * TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec;
    const tape = new SparseTapeMedium(lengthMeters, TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec, 48000);

    // Print distinct tones on Track 1 (440 Hz) and Track 2 (880 Hz)
    for (let i = 0; i < 48000 * 2; i++) {
      tape.writeSample(0, i, 0.08 * Math.sin((2 * Math.PI * 440 * i) / 48000));
      tape.writeSample(1, i, 0.08 * Math.sin((2 * Math.PI * 880 * i) / 48000));
    }

    const routingCfg = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES);
    // Track 1: Tape Saturator insert
    const ch1Slot = routingCfg.processorSlots.find((s) => s.id === 'slot-ch1-access')!;
    ch1Slot.processorType = 'tape-saturator';
    ch1Slot.bypassed = false;
    ch1Slot.params = { drive: 3.5, tone: 0.4, mix: 1.0, outputTrim: 1.0 };

    // Track 2: Independent Opto Compressor insert
    const ch2Slot = routingCfg.processorSlots.find((s) => s.id === 'slot-ch2-access')!;
    ch2Slot.processorType = 'opto-compressor';
    ch2Slot.bypassed = false;
    ch2Slot.params = { thresholdDb: -18, ratio: 4, attackMs: 5, releaseMs: 80, makeupDb: 3, mix: 1.0 };

    // Enable Master Saturator + add Soft Limiter with lookahead latency for parallel PDC test
    const mSat = routingCfg.processorSlots.find((s) => s.id === 'slot-master-sat')!;
    mSat.bypassed = false;

    routingCfg.processorSlots.push({
      id: 'slot-sub1-lim',
      label: 'Subgroup Lookahead Limiter',
      processorType: 'soft-limiter',
      bypassed: false,
      params: { thresholdMult: 1.5, lookaheadMs: 2.0, releaseMs: 60 },
    });
    const sub1 = routingCfg.buses.find((b) => b.id === 'subgroup-1')!;
    sub1.insertSlotIds.push('slot-sub1-lim');

    // Both channels send to shared FX-1 Spring Reverb AND Channel 1 sends to Subgroup 1 (latency-bearing parallel path)
    routingCfg.connections.push({
      id: 'send-ch1-fx1',
      type: 'send',
      sourceNodeId: 'ch-1',
      destinationNodeId: 'fx-bus-1',
      signalType: 'audio',
      channelFormat: 'mono',
      conversionMode: 'mono-to-stereo-pan',
      enabled: true,
      virtualExternal: true,
      params: { gain: 0.45, pan: 0, preFader: false, insertTap: 'post-insert' },
    });
    routingCfg.connections.push({
      id: 'send-ch2-fx1',
      type: 'send',
      sourceNodeId: 'ch-2',
      destinationNodeId: 'fx-bus-1',
      signalType: 'audio',
      channelFormat: 'mono',
      conversionMode: 'mono-to-stereo-pan',
      enabled: true,
      virtualExternal: true,
      params: { gain: 0.35, pan: 0, preFader: false, insertTap: 'post-insert' },
    });
    routingCfg.connections.push({
      id: 'send-ch1-sub1',
      type: 'send',
      sourceNodeId: 'ch-1',
      destinationNodeId: 'subgroup-1',
      signalType: 'audio',
      channelFormat: 'mono',
      conversionMode: 'mono-to-stereo-pan',
      enabled: true,
      virtualExternal: true,
      params: { gain: 0.4, pan: 0, preFader: false, insertTap: 'post-insert' },
    });

    const channels = [
      makeChannel(1, { fader: 0.72, pan: -0.4, busLAssign: 1 }),
      makeChannel(2, { fader: 0.72, pan: 0.4, busRAssign: 2 }),
      makeChannel(3, { inputSelect: 'off' }),
      makeChannel(4, { inputSelect: 'off' }),
    ];

    // 1) Offline reference via Tascam244DspKernel
    const offTransport = new TransportEngine(lengthMeters);
    const offKernel = new Tascam244DspKernel(48000, tape, offTransport);
    offKernel.setMonitoringMode('remix');
    offKernel.setDbxEnabled(false);
    offKernel.setMasterFader(0.8, true);
    offKernel.setAuxReturnGain(0, true);
    offKernel.setPhonesLevel(0.75, true);
    offKernel.setUniversalRoutingConfig(routingCfg, true);
    channels.forEach((c, idx) => offKernel.setChannelState(idx, c, true));
    offTransport.pressPlay();
    const totalSamples = 24000;
    const offlineRendered = renderKernelOffline({ kernel: offKernel, totalSamples, blockSize: 256 });

    // 2) Real-time WorkletProcessorCore at 48 kHz with variable block sizes!
    const core = new WorkletProcessorCore(48000, () => {}, lengthMeters);
    core.handleMessage({
      type: 'initState',
      totalLengthMeters: lengthMeters,
      channels,
      recordingMode: 'sync',
      monitoringMode: 'remix',
      dbxEnabled: false,
      masterFader: 0.8,
      auxReturnGain: 0,
      auxLoopback: false,
      phonesLevel: 0.75,
      availablePhysicalInputs: 4,
      cassetteProfile: {
        formulationId: 'tdk-sa',
        biasOffset: 0.5,
        coercivityRetention: 1,
        defects: [],
      },
      transportSnapshot: new TransportEngine(lengthMeters).getSnapshot(),
      universalRouting: routingCfg,
      chunks: serializeTapeMediumToChunks(tape, 3, 48000),
    });
    core.handleMessage({ type: 'play' });

    const rtL = new Float32Array(totalSamples);
    const rtR = new Float32Array(totalSamples);
    const blkL = new Float32Array(1024);
    const blkR = new Float32Array(1024);
    const zero = new Float32Array(1024);
    const sizes = [64, 128, 333, 512, 1024];
    let pos = 0;
    let si = 0;
    while (pos < totalSamples) {
      const bs = Math.min(sizes[si % sizes.length], totalSamples - pos);
      si++;
      core.process([zero, zero, zero, zero], blkL, blkR, bs);
      rtL.set(blkL.subarray(0, bs), pos);
      rtR.set(blkR.subarray(0, bs), pos);
      pos += bs;
    }

    // Real-time AudioWorklet execution must match OfflineRenderer accurately across variable blocks!
    let maxDiff = 0;
    for (let i = 0; i < totalSamples; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(rtL[i] - offlineRendered.left[i]), Math.abs(rtR[i] - offlineRendered.right[i]));
    }
    expect(maxDiff).toBeLessThan(1e-5);
    expect(core.getKernel().routingEngine.getMaxParallelLatencySamples()).toBeGreaterThan(0);

    // 3) Click-free live parameter automation sweep across blocks
    let maxStepDelta = 0;
    let prevSample = rtL[totalSamples - 1];
    for (let step = 0; step < 20; step++) {
      core.handleMessage({
        type: 'channel',
        index: 0,
        params: { ...channels[0], fader: step % 2 === 0 ? 0.95 : 0.15 },
      });
      core.process([zero, zero, zero, zero], blkL, blkR, 128);
      for (let i = 0; i < 128; i++) {
        maxStepDelta = Math.max(maxStepDelta, Math.abs(blkL[i] - prevSample));
        prevSample = blkL[i];
      }
    }
    expect(maxStepDelta).toBeLessThan(0.25); // Smooth parameter ramp without clicks or jumps!
  });

  it('sustains prolonged >60s continuous real-time processing without NaN, Infinity, glitches, or memory exhaustion', () => {
    const lengthMeters = 120 * TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec;
    const core = new WorkletProcessorCore(48000, () => {}, lengthMeters);
    const routingCfg = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES);
    const ch1Slot = routingCfg.processorSlots.find((s) => s.id === 'slot-ch1-access')!;
    ch1Slot.processorType = 'bbd-delay';
    ch1Slot.bypassed = false;

    const channels = [
      makeChannel(1, { inputSelect: 'mic-line', busLAssign: 1, fader: 0.72 }),
      makeChannel(2, { inputSelect: 'off' }),
      makeChannel(3, { inputSelect: 'off' }),
      makeChannel(4, { inputSelect: 'off' }),
    ];
    core.handleMessage({
      type: 'initState',
      totalLengthMeters: lengthMeters,
      channels,
      recordingMode: 'sync',
      monitoringMode: 'remix',
      dbxEnabled: true,
      masterFader: 0.78,
      auxReturnGain: 0.25,
      auxLoopback: false,
      phonesLevel: 0.75,
      availablePhysicalInputs: 1,
      cassetteProfile: {
        formulationId: 'tdk-sa',
        biasOffset: 0.5,
        coercivityRetention: 1,
        defects: [],
      },
      transportSnapshot: core.getTransport().getSnapshot(),
      universalRouting: routingCfg,
    });
    core.handleMessage({ type: 'play' });

    const blockSize = 512;
    const in0 = new Float32Array(blockSize);
    const empty = new Float32Array(blockSize);
    const outL = new Float32Array(blockSize);
    const outR = new Float32Array(blockSize);

    // 62 seconds @ 48,000 Hz = 2,976,000 samples (~5,813 audio blocks)
    const totalBlocks = 5820;
    let nonFiniteCount = 0;
    let maxPeak = 0;
    for (let b = 0; b < totalBlocks; b++) {
      for (let i = 0; i < blockSize; i++) {
        const s = b * blockSize + i;
        in0[i] = 0.22 * Math.sin((2 * Math.PI * 330 * s) / 48000);
      }
      const alive = core.process([in0, empty, empty, empty], outL, outR, blockSize);
      expect(alive).toBe(true);
      for (let i = 0; i < blockSize; i++) {
        if (!Number.isFinite(outL[i]) || !Number.isFinite(outR[i])) {
          nonFiniteCount += 1;
        }
        maxPeak = Math.max(maxPeak, Math.abs(outL[i]), Math.abs(outR[i]));
      }
    }

    expect(nonFiniteCount).toBe(0);
    expect(maxPeak).toBeGreaterThan(0.02);
    expect(maxPeak).toBeLessThan(10.0);
    expect(core.getErrorCount()).toBe(0);
  }, 45000);
});
