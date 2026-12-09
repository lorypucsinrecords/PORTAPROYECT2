import React from 'react';
import { TransportSnapshot, TransportStateName } from '../../session/Session';

interface TransportPanel244Props {
  transport: TransportSnapshot;
  pedalArmed: boolean;
  recordingError: string | null;
  onPlay: () => void;
  onStop: () => void;
  onPause: () => void;
  onRewind: () => void;
  onFastForward: () => void;
  onRecordReady: () => void;
  onRecordOrPunchIn: () => void;
}

const STATE_LABELS: Record<TransportStateName, string> = {
  STOP: 'STOP',
  PLAY: 'PLAY',
  RECORD: 'RECORD',
  RECORD_READY: 'REC READY',
  RECORD_PAUSE: 'REC PAUSE',
  PAUSE: 'PAUSE',
  FAST_FORWARD: 'FF >>',
  REWIND: '<< REW',
  ZERO_RETURN: 'ZERO RET',
  STARTING: 'ARRANQUE',
  DECELERATING: 'FRENANDO',
  BRAKING: 'FRENO',
  SETTLING: 'ESTABILIZANDO',
};

export const TransportPanel244: React.FC<TransportPanel244Props> = ({
  transport,
  pedalArmed,
  recordingError,
  onPlay,
  onStop,
  onPause,
  onRewind,
  onFastForward,
  onRecordReady,
  onRecordOrPunchIn,
}) => {
  const s = transport.state;
  const isPlaying = s === 'PLAY' || s === 'STARTING' || s === 'SETTLING';
  const isRec = s === 'RECORD';
  const isRecReady = s === 'RECORD_READY' || s === 'RECORD_PAUSE';
  const isPause = s === 'PAUSE' || s === 'RECORD_PAUSE';

  return (
    <div className="tascam-graphite rounded-[4px] border border-white/10 p-3 flex flex-col gap-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-[10px] font-display font-bold tracking-wider text-stone-300">
            TRANSPORTE LÓGICO
          </span>
          <span
            className={`text-[10px] font-mono font-bold tabular-nums ${
              isRec ? 'text-red-400' : isRecReady ? 'text-amber-300' : isPlaying ? 'text-emerald-400' : 'text-stone-400'
            }`}
          >
            {STATE_LABELS[s]}
          </span>
        </div>

        <span className="text-[10px] font-mono text-stone-400 whitespace-nowrap">
          {pedalArmed ? 'Pedal Punch: [P] / MIDI' : 'Pedal inactivo'}
        </span>
      </div>

      {/* Physical 6-key + Punch-In Transport Deck */}
      <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
        <button
          type="button"
          onClick={onRewind}
          className={`transport-key py-2.5 px-2 rounded-[3px] font-display font-bold text-xs tracking-wider cursor-pointer ${
            s === 'REWIND'
              ? 'transport-key-pressed bg-[#3b4250] text-amber-300'
              : 'bg-[#242830] text-stone-200 hover:bg-[#2d323c]'
          }`}
        >
          &lt;&lt; REW
        </button>

        <button
          type="button"
          onClick={onStop}
          className={`transport-key py-2.5 px-2 rounded-[3px] font-display font-bold text-xs tracking-wider cursor-pointer ${
            s === 'STOP'
              ? 'transport-key-pressed bg-[#3a3f4a] text-white'
              : 'bg-[#242830] text-stone-200 hover:bg-[#2d323c]'
          }`}
        >
          STOP
        </button>

        <button
          type="button"
          onClick={onPlay}
          className={`transport-key py-2.5 px-2 rounded-[3px] font-display font-bold text-xs tracking-wider cursor-pointer ${
            isPlaying
              ? 'transport-key-pressed bg-emerald-700 text-white'
              : 'bg-[#242830] text-emerald-300 hover:bg-[#2d323c]'
          }`}
        >
          PLAY
        </button>

        <button
          type="button"
          onClick={onFastForward}
          className={`transport-key py-2.5 px-2 rounded-[3px] font-display font-bold text-xs tracking-wider cursor-pointer ${
            s === 'FAST_FORWARD'
              ? 'transport-key-pressed bg-[#3b4250] text-amber-300'
              : 'bg-[#242830] text-stone-200 hover:bg-[#2d323c]'
          }`}
        >
          FF &gt;&gt;
        </button>

        <button
          type="button"
          onClick={onPause}
          className={`transport-key py-2.5 px-2 rounded-[3px] font-display font-bold text-xs tracking-wider cursor-pointer ${
            isPause
              ? 'transport-key-pressed bg-amber-600 text-white'
              : 'bg-[#242830] text-amber-200 hover:bg-[#2d323c]'
          }`}
        >
          PAUSE
        </button>

        <button
          type="button"
          onClick={onRecordOrPunchIn}
          className={`transport-key py-2.5 px-2 rounded-[3px] font-display font-bold text-xs tracking-wider cursor-pointer ${
            isRec
              ? 'transport-key-pressed bg-red-600 text-white'
              : isRecReady
              ? 'bg-red-900 text-red-100 border border-red-400/60'
              : 'bg-[#3b1c1c] text-red-300 hover:bg-[#4e2222]'
          }`}
        >
          {isRec ? '● PUNCH OUT' : isPlaying ? '● PUNCH IN' : '● REC'}
        </button>
      </div>

      {/* REC READY pre-arm + Instant Punch-in helper row */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-white/10">
        <button
          type="button"
          onClick={onRecordReady}
          disabled={isPlaying || isRec}
          className={`px-2.5 py-1 text-[10px] font-mono font-semibold rounded-[2px] border transition-colors ${
            isRecReady
              ? 'bg-amber-600/30 border-amber-500 text-amber-200'
              : isPlaying || isRec
              ? 'bg-[#17191e] border-white/5 text-stone-600 cursor-not-allowed'
              : 'bg-[#1e222a] border-white/15 text-stone-300 hover:bg-[#292e39] cursor-pointer'
          }`}
        >
          {isRecReady ? 'REC READY Activo (Presioná PLAY para grabar)' : 'Armar REC READY'}
        </button>

        {recordingError && (
          <span className="text-[11px] font-sans text-red-300 bg-red-950/60 px-2 py-0.5 rounded-[2px] border border-red-500/40">
            {recordingError}
          </span>
        )}
      </div>
    </div>
  );
};
