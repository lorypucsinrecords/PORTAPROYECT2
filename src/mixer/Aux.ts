/**
 * Stereo AUX Send & Return Bus (Spec 8.5 & 8.6).
 * External FX hardware is outside V1 scope (Spec 2), so AUX provides a real
 * stereo auxiliary sum (`auxOutL`/`auxOutR`) plus a controllable stereo `AUX RETURN`
 * (either external/loopback patch or unity test return).
 */
export class AuxSystem {
  private auxReturnGain = 0;
  private smoothedReturnGain = 0;
  private loopbackEnabled = false;

  public setAuxReturnGain(value: number, immediate = false): void {
    this.auxReturnGain = Math.max(0, Math.min(1, value));
    if (immediate) this.smoothedReturnGain = this.auxReturnGain;
  }

  public getAuxReturnGain(): number {
    return this.auxReturnGain;
  }

  public setLoopbackEnabled(enabled: boolean): void {
    this.loopbackEnabled = enabled;
  }

  public isLoopbackEnabled(): boolean {
    return this.loopbackEnabled;
  }

  public processSample(
    auxSendSumL: number,
    auxSendSumR: number,
    externalReturnL = 0,
    externalReturnR = 0
  ): {
    auxOutL: number;
    auxOutR: number;
    auxReturnL: number;
    auxReturnR: number;
  } {
    this.smoothedReturnGain += (this.auxReturnGain - this.smoothedReturnGain) * 0.015;
    const retScale = this.smoothedReturnGain <= 0.002 ? 0 : Math.pow(this.smoothedReturnGain / 0.7, 1.5);

    const srcL = this.loopbackEnabled ? auxSendSumL : externalReturnL;
    const srcR = this.loopbackEnabled ? auxSendSumR : externalReturnR;

    return {
      auxOutL: auxSendSumL,
      auxOutR: auxSendSumR,
      auxReturnL: srcL * retScale,
      auxReturnR: srcR * retScale,
    };
  }
}
