import { CalibratedParam, param } from '../../machines/Machine';
import { NOMINAL_0VU_INTERNAL } from '../preamps/TascamPreamp';

export interface DolbyBConfig {
  readonly fixedHighPassHz: CalibratedParam<number>;
  readonly minSlidingFreqHz: CalibratedParam<number>;
  readonly maxSlidingFreqHz: CalibratedParam<number>;
  readonly maxHfActionDb: CalibratedParam<number>;
  readonly detectorHighPassHz: CalibratedParam<number>;
  readonly referenceThresholdInternal: CalibratedParam<number>;
  readonly attackMs: CalibratedParam<number>;
  readonly releaseMs: CalibratedParam<number>;
  readonly measured144Curve: CalibratedParam<null>;
}

/**
 * Calibrated Dolby Type B sliding-band NR specification (TEAC 144 architecture).
 * Authentic 10 dB low-level HF companding curve with level-dependent sliding cutoff;
 * exact unit-to-unit TEAC 144 trim-pot values remain honestly flagged APPROXIMATION / PENDING.
 */
export const DOLBY_B_CONFIG: DolbyBConfig = {
  fixedHighPassHz: param(
    1500,
    'APPROXIMATION',
    'Filtro pasa-altos fijo de cadena lateral Dolby B (~1,5 kHz antes de etapa deslizante)'
  ),
  minSlidingFreqHz: param(
    1500,
    'APPROXIMATION',
    'Frecuencia inferior de reposo de la banda deslizante Dolby B (~1,5 kHz en niveles bajos)'
  ),
  maxSlidingFreqHz: param(
    15500,
    'APPROXIMATION',
    'Desplazamiento superior de banda deslizante (>10 kHz) ante transitorios o señales brillantes fuertes'
  ),
  maxHfActionDb: param(
    10.0,
    'VERIFIED',
    'Especificación histórica Dolby Type B: +10 dB encode / -10 dB decode en alta frecuencia a bajo nivel'
  ),
  detectorHighPassHz: param(
    2400,
    'APPROXIMATION',
    'Filtro detector ponderado HF para evitar modulación de agudos por contenido grave (< 500 Hz)'
  ),
  referenceThresholdInternal: param(
    0.25 * NOMINAL_0VU_INTERNAL,
    'APPROXIMATION',
    'Umbral de referencia Dolby acoplado al nivel nominal 0 VU del TEAC 144'
  ),
  attackMs: param(3.5, 'APPROXIMATION', 'Ataque rápido del rectificador de envolvente Dolby B'),
  releaseMs: param(45, 'APPROXIMATION', 'Recuperación suave del rectificador de envolvente Dolby B'),
  measured144Curve: param(
    null,
    'PENDING',
    'Curva exacta medida sobre unidad física TEAC 144 (calibración de trim Dolby Level pendiente)'
  ),
};

const TWO_PI_INV_SAMPLE_BASE = Math.PI;

function computeSlidingCutoffHz(env: number, sampleRate: number): number {
  const minF = DOLBY_B_CONFIG.minSlidingFreqHz.value;
  const maxF = Math.min(DOLBY_B_CONFIG.maxSlidingFreqHz.value, 0.45 * sampleRate);
  const ratio = Math.max(0, env) / Math.max(1e-7, DOLBY_B_CONFIG.referenceThresholdInternal.value);
  const powRatio = Math.pow(ratio, 1.25);
  const t = powRatio / (1 + powRatio);
  return minF + (maxF - minF) * t;
}

/**
 * Dolby Type B sliding-band HF encoder (boosts quiet HF by up to +10 dB; slides up for loud HF).
 * Zero heap allocations inside processSample().
 */
export class DolbyBEncoder {
  public readonly sampleRate: number;
  private readonly kSide: number;
  private readonly bf0: number;
  private readonly pf: number;
  private readonly bd0: number;
  private readonly pd: number;
  private readonly attackCoeff: number;
  private readonly releaseCoeff: number;

  private zf = 0;
  private zs = 0;
  private zDet = 0;
  private env = 0;
  private lastSlidingHz = DOLBY_B_CONFIG.minSlidingFreqHz.value;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.kSide = Math.pow(10, DOLBY_B_CONFIG.maxHfActionDb.value / 20) - 1;

    const kf = Math.tan((TWO_PI_INV_SAMPLE_BASE * DOLBY_B_CONFIG.fixedHighPassHz.value) / sampleRate);
    this.bf0 = 1 / (1 + kf);
    this.pf = (1 - kf) / (1 + kf);

    const kd = Math.tan((TWO_PI_INV_SAMPLE_BASE * DOLBY_B_CONFIG.detectorHighPassHz.value) / sampleRate);
    this.bd0 = 1 / (1 + kd);
    this.pd = (1 - kd) / (1 + kd);

    this.attackCoeff = 1 - Math.exp(-1 / (sampleRate * (DOLBY_B_CONFIG.attackMs.value / 1000)));
    this.releaseCoeff = 1 - Math.exp(-1 / (sampleRate * (DOLBY_B_CONFIG.releaseMs.value / 1000)));
  }

  public reset(): void {
    this.zf = 0;
    this.zs = 0;
    this.zDet = 0;
    this.env = 0;
    this.lastSlidingHz = DOLBY_B_CONFIG.minSlidingFreqHz.value;
  }

  public getEnvelope(): number {
    return this.env;
  }

  public getSlidingCutoffHz(): number {
    return this.lastSlidingHz;
  }

  public processSample(input: number): number {
    const fSlide = computeSlidingCutoffHz(this.env, this.sampleRate);
    this.lastSlidingHz = fSlide;

    const ks = Math.tan((TWO_PI_INV_SAMPLE_BASE * fSlide) / this.sampleRate);
    const bs0 = 1 / (1 + ks);
    const ps = (1 - ks) / (1 + ks);

    const h1 = this.bf0 * input + this.zf;
    const h2 = bs0 * h1 + this.zs;
    this.zf = -this.bf0 * input + this.pf * h1;
    this.zs = -bs0 * h1 + ps * h2;

    const encoded = input + this.kSide * h2;

    const detHp = this.bd0 * encoded + this.zDet;
    this.zDet = -this.bd0 * encoded + this.pd * detHp;
    const rect = Math.abs(detHp);
    const coeff = rect > this.env ? this.attackCoeff : this.releaseCoeff;
    this.env += (rect - this.env) * coeff;

    return encoded;
  }
}

/**
 * Dolby Type B sliding-band HF decoder (exact complementary negative-feedback topology:
 * attenuates quiet HF tape hiss by up to ~10 dB while restoring bright musical transients).
 * Zero heap allocations inside processSample().
 */
export class DolbyBDecoder {
  public readonly sampleRate: number;
  private readonly kSide: number;
  private readonly bf0: number;
  private readonly pf: number;
  private readonly bd0: number;
  private readonly pd: number;
  private readonly attackCoeff: number;
  private readonly releaseCoeff: number;

  private zf = 0;
  private zs = 0;
  private zDet = 0;
  private env = 0;
  private lastSlidingHz = DOLBY_B_CONFIG.minSlidingFreqHz.value;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.kSide = Math.pow(10, DOLBY_B_CONFIG.maxHfActionDb.value / 20) - 1;

    const kf = Math.tan((TWO_PI_INV_SAMPLE_BASE * DOLBY_B_CONFIG.fixedHighPassHz.value) / sampleRate);
    this.bf0 = 1 / (1 + kf);
    this.pf = (1 - kf) / (1 + kf);

    const kd = Math.tan((TWO_PI_INV_SAMPLE_BASE * DOLBY_B_CONFIG.detectorHighPassHz.value) / sampleRate);
    this.bd0 = 1 / (1 + kd);
    this.pd = (1 - kd) / (1 + kd);

    this.attackCoeff = 1 - Math.exp(-1 / (sampleRate * (DOLBY_B_CONFIG.attackMs.value / 1000)));
    this.releaseCoeff = 1 - Math.exp(-1 / (sampleRate * (DOLBY_B_CONFIG.releaseMs.value / 1000)));
  }

  public reset(): void {
    this.zf = 0;
    this.zs = 0;
    this.zDet = 0;
    this.env = 0;
    this.lastSlidingHz = DOLBY_B_CONFIG.minSlidingFreqHz.value;
  }

  public getEnvelope(): number {
    return this.env;
  }

  public getSlidingCutoffHz(): number {
    return this.lastSlidingHz;
  }

  public processSample(tapeSample: number): number {
    const fSlide = computeSlidingCutoffHz(this.env, this.sampleRate);
    this.lastSlidingHz = fSlide;

    const ks = Math.tan((TWO_PI_INV_SAMPLE_BASE * fSlide) / this.sampleRate);
    const bs0 = 1 / (1 + ks);
    const ps = (1 - ks) / (1 + ks);

    // Analytic zero-delay feedback solution for x in y = x + kSide * H_slide(H_fixed(x))
    const g0 = this.kSide * bs0 * this.bf0;
    const sRest = this.kSide * (bs0 * this.zf + this.zs);
    const decoded = (tapeSample - sRest) / (1 + g0);

    const h1 = this.bf0 * decoded + this.zf;
    const h2 = bs0 * h1 + this.zs;
    this.zf = -this.bf0 * decoded + this.pf * h1;
    this.zs = -bs0 * h1 + ps * h2;

    const detHp = this.bd0 * tapeSample + this.zDet;
    this.zDet = -this.bd0 * tapeSample + this.pd * detHp;
    const rect = Math.abs(detHp);
    const coeff = rect > this.env ? this.attackCoeff : this.releaseCoeff;
    this.env += (rect - this.env) * coeff;

    return decoded;
  }
}
