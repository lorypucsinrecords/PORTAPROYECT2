import { MonitoringMode } from '../machines/Machine';

export interface MonitoringSignalsSnapshot {
  inputSignal: [number, number, number, number];
  toRecordSignal: [number, number, number, number];
  reproducedTapeSignal: [number, number, number, number];
  tapeCueBus: { left: number; right: number };
  mainRemixBus: { left: number; right: number };
}

/**
 * Implements Spec 9 (Monitorización):
 * - REMIX: listens to main L/R stereo buses (+ Aux Return)
 * - CUE: listens to independent 4-track TAPE CUE sub-mix
 * - AUX: listens to stereo AUX system
 * Explicitly separates the 5 signal domains (Spec 9.4).
 */
export class MonitoringEngine {
  private mode: MonitoringMode = 'remix';
  private phonesLevel = 0.85;
  private smoothedPhones = 0.85;

  public setMode(mode: MonitoringMode): void {
    this.mode = mode;
  }

  public getMode(): MonitoringMode {
    return this.mode;
  }

  public setPhonesLevel(level: number, immediate = false): void {
    this.phonesLevel = Math.max(0, Math.min(1, level));
    if (immediate) {
      this.smoothedPhones = this.phonesLevel;
    }
  }

  public selectMonitorOutput(params: {
    remixL: number;
    remixR: number;
    cueL: number;
    cueR: number;
    auxL: number;
    auxR: number;
  }): { outL: number; outR: number } {
    this.smoothedPhones += (this.phonesLevel - this.smoothedPhones) * 0.015;
    const level = this.smoothedPhones <= 0.005 ? 0 : Math.pow(this.smoothedPhones / 0.85, 1.4);

    switch (this.mode) {
      case 'remix':
        return { outL: params.remixL * level, outR: params.remixR * level };
      case 'cue':
        return { outL: params.cueL * level, outR: params.cueR * level };
      case 'aux':
        return { outL: params.auxL * level, outR: params.auxR * level };
    }
  }
}
