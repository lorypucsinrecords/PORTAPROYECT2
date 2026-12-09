/**
 * Independent 4-track TAPE CUE sub-mixer (Spec 9.2):
 * Each tape track has its own TAPE CUE GAIN and TAPE CUE PAN,
 * completely separate from the main REMIX L/R bus.
 */
export class TapeCueMixer {
  private readonly gains: [number, number, number, number] = [0.7, 0.7, 0.7, 0.7];
  private readonly pans: [number, number, number, number] = [0, 0, 0, 0];
  private readonly smoothedGains: [number, number, number, number] = [0.7, 0.7, 0.7, 0.7];
  private readonly smoothedPans: [number, number, number, number] = [0, 0, 0, 0];

  public setTrackCue(trackIndex: number, gain: number, pan: number, immediate = false): void {
    if (trackIndex < 0 || trackIndex > 3) return;
    this.gains[trackIndex] = Math.max(0, Math.min(1, gain));
    this.pans[trackIndex] = Math.max(-1, Math.min(1, pan));
    if (immediate) {
      this.smoothedGains[trackIndex] = this.gains[trackIndex];
      this.smoothedPans[trackIndex] = this.pans[trackIndex];
    }
  }

  public processTracks(t0: number, t1: number, t2: number, t3: number): { cueL: number; cueR: number } {
    const inputs = [t0, t1, t2, t3];
    let cueL = 0;
    let cueR = 0;

    for (let i = 0; i < 4; i++) {
      this.smoothedGains[i] += (this.gains[i] - this.smoothedGains[i]) * 0.015;
      this.smoothedPans[i] += (this.pans[i] - this.smoothedPans[i]) * 0.015;

      const g = this.smoothedGains[i] <= 0.005 ? 0 : Math.pow(this.smoothedGains[i] / 0.7, 1.7);
      const angle = ((this.smoothedPans[i] + 1) * Math.PI) / 4;
      cueL += inputs[i] * g * Math.cos(angle);
      cueR += inputs[i] * g * Math.sin(angle);
    }

    return { cueL, cueR };
  }
}
