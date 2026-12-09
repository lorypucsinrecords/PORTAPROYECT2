import { CassetteFormatSpec, TASCAM_244_CASSETTE_FORMAT } from './CassetteFormat';

export interface ReelGeometry {
  supplyRadiusMeters: number;
  takeUpRadiusMeters: number;
  supplyAngularVelocityRadPerSec: number;
  takeUpAngularVelocityRadPerSec: number;
}

export function metersToNominalSeconds(
  positionMeters: number,
  nominalSpeedMetersPerSec: number = TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec
): number {
  return positionMeters / nominalSpeedMetersPerSec;
}

export function nominalSecondsToMeters(
  seconds: number,
  nominalSpeedMetersPerSec: number = TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec
): number {
  return seconds * nominalSpeedMetersPerSec;
}

export function metersToSampleIndex(
  positionMeters: number,
  sampleRate: number,
  nominalSpeedMetersPerSec: number = TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec
): number {
  return Math.floor(metersToNominalSeconds(positionMeters, nominalSpeedMetersPerSec) * sampleRate);
}

export function sampleIndexToMeters(
  sampleIndex: number,
  sampleRate: number,
  nominalSpeedMetersPerSec: number = TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec
): number {
  return nominalSecondsToMeters(sampleIndex / sampleRate, nominalSpeedMetersPerSec);
}

export function computeReelGeometry(
  positionMeters: number,
  totalLengthMeters: number,
  linearVelocityMetersPerSec: number,
  cassetteFormat: CassetteFormatSpec = TASCAM_244_CASSETTE_FORMAT
): ReelGeometry {
  const clampedPos = Math.max(0, Math.min(totalLengthMeters, positionMeters));
  const remainingSupply = totalLengthMeters - clampedPos;
  const { hubRadiusMeters, tapeThicknessMeters } = cassetteFormat;
  const rHubSq = hubRadiusMeters * hubRadiusMeters;

  const supplyRadiusMeters = Math.sqrt(rHubSq + (remainingSupply * tapeThicknessMeters) / Math.PI);
  const takeUpRadiusMeters = Math.sqrt(rHubSq + (clampedPos * tapeThicknessMeters) / Math.PI);

  return {
    supplyRadiusMeters,
    takeUpRadiusMeters,
    supplyAngularVelocityRadPerSec: linearVelocityMetersPerSec / supplyRadiusMeters,
    takeUpAngularVelocityRadPerSec: linearVelocityMetersPerSec / takeUpRadiusMeters,
  };
}
