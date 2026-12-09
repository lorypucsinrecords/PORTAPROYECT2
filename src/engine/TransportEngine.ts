import { CassetteFormatSpec, TASCAM_244_CASSETTE_FORMAT } from '../cassette/CassetteFormat';
import { computeReelGeometry, ReelGeometry } from '../cassette/TapePosition';
import type { TransportHardwareConfig } from '../machines/MachineHardwareConfig';
import { TASCAM_244_CONFIG } from '../machines/tascam244/Tascam244Config';
import { TransportSnapshot, TransportStateName } from '../session/Session';

export interface TransportStepResult {
  snapshot: TransportSnapshot;
  reelGeometry: ReelGeometry;
  instantWowFlutterFactor: number; // correlated multiplier ~1.0 ± 0.0006
  reachedTapeLimit: 'start' | 'end' | null;
  anomalyDetected: string | null;
}

type PendingPlayTarget = 'PLAY' | 'RECORD' | null;
type BrakeTarget = 'STOP' | 'PAUSE' | 'RECORD_PAUSE' | null;

export class TransportEngine {
  private state: TransportStateName = 'STOP';
  private positionMeters = 0;
  private linearVelocity = 0; // m/s signed
  private headEngagement = 0; // 0..1
  private pitchFraction = 0; // -0.15..+0.15
  private zeroReferenceMeters = 0;
  private totalLengthMeters: number;

  private readonly transportConfig: TransportHardwareConfig;
  private readonly cassetteFormat: CassetteFormatSpec;
  private readonly hasZeroReturn: boolean;

  private pendingPlayTarget: PendingPlayTarget = null;
  private brakeTarget: BrakeTarget = null;
  private settleElapsed = 0;
  private wowPhaseA = 0;
  private wowPhaseB = 0;

  constructor(
    totalLengthMeters: number,
    transportConfig: TransportHardwareConfig = TASCAM_244_CONFIG.transport,
    cassetteFormat: CassetteFormatSpec = TASCAM_244_CASSETTE_FORMAT,
    controls?: { hasZeroReturn?: boolean }
  ) {
    this.totalLengthMeters = Math.max(1, totalLengthMeters);
    this.transportConfig = transportConfig;
    this.cassetteFormat = cassetteFormat;
    this.hasZeroReturn = controls?.hasZeroReturn ?? true;
  }

  public setCassetteLength(totalLengthMeters: number): void {
    this.totalLengthMeters = Math.max(1, totalLengthMeters);
    this.positionMeters = Math.max(0, Math.min(this.totalLengthMeters, this.positionMeters));
  }

  public getSnapshot(): TransportSnapshot {
    return {
      state: this.state,
      positionMeters: this.positionMeters,
      linearVelocityMetersPerSec: this.linearVelocity,
      headEngagement: this.headEngagement,
      pitchFraction: this.pitchFraction,
      zeroReferenceMeters: this.zeroReferenceMeters,
    };
  }

  public restoreSnapshot(snapshot: TransportSnapshot): void {
    this.state = !this.hasZeroReturn && snapshot.state === 'ZERO_RETURN' ? 'STOP' : snapshot.state;
    this.positionMeters = Math.max(0, Math.min(this.totalLengthMeters, snapshot.positionMeters));
    this.linearVelocity = snapshot.linearVelocityMetersPerSec;
    this.headEngagement = snapshot.headEngagement;
    this.setPitch(snapshot.pitchFraction);
    this.zeroReferenceMeters = Math.max(0, Math.min(this.totalLengthMeters, snapshot.zeroReferenceMeters));
  }

  public setPitch(pitchFraction: number): void {
    const limit = this.transportConfig.pitchRangeFraction.value;
    this.pitchFraction = Math.max(-limit, Math.min(limit, pitchFraction));
  }

  public resetZeroCounter(): void {
    this.zeroReferenceMeters = this.positionMeters;
  }

  public pressPlay(): void {
    if (this.state === 'PLAY' || this.state === 'STARTING' || this.state === 'SETTLING') return;
    if (this.positionMeters >= this.totalLengthMeters) return;
    if (this.state === 'RECORD_READY' || this.state === 'RECORD_PAUSE') {
      this.pendingPlayTarget = 'RECORD';
    } else {
      this.pendingPlayTarget = 'PLAY';
    }
    this.brakeTarget = null;
    this.state = 'STARTING';
  }

  public pressRecordReady(): void {
    if (this.state === 'STOP') {
      this.state = 'RECORD_READY';
    } else if (this.state === 'PAUSE') {
      this.state = 'RECORD_PAUSE';
    } else if (this.state === 'PLAY') {
      // Direct Punch-In while playing
      this.state = 'RECORD';
    }
  }

  public pressRecord(): void {
    if (this.positionMeters >= this.totalLengthMeters) return;
    if (this.state === 'PLAY' || this.state === 'SETTLING') {
      // Seamless Punch-In
      this.state = 'RECORD';
      return;
    }
    this.pendingPlayTarget = 'RECORD';
    this.brakeTarget = null;
    this.state = 'STARTING';
  }

  public punchOutToPlay(): void {
    if (this.state === 'RECORD') {
      this.state = 'PLAY';
    }
  }

  public pressPause(): void {
    if (this.state === 'PAUSE' || this.state === 'RECORD_PAUSE') {
      this.pendingPlayTarget = this.state === 'RECORD_PAUSE' ? 'RECORD' : 'PLAY';
      this.brakeTarget = null;
      this.state = 'STARTING';
      return;
    }
    if (this.state === 'RECORD' || this.state === 'RECORD_READY') {
      this.brakeTarget = 'RECORD_PAUSE';
      this.state = 'BRAKING';
      return;
    }
    if (this.state === 'PLAY' || this.state === 'STARTING' || this.state === 'SETTLING') {
      this.brakeTarget = 'PAUSE';
      this.state = 'BRAKING';
    }
  }

  public pressStop(): void {
    if (this.state === 'STOP') return;
    if (this.state === 'RECORD_READY' || this.state === 'PAUSE' || this.state === 'RECORD_PAUSE') {
      this.brakeTarget = 'STOP';
      this.state = 'BRAKING';
      return;
    }
    this.pendingPlayTarget = null;
    this.brakeTarget = 'STOP';
    if (Math.abs(this.linearVelocity) > 0.2) {
      this.state = 'DECELERATING';
    } else {
      this.state = 'BRAKING';
    }
  }

  public pressFastForward(): void {
    if (this.positionMeters >= this.totalLengthMeters) return;
    this.pendingPlayTarget = null;
    this.brakeTarget = null;
    this.state = 'FAST_FORWARD';
  }

  public pressRewind(): void {
    if (this.positionMeters <= 0) return;
    this.pendingPlayTarget = null;
    this.brakeTarget = null;
    this.state = 'REWIND';
  }

  public pressZeroReturn(): void {
    if (!this.hasZeroReturn) {
      // Historical hardware without Zero Return autostop (e.g. TEAC 144) ignores Zero Return
      return;
    }
    if (Math.abs(this.positionMeters - this.zeroReferenceMeters) < 0.002) {
      this.pressStop();
      return;
    }
    this.pendingPlayTarget = null;
    this.brakeTarget = null;
    this.state = 'ZERO_RETURN';
  }

  private integrateMotion(dtSeconds: number): {
    instantWowFlutterFactor: number;
    reachedTapeLimit: 'start' | 'end' | null;
    anomalyDetected: string | null;
    shuttleMaxV: number;
  } {
    const dt = Math.max(0, Math.min(0.1, dtSeconds));
    const cfg = this.transportConfig;
    const nominalV = cfg.nominalSpeedCmPerSec.value / 100; // e.g. 0.09525 m/s at 3-3/4 ips
    const targetPlayV = nominalV * (1 + this.pitchFraction);
    const shuttleMaxV = nominalV * cfg.shuttleMaxSpeedMultiplier.value;
    const shuttleAccel = cfg.shuttleAccelMetersPerSec2.value;
    const capstanAccel = nominalV / Math.max(0.02, cfg.capstanRampSeconds.value);
    const headRate = 1 / Math.max(0.02, cfg.headActuationSeconds.value);

    let reachedTapeLimit: 'start' | 'end' | null = null;
    let anomalyDetected: string | null = null;

    // Correlated FG-servo wow & flutter (0.04% RMS / 0.06% peak target)
    this.wowPhaseA += dt * 2 * Math.PI * 0.65;
    this.wowPhaseB += dt * 2 * Math.PI * 5.8;
    const wowAmplitude = (cfg.wowFlutterPeakDinPercent.value / 100) * 0.72;
    const flutterAmplitude = (cfg.wowFlutterPeakDinPercent.value / 100) * 0.28;
    const instantWowFlutterFactor =
      1 + Math.sin(this.wowPhaseA) * wowAmplitude + Math.sin(this.wowPhaseB) * flutterAmplitude;

    const moveToward = (current: number, target: number, maxDelta: number): number => {
      if (Math.abs(target - current) <= maxDelta) return target;
      return current + Math.sign(target - current) * maxDelta;
    };

    switch (this.state) {
      case 'STOP': {
        this.linearVelocity = 0;
        this.headEngagement = moveToward(this.headEngagement, 0, headRate * dt);
        break;
      }
      case 'RECORD_READY':
      case 'PAUSE':
      case 'RECORD_PAUSE': {
        this.linearVelocity = 0;
        this.headEngagement = moveToward(this.headEngagement, 0.55, headRate * dt);
        break;
      }
      case 'STARTING': {
        this.headEngagement = moveToward(this.headEngagement, 1.0, headRate * dt);
        this.linearVelocity = moveToward(this.linearVelocity, targetPlayV, capstanAccel * dt);
        if (this.headEngagement >= 0.99 && Math.abs(this.linearVelocity - targetPlayV) < 0.001) {
          this.settleElapsed = 0;
          this.state = 'SETTLING';
        }
        break;
      }
      case 'SETTLING': {
        this.headEngagement = 1.0;
        this.linearVelocity = targetPlayV * instantWowFlutterFactor;
        this.settleElapsed += dt;
        if (this.settleElapsed >= 0.04) {
          this.state = this.pendingPlayTarget === 'RECORD' ? 'RECORD' : 'PLAY';
          this.pendingPlayTarget = null;
        }
        break;
      }
      case 'PLAY':
      case 'RECORD': {
        this.headEngagement = 1.0;
        this.linearVelocity = targetPlayV * instantWowFlutterFactor;
        break;
      }
      case 'FAST_FORWARD': {
        this.headEngagement = moveToward(this.headEngagement, 0, headRate * dt);
        const remainingToEnd = this.totalLengthMeters - this.positionMeters;
        const brakingDist = (this.linearVelocity * this.linearVelocity) / (2 * shuttleAccel * 1.4);
        const desiredV = remainingToEnd <= brakingDist ? 0.08 : shuttleMaxV;
        this.linearVelocity = moveToward(this.linearVelocity, desiredV, shuttleAccel * dt);
        break;
      }
      case 'REWIND': {
        this.headEngagement = moveToward(this.headEngagement, 0, headRate * dt);
        const remainingToStart = this.positionMeters;
        const brakingDist = (this.linearVelocity * this.linearVelocity) / (2 * shuttleAccel * 1.4);
        const desiredV = remainingToStart <= brakingDist ? -0.08 : -shuttleMaxV;
        this.linearVelocity = moveToward(this.linearVelocity, desiredV, shuttleAccel * dt);
        break;
      }
      case 'ZERO_RETURN': {
        this.headEngagement = moveToward(this.headEngagement, 0, headRate * dt);
        const delta = this.zeroReferenceMeters - this.positionMeters;
        const dist = Math.abs(delta);
        if (dist < 0.003) {
          this.positionMeters = this.zeroReferenceMeters;
          this.linearVelocity = 0;
          this.brakeTarget = 'STOP';
          this.state = 'BRAKING';
          break;
        }
        const dir = Math.sign(delta);
        const maxSafeApproachV = Math.sqrt(2 * shuttleAccel * 1.2 * dist);
        const desiredV = dir * Math.min(shuttleMaxV, Math.max(0.06, maxSafeApproachV));
        this.linearVelocity = moveToward(this.linearVelocity, desiredV, shuttleAccel * dt);
        break;
      }
      case 'DECELERATING': {
        this.headEngagement = moveToward(this.headEngagement, 0, headRate * dt);
        this.linearVelocity = moveToward(this.linearVelocity, 0, shuttleAccel * 1.4 * dt);
        if (Math.abs(this.linearVelocity) < 0.12) {
          this.state = 'BRAKING';
        }
        break;
      }
      case 'BRAKING': {
        const targetHead =
          this.brakeTarget === 'PAUSE' || this.brakeTarget === 'RECORD_PAUSE' ? 0.55 : 0;
        this.headEngagement = moveToward(this.headEngagement, targetHead, headRate * dt);
        this.linearVelocity = moveToward(this.linearVelocity, 0, shuttleAccel * 2.2 * dt);
        if (Math.abs(this.linearVelocity) < 0.001) {
          this.linearVelocity = 0;
          if (this.brakeTarget === 'PAUSE') this.state = 'PAUSE';
          else if (this.brakeTarget === 'RECORD_PAUSE') this.state = 'RECORD_PAUSE';
          else this.state = 'STOP';
          this.brakeTarget = null;
        }
        break;
      }
    }

    // Integrate physical tape position: x(t) = ∫ v(τ) dτ
    this.positionMeters += this.linearVelocity * dt;

    if (this.positionMeters <= 0) {
      this.positionMeters = 0;
      if (this.linearVelocity < 0) {
        this.linearVelocity = 0;
        this.state = 'STOP';
        reachedTapeLimit = 'start';
      }
    } else if (this.positionMeters >= this.totalLengthMeters) {
      this.positionMeters = this.totalLengthMeters;
      if (this.linearVelocity > 0) {
        this.linearVelocity = 0;
        this.state = 'STOP';
        reachedTapeLimit = 'end';
      }
    }

    return {
      instantWowFlutterFactor,
      reachedTapeLimit,
      anomalyDetected,
      shuttleMaxV,
    };
  }

  /**
   * Zero-allocation per-sample transport step for DSP inner loops.
   * Updates `outSnap` in place with exact bit-identical physics to `step()`.
   */
  public stepMotionSample(dtSeconds: number, outSnap: TransportSnapshot): void {
    this.integrateMotion(dtSeconds);
    outSnap.state = this.state;
    outSnap.positionMeters = this.positionMeters;
    outSnap.linearVelocityMetersPerSec = this.linearVelocity;
    outSnap.headEngagement = this.headEngagement;
    outSnap.pitchFraction = this.pitchFraction;
    outSnap.zeroReferenceMeters = this.zeroReferenceMeters;
  }

  public step(dtSeconds: number): TransportStepResult {
    const res = this.integrateMotion(dtSeconds);
    const reelGeometry = computeReelGeometry(
      this.positionMeters,
      this.totalLengthMeters,
      this.linearVelocity,
      this.cassetteFormat
    );

    let anomalyDetected = res.anomalyDetected;
    if (Math.abs(this.linearVelocity) > res.shuttleMaxV * 1.25) {
      anomalyDetected = 'EXCESS_TAPE_VELOCITY';
    }

    return {
      snapshot: this.getSnapshot(),
      reelGeometry,
      instantWowFlutterFactor: res.instantWowFlutterFactor,
      reachedTapeLimit: res.reachedTapeLimit,
      anomalyDetected,
    };
  }
}
