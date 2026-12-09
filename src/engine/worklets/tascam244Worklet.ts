import { WorkletInboundMessage, WorkletProcessorCore } from '../WorkletProcessorCore';

// Minimal AudioWorkletProcessor global declarations for TypeScript compilation
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>
  ): boolean;
}
declare function registerProcessor(name: string, processorCtor: typeof AudioWorkletProcessor): void;
declare const sampleRate: number;

/**
 * Real-time AudioWorkletProcessor executing WorkletProcessorCore (and Tascam244DspKernel)
 * directly on the dedicated Web Audio rendering thread.
 * Queries actual output block size dynamically (never assumes 128 samples).
 */
class Tascam244WorkletProcessor extends AudioWorkletProcessor {
  private readonly core: WorkletProcessorCore;

  constructor() {
    super();
    this.core = new WorkletProcessorCore(sampleRate, (outbound) => {
      this.port.postMessage(outbound);
    });

    this.port.onmessage = (ev: MessageEvent<WorkletInboundMessage>) => {
      this.core.handleMessage(ev.data);
    };
  }

  public process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const outBus = outputs[0];
    if (!outBus || outBus.length < 2) {
      return !this.core.isDisposed();
    }

    // Query actual runtime block size rather than assuming 128 samples (Spec 18)
    const blockSize = outBus[0].length;
    const inBus = inputs[0] ?? [];

    return this.core.process(inBus, outBus[0], outBus[1], blockSize);
  }
}

registerProcessor('tascam-244-processor', Tascam244WorkletProcessor);
