import type { TapeStageHardwareConfig } from '../../machines/MachineHardwareConfig';
import { BiquadFilter } from '../filters/BiquadFilter';
import { NOMINAL_0VU_INTERNAL } from '../preamps/TascamPreamp';
import { TAPE_PROFILES, TapeFormulationId } from './TapeProfiles';

/**
 * Separates frequency-dependent SOL (HF self-erasure), MOL (LF/mid hysteresis & THD),
 * bias deviation (deltaBias), magnetic compression, and modulation/magnetic noise
 * per Spec 11.1–11.4.
 * Uses selective 2x oversampling in the non-linear hysteresis/saturation stage.
 */
export class MagneticTapeStage {
  private readonly sampleRate: number;
  private profileId: TapeFormulationId = 'tdk-sa';
  private machineBias = 0.5;
  private coercivityRetention = 1.0;

  private readonly solDriveScale: number;
  private readonly noiseScale: number;

  // Separate frequency bands to model MOL (low/mid) vs SOL (HF self-erasure) independently
  private readonly hfSplitterLp: BiquadFilter;
  private readonly biasTiltFilter: BiquadFilter;
  private readonly playback70usFilter: BiquadFilter;
  private readonly contourFilter: BiquadFilter;

  private prevLowSample = 0;
  private prevHighSample = 0;
  private noiseSeed = 2441982;

  constructor(sampleRate: number, stageConfig?: TapeStageHardwareConfig) {
    this.sampleRate = sampleRate;
    const hfSplitterHz = stageConfig?.hfSplitterHz.value ?? 3200;
    const playbackEqCornerHz = stageConfig?.playbackEqCornerHz.value ?? 2274;
    const playbackEqShelfDb = stageConfig?.playbackEqShelfDb.value ?? -1.5;
    this.solDriveScale = stageConfig?.solDriveScale.value ?? 1.45;
    this.noiseScale = stageConfig?.noiseScale.value ?? 1.0;

    this.hfSplitterLp = new BiquadFilter(sampleRate);
    this.biasTiltFilter = new BiquadFilter(sampleRate);
    this.playback70usFilter = new BiquadFilter(sampleRate);
    this.contourFilter = new BiquadFilter(sampleRate);

    this.hfSplitterLp.setParameters('lowpass', hfSplitterHz, 0.707, 0, true);
    // 70 µs tape EQ: subtle calibrated shelf balancing record pre-emphasis & Permalloy head response
    this.playback70usFilter.setParameters('highshelf', playbackEqCornerHz, 0.707, playbackEqShelfDb, true);
    this.reconfigureBiasAndProfile(true);
  }

  public configure(profileId: TapeFormulationId, machineBias: number, coercivityRetention = 1.0): void {
    const changed =
      this.profileId !== profileId ||
      Math.abs(this.machineBias - machineBias) > 1e-4 ||
      Math.abs(this.coercivityRetention - coercivityRetention) > 1e-4;
    this.profileId = profileId;
    this.machineBias = Math.max(0, Math.min(1, machineBias));
    this.coercivityRetention = Math.max(0.25, Math.min(1.0, coercivityRetention));
    if (changed) {
      this.reconfigureBiasAndProfile(false);
    }
  }

  private reconfigureBiasAndProfile(immediate: boolean): void {
    const profile = TAPE_PROFILES[this.profileId];
    const deltaBias = this.machineBias - profile.optimalBias.value;
    // Under-bias boosts HF slightly (+dB) while increasing distortion; over-bias softens HF (-dB)
    const biasHfDb = -deltaBias * 9.0;
    this.biasTiltFilter.setParameters('highshelf', 5500, 0.707, biasHfDb, immediate);
    this.contourFilter.setParameters('highshelf', 3800, 0.707, profile.hfContourDb.value, immediate);
  }

  public reset(): void {
    this.hfSplitterLp.resetState();
    this.biasTiltFilter.resetState();
    this.playback70usFilter.resetState();
    this.contourFilter.resetState();
    this.prevLowSample = 0;
    this.prevHighSample = 0;
  }

  private nextNoise(): number {
    this.noiseSeed = (this.noiseSeed * 1664525 + 1013904223) >>> 0;
    return (this.noiseSeed / 0xffffffff) * 2 - 1;
  }

  private saturatingCurve(x: number, ceiling: number, driveCoeff: number): number {
    // Smooth odd+even tape hysteresis compression calibrated so 315Hz @ 0 VU (0.1) yields ~1.5% THD
    const norm = x / ceiling;
    const absN = Math.abs(norm);
    const shaped =
      absN < 0.0001
        ? norm
        : Math.tanh(norm * (1 + driveCoeff)) / Math.tanh(1 + driveCoeff) +
          0.008 * driveCoeff * norm * norm;
    return shaped * ceiling;
  }

  /**
   * Record-side magnetic imprint onto tape medium (after DBX Encoder & Record Amp).
   */
  public processRecordSample(input: number): number {
    const profile = TAPE_PROFILES[this.profileId];
    const sensGain = Math.pow(10, profile.sensitivityDb.value / 20) * this.coercivityRetention;
    const deltaBias = this.machineBias - profile.optimalBias.value;

    // Under-bias increases harmonic distortion; slight over-bias linearizes
    const effectiveDrive = Math.max(0.08, profile.thdDriveCoeff.value * (1 - deltaBias * 0.85));

    const preTilted = this.biasTiltFilter.processSample(input * sensGain);
    const lowBand = this.hfSplitterLp.processSample(preTilted);
    const highBand = preTilted - lowBand;

    const molCeiling = NOMINAL_0VU_INTERNAL * Math.pow(10, profile.mol315HzOver0VuDb.value / 20);
    const solCeiling = NOMINAL_0VU_INTERNAL * Math.pow(10, profile.sol10kHzOver0VuDb.value / 20);

    // 2x oversampled MOL saturation (low/mid)
    const midLow = 0.5 * (this.prevLowSample + lowBand);
    const satLow =
      0.5 *
      (this.saturatingCurve(midLow, molCeiling, effectiveDrive) +
        this.saturatingCurve(lowBand, molCeiling, effectiveDrive));
    this.prevLowSample = lowBand;

    // 2x oversampled SOL level-dependent HF compression / self-erasure
    const midHigh = 0.5 * (this.prevHighSample + highBand);
    const solDrive = effectiveDrive * this.solDriveScale;
    const satHigh =
      0.5 *
      (this.saturatingCurve(midHigh, solCeiling, solDrive) +
        this.saturatingCurve(highBand, solCeiling, solDrive));
    this.prevHighSample = highBand;

    return satLow + satHigh;
  }

  /**
   * Playback-side tape medium output (magnetic noise + modulation noise + 70us de-emphasis),
   * strictly BEFORE DBX Decoder (Spec 5.2 & 10.4).
   */
  public processPlaybackSample(rawTapeSample: number, isTapeMoving: boolean): number {
    if (!isTapeMoving) return 0;
    const profile = TAPE_PROFILES[this.profileId];
    const ns = this.noiseScale;

    // Base magnetic noise + signal-correlated modulation noise (Spec 11.1 & 11.3)
    const baseNoise = this.nextNoise() * profile.noiseFloorInternal.value * ns;
    const modNoise =
      this.nextNoise() * Math.abs(rawTapeSample) * profile.modulationNoiseCoeff.value * ns;

    const eqSignal = this.playback70usFilter.processSample(
      this.contourFilter.processSample(rawTapeSample)
    );

    return eqSignal + baseNoise + modNoise;
  }

  public getSampleRate(): number {
    return this.sampleRate;
  }
}
