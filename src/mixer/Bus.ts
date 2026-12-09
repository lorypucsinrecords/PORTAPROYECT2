import { NOMINAL_0VU_INTERNAL } from '../dsp/preamps/TascamPreamp';
import type { PreampHardwareConfig } from '../machines/MachineHardwareConfig';
import { TASCAM_244_CONFIG } from '../machines/tascam244/Tascam244Config';

/**
 * Models analog L/R summing buses with headroom and bus overload detection (Spec 8.6).
 */
export class StereoBusPair {
  private readonly overloadThresh: number;
  private readonly railLimit: number;
  private overloadL = false;
  private overloadR = false;
  private holdL = 0;
  private holdR = 0;
  private readonly holdSamples = 6600; // ~150ms LED hold @ 44.1kHz

  constructor(preampConfig: PreampHardwareConfig = TASCAM_244_CONFIG.preamp) {
    this.overloadThresh =
      NOMINAL_0VU_INTERNAL * Math.pow(10, preampConfig.overloadLedAboveNominalDb.value / 20);
    this.railLimit =
      NOMINAL_0VU_INTERNAL * (preampConfig.maxInputVolts.value / preampConfig.lineNominalVolts.value);
  }

  public sumAndLimit(lSum: number, rSum: number): { left: number; right: number } {
    if (Math.abs(lSum) >= this.overloadThresh) {
      this.holdL = this.holdSamples;
      this.overloadL = true;
    } else if (this.holdL > 0) {
      this.holdL--;
      if (this.holdL === 0) this.overloadL = false;
    }

    if (Math.abs(rSum) >= this.overloadThresh) {
      this.holdR = this.holdSamples;
      this.overloadR = true;
    } else if (this.holdR > 0) {
      this.holdR--;
      if (this.holdR === 0) this.overloadR = false;
    }

    const shape = (v: number) => {
      const absV = Math.abs(v);
      const knee = this.railLimit * 0.8;
      if (absV <= knee) return v;
      return Math.sign(v) * (knee + (this.railLimit - knee) * Math.tanh((absV - knee) / (this.railLimit - knee)));
    };

    return {
      left: shape(lSum),
      right: shape(rSum),
    };
  }

  public isOverloaded(): { left: boolean; right: boolean } {
    return { left: this.overloadL, right: this.overloadR };
  }
}
