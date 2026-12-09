import { describe, expect, it } from 'vitest';
import { getCassettePhysicalLengthMeters } from '../../cassette/CassetteFormat';
import { TransportEngine } from '../../engine/TransportEngine';

function stepForSeconds(engine: TransportEngine, seconds: number, dt = 0.01) {
  const steps = Math.round(seconds / dt);
  let last = engine.step(0);
  for (let i = 0; i < steps; i++) {
    last = engine.step(dt);
  }
  return last;
}

describe('TransportEngine (TASCAM 244 13-state mechanical FSM)', () => {
  it('transitions STOP -> STARTING -> SETTLING -> PLAY and integrates 3-3/4 ips velocity', () => {
    const length = getCassettePhysicalLengthMeters('C-60');
    const engine = new TransportEngine(length);

    expect(engine.getSnapshot().state).toBe('STOP');
    engine.pressPlay();
    expect(engine.getSnapshot().state).toBe('STARTING');

    // Step past capstan ramp + head engagement + settle
    stepForSeconds(engine, 0.4);
    const snapPlay = engine.getSnapshot();
    expect(snapPlay.state).toBe('PLAY');
    expect(snapPlay.headEngagement).toBeCloseTo(1, 3);
    expect(snapPlay.linearVelocityMetersPerSec).toBeCloseTo(0.09525, 3);

    // Integrate 10 seconds at nominal 3-3/4 ips (0.9525 m)
    const posBefore = engine.getSnapshot().positionMeters;
    stepForSeconds(engine, 10.0);
    const posAfter = engine.getSnapshot().positionMeters;
    expect(posAfter - posBefore).toBeCloseTo(0.9525, 2);
  });

  it('modifies physical velocity continuously with Pitch ±15%', () => {
    const length = getCassettePhysicalLengthMeters('C-60');
    const engine = new TransportEngine(length);

    engine.setPitch(0.15);
    engine.pressPlay();
    stepForSeconds(engine, 0.5);
    expect(engine.getSnapshot().linearVelocityMetersPerSec).toBeCloseTo(0.09525 * 1.15, 3);

    engine.setPitch(-0.15);
    stepForSeconds(engine, 0.05);
    expect(engine.getSnapshot().linearVelocityMetersPerSec).toBeCloseTo(0.09525 * 0.85, 3);
  });

  it('accelerates during FF/REW, changes reel angular velocity, and physically seeks on ZERO RETURN', () => {
    const length = getCassettePhysicalLengthMeters('C-60');
    const engine = new TransportEngine(length);

    engine.pressFastForward();
    expect(engine.getSnapshot().state).toBe('FAST_FORWARD');
    const early = stepForSeconds(engine, 0.2);
    const fast = stepForSeconds(engine, 2.0);
    expect(fast.snapshot.linearVelocityMetersPerSec).toBeGreaterThan(early.snapshot.linearVelocityMetersPerSec);
    expect(fast.reelGeometry.takeUpRadiusMeters).toBeGreaterThan(early.reelGeometry.takeUpRadiusMeters);
    expect(fast.reelGeometry.takeUpAngularVelocityRadPerSec).not.toBe(
      fast.reelGeometry.supplyAngularVelocityRadPerSec
    );

    // Mark zero reference at ~0 m, wind forward, then ZERO RETURN actively rewinds and brakes to STOP
    const currentPos = fast.snapshot.positionMeters;
    expect(currentPos).toBeGreaterThan(0.5);
    engine.pressZeroReturn();
    expect(engine.getSnapshot().state).toBe('ZERO_RETURN');

    stepForSeconds(engine, 5.0);
    expect(engine.getSnapshot().state).toBe('STOP');
    expect(engine.getSnapshot().positionMeters).toBeCloseTo(0, 2);
  });

  it('supports RECORD_READY, RECORD_PAUSE, PAUSE, and seamless punch-in/out', () => {
    const length = getCassettePhysicalLengthMeters('C-60');
    const engine = new TransportEngine(length);

    engine.pressRecordReady();
    expect(engine.getSnapshot().state).toBe('RECORD_READY');
    stepForSeconds(engine, 0.2);
    expect(engine.getSnapshot().headEngagement).toBeCloseTo(0.55, 2);

    engine.pressPlay();
    stepForSeconds(engine, 0.4);
    expect(engine.getSnapshot().state).toBe('RECORD');

    engine.pressPause();
    stepForSeconds(engine, 0.4);
    expect(engine.getSnapshot().state).toBe('RECORD_PAUSE');

    engine.pressPause();
    stepForSeconds(engine, 0.4);
    expect(engine.getSnapshot().state).toBe('RECORD');

    engine.punchOutToPlay();
    expect(engine.getSnapshot().state).toBe('PLAY');

    engine.pressStop();
    stepForSeconds(engine, 0.5);
    expect(engine.getSnapshot().state).toBe('STOP');
  });
});
