/**
 * Project Audio Standard (Fixed Canonical Specification):
 * - Primary recording & tape storage sample rate: 48,000 Hz
 * - Primary PCM storage / mixdown export depth: 24-bit signed integer PCM
 * - Internal DSP processing format: 32-bit floating point (Float32Array / IEEE float)
 */
export const PROJECT_SAMPLE_RATE = 48000;
export const PROJECT_PCM_BIT_DEPTH = 24 as const;
export const PROJECT_INTERNAL_FORMAT = 'float32' as const;

export interface ImmutableSourceAsset {
  id: string;
  label: string;
  originalSampleRate: number;
  projectSampleRate: number;
  bitDepth: 16 | 24 | 32;
  channels: number;
  lengthSamples: number;
  createdAtIso: string;
  /** Unprocessed canonical 48 kHz float32 reference audio per channel */
  channelData: Float32Array[];
}

export interface ImmutableSourceAssetMetadata {
  id: string;
  label: string;
  originalSampleRate: number;
  projectSampleRate: number;
  bitDepth: 16 | 24 | 32;
  channels: number;
  lengthSamples: number;
  createdAtIso: string;
}

/**
 * 4-point Catmull-Rom / cubic Hermite interpolation kernel.
 * Produces C1-continuous, click-free audio across sample boundaries without pitch drift.
 */
function cubicHermite(ym1: number, y0: number, y1: number, y2: number, t: number): number {
  const c0 = y0;
  const c1 = 0.5 * (y1 - ym1);
  const c2 = ym1 - 2.5 * y0 + 2.0 * y1 - 0.5 * y2;
  const c3 = 0.5 * (y2 - ym1) + 1.5 * (y0 - y1);
  return ((c3 * t + c2) * t + c1) * t + c0;
}

/**
 * Zero-allocation, stateful streaming sample rate converter for AudioWorklet blocks.
 * Maintains a small sliding 4-sample history ring and exact fractional phase accumulator
 * so arbitrary device rates (44.1 kHz, 48 kHz, 96 kHz, etc.) convert cleanly without
 * changing pitch, speed, or introducing clicks across variable block sizes.
 */
export class StreamingCubicResampler {
  public readonly sourceRate: number;
  public readonly targetRate: number;
  public readonly step: number;
  public readonly isIdentity: boolean;

  private h0 = 0;
  private h1 = 0;
  private h2 = 0;
  private h3 = 0;
  private phase = 0;

  // Fixed pre-allocated work buffer holding [history(4) + current block]
  private staging = new Float32Array(8192 + 16);

  constructor(sourceRate: number, targetRate: number) {
    this.sourceRate = Math.max(8000, sourceRate);
    this.targetRate = Math.max(8000, targetRate);
    this.isIdentity = Math.abs(this.sourceRate - this.targetRate) < 0.5;
    this.step = this.sourceRate / this.targetRate;
  }

  public reset(): void {
    this.h0 = 0;
    this.h1 = 0;
    this.h2 = 0;
    this.h3 = 0;
    this.phase = 0;
    this.staging.fill(0);
  }

  /**
   * Computes exact number of source samples needed if pulling `outputCount` target samples
   * starting from the current fractional phase accumulator.
   */
  public computeRequiredInputAdvance(outputCount: number): number {
    if (this.isIdentity) return outputCount;
    const endPhase = this.phase + outputCount * this.step;
    return Math.floor(endPhase);
  }

  /**
   * Converts `inputCount` source samples into `outputCount` target samples.
   * For exact pitch & speed lock, caller pairs `inputCount` with `step` ratio.
   */
  public processBlock(
    input: Float32Array,
    inputCount: number,
    output: Float32Array,
    outputCount: number
  ): void {
    if (outputCount <= 0) return;
    if (this.isIdentity) {
      const copyCount = Math.min(inputCount, outputCount);
      for (let i = 0; i < copyCount; i++) output[i] = input[i];
      for (let i = copyCount; i < outputCount; i++) output[i] = 0;
      return;
    }

    const neededStaging = 4 + inputCount + 2;
    if (this.staging.length < neededStaging) {
      this.staging = new Float32Array(neededStaging * 2);
    }

    this.staging[0] = this.h0;
    this.staging[1] = this.h1;
    this.staging[2] = this.h2;
    this.staging[3] = this.h3;
    for (let i = 0; i < inputCount; i++) {
      this.staging[4 + i] = input[i];
    }
    const lastVal = inputCount > 0 ? input[inputCount - 1] : this.h3;
    this.staging[4 + inputCount] = lastVal;
    this.staging[4 + inputCount + 1] = lastVal;

    // staging[0..3] = [h0, h1, h2, h3]; cursor is anchored at staging[1 + intIdx]
    const startPhase = this.phase;
    for (let i = 0; i < outputCount; i++) {
      const p = startPhase + i * this.step;
      const intIdx = Math.min(inputCount, Math.floor(p));
      const frac = Math.max(0, Math.min(1, p - intIdx));
      const base = 1 + intIdx;
      output[i] = cubicHermite(
        this.staging[base - 1],
        this.staging[base],
        this.staging[base + 1],
        this.staging[base + 2],
        frac
      );
    }

    const endPhase = startPhase + outputCount * this.step;
    this.phase = Math.max(0, Math.min(0.999999999, endPhase - inputCount));
    // Retain exact last 4 samples ending at staging[3 + inputCount]
    this.h0 = this.staging[inputCount];
    this.h1 = this.staging[inputCount + 1];
    this.h2 = this.staging[inputCount + 2];
    this.h3 = this.staging[inputCount + 3];
  }
}

/**
 * High-precision offline windowed-sinc sample rate converter (Lanczos-3 / Blackman windowed sinc).
 * Preserves exact duration, frequency/pitch, and high-frequency stopband rejection during
 * file import and mixdown export across arbitrary rates (e.g. 44.1 kHz <-> 48 kHz <-> 96 kHz).
 */
export function resampleFloat32Sinc(
  input: Float32Array,
  sourceRate: number,
  targetRate: number
): Float32Array {
  if (input.length === 0) return new Float32Array(0);
  if (Math.abs(sourceRate - targetRate) < 0.5) {
    return new Float32Array(input);
  }

  const ratio = targetRate / sourceRate;
  const outputLen = Math.max(1, Math.round(input.length * ratio));
  const output = new Float32Array(outputLen);
  const cutoff = Math.min(1, ratio) * 0.96;
  const halfWidth = 12;

  for (let i = 0; i < outputLen; i++) {
    const srcPos = i / ratio;
    const center = Math.floor(srcPos);
    let acc = 0;
    let norm = 0;

    const kStart = center - halfWidth + 1;
    const kEnd = center + halfWidth;

    for (let k = kStart; k <= kEnd; k++) {
      if (k < 0 || k >= input.length) continue;
      const d = srcPos - k;
      const x = Math.PI * cutoff * d;
      const sinc = Math.abs(x) < 1e-7 ? 1 : Math.sin(x) / x;
      // Blackman window over [-halfWidth, halfWidth]
      const u = (d + halfWidth) / (2 * halfWidth);
      const win =
        0.42 - 0.5 * Math.cos(2 * Math.PI * u) + 0.08 * Math.cos(4 * Math.PI * u);
      const w = sinc * win;
      acc += input[k] * w;
      norm += w;
    }

    output[i] = norm > 1e-8 ? acc / norm : 0;
  }

  return output;
}
