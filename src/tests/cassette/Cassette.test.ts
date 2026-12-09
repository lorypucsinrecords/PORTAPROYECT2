import { describe, expect, it } from 'vitest';
import { createCassetteState, SparseTapeMedium } from '../../cassette/Cassette';
import {
  getCassetteDurationMinutesAt244Speed,
  isCassetteCompatibleWithMachine,
  TASCAM_244_CASSETTE_FORMAT,
} from '../../cassette/CassetteFormat';
import { TASCAM_244_CAPABILITIES, TASCAM_244_CONFIG, Tascam244Machine } from '../../machines/tascam244/Tascam244Config';
import { applyDestructiveRegionOverwrite, RecordingRegion } from '../../session/Recording';
import { createInitialTascam244Session } from '../../session/Session';

describe('Cassette format, sparse tape, destructive overwrite, and machine config', () => {
  it('computes authentic C-60 (15 min) and C-90 (22.5 min) lengths at 3-3/4 ips', () => {
    expect(getCassetteDurationMinutesAt244Speed('C-60')).toBe(15);
    expect(getCassetteDurationMinutesAt244Speed('C-90')).toBe(22.5);

    const c60 = createCassetteState({ id: 'cas-1', label: 'Demo', lengthCode: 'C-60' });
    expect(c60.durationMinutes).toBe(15);
    expect(c60.totalLengthMeters).toBeCloseTo(15 * 60 * 0.09525, 4);
  });

  it('rejects incompatible conventional stereo cassettes on TASCAM 244', () => {
    const ok = isCassetteCompatibleWithMachine('tascam-244-special-4-track', TASCAM_244_CAPABILITIES);
    expect(ok.compatible).toBe(true);

    const bad = isCassetteCompatibleWithMachine('conventional-stereo-cassette', TASCAM_244_CAPABILITIES);
    expect(bad.compatible).toBe(false);
    expect(bad.reason).toBeDefined();
  });

  it('allocates sparse chunks only for tracks and segments written', () => {
    const tape = new SparseTapeMedium(
      85.725,
      TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec,
      44100
    );
    expect(tape.getAllocatedChunkCount(0)).toBe(0);
    tape.writeSample(0, 1000, 0.5);
    expect(tape.getAllocatedChunkCount(0)).toBe(1);
    expect(tape.getAllocatedChunkCount(1)).toBe(0);
    expect(tape.readSample(0, 1000)).toBeCloseTo(0.5, 6);
  });

  it('enforces destructive overwrite on RecordingRegions without hidden undo layers', () => {
    const base: RecordingRegion[] = [
      {
        id: 'reg-1',
        startPosition: 0,
        endPosition: 10,
        audioAssetId: 'asset-a',
        generation: 1,
        sourceMachineId: 'tascam-244',
        tapeProfileId: 'tdk-sa',
        recordingLevel: 0,
        speed: 3.75,
        dbxEnabled: true,
        eraseState: 'clean',
        recordedAtIso: '2026-01-01T00:00:00.000Z',
      },
    ];

    const punch: RecordingRegion = {
      ...base[0],
      id: 'reg-2',
      startPosition: 3,
      endPosition: 6,
      audioAssetId: 'asset-b',
    };

    const { nextRegions, discardedAssetIds } = applyDestructiveRegionOverwrite(base, punch);
    expect(discardedAssetIds).toEqual([]);
    expect(nextRegions.map((r) => [r.startPosition, r.endPosition, r.audioAssetId])).toEqual([
      [0, 3, 'asset-a'],
      [3, 6, 'asset-b'],
      [6, 10, 'asset-a'],
    ]);

    // Full overwrite permanently discards asset-b
    const fullWipe: RecordingRegion = { ...base[0], id: 'reg-3', startPosition: 2, endPosition: 7, audioAssetId: 'asset-c' };
    const wiped = applyDestructiveRegionOverwrite(nextRegions, fullWipe);
    expect(wiped.discardedAssetIds).toEqual(['asset-b']);
  });

  it('tracks parameter certainty explicitly and enforces effective simultaneous input limits', () => {
    expect(TASCAM_244_CONFIG.transport.nominalSpeedIps.certainty).toBe('VERIFIED');
    expect(TASCAM_244_CONFIG.transport.standardSpeed1875Ips.certainty).toBe('NOT_APPLICABLE');
    expect(TASCAM_244_CONFIG.heads.effectiveGapMeters.certainty).toBe('PENDING');
    expect(TASCAM_244_CONFIG.bias.oscillatorFrequencyHz.certainty).toBe('PENDING');
    expect(TASCAM_244_CONFIG.equalizer.defaultQ.certainty).toBe('APPROXIMATION');

    const machine = new Tascam244Machine();
    expect(machine.getMaxSimultaneousRecordings('sync', 4)).toBe(2);
    expect(machine.getMaxSimultaneousRecordings('four-channel', 2)).toBe(2);
    expect(machine.getMaxSimultaneousRecordings('four-channel', 4)).toBe(4);

    const session = createInitialTascam244Session({ id: 'sess-1', cassetteId: 'cas-1' });
    expect(session.tracks).toHaveLength(4);
    expect(session.recordingMode).toBe('sync');
  });
});
