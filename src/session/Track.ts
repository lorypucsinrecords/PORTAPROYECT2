import { RecordingRegion } from './Recording';

export interface DBXChannelState {
  encoderActive: boolean;
  decoderActive: boolean;
  rmsEnvelope: number;
}

export interface TrackCalibration {
  recordSensitivityTrimDb: number;
  playbackGainTrimDb: number;
}

export interface TrackState {
  id: 1 | 2 | 3 | 4;
  recordings: RecordingRegion[];
  dbx: DBXChannelState;
  calibration: TrackCalibration;
  playbackEnabled: boolean;
}

export function createInitialTrackStates(): [TrackState, TrackState, TrackState, TrackState] {
  const makeTrack = (id: 1 | 2 | 3 | 4): TrackState => ({
    id,
    recordings: [],
    dbx: {
      encoderActive: true,
      decoderActive: true,
      rmsEnvelope: 0,
    },
    calibration: {
      recordSensitivityTrimDb: 0,
      playbackGainTrimDb: 0,
    },
    playbackEnabled: true,
  });

  return [makeTrack(1), makeTrack(2), makeTrack(3), makeTrack(4)];
}
