import type { EqualizerTopology } from '../../machines/MachineHardwareConfig';

/**
 * Common channel-strip equalizer interface shared across Portastudio models
 * while keeping model-specific topologies strictly separated (e.g. 244 Parametric vs 144 Baxandall).
 */
export interface ChannelEqualizer {
  readonly topology: EqualizerTopology;
  update(
    lowFreqHz: number,
    lowGainDb: number,
    highFreqHz: number,
    highGainDb: number,
    immediate?: boolean
  ): void;
  reset(): void;
  processSample(x: number): number;
}
