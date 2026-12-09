import { CassetteState, Generation, SparseTapeMedium } from '../cassette/Cassette';
import { metersToSampleIndex, nominalSecondsToMeters, sampleIndexToMeters } from '../cassette/TapePosition';
import { canAssignChannelToBus, RoutingValidationResult } from '../machines/tascam244/Tascam244Routing';
import type { PortastudioHardwareConfig } from '../machines/MachineHardwareConfig';
import { TASCAM_244_HARDWARE_CONFIG } from '../machines/tascam244/Tascam244Config';
import { RecordingMode } from '../machines/Machine';
import { applyDestructiveRegionOverwrite, RecordingRegion } from '../session/Recording';
import { ChannelMixerState, Tascam244Session } from '../session/Session';
import { ExternalStereoSupport, getTargetTrackIndicesForStereoPair, StereoTrackPair } from '../session/ExternalMixdown';
import { TransportEngine } from './TransportEngine';

export interface StartRecordingCheck {
  allowed: boolean;
  requiresDestructiveConfirmation: boolean;
  warningMessage?: string;
  errorMessage?: string;
  routing?: RoutingValidationResult;
}

export interface BouncePlan {
  valid: boolean;
  error?: string;
  sourceTrackIndices: number[];
  targetTrackIndex: 0 | 1 | 2 | 3;
  busUsed: 'bus-l' | 'bus-r';
}

const DEFAULT_MAX_SESSION_BOUNCES = 3; // Spec 14.2: No unlimited arbitrary DAW bounces inside a session

/**
 * Governs multi-track portastudio recording rules driven by active hardware config:
 * - Recording mode validation (SYNC vs 4 CH REC or model-supported modes)
 * - Destructive overwrite of RecordingRegions + SparseTapeMedium
 * - Punch-in / Punch-out with physical Ferrite erase / Permalloy record head offset
 * - Magnetic Bounce validation & execution
 * - External stereo mixdown re-recording onto 2 mono tracks
 */
export class RecordingEngine {
  private hardwareConfig: PortastudioHardwareConfig;

  constructor(hardwareConfig: PortastudioHardwareConfig = TASCAM_244_HARDWARE_CONFIG) {
    this.hardwareConfig = hardwareConfig;
  }

  public setHardwareConfig(hardwareConfig: PortastudioHardwareConfig): void {
    this.hardwareConfig = hardwareConfig;
  }

  public getHardwareConfig(): PortastudioHardwareConfig {
    return this.hardwareConfig;
  }

  public validateStartRecording(
    session: Tascam244Session,
    availablePhysicalInputs: number,
    destructiveEraseConfirmed: boolean
  ): StartRecordingCheck {
    if (!this.hardwareConfig.recording.supportedModes.includes(session.recordingMode)) {
      return {
        allowed: false,
        requiresDestructiveConfirmation: false,
        errorMessage: `El modo "${session.recordingMode}" no está soportado por ${this.hardwareConfig.identity.displayName}.`,
      };
    }

    const routing = this.hardwareConfig.recording.resolveRouting(
      session.recordingMode,
      session.mixer.channels,
      availablePhysicalInputs
    );

    if (!routing.valid) {
      return {
        allowed: false,
        requiresDestructiveConfirmation: false,
        errorMessage: routing.error,
      };
    }

    if (routing.armedTrackIndices.length === 0) {
      return {
        allowed: false,
        requiresDestructiveConfirmation: false,
        errorMessage: 'No hay pistas asignadas o armadas para grabar.',
      };
    }

    if (session.recordingMode === 'four-channel' && this.hardwareConfig.recording.requireFourChannelPreErase) {
      if (!destructiveEraseConfirmed) {
        return {
          allowed: false,
          requiresDestructiveConfirmation: true,
          warningMessage:
            'El modo 4 CH REC no admite overdubbing y BORRARÁ las 4 pistas anteriores antes de grabar. ¿Deseás continuar?',
          routing,
        };
      }
    }

    return {
      allowed: true,
      requiresDestructiveConfirmation: false,
      routing,
    };
  }

  public executeFourChannelPreErase(session: Tascam244Session, cassette: CassetteState, tape: SparseTapeMedium): void {
    for (let i = 0; i < 4; i++) {
      tape.eraseRange(i, 0, tape.totalSamplesPerTrack, 0);
      session.tracks[i].recordings = [];
    }
    cassette.magneticState.cumulativeErasePasses += 4;
    cassette.history.entries.push({
      id: `hist-4ch-wipe-${Date.now()}`,
      timestampIso: new Date().toISOString(),
      kind: 'erased',
      description: 'Borrado destructivo de las 4 pistas al iniciar grabación en modo 4 CH REC.',
      tracks: [1, 2, 3, 4],
      startMeters: 0,
      endMeters: cassette.totalLengthMeters,
    });
    session.history.push({
      id: `op-4ch-wipe-${Date.now()}`,
      timestampIso: new Date().toISOString(),
      type: 'four-ch-rec',
      detail: 'Borrado previo de las 4 pistas para grabación simultánea 4 CH REC.',
    });
  }

  public commitRecordedRegion(params: {
    session: Tascam244Session;
    cassette: CassetteState;
    trackIndex: 0 | 1 | 2 | 3;
    startMeters: number;
    endMeters: number;
    generation: number;
    recordingLevel: number;
    dbxEnabled: boolean;
    eraseState?: 'clean' | 'erased' | 'incomplete-erase';
    operationType?: 'record' | 'punch-in' | 'bounce' | 'four-ch-rec';
  }): RecordingRegion {
    const start = Math.max(0, Math.min(params.startMeters, params.endMeters));
    const end = Math.max(start, params.endMeters);

    const effectiveDbx =
      this.hardwareConfig.noiseReduction.system === 'dbx-type-ii' && params.dbxEnabled;
    const region: RecordingRegion = {
      id: `reg-${params.trackIndex + 1}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      startPosition: start,
      endPosition: end,
      audioAssetId: `tape-track-${params.trackIndex + 1}-${start.toFixed(3)}-${end.toFixed(3)}`,
      generation: params.generation,
      sourceMachineId: params.session.machineId,
      tapeProfileId: params.cassette.formulationId,
      recordingLevel: params.recordingLevel,
      speed: this.hardwareConfig.tapeSpeed.nominalSpeedIps,
      dbxEnabled: effectiveDbx,
      eraseState: params.eraseState ?? 'erased',
      recordedAtIso: new Date().toISOString(),
    };

    const { nextRegions } = applyDestructiveRegionOverwrite(
      params.session.tracks[params.trackIndex].recordings,
      region
    );
    params.session.tracks[params.trackIndex].recordings = nextRegions;
    params.cassette.magneticState.cumulativeWritePasses += 1;

    const nrDesc =
      this.hardwareConfig.noiseReduction.system === 'dolby-b'
        ? 'Dolby B ON'
        : this.hardwareConfig.noiseReduction.system === 'none'
        ? 'Sin NR'
        : `DBX ${effectiveDbx ? 'ON' : 'OFF'}`;

    params.cassette.history.entries.push({
      id: `hist-rec-${Date.now()}`,
      timestampIso: region.recordedAtIso,
      kind: params.operationType === 'bounce' ? 'bounced' : 'recorded',
      description: `Grabación en Pista ${params.trackIndex + 1} (${start.toFixed(2)}m – ${end.toFixed(2)}m, Gen ${params.generation}, ${nrDesc}).`,
      tracks: [params.trackIndex + 1],
      startMeters: start,
      endMeters: end,
    });

    params.session.history.push({
      id: `op-rec-${Date.now()}`,
      timestampIso: region.recordedAtIso,
      type: params.operationType ?? 'record',
      detail: `Pista ${params.trackIndex + 1} grabada [${start.toFixed(2)}m..${end.toFixed(2)}m].`,
    });

    return region;
  }

  public validateBouncePlan(
    session: Tascam244Session,
    sourceTrackIndices: number[],
    targetTrackIndex: 0 | 1 | 2 | 3
  ): BouncePlan {
    if (session.recordingMode !== 'sync') {
      return {
        valid: false,
        error: 'El bounce (ping-pong) solo es posible en modo SYNC.',
        sourceTrackIndices: [],
        targetTrackIndex,
        busUsed: 'bus-l',
      };
    }

    const maxBounces =
      this.hardwareConfig.recording.maxBouncesPerSession ?? DEFAULT_MAX_SESSION_BOUNCES;
    const bounceCount = session.history.filter((h) => h.type === 'bounce').length;
    if (bounceCount >= maxBounces) {
      return {
        valid: false,
        error: `Límite de seguridad operativa alcanzado (${maxBounces} bounces en sesión). Para continuar expandiendo pistas, exportá un mixdown estéreo externo.`,
        sourceTrackIndices: [],
        targetTrackIndex,
        busUsed: 'bus-l',
      };
    }

    const uniqueSources = Array.from(new Set(sourceTrackIndices)).filter(
      (i) => i >= 0 && i <= 3 && i !== targetTrackIndex
    );

    if (uniqueSources.length === 0) {
      return {
        valid: false,
        error: 'Seleccioná al menos una pista de origen distinta de la pista destino.',
        sourceTrackIndices: [],
        targetTrackIndex,
        busUsed: 'bus-l',
      };
    }

    // Target track must be free (no existing recordings) OR explicitly free of active source use
    if (session.tracks[targetTrackIndex].recordings.length > 0) {
      return {
        valid: false,
        error: `La Pista ${targetTrackIndex + 1} tiene grabaciones previas. En el flujo de ${this.hardwareConfig.identity.shortName} se rebota hacia una pista libre.`,
        sourceTrackIndices: [],
        targetTrackIndex,
        busUsed: 'bus-l',
      };
    }

    // Tracks 1 & 3 are served by BUS L; Tracks 2 & 4 by BUS R
    const busUsed: 'bus-l' | 'bus-r' = targetTrackIndex === 0 || targetTrackIndex === 2 ? 'bus-l' : 'bus-r';

    return {
      valid: true,
      sourceTrackIndices: uniqueSources,
      targetTrackIndex,
      busUsed,
    };
  }

  /**
   * Executes a real magnetic bounce through the provided render callback
   * (Playback Head -> Optional NR Decoder -> Mixer/Bus -> Optional NR Encoder -> Record Amp/Head -> Tape).
   */
  public executeMagneticBounce(params: {
    session: Tascam244Session;
    cassette: CassetteState;
    tape: SparseTapeMedium;
    sourceTrackIndices: number[];
    targetTrackIndex: 0 | 1 | 2 | 3;
    durationSeconds: number;
    processBounceAudio: (durationSamples: number) => Float32Array;
  }): { ok: boolean; error?: string; generationRecord?: Generation } {
    const plan = this.validateBouncePlan(params.session, params.sourceTrackIndices, params.targetTrackIndex);
    if (!plan.valid) {
      return { ok: false, error: plan.error };
    }

    const durationSamples = Math.min(
      params.tape.totalSamplesPerTrack,
      Math.max(1, Math.floor(params.durationSeconds * params.session.sampleRate))
    );

    // Erase destination track region first via Ferrite erase model
    params.tape.eraseRange(params.targetTrackIndex, 0, durationSamples, 0);
    params.cassette.magneticState.cumulativeErasePasses += 1;

    // Render full magnetic playback -> mixer -> magnetic record signal chain
    const bouncedMono = params.processBounceAudio(durationSamples);
    for (let s = 0; s < bouncedMono.length && s < durationSamples; s++) {
      params.tape.writeSample(params.targetTrackIndex, s, bouncedMono[s]);
    }

    // Compute organic generation number = max(source generations) + 1
    let maxSourceGen = 1;
    for (const srcIdx of plan.sourceTrackIndices) {
      for (const r of params.session.tracks[srcIdx].recordings) {
        if (r.generation > maxSourceGen) maxSourceGen = r.generation;
      }
    }
    const nextGen = maxSourceGen + 1;
    const endMeters = Math.min(
      params.cassette.totalLengthMeters,
      nominalSecondsToMeters(
        durationSamples / params.session.sampleRate,
        this.hardwareConfig.tapeSpeed.nominalSpeedMetersPerSec
      )
    );

    const effectiveDbx =
      this.hardwareConfig.noiseReduction.system === 'dbx-type-ii' &&
      params.session.mixer.dbxGlobalEnabled;

    this.commitRecordedRegion({
      session: params.session,
      cassette: params.cassette,
      trackIndex: params.targetTrackIndex,
      startMeters: 0,
      endMeters,
      generation: nextGen,
      recordingLevel: 0,
      dbxEnabled: effectiveDbx,
      operationType: 'bounce',
    });

    const genRecord: Generation = {
      id: `gen-${Date.now()}`,
      sourceCassetteId: params.cassette.id,
      targetCassetteId: params.cassette.id,
      sourceMachineId: params.session.machineId,
      targetMachineId: params.session.machineId,
      speedIps: this.hardwareConfig.tapeSpeed.nominalSpeedIps,
      formulationId: params.cassette.formulationId,
      levelDb: 0,
      dbxEnabled: effectiveDbx,
      calibrationNote: 'Bounce interno en cinta magnética (sin penalización artificial)',
      dateIso: new Date().toISOString(),
      generationNumber: nextGen,
    };
    params.cassette.generations.push(genRecord);

    return { ok: true, generationRecord: genRecord };
  }

  /**
   * Re-records an external stereo mixdown onto two compatible mono tracks (1+2 or 3+4)
   * through the active machine recording chain (Spec 6.2 & 14.3).
   */
  public rerecordExternalMixdownToTrackPair(params: {
    session: Tascam244Session;
    cassette: CassetteState;
    tape: SparseTapeMedium;
    external: ExternalStereoSupport;
    targetPair: StereoTrackPair;
    processChannelThroughRecordChain: (monoInput: Float32Array, trackIdx: 0 | 1 | 2 | 3) => Float32Array;
  }): { tracksWritten: [number, number] } {
    const [leftTrack, rightTrack] = getTargetTrackIndicesForStereoPair(params.targetPair);
    const totalSamples = Math.min(params.tape.totalSamplesPerTrack, params.external.leftChannel.length);
    const endMeters = sampleIndexToMeters(
      totalSamples,
      params.session.sampleRate,
      this.hardwareConfig.tapeSpeed.nominalSpeedMetersPerSec
    );

    const effectiveDbx =
      this.hardwareConfig.noiseReduction.system === 'dbx-type-ii' &&
      params.session.mixer.dbxGlobalEnabled;

    const pairs: Array<{ idx: 0 | 1 | 2 | 3; data: Float32Array }> = [
      { idx: leftTrack, data: params.external.leftChannel },
      { idx: rightTrack, data: params.external.rightChannel },
    ];

    for (const { idx, data } of pairs) {
      params.tape.eraseRange(idx, 0, totalSamples, 0);
      const encoded = params.processChannelThroughRecordChain(data.subarray(0, totalSamples), idx);
      for (let s = 0; s < encoded.length && s < totalSamples; s++) {
        params.tape.writeSample(idx, s, encoded[s]);
      }

      this.commitRecordedRegion({
        session: params.session,
        cassette: params.cassette,
        trackIndex: idx,
        startMeters: 0,
        endMeters,
        generation: 2,
        recordingLevel: 0,
        dbxEnabled: effectiveDbx,
        operationType: 'record',
      });
    }

    params.cassette.generations.push({
      id: `gen-ext-${Date.now()}`,
      sourceCassetteId: params.external.sourceCassetteId,
      targetCassetteId: params.cassette.id,
      sourceMachineId: params.external.deviceUsed,
      targetMachineId: params.session.machineId,
      speedIps: this.hardwareConfig.tapeSpeed.nominalSpeedIps,
      formulationId: params.cassette.formulationId,
      levelDb: 0,
      dbxEnabled: effectiveDbx,
      calibrationNote: `Regrabación desde soporte externo "${params.external.title}" en pistas ${leftTrack + 1}+${rightTrack + 1}`,
      dateIso: new Date().toISOString(),
      generationNumber: 2,
    });

    return { tracksWritten: [leftTrack + 1, rightTrack + 1] };
  }
}

export { canAssignChannelToBus, metersToSampleIndex };
export type { ChannelMixerState, RecordingMode, TransportEngine };
