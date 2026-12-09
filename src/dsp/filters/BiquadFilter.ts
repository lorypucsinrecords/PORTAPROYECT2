export type BiquadType = 'peaking' | 'lowshelf' | 'highshelf' | 'lowpass' | 'highpass' | 'bandpass';

/**
 * Pure TypeScript Transposed Direct Form II Biquad filter.
 * Zero heap allocations in processBlock(), persistent state across blocks,
 * and smooth coefficient interpolation to avoid zipper noise or clicks.
 */
export class BiquadFilter {
  private b0 = 1;
  private b1 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;

  private targetB0 = 1;
  private targetB1 = 0;
  private targetB2 = 0;
  private targetA1 = 0;
  private targetA2 = 0;

  private z1 = 0;
  private z2 = 0;

  private readonly sampleRate: number;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
  }

  public resetState(): void {
    this.z1 = 0;
    this.z2 = 0;
  }

  public setParameters(type: BiquadType, freqHz: number, q: number, gainDb: number, immediate = false): void {
    const nyquist = this.sampleRate * 0.49;
    const f = Math.max(10, Math.min(nyquist, freqHz));
    const safeQ = Math.max(0.1, q);

    const omega = (2 * Math.PI * f) / this.sampleRate;
    const sinW = Math.sin(omega);
    const cosW = Math.cos(omega);
    const alpha = sinW / (2 * safeQ);
    const A = Math.pow(10, gainDb / 40);

    let nb0 = 1;
    let nb1 = 0;
    let nb2 = 0;
    let na0 = 1;
    let na1 = 0;
    let na2 = 0;

    switch (type) {
      case 'peaking': {
        nb0 = 1 + alpha * A;
        nb1 = -2 * cosW;
        nb2 = 1 - alpha * A;
        na0 = 1 + alpha / A;
        na1 = -2 * cosW;
        na2 = 1 - alpha / A;
        break;
      }
      case 'lowshelf': {
        const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
        nb0 = A * (A + 1 - (A - 1) * cosW + twoSqrtAAlpha);
        nb1 = 2 * A * (A - 1 - (A + 1) * cosW);
        nb2 = A * (A + 1 - (A - 1) * cosW - twoSqrtAAlpha);
        na0 = A + 1 + (A - 1) * cosW + twoSqrtAAlpha;
        na1 = -2 * (A - 1 + (A + 1) * cosW);
        na2 = A + 1 + (A - 1) * cosW - twoSqrtAAlpha;
        break;
      }
      case 'highshelf': {
        const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
        nb0 = A * (A + 1 + (A - 1) * cosW + twoSqrtAAlpha);
        nb1 = -2 * A * (A - 1 + (A + 1) * cosW);
        nb2 = A * (A + 1 + (A - 1) * cosW - twoSqrtAAlpha);
        na0 = A + 1 - (A - 1) * cosW + twoSqrtAAlpha;
        na1 = 2 * (A - 1 - (A + 1) * cosW);
        na2 = A + 1 - (A - 1) * cosW - twoSqrtAAlpha;
        break;
      }
      case 'lowpass': {
        nb0 = (1 - cosW) / 2;
        nb1 = 1 - cosW;
        nb2 = (1 - cosW) / 2;
        na0 = 1 + alpha;
        na1 = -2 * cosW;
        na2 = 1 - alpha;
        break;
      }
      case 'highpass': {
        nb0 = (1 + cosW) / 2;
        nb1 = -(1 + cosW);
        nb2 = (1 + cosW) / 2;
        na0 = 1 + alpha;
        na1 = -2 * cosW;
        na2 = 1 - alpha;
        break;
      }
      case 'bandpass': {
        nb0 = alpha;
        nb1 = 0;
        nb2 = -alpha;
        na0 = 1 + alpha;
        na1 = -2 * cosW;
        na2 = 1 - alpha;
        break;
      }
    }

    this.targetB0 = nb0 / na0;
    this.targetB1 = nb1 / na0;
    this.targetB2 = nb2 / na0;
    this.targetA1 = na1 / na0;
    this.targetA2 = na2 / na0;

    if (immediate) {
      this.b0 = this.targetB0;
      this.b1 = this.targetB1;
      this.b2 = this.targetB2;
      this.a1 = this.targetA1;
      this.a2 = this.targetA2;
    }
  }

  public processSample(x: number): number {
    // Smooth coefficient slew per sample (exponential smoothing ~0.015)
    const c = 0.015;
    this.b0 += (this.targetB0 - this.b0) * c;
    this.b1 += (this.targetB1 - this.b1) * c;
    this.b2 += (this.targetB2 - this.b2) * c;
    this.a1 += (this.targetA1 - this.a1) * c;
    this.a2 += (this.targetA2 - this.a2) * c;

    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }

  public processBlockInPlace(buffer: Float32Array, count: number): void {
    for (let i = 0; i < count; i++) {
      buffer[i] = this.processSample(buffer[i]);
    }
  }
}
