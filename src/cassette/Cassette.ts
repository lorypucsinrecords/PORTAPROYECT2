import type { PortastudioHardwareConfig } from '../machines/MachineHardwareConfig';
import {
  CassetteFormatId,
  CassetteLengthCode,
  getCassetteDurationMinutesAt244Speed,
  getCassetteDurationMinutesForSpeed,
  getCassettePhysicalLengthMeters,
  getCassettePhysicalLengthMetersForFormat,
} from './CassetteFormat';

export interface MagneticState {
  coercivityRetention: number; // 1.0 = fresh
  cumulativeWritePasses: number;
  cumulativeErasePasses: number;
}

export interface MechanicalState {
  frictionCoefficient: number;
  cumulativeShuttleMeters: number;
  tensionAnomalies: number;
}

export interface ChemicalState {
  storageYears: number;
  ambientTempC: number;
  relativeHumidityPct: number;
  binderIntegrity: number; // 1.0 = pristine
}

export interface ShellState {
  housingIntact: boolean;
  guideRollersSmooth: boolean;
  label: string;
}

export interface TapeDefect {
  id: string;
  position: number; // physical tape position in meters
  length: number; // physical defect length in meters
  type:
    | 'dropout-brief'
    | 'hf-partial-loss'
    | 'severe-loss'
    | 'crease'
    | 'edge-damage'
    | 'contact-issue'
    | 'localized-wear';
  severity: number; // 0..1
  affectedTracks: number[]; // 1..4
}

export interface Generation {
  id: string;
  sourceCassetteId: string;
  targetCassetteId: string;
  sourceMachineId: string;
  targetMachineId: string;
  speedIps: number;
  formulationId: string;
  levelDb: number;
  dbxEnabled: boolean;
  calibrationNote: string;
  dateIso: string;
  generationNumber: number;
}

export interface CassetteHistoryEntry {
  id: string;
  timestampIso: string;
  kind: 'created' | 'recorded' | 'erased' | 'bounced' | 'transport-anomaly' | 'aged';
  description: string;
  tracks?: number[];
  startMeters?: number;
  endMeters?: number;
}

export interface CassetteHistory {
  entries: CassetteHistoryEntry[];
}

export interface CassetteState {
  id: string;
  format: CassetteFormatId;
  formulationId: 'tdk-sa' | 'maxell-udxl-ii' | 'maxell-xlii';
  lengthCode: CassetteLengthCode;
  durationMinutes: number;
  totalLengthMeters: number;
  originMachineId: string;
  currentPositionMeters: number;
  magneticState: MagneticState;
  mechanicalState: MechanicalState;
  chemicalState: ChemicalState;
  shellState: ShellState;
  defects: TapeDefect[];
  generations: Generation[];
  history: CassetteHistory;
}

export const TAPE_CHUNK_SAMPLES = 48000 * 4; // 4-second sparse blocks at 48 kHz

/**
 * Sparse 4-track physical tape buffer allowing full C-60 (15 min) / C-90 (22.5 min)
 * capacities without pre-allocating hundreds of MB of empty Float32Arrays.
 */
export class SparseTapeMedium {
  private readonly chunks: [
    Map<number, Float32Array>,
    Map<number, Float32Array>,
    Map<number, Float32Array>,
    Map<number, Float32Array>
  ] = [new Map(), new Map(), new Map(), new Map()];

  public readonly totalSamplesPerTrack: number;

  constructor(totalLengthMeters: number, nominalSpeedMetersPerSec: number, sampleRate: number) {
    const totalSeconds = totalLengthMeters / nominalSpeedMetersPerSec;
    this.totalSamplesPerTrack = Math.floor(totalSeconds * sampleRate);
  }

  public readSample(trackIndex: number, sampleIndex: number): number {
    if (trackIndex < 0 || trackIndex > 3 || sampleIndex < 0 || sampleIndex >= this.totalSamplesPerTrack) {
      return 0;
    }
    const chunkId = Math.floor(sampleIndex / TAPE_CHUNK_SAMPLES);
    const chunk = this.chunks[trackIndex].get(chunkId);
    if (!chunk) return 0;
    return chunk[sampleIndex - chunkId * TAPE_CHUNK_SAMPLES];
  }

  public readBlock(trackIndex: number, startSample: number, target: Float32Array, count: number): void {
    const map = this.chunks[trackIndex];
    if (!map || trackIndex < 0 || trackIndex > 3) {
      target.fill(0, 0, count);
      return;
    }
    for (let i = 0; i < count; i++) {
      const idx = startSample + i;
      if (idx < 0 || idx >= this.totalSamplesPerTrack) {
        target[i] = 0;
        continue;
      }
      const chunkId = Math.floor(idx / TAPE_CHUNK_SAMPLES);
      const chunk = map.get(chunkId);
      target[i] = chunk ? chunk[idx - chunkId * TAPE_CHUNK_SAMPLES] : 0;
    }
  }

  public writeSample(trackIndex: number, sampleIndex: number, value: number): void {
    if (trackIndex < 0 || trackIndex > 3 || sampleIndex < 0 || sampleIndex >= this.totalSamplesPerTrack) {
      return;
    }
    const chunkId = Math.floor(sampleIndex / TAPE_CHUNK_SAMPLES);
    let chunk = this.chunks[trackIndex].get(chunkId);
    if (!chunk) {
      if (value === 0) return;
      chunk = new Float32Array(TAPE_CHUNK_SAMPLES);
      this.chunks[trackIndex].set(chunkId, chunk);
    }
    chunk[sampleIndex - chunkId * TAPE_CHUNK_SAMPLES] = value;
  }

  public eraseRange(trackIndex: number, startSample: number, endSample: number, residualAttenuation = 0): void {
    if (trackIndex < 0 || trackIndex > 3) return;
    const s0 = Math.max(0, Math.floor(startSample));
    const s1 = Math.min(this.totalSamplesPerTrack, Math.floor(endSample));
    if (s1 <= s0) return;

    const map = this.chunks[trackIndex];
    for (let s = s0; s < s1; s++) {
      const chunkId = Math.floor(s / TAPE_CHUNK_SAMPLES);
      const chunk = map.get(chunkId);
      if (!chunk) {
        // Skip entire unallocated chunk
        s = (chunkId + 1) * TAPE_CHUNK_SAMPLES - 1;
        continue;
      }
      const offset = s - chunkId * TAPE_CHUNK_SAMPLES;
      chunk[offset] = residualAttenuation === 0 ? 0 : chunk[offset] * residualAttenuation;
    }
  }

  public getAllocatedChunkCount(trackIndex: number): number {
    return this.chunks[trackIndex]?.size ?? 0;
  }

  public getAllocatedChunkIds(trackIndex: number): number[] {
    const map = this.chunks[trackIndex];
    if (!map) return [];
    return Array.from(map.keys()).sort((a, b) => a - b);
  }
}

export function createCassetteState(params: {
  id: string;
  label: string;
  formulationId?: 'tdk-sa' | 'maxell-udxl-ii';
  lengthCode?: CassetteLengthCode;
  hardwareConfig?: PortastudioHardwareConfig;
}): CassetteState {
  const hw = params.hardwareConfig;
  const lengthCode = params.lengthCode ?? hw?.cassette.defaultLengthCode ?? 'C-60';
  const durationMinutes = hw
    ? getCassetteDurationMinutesForSpeed(lengthCode, hw.cassette.defaultFormatSpec.nominalSpeedMetersPerSec)
    : getCassetteDurationMinutesAt244Speed(lengthCode);
  const totalLengthMeters = hw
    ? getCassettePhysicalLengthMetersForFormat(lengthCode, hw.cassette.defaultFormatSpec)
    : getCassettePhysicalLengthMeters(lengthCode);
  const formatId = hw ? hw.cassette.defaultFormatSpec.formatId : 'tascam-244-special-4-track';
  const originMachineId = hw ? hw.identity.machineId : 'tascam-244';
  const machineLabel = hw ? hw.identity.shortName : 'TASCAM 244';

  return {
    id: params.id,
    format: formatId,
    formulationId: params.formulationId ?? 'tdk-sa',
    lengthCode,
    durationMinutes,
    totalLengthMeters,
    originMachineId,
    currentPositionMeters: 0,
    magneticState: {
      coercivityRetention: 1.0,
      cumulativeWritePasses: 0,
      cumulativeErasePasses: 0,
    },
    mechanicalState: {
      frictionCoefficient: 1.0,
      cumulativeShuttleMeters: 0,
      tensionAnomalies: 0,
    },
    chemicalState: {
      storageYears: 0,
      ambientTempC: 21,
      relativeHumidityPct: 45,
      binderIntegrity: 1.0,
    },
    shellState: {
      housingIntact: true,
      guideRollersSmooth: true,
      label: params.label,
    },
    defects: [],
    generations: [],
    history: {
      entries: [
        {
          id: `hist-init-${Date.now()}`,
          timestampIso: new Date().toISOString(),
          kind: 'created',
          description: `Cassette ${lengthCode} (${params.formulationId ?? 'tdk-sa'}) creado para ${machineLabel}.`,
        },
      ],
    },
  };
}
