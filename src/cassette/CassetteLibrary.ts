import { PROJECT_SAMPLE_RATE } from '../audio/AudioStandard';
import { CassetteState, SparseTapeMedium, TAPE_CHUNK_SAMPLES } from './Cassette';
import { TASCAM_244_CASSETTE_FORMAT } from './CassetteFormat';

export interface SerializedSparseChunk {
  trackIndex: number;
  chunkId: number;
  base64Float32: string;
}

export interface StoredCassetteBundle {
  state: CassetteState;
  sampleRate: number;
  chunks: SerializedSparseChunk[];
  updatedAtMs: number;
}

export interface PortableCassettePackage {
  packageType: 'tascam-244-cassette';
  schemaVersion: 1;
  exportedAtIso: string;
  bundle: StoredCassetteBundle;
}

export function float32ToBase64(arr: Float32Array): string {
  const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

export function base64ToFloat32(b64: string): Float32Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Float32Array(bytes.buffer);
}

export function serializeTapeMediumToChunks(
  tape: SparseTapeMedium,
  maxActiveSeconds = 1350,
  sampleRate = PROJECT_SAMPLE_RATE
): SerializedSparseChunk[] {
  const result: SerializedSparseChunk[] = [];
  const maxSamples = Math.min(tape.totalSamplesPerTrack, Math.floor(maxActiveSeconds * sampleRate));
  const scratch = new Float32Array(TAPE_CHUNK_SAMPLES);

  for (let t = 0; t < 4; t++) {
    const chunkIds = tape.getAllocatedChunkIds(t);
    if (chunkIds.length === 0) continue;
    for (const chunkId of chunkIds) {
      const start = chunkId * TAPE_CHUNK_SAMPLES;
      if (start >= maxSamples) break;
      const len = Math.min(TAPE_CHUNK_SAMPLES, maxSamples - start);
      tape.readBlock(t, start, scratch, len);
      let hasSignal = false;
      for (let i = 0; i < len; i++) {
        if (Math.abs(scratch[i]) > 1e-7) {
          hasSignal = true;
          break;
        }
      }
      if (hasSignal) {
        result.push({
          trackIndex: t,
          chunkId,
          base64Float32: float32ToBase64(scratch.subarray(0, len)),
        });
      }
    }
  }
  return result;
}

export function serializeSpecificTapeChunks(
  tape: SparseTapeMedium,
  keys: ReadonlyArray<{ trackIndex: number; chunkId: number }>
): SerializedSparseChunk[] {
  const result: SerializedSparseChunk[] = [];
  const scratch = new Float32Array(TAPE_CHUNK_SAMPLES);
  for (const k of keys) {
    const start = k.chunkId * TAPE_CHUNK_SAMPLES;
    if (start >= tape.totalSamplesPerTrack) continue;
    const len = Math.min(TAPE_CHUNK_SAMPLES, tape.totalSamplesPerTrack - start);
    tape.readBlock(k.trackIndex, start, scratch, len);
    result.push({
      trackIndex: k.trackIndex,
      chunkId: k.chunkId,
      base64Float32: float32ToBase64(scratch.subarray(0, len)),
    });
  }
  return result;
}

export function restoreTapeMediumFromChunks(
  state: CassetteState,
  chunks: readonly SerializedSparseChunk[],
  sampleRate = PROJECT_SAMPLE_RATE,
  nominalSpeedMetersPerSec = TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec
): SparseTapeMedium {
  const tape = new SparseTapeMedium(
    state.totalLengthMeters,
    nominalSpeedMetersPerSec,
    sampleRate
  );
  for (const c of chunks) {
    const data = base64ToFloat32(c.base64Float32);
    const baseSample = c.chunkId * TAPE_CHUNK_SAMPLES;
    for (let i = 0; i < data.length; i++) {
      tape.writeSample(c.trackIndex, baseSample + i, data[i]);
    }
  }
  return tape;
}

export function exportPortableCassettePackage(
  state: CassetteState,
  tape: SparseTapeMedium,
  sampleRate = PROJECT_SAMPLE_RATE
): string {
  const pkg: PortableCassettePackage = {
    packageType: 'tascam-244-cassette',
    schemaVersion: 1,
    exportedAtIso: new Date().toISOString(),
    bundle: {
      state,
      sampleRate,
      chunks: serializeTapeMediumToChunks(tape, state.durationMinutes * 60, sampleRate),
      updatedAtMs: Date.now(),
    },
  };
  return JSON.stringify(pkg);
}

export function parsePortableCassettePackage(jsonText: string): StoredCassetteBundle {
  const parsed = JSON.parse(jsonText) as PortableCassettePackage;
  if (parsed?.packageType !== 'tascam-244-cassette' || !parsed.bundle?.state) {
    throw new Error('El archivo no es un paquete válido de cassette TASCAM 244.');
  }
  return parsed.bundle;
}
