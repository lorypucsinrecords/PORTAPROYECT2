import { CalibratedParam, param } from '../../machines/Machine';
import { BiquadFilter } from '../filters/BiquadFilter';
import { NOMINAL_0VU_INTERNAL } from '../preamps/TascamPreamp';

export interface DbxTypeIIConfig {
  readonly sidechainHighPassHz: CalibratedParam<number>;
  readonly sidechainLowPassHz: CalibratedParam<number>;
  readonly preEmphasisFreqHz: CalibratedParam<number>;
  readonly preEmphasisGainDb: CalibratedParam<number>;
  readonly rmsAttackMs: CalibratedParam<number>;
  readonly rmsReleaseMs: CalibratedParam<number>;
  readonly compressionRatio: CalibratedParam<number>;
  readonly measured244Curve: CalibratedParam<null>;
}

/**
 * Calibratable DBX Type II prototype configuration (Spec 10.5 & 23).
 * Exact TASCAM 244 hardware curve remains explicitly marked PENDING measurement.
 */
export const DBX_TYPE_II_CONFIG: DbxTypeIIConfig = {
  sidechainHighPassHz: param(45, 'APPROXIMATION', 'Spec 10.2/10.5: Filtro detector Type II pasa-altos'),
  sidechainLowPassHz: param(9500, 'APPROXIMATION', 'Spec 10.2/10.5: Filtro detector Type II pasa-bajos para inmunidad HF de cinta'),
  preEmphasisFreqHz: param(1800, 'APPROXIMATION', 'Spec 10.2/10.5: Preénfasis complementaria DBX Type II'),
  preEmphasisGainDb: param(9.5, 'APPROXIMATION', 'Spec 10.2/10.5: Ganancia shelf de preénfasis/deénfasis'),
  rmsAttackMs: param(12, 'APPROXIMATION', 'Spec 10.2: Dinámica temporal del detector RMS'),
  rmsReleaseMs: param(75, 'APPROXIMATION', 'Spec 10.2: Tiempo de recuperación RMS'),
  compressionRatio: param(2.0, 'VERIFIED', 'Spec 10: Compansión complementaria 2:1 / 1:2 DBX'),
  measured244Curve: param(null, 'PENDING', 'Spec 10.5: Curva exacta medida del TASCAM 244 pendiente'),
};

export class DbxTypeIIEncoder {
  private readonly sidechainHp: BiquadFilter;
  private readonly sidechainLp: BiquadFilter;
  private readonly preEmphasis: BiquadFilter;
  private rmsSq = NOMINAL_0VU_INTERNAL * NOMINAL_0VU_INTERNAL;
  private readonly attackCoeff: number;
  private readonly releaseCoeff: number;

  constructor(sampleRate: number) {
    this.sidechainHp = new BiquadFilter(sampleRate);
    this.sidechainLp = new BiquadFilter(sampleRate);
    this.preEmphasis = new BiquadFilter(sampleRate);

    this.sidechainHp.setParameters('highpass', DBX_TYPE_II_CONFIG.sidechainHighPassHz.value, 0.707, 0, true);
    this.sidechainLp.setParameters('lowpass', DBX_TYPE_II_CONFIG.sidechainLowPassHz.value, 0.707, 0, true);
    this.preEmphasis.setParameters(
      'highshelf',
      DBX_TYPE_II_CONFIG.preEmphasisFreqHz.value,
      0.707,
      DBX_TYPE_II_CONFIG.preEmphasisGainDb.value,
      true
    );

    this.attackCoeff = 1 - Math.exp(-1 / (sampleRate * (DBX_TYPE_II_CONFIG.rmsAttackMs.value / 1000)));
    this.releaseCoeff = 1 - Math.exp(-1 / (sampleRate * (DBX_TYPE_II_CONFIG.rmsReleaseMs.value / 1000)));
  }

  public getRmsEnvelope(): number {
    return Math.sqrt(this.rmsSq);
  }

  public reset(): void {
    this.sidechainHp.resetState();
    this.sidechainLp.resetState();
    this.preEmphasis.resetState();
    this.rmsSq = NOMINAL_0VU_INTERNAL * NOMINAL_0VU_INTERNAL;
  }

  public processSample(input: number): number {
    const pre = this.preEmphasis.processSample(input);
    const detSig = this.sidechainLp.processSample(this.sidechainHp.processSample(pre));
    const instSq = detSig * detSig;
    const coeff = instSq > this.rmsSq ? this.attackCoeff : this.releaseCoeff;
    this.rmsSq += (instSq - this.rmsSq) * coeff;

    const rms = Math.max(1e-6, Math.sqrt(this.rmsSq));
    // 2:1 log compression anchored at 0 VU (NOMINAL_0VU_INTERNAL):
    // gain = (rms / ref)^((1/ratio) - 1) = (rms / ref)^(-0.5)
    const ratio = DBX_TYPE_II_CONFIG.compressionRatio.value;
    const gain = Math.pow(rms / NOMINAL_0VU_INTERNAL, 1 / ratio - 1);
    return pre * Math.min(18, Math.max(0.05, gain));
  }
}

export class DbxTypeIIDecoder {
  private readonly sidechainHp: BiquadFilter;
  private readonly sidechainLp: BiquadFilter;
  private readonly deEmphasis: BiquadFilter;
  private rmsSq = NOMINAL_0VU_INTERNAL * NOMINAL_0VU_INTERNAL;
  private readonly attackCoeff: number;
  private readonly releaseCoeff: number;

  constructor(sampleRate: number) {
    this.sidechainHp = new BiquadFilter(sampleRate);
    this.sidechainLp = new BiquadFilter(sampleRate);
    this.deEmphasis = new BiquadFilter(sampleRate);

    this.sidechainHp.setParameters('highpass', DBX_TYPE_II_CONFIG.sidechainHighPassHz.value, 0.707, 0, true);
    this.sidechainLp.setParameters('lowpass', DBX_TYPE_II_CONFIG.sidechainLowPassHz.value, 0.707, 0, true);
    this.deEmphasis.setParameters(
      'highshelf',
      DBX_TYPE_II_CONFIG.preEmphasisFreqHz.value,
      0.707,
      -DBX_TYPE_II_CONFIG.preEmphasisGainDb.value,
      true
    );

    this.attackCoeff = 1 - Math.exp(-1 / (sampleRate * (DBX_TYPE_II_CONFIG.rmsAttackMs.value / 1000)));
    this.releaseCoeff = 1 - Math.exp(-1 / (sampleRate * (DBX_TYPE_II_CONFIG.rmsReleaseMs.value / 1000)));
  }

  public getRmsEnvelope(): number {
    return Math.sqrt(this.rmsSq);
  }

  public reset(): void {
    this.sidechainHp.resetState();
    this.sidechainLp.resetState();
    this.deEmphasis.resetState();
    this.rmsSq = NOMINAL_0VU_INTERNAL * NOMINAL_0VU_INTERNAL;
  }

  public processSample(tapeSample: number): number {
    const detSig = this.sidechainLp.processSample(this.sidechainHp.processSample(tapeSample));
    const instSq = detSig * detSig;
    const coeff = instSq > this.rmsSq ? this.attackCoeff : this.releaseCoeff;
    this.rmsSq += (instSq - this.rmsSq) * coeff;

    const rms = Math.max(1e-6, Math.sqrt(this.rmsSq));
    // Complementary 1:2 log expansion anchored at 0 VU:
    // gain = (rms / ref)^(ratio - 1) = (rms / ref)^(+1.0)
    const ratio = DBX_TYPE_II_CONFIG.compressionRatio.value;
    const gain = Math.pow(rms / NOMINAL_0VU_INTERNAL, ratio - 1);
    const expanded = tapeSample * Math.min(16, Math.max(0.002, gain));
    return this.deEmphasis.processSample(expanded);
  }
}
