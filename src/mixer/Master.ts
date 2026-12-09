/**
 * TASCAM 244 Master Section (Spec 8.6):
 * Controls main L/R level affecting Line Out, REMIX monitoring,
 * and main-bus recording level.
 */
export class MasterSection {
  private masterFader = 0.72;
  private smoothedMasterFader = 0.72;

  public setMasterFader(value: number, immediate = false): void {
    this.masterFader = Math.max(0, Math.min(1, value));
    if (immediate) {
      this.smoothedMasterFader = this.masterFader;
    }
  }

  public getMasterFader(): number {
    return this.masterFader;
  }

  public processSample(busL: number, busR: number): { masterL: number; masterR: number; masterGain: number } {
    this.smoothedMasterFader += (this.masterFader - this.smoothedMasterFader) * 0.015;
    const masterGain =
      this.smoothedMasterFader <= 0.005 ? 0 : Math.pow(this.smoothedMasterFader / 0.72, 1.7);

    return {
      masterL: busL * masterGain,
      masterR: busR * masterGain,
      masterGain,
    };
  }
}
