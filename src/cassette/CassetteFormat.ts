import { MachineCapabilityProfile } from '../machines/Machine';

export type CassetteFormatId = 'tascam-244-special-4-track' | 'conventional-stereo-cassette';

export type CassetteLengthCode = 'C-60' | 'C-90';

export interface CassetteFormatSpec {
  readonly formatId: CassetteFormatId;
  readonly trackCount: number;
  readonly unidirectional: boolean;
  readonly nominalSpeedMetersPerSec: number;
  readonly tapeThicknessMeters: number; // ~12-18 µm for C60/C90 Type II
  readonly hubRadiusMeters: number; // standard compact cassette hub ~0.011 m
}

export const TASCAM_244_CASSETTE_FORMAT: CassetteFormatSpec = {
  formatId: 'tascam-244-special-4-track',
  trackCount: 4,
  unidirectional: true,
  nominalSpeedMetersPerSec: 0.09525, // 3-3/4 ips = 9.525 cm/s (VERIFIED)
  tapeThicknessMeters: 0.000015, // APPROXIMATION: ~15 µm Type II polyester + oxide
  hubRadiusMeters: 0.011, // APPROXIMATION: ~11 mm standard cassette hub radius
};

export const TEAC_144_CASSETTE_FORMAT: CassetteFormatSpec = {
  formatId: 'tascam-244-special-4-track',
  trackCount: 4,
  unidirectional: true,
  nominalSpeedMetersPerSec: 0.047625, // 1-7/8 ips = 4.7625 cm/s (VERIFIED: C-60 = 30 min, C-90 = 45 min)
  tapeThicknessMeters: 0.000015, // APPROXIMATION: ~15 µm Type II polyester + oxide
  hubRadiusMeters: 0.011, // APPROXIMATION: ~11 mm standard cassette hub radius
};

export function getCassetteDurationMinutesAt244Speed(lengthCode: CassetteLengthCode): number {
  // Spec 3 (VERIFIED): C-60 = 15 min, C-90 = 22.5 min at 3-3/4 ips
  return lengthCode === 'C-60' ? 15 : 22.5;
}

export function getCassettePhysicalLengthMeters(lengthCode: CassetteLengthCode): number {
  const seconds = getCassetteDurationMinutesAt244Speed(lengthCode) * 60;
  return seconds * TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec;
}

export function getCassetteDurationMinutesForSpeed(
  lengthCode: CassetteLengthCode,
  nominalSpeedMetersPerSec: number = TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec
): number {
  const lengthMeters = getCassettePhysicalLengthMeters(lengthCode);
  return lengthMeters / Math.max(1e-6, nominalSpeedMetersPerSec) / 60;
}

export function getCassettePhysicalLengthMetersForFormat(
  lengthCode: CassetteLengthCode,
  _formatSpec: CassetteFormatSpec = TASCAM_244_CASSETTE_FORMAT
): number {
  return getCassettePhysicalLengthMeters(lengthCode);
}

export function isCassetteCompatibleWithMachine(
  formatId: CassetteFormatId,
  machine: MachineCapabilityProfile
): { compatible: boolean; reason?: string } {
  if (!machine.supportedCassetteFormats.includes(formatId)) {
    return {
      compatible: false,
      reason: `Formato "${formatId}" incompatible con ${machine.displayName}. Se requiere "${machine.supportedCassetteFormats.join(', ')}".`,
    };
  }
  return { compatible: true };
}
