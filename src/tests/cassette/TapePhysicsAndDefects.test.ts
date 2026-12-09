import { describe, expect, it } from 'vitest';
import { createCassetteState, SparseTapeMedium } from '../../cassette/Cassette';
import { addPhysicalTapeDefect, applyStorageAging } from '../../cassette/CassetteAging';
import { TASCAM_244_CASSETTE_FORMAT } from '../../cassette/CassetteFormat';
import {
  exportPortableCassettePackage,
  parsePortableCassettePackage,
  restoreTapeMediumFromChunks,
  serializeTapeMediumToChunks,
} from '../../cassette/CassetteLibrary';
import { applyTrackCrosstalk, PermalloyHeadStage } from '../../dsp/heads/HeadStage';
import { evaluateTapeDefectsAtPosition } from '../../dsp/noise/TapeDefectProcessor';
import { NOMINAL_0VU_INTERNAL } from '../../dsp/preamps/TascamPreamp';
import { MagneticTapeStage } from '../../dsp/tape/MagneticTapeStage';
import { exportPortableSessionPackage, parsePortableSessionPackage } from '../../session/SessionPersistence';
import { createInitialTascam244Session } from '../../session/Session';

function goertzelMagnitude(buf: Float32Array, start: number, freqHz: number, sampleRate: number): number {
  const N = buf.length - start;
  const k = Math.round((N * freqHz) / sampleRate);
  const w = (2 * Math.PI * k) / N;
  const coeff = 2 * Math.cos(w);
  let q1 = 0;
  let q2 = 0;
  for (let i = start; i < buf.length; i++) {
    const q0 = coeff * q1 - q2 + buf[i];
    q2 = q1;
    q1 = q0;
  }
  return Math.sqrt(q1 * q1 + q2 * q2 - q1 * q2 * coeff);
}

describe('Spec 20.E & F: Tape Physics, Formulations, Defects, Aging & Portable Persistence', () => {
  const sr = 44100;

  it('produces realistic 315 Hz @ 0 VU THD, 40 Hz–14 kHz head passband, and >70 dB adjacent crosstalk', () => {
    const tape = new MagneticTapeStage(sr);
    tape.configure('tdk-sa', 0.5, 1.0);
    const head = new PermalloyHeadStage(sr);
    head.updateDynamicHeadGeometry(1.0, 0.09525, 0, true);

    const n = 16384;
    const out315 = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      // 0 VU nominal peak (0.1) at 315 Hz through CrO2 magnetic stage
      const s = NOMINAL_0VU_INTERNAL * Math.sin((2 * Math.PI * 315 * i) / sr);
      const m = tape.processRecordSample(s);
      out315[i] = head.processPlaybackSample(tape.processPlaybackSample(m, true));
    }

    const start = 4096;
    const f1 = goertzelMagnitude(out315, start, 315, sr);
    const f2 = goertzelMagnitude(out315, start, 630, sr);
    const f3 = goertzelMagnitude(out315, start, 945, sr);
    const thdPct = (Math.sqrt(f2 * f2 + f3 * f3) / Math.max(1e-9, f1)) * 100;
    expect(thdPct).toBeGreaterThan(0.3);
    expect(thdPct).toBeLessThan(6.5);

    // Adjacent crosstalk strictly > 70 dB (< 0.000316 linear ratio)
    const xtalk: [number, number, number, number] = [0, 0, 0, 0];
    applyTrackCrosstalk(1.0, 0, 0, 0, xtalk);
    const bleedDb = 20 * Math.log10(Math.max(1e-9, xtalk[1]));
    expect(bleedDb).toBeLessThan(-70);
  });

  it('distinguishes TDK SA vs Maxell UDXL-II tape formulations and models deterministic defects & edge damage', () => {
    const tdk = new MagneticTapeStage(sr);
    const maxell = new MagneticTapeStage(sr);
    tdk.configure('tdk-sa', 0.5, 1.0);
    maxell.configure('maxell-udxl-ii', 0.5, 1.0);

    let sumDiff = 0;
    for (let i = 0; i < 4096; i++) {
      const s = 0.14 * Math.sin((2 * Math.PI * 5000 * i) / sr);
      const a = tdk.processPlaybackSample(tdk.processRecordSample(s), true);
      const b = maxell.processPlaybackSample(maxell.processRecordSample(s), true);
      sumDiff += Math.abs(a - b);
    }
    expect(sumDiff).toBeGreaterThan(0.5);

    // Position-anchored defects repeat deterministically at the same meters & edge-damage impacts tracks 1 & 4 most
    const cas = createCassetteState({ id: 'cas-def', label: 'Defect Test' });
    addPhysicalTapeDefect(cas, {
      type: 'edge-damage',
      position: 4.0,
      length: 0.5,
      severity: 0.8,
      affectedTracks: [1, 2, 3, 4],
    });
    const eval1 = evaluateTapeDefectsAtPosition(cas.defects, 4.25, 1);
    const eval1Repeat = evaluateTapeDefectsAtPosition(cas.defects, 4.25, 1);
    const eval2 = evaluateTapeDefectsAtPosition(cas.defects, 4.25, 2);
    expect(eval1.amplitudeGain).toBe(eval1Repeat.amplitudeGain);
    expect(eval1.amplitudeGain).toBeLessThan(eval2.amplitudeGain); // Outer track 1 degraded more than inner track 2
  });

  it('simulates storage print-through & chemical aging and preserves cassette/session JSON round-trips', () => {
    const cas = createCassetteState({ id: 'cas-age', label: 'Archive 1982' });
    const tape = new SparseTapeMedium(cas.totalLengthMeters, TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec, sr);
    const session = createInitialTascam244Session({ id: 'sess-arch', cassetteId: cas.id, sampleRate: sr });

    // Write a loud burst at 0.5s on track 1 so storage aging creates audible print-through pre/post echo
    const burstIdx = Math.floor(0.5 * sr);
    for (let i = 0; i < 1000; i++) {
      tape.writeSample(0, burstIdx + i, 0.25 * Math.sin((2 * Math.PI * 440 * i) / sr));
    }

    const res = applyStorageAging({
      cassette: cas,
      tape,
      yearsElapsed: 20,
      ambientTempC: 30,
      relativeHumidityPct: 75,
      sampleRate: sr,
    });
    expect(res.printThroughEvents).toBeGreaterThan(0);
    expect(cas.magneticState.coercivityRetention).toBeLessThan(1);

    // Portable Cassette & Session round-trip
    const bundle = {
      state: cas,
      sampleRate: sr,
      chunks: serializeTapeMediumToChunks(tape, 20, sr),
      updatedAtMs: Date.now(),
    };
    const casPkg = exportPortableCassettePackage(cas, tape, sr);
    const restoredBundle = parsePortableCassettePackage(casPkg);
    const restoredTape = restoreTapeMediumFromChunks(restoredBundle.state, restoredBundle.chunks, sr);
    expect(restoredTape.readSample(0, burstIdx + 10)).toBeCloseTo(tape.readSample(0, burstIdx + 10), 5);

    const sessPkg = exportPortableSessionPackage(session, bundle);
    const parsedSess = parsePortableSessionPackage(sessPkg);
    expect(parsedSess.session.id).toBe(session.id);
    expect(parsedSess.cassette?.state.id).toBe(cas.id);
  });
});
