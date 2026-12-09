import type { EqualizerHardwareConfig } from '../../machines/MachineHardwareConfig';
import { BiquadFilter } from '../filters/BiquadFilter';
import type { ChannelEqualizer } from './ChannelEqualizer';

/**
 * TEAC 144 Portastudio Two-Band Baxandall Shelving Equalizer (LOW / HIGH):
 * - Smooth progressive shelving curves (monotonic damping, Q <= 0.65, zero peaking resonance).
 * - Fixed/configurable shelving turnover corners (Bass / Treble) from hardware config.
 * - Strictly neutral unity response (0.00 dB) when both LOW and HIGH controls are at 0 dB.
 * - Click-free coefficient smoothing for real-time AudioWorklet execution.
 */
export class BaxandallEq144 implements ChannelEqualizer {
  public readonly topology = 'two-band-shelving' as const;

  private readonly lowShelf: BiquadFilter;
  private readonly highShelf: BiquadFilter;
  private readonly eqConfig: EqualizerHardwareConfig;

  private currentLowGainDb = 0;
  private currentHighGainDb = 0;

  constructor(sampleRate: number, eqConfig: EqualizerHardwareConfig) {
    this.eqConfig = eqConfig;
    this.lowShelf = new BiquadFilter(sampleRate);
    this.highShelf = new BiquadFilter(sampleRate);
    const lowHz = eqConfig.lowShelfCornerHz?.value ?? eqConfig.lowMidMinHz.value;
    const highHz = eqConfig.highShelfCornerHz?.value ?? eqConfig.midHighMaxHz.value;
    this.update(lowHz, 0, highHz, 0, true);
  }

  public update(
    _lowFreqHz: number,
    lowGainDb: number,
    _highFreqHz: number,
    highGainDb: number,
    immediate = false
  ): void {
    const cfg = this.eqConfig;
    const maxGain = Math.max(1, cfg.gainRangeDb.value);
    const gLow = Math.max(-maxGain, Math.min(maxGain, Number.isFinite(lowGainDb) ? lowGainDb : 0));
    const gHigh = Math.max(-maxGain, Math.min(maxGain, Number.isFinite(highGainDb) ? highGainDb : 0));

    this.currentLowGainDb = gLow;
    this.currentHighGainDb = gHigh;

    const fLow = cfg.lowShelfCornerHz?.value ?? cfg.lowMidMinHz.value;
    const fHigh = cfg.highShelfCornerHz?.value ?? cfg.midHighMaxHz.value;
    // Clamp shelf slope strictly <= 0.68 so Baxandall curve stays monotonic without peaking resonance
    const baxSlopeQ = Math.max(0.35, Math.min(0.68, cfg.defaultQ.value));

    this.lowShelf.setParameters('lowshelf', fLow, baxSlopeQ, gLow, immediate);
    this.highShelf.setParameters('highshelf', fHigh, baxSlopeQ, gHigh, immediate);
  }

  public getCurrentGainsDb(): { lowDb: number; highDb: number } {
    return { lowDb: this.currentLowGainDb, highDb: this.currentHighGainDb };
  }

  public reset(): void {
    this.lowShelf.resetState();
    this.highShelf.resetState();
  }

  public processSample(x: number): number {
    if (!Number.isFinite(x)) return 0;
    return this.highShelf.processSample(this.lowShelf.processSample(x));
  }
}
