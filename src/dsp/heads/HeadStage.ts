import { CalibratedParam, param } from '../../machines/Machine';
import { TASCAM_244_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { BiquadFilter } from '../filters/BiquadFilter';

export interface HeadModelCalibration {
  /** Effective gap g in meters (Spec 11.5: marked PENDING until hardware measurement) */
  readonly prototypeEffectiveGapMeters: CalibratedParam<number>;
  /** Subtle Permalloy low-frequency contour / head bump */
  readonly headBumpFreqHz: CalibratedParam<number>;
  readonly headBumpGainDb: CalibratedParam<number>;
  /** Adjacent track crosstalk ratio (< -70 dB per Spec 3) */
  readonly adjacentCrosstalkLinear: CalibratedParam<number>;
}

export const HEAD_CALIBRATION: HeadModelCalibration = {
  prototypeEffectiveGapMeters: param(
    0.0000032, // 3.2 µm calibrated prototype -> first gap null ~29.7 kHz @ 9.525 cm/s, -3dB near ~14 kHz
    'APPROXIMATION',
    'Spec 11.5: Valor g calibrable hasta medición de laboratorio (TASCAM_244_CONFIG.heads.effectiveGapMeters es PENDING)'
  ),
  headBumpFreqHz: param(68, 'APPROXIMATION', 'Spec 11.5: Contorno de graves de cabezal Permalloy'),
  headBumpGainDb: param(1.1, 'APPROXIMATION', 'Spec 11.5: Realce suave head-bump'),
  adjacentCrosstalkLinear: param(0.00022, 'APPROXIMATION', 'Spec 3: Aislamiento > 70 dB (~ -73 dB) entre pistas adyacentes'),
};

/**
 * Evaluates Wallace gap-loss transfer function H(f) = sin(π g f / v) / (π g f / v)
 * from Spec 11.5.
 */
export function evaluateWallaceGapLoss(freqHz: number, gapMeters: number, velocityMetersPerSec: number): number {
  if (freqHz <= 0 || gapMeters <= 0 || velocityMetersPerSec <= 0) return 1;
  const x = (Math.PI * gapMeters * freqHz) / velocityMetersPerSec;
  if (Math.abs(x) < 1e-6) return 1;
  return Math.abs(Math.sin(x) / x);
}

/**
 * Per-track Permalloy playback/record head stage implementing:
 * - Gap loss matching H(f) = sinc(π g f / v)
 * - Dynamic spacing loss (from headEngagement & physical tape contact/wear)
 * - Azimuth HF tilt
 * - Head bump contour
 */
export class PermalloyHeadStage {
  private readonly gapAndSpacingLp: BiquadFilter;
  private readonly headBump: BiquadFilter;
  private readonly azimuthTilt: BiquadFilter;
  private readonly effectiveGapMeters: number;
  private lastSpacingFactor = -1;
  private lastVelocity = -1;

  constructor(
    sampleRate: number,
    headParams?: {
      nominalSpeedMetersPerSec?: number;
      effectiveGapMeters?: number | null;
      headBumpFreqHz?: number;
      headBumpGainDb?: number;
    }
  ) {
    this.gapAndSpacingLp = new BiquadFilter(sampleRate);
    this.headBump = new BiquadFilter(sampleRate);
    this.azimuthTilt = new BiquadFilter(sampleRate);
    this.effectiveGapMeters =
      headParams?.effectiveGapMeters ??
      TASCAM_244_CONFIG.heads.effectiveGapMeters.value ??
      HEAD_CALIBRATION.prototypeEffectiveGapMeters.value;

    this.headBump.setParameters(
      'peaking',
      headParams?.headBumpFreqHz ?? HEAD_CALIBRATION.headBumpFreqHz.value,
      1.1,
      headParams?.headBumpGainDb ?? HEAD_CALIBRATION.headBumpGainDb.value,
      true
    );
    this.azimuthTilt.setParameters('highshelf', 8000, 0.707, 0, true);
    const initialSpeed =
      headParams?.nominalSpeedMetersPerSec ?? TASCAM_244_CONFIG.transport.nominalSpeedCmPerSec.value / 100;
    this.updateDynamicHeadGeometry(1.0, initialSpeed, 0, true);
  }

  public updateDynamicHeadGeometry(
    headEngagement: number,
    velocityMetersPerSec: number,
    spacingLossSeverity: number, // 0 = pristine contact, 1 = severe separation
    immediate = false,
    azimuthLossDb = 0
  ): void {
    const v = Math.max(0.02, Math.abs(velocityMetersPerSec));
    if (
      !immediate &&
      Math.abs(headEngagement - 1 + spacingLossSeverity - this.lastSpacingFactor) < 0.005 &&
      Math.abs(v - this.lastVelocity) < 0.002
    ) {
      return;
    }

    this.lastSpacingFactor = headEngagement - 1 + spacingLossSeverity;
    this.lastVelocity = v;

    // -3 dB point of sinc(π g f / v) occurs at π g f / v ≈ 1.39156 => f_{-3dB} ≈ 0.443 * v / g
    const g = this.effectiveGapMeters;
    const gapCutoffHz = (0.443 * v) / g;

    // Spacing loss drastically drops HF cutoff when head isn't fully engaged or tape lifts off head
    const contactPenalty = Math.max(0.04, headEngagement * (1 - spacingLossSeverity * 0.85));
    const effectiveCutoff = Math.max(250, Math.min(20000, gapCutoffHz * contactPenalty));

    this.gapAndSpacingLp.setParameters('lowpass', effectiveCutoff, 0.707, 0, immediate);
    if (azimuthLossDb !== 0) {
      this.azimuthTilt.setParameters('highshelf', 6500, 0.707, -Math.abs(azimuthLossDb), immediate);
    }
  }

  public reset(): void {
    this.gapAndSpacingLp.resetState();
    this.headBump.resetState();
    this.azimuthTilt.resetState();
  }

  public processPlaybackSample(x: number): number {
    return this.azimuthTilt.processSample(this.gapAndSpacingLp.processSample(this.headBump.processSample(x)));
  }
}

/**
 * Applies adjacent-band magnetic crosstalk (1<->2<->3<->4) strictly meeting >70 dB target.
 */
export function applyTrackCrosstalk(
  s0: number,
  s1: number,
  s2: number,
  s3: number,
  out: [number, number, number, number]
): void {
  const k = HEAD_CALIBRATION.adjacentCrosstalkLinear.value;
  out[0] = s0 + k * s1;
  out[1] = s1 + k * (s0 + s2);
  out[2] = s2 + k * (s1 + s3);
  out[3] = s3 + k * s2;
}
