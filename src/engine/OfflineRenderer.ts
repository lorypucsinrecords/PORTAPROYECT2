import { Tascam244DspKernel } from '../dsp/tape/TapeCoreKernel';

export interface OfflineRenderRequest {
  kernel: Tascam244DspKernel;
  totalSamples: number;
  blockSize?: number; // Tested with 64, 128, 256, 512, 1024, etc.
  inputs?: readonly [Float32Array, Float32Array, Float32Array, Float32Array];
}

export interface OfflineRenderResult {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
}

/**
 * Deterministic block-based offline renderer using the exact same DSP kernel
 * as real-time AudioWorklet execution. Supports arbitrary block sizes.
 */
export function renderKernelOffline(req: OfflineRenderRequest): OfflineRenderResult {
  const { kernel, totalSamples } = req;
  const blockSize = Math.max(16, req.blockSize ?? 128);

  const left = new Float32Array(totalSamples);
  const right = new Float32Array(totalSamples);

  const inScratch: [Float32Array, Float32Array, Float32Array, Float32Array] = [
    new Float32Array(blockSize),
    new Float32Array(blockSize),
    new Float32Array(blockSize),
    new Float32Array(blockSize),
  ];
  const outScratch: [Float32Array, Float32Array] = [
    new Float32Array(blockSize),
    new Float32Array(blockSize),
  ];

  let cursor = 0;
  while (cursor < totalSamples) {
    const chunk = Math.min(blockSize, totalSamples - cursor);

    for (let ch = 0; ch < 4; ch++) {
      const src = req.inputs?.[ch];
      if (src) {
        for (let i = 0; i < chunk; i++) {
          inScratch[ch][i] = cursor + i < src.length ? src[cursor + i] : 0;
        }
      } else {
        inScratch[ch].fill(0, 0, chunk);
      }
    }

    kernel.processBlock({
      inputs: inScratch,
      outputs: outScratch,
      blockSize: chunk,
    });

    left.set(outScratch[0].subarray(0, chunk), cursor);
    right.set(outScratch[1].subarray(0, chunk), cursor);
    cursor += chunk;
  }

  return {
    left,
    right,
    sampleRate: kernel.sampleRate,
  };
}
