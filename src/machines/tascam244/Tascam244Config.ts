import { TASCAM_244_CASSETTE_FORMAT } from '../../cassette/CassetteFormat';
import {
  CalibratedParam,
  Machine,
  MachineBusDescriptor,
  MachineCapabilityProfile,
  MachineInsertionPointDescriptor,
  param,
  RecordingMode,
} from '../Machine';
import type { PortastudioHardwareConfig } from '../MachineHardwareConfig';
import { resolveRecordingRouting } from './Tascam244Routing';

export interface Tascam244ProfileConfig {
  readonly transport: {
    readonly nominalSpeedIps: CalibratedParam<number>;
    readonly nominalSpeedCmPerSec: CalibratedParam<number>;
    readonly pitchRangeFraction: CalibratedParam<number>;
    readonly motorCount: CalibratedParam<number>;
    readonly wowFlutterPeakDinPercent: CalibratedParam<number>;
    readonly wowFlutterRmsJisPercent: CalibratedParam<number>;
    readonly standardSpeed1875Ips: CalibratedParam<null>;
    readonly capstanRampSeconds: CalibratedParam<number>;
    readonly shuttleMaxSpeedMultiplier: CalibratedParam<number>;
    readonly shuttleAccelMetersPerSec2: CalibratedParam<number>;
    readonly headActuationSeconds: CalibratedParam<number>;
  };
  readonly heads: {
    readonly recPlayMaterial: CalibratedParam<string>;
    readonly eraseMaterial: CalibratedParam<string>;
    readonly tapeEqMicroseconds: CalibratedParam<number>;
    readonly effectiveGapMeters: CalibratedParam<number | null>;
    readonly eraseToRecGapMeters: CalibratedParam<number>;
    readonly crosstalkFloorDb: CalibratedParam<number>;
  };
  readonly bias: {
    readonly oscillatorFrequencyHz: CalibratedParam<number | null>;
    readonly recommendedTapeType: CalibratedParam<string>;
  };
  readonly preamp: {
    readonly micNominalVolts: CalibratedParam<number>;
    readonly lineNominalVolts: CalibratedParam<number>;
    readonly maxInputVolts: CalibratedParam<number>;
    readonly trimRangeDb: CalibratedParam<number>;
    readonly overloadLedAboveNominalDb: CalibratedParam<number>;
  };
  readonly equalizer: {
    readonly lowMidMinHz: CalibratedParam<number>;
    readonly lowMidMaxHz: CalibratedParam<number>;
    readonly midHighMinHz: CalibratedParam<number>;
    readonly midHighMaxHz: CalibratedParam<number>;
    readonly gainRangeDb: CalibratedParam<number>;
    readonly defaultQ: CalibratedParam<number>;
  };
  readonly dbx: {
    readonly type: CalibratedParam<string>;
    readonly encoderCount: CalibratedParam<number>;
    readonly decoderCount: CalibratedParam<number>;
    readonly measuredCurveCalibration: CalibratedParam<null>;
  };
  readonly validationTargets: {
    readonly publishedFreqMinHz: CalibratedParam<number>;
    readonly publishedFreqMaxHz: CalibratedParam<number>;
    readonly publishedFreqToleranceDb: CalibratedParam<number>;
    readonly publishedThdPercentAt315Hz0Vu: CalibratedParam<number>;
    readonly publishedSnrDb: CalibratedParam<number>;
    readonly publishedSnrDbxIhfADb: CalibratedParam<number>;
  };
}

export const TASCAM_244_CONFIG: Tascam244ProfileConfig = {
  transport: {
    nominalSpeedIps: param(3.75, 'VERIFIED', 'Spec 3: Velocidad nominal 3¾ ips'),
    nominalSpeedCmPerSec: param(9.525, 'VERIFIED', 'Spec 3: 9,525 cm/s'),
    pitchRangeFraction: param(0.15, 'VERIFIED', 'Spec 3 & 12.2: Pitch ±15 %'),
    motorCount: param(3, 'VERIFIED', 'Spec 3: 3 motores (Capstan FG, Carretes DC, Control DC)'),
    wowFlutterPeakDinPercent: param(0.06, 'VERIFIED', 'Spec 3: 0,06 % peak DIN/IEC/ANSI'),
    wowFlutterRmsJisPercent: param(0.04, 'VERIFIED', 'Spec 3: 0,04 % RMS JIS/NAB'),
    standardSpeed1875Ips: param(null, 'NOT_APPLICABLE', 'Spec 3 & 23: 1⅞ ips corresponde al TEAC 144, no al 244'),
    capstanRampSeconds: param(0.18, 'APPROXIMATION', 'Spec 12.1/12.4: rampa de arranque/frenado capstan servo'),
    shuttleMaxSpeedMultiplier: param(14, 'APPROXIMATION', 'Spec 12.3: velocidad pico de bobinado rápido FF/REW'),
    shuttleAccelMetersPerSec2: param(2.6, 'APPROXIMATION', 'Spec 12.3: aceleración/deceleración de motor DC de carretes'),
    headActuationSeconds: param(0.14, 'APPROXIMATION', 'Spec 12.4: desplazamiento mecánico del motor DC de cabezales'),
  },
  heads: {
    recPlayMaterial: param('Permalloy 4-ch', 'VERIFIED', 'Spec 3: Cabezal R/P Permalloy 4 canales'),
    eraseMaterial: param('Ferrite 4-ch', 'VERIFIED', 'Spec 3: Cabezal de borrado Ferrite 4 canales'),
    tapeEqMicroseconds: param(70, 'VERIFIED', 'Spec 3: Ecualización de cinta 70 μs'),
    effectiveGapMeters: param(
      null,
      'PENDING',
      'Spec 11.5: Valor exacto de longitud efectiva de gap g pendiente de medición/manual de servicio',
      'En prototipo calibrable hasta confirmación, el motor usa el parámetro del perfil de cinta/cabezal marcado como aproximación.'
    ),
    eraseToRecGapMeters: param(
      0.012,
      'APPROXIMATION',
      'Spec 3 & 15: Separación física estimada entre cabezal Ferrite de borrado y cabezal Permalloy R/P'
    ),
    crosstalkFloorDb: param(70, 'VERIFIED', 'Spec 3: Objetivo de referencia > 70 dB'),
  },
  bias: {
    oscillatorFrequencyHz: param(
      null,
      'PENDING',
      'Spec 11.4: Frecuencia exacta del oscilador de bias del 244 pendiente de confirmación'
    ),
    recommendedTapeType: param('Gamma-ferric High Bias (Type II)', 'VERIFIED', 'Spec 3'),
  },
  preamp: {
    micNominalVolts: param(0.001, 'VERIFIED', 'Spec 8.2: MIC nominal 1 mV'),
    lineNominalVolts: param(0.3, 'VERIFIED', 'Spec 8.2: LINE nominal 0,3 V'),
    maxInputVolts: param(5.6, 'VERIFIED', 'Spec 8.2: Nivel máximo citado 5,6 V'),
    trimRangeDb: param(50, 'VERIFIED', 'Spec 8.2: Rango de ajuste Trim ~50 dB'),
    overloadLedAboveNominalDb: param(22, 'VERIFIED', 'Spec 8.2: LED Overload +22 dB sobre nominal'),
  },
  equalizer: {
    lowMidMinHz: param(62, 'VERIFIED', 'Spec 8.4: Low/Mid 62 Hz – 1,5 kHz'),
    lowMidMaxHz: param(1500, 'VERIFIED', 'Spec 8.4: Low/Mid 62 Hz – 1,5 kHz'),
    midHighMinHz: param(1000, 'VERIFIED', 'Spec 8.4: Mid/High 1 kHz – 8 kHz'),
    midHighMaxHz: param(8000, 'VERIFIED', 'Spec 8.4: Mid/High 1 kHz – 8 kHz'),
    gainRangeDb: param(15, 'VERIFIED', 'Spec 8.4: Ganancia ±15 dB'),
    defaultQ: param(1.1, 'APPROXIMATION', 'Spec 8.4: Factor Q inicial de campana paramétrica'),
  },
  dbx: {
    type: param('DBX Type II', 'VERIFIED', 'Spec 3 & 10'),
    encoderCount: param(4, 'VERIFIED', 'Spec 3 & 10.1: 4 encoders'),
    decoderCount: param(4, 'VERIFIED', 'Spec 3 & 10.1: 4 decoders'),
    measuredCurveCalibration: param(
      null,
      'PENDING',
      'Spec 10.5: Parámetros exactos de la curva DBX Type II del 244 pendientes de medición'
    ),
  },
  validationTargets: {
    publishedFreqMinHz: param(40, 'VERIFIED', 'Spec 3: 40 Hz – 14 kHz ±3 dB'),
    publishedFreqMaxHz: param(14000, 'VERIFIED', 'Spec 3: 40 Hz – 14 kHz ±3 dB'),
    publishedFreqToleranceDb: param(3, 'VERIFIED', 'Spec 3: ±3 dB'),
    publishedThdPercentAt315Hz0Vu: param(1.5, 'VERIFIED', 'Spec 3: 1,5 % THD a 315 Hz, 0 VU'),
    publishedSnrDb: param(70, 'VERIFIED', 'Spec 3: > 70 dB por canal'),
    publishedSnrDbxIhfADb: param(90, 'VERIFIED', 'Spec 3: 90 dB IHF-A con DBX'),
  },
};

export const TASCAM_244_MACHINE_BUSES: readonly MachineBusDescriptor[] = [
  {
    id: 'machine-bus-l',
    label: 'BUS L (Grabación P1 / P3)',
    channelFormat: 'mono',
    recordAssignableTracks: [1, 3],
    physicalHardwareBus: true,
  },
  {
    id: 'machine-bus-r',
    label: 'BUS R (Grabación P2 / P4)',
    channelFormat: 'mono',
    recordAssignableTracks: [2, 4],
    physicalHardwareBus: true,
  },
  {
    id: 'machine-aux-bus',
    label: 'AUX ESTÉREO (Envío/Retorno)',
    channelFormat: 'stereo',
    recordAssignableTracks: [],
    physicalHardwareBus: true,
  },
  {
    id: 'machine-cue-bus',
    label: 'TAPE CUE ESTÉREO (Monitor Cinta)',
    channelFormat: 'stereo',
    recordAssignableTracks: [],
    physicalHardwareBus: true,
  },
];

export function buildTascam244InsertionPoints(): readonly MachineInsertionPointDescriptor[] {
  const points: MachineInsertionPointDescriptor[] = [];

  for (let ch = 1; ch <= 4; ch++) {
    points.push(
      {
        id: `ch-${ch}:pre-preamp`,
        location: 'pre-preamp',
        scope: 'channel',
        scopeIndex: ch,
        label: `CH ${ch} · Pre-Preamplificador`,
        signalPositionDescription: 'Antes del preamp MIC/LINE + Trim (inserción externa virtual)',
        channelFormat: 'mono',
        availableInSignalPath: true,
        physicalHardwareJack: false,
        virtualExternal: true,
      },
      {
        id: `ch-${ch}:post-preamp`,
        location: 'post-preamp',
        scope: 'channel',
        scopeIndex: ch,
        label: `CH ${ch} · ACCESS SEND/RETURN`,
        signalPositionDescription: 'Punto físico Access Send/Return tras el preamp y antes de bifurcación AUX/EQ',
        channelFormat: 'mono',
        availableInSignalPath: true,
        physicalHardwareJack: true,
        virtualExternal: false,
      },
      {
        id: `ch-${ch}:pre-eq`,
        location: 'pre-eq',
        scope: 'channel',
        scopeIndex: ch,
        label: `CH ${ch} · Pre-EQ Paramétrico`,
        signalPositionDescription: 'Justo antes del EQ paramétrico de 2 bandas (virtual)',
        channelFormat: 'mono',
        availableInSignalPath: true,
        physicalHardwareJack: false,
        virtualExternal: true,
      },
      {
        id: `ch-${ch}:post-eq`,
        location: 'post-eq',
        scope: 'channel',
        scopeIndex: ch,
        label: `CH ${ch} · Post-EQ Paramétrico`,
        signalPositionDescription: 'Entre el EQ paramétrico y el fader de entrada (virtual)',
        channelFormat: 'mono',
        availableInSignalPath: true,
        physicalHardwareJack: false,
        virtualExternal: true,
      },
      {
        id: `ch-${ch}:pre-fader`,
        location: 'pre-fader',
        scope: 'channel',
        scopeIndex: ch,
        label: `CH ${ch} · Pre-Fader`,
        signalPositionDescription: 'Entrada inmediata al fader lineal de 60mm (virtual)',
        channelFormat: 'mono',
        availableInSignalPath: true,
        physicalHardwareJack: false,
        virtualExternal: true,
      },
      {
        id: `ch-${ch}:post-fader`,
        location: 'post-fader',
        scope: 'channel',
        scopeIndex: ch,
        label: `CH ${ch} · Post-Fader`,
        signalPositionDescription: 'Después del fader de canal y antes de PAN / asignación a buses (virtual)',
        channelFormat: 'mono',
        availableInSignalPath: true,
        physicalHardwareJack: false,
        virtualExternal: true,
      },
      {
        id: `ch-${ch}:pre-record-bus`,
        location: 'pre-record-bus',
        scope: 'channel',
        scopeIndex: ch,
        label: `CH ${ch} · Pre-Bus Grabación`,
        signalPositionDescription: 'Señal directa post-fader antes de entrar a DBX Encoder en modo 4 CH REC (virtual)',
        channelFormat: 'mono',
        availableInSignalPath: true,
        physicalHardwareJack: false,
        virtualExternal: true,
      },
      {
        id: `tape-${ch}:tape-playback`,
        location: 'tape-playback',
        scope: 'tape-track',
        scopeIndex: ch,
        label: `PISTA ${ch} · TAPE OUT`,
        signalPositionDescription: 'Salida física post-DBX Decoder antes del selector TAPE del mixer',
        channelFormat: 'mono',
        availableInSignalPath: true,
        physicalHardwareJack: true,
        virtualExternal: false,
      }
    );
  }

  points.push(
    {
      id: 'machine-bus-l:pre-record-bus',
      location: 'pre-record-bus',
      scope: 'machine-bus',
      scopeIndex: 1,
      label: 'BUS L · Post-Suma Analógica',
      signalPositionDescription: 'Suma de BUS L tras limitador de carril antes de DBX Encoder / Master (virtual)',
      channelFormat: 'mono',
      availableInSignalPath: true,
      physicalHardwareJack: false,
      virtualExternal: true,
    },
    {
      id: 'machine-bus-r:pre-record-bus',
      location: 'pre-record-bus',
      scope: 'machine-bus',
      scopeIndex: 2,
      label: 'BUS R · Post-Suma Analógica',
      signalPositionDescription: 'Suma de BUS R tras limitador de carril antes de DBX Encoder / Master (virtual)',
      channelFormat: 'mono',
      availableInSignalPath: true,
      physicalHardwareJack: false,
      virtualExternal: true,
    },
    {
      id: 'machine-aux-bus:aux-bus',
      location: 'aux-bus',
      scope: 'auxiliary-bus',
      label: 'AUX ESTÉREO · Send/Return Hardware',
      signalPositionDescription: 'Punto físico AUX OUT → Rack/FX → AUX RETURN L/R',
      channelFormat: 'stereo',
      availableInSignalPath: true,
      physicalHardwareJack: true,
      virtualExternal: false,
    },
    {
      id: 'master:master-bus',
      location: 'master-bus',
      scope: 'master',
      label: 'MASTER · LINE OUT L/R',
      signalPositionDescription: 'Inserción estéreo sobre bus Master / Line Out L/R',
      channelFormat: 'stereo',
      availableInSignalPath: true,
      physicalHardwareJack: true,
      virtualExternal: true,
    }
  );

  return points;
}

export const TASCAM_244_CAPABILITIES: MachineCapabilityProfile = {
  machineId: 'tascam-244',
  displayName: 'TASCAM 244 Portastudio',
  releaseYear: 1982,
  channelCount: 4,
  trackCount: 4,
  supportedCassetteFormats: ['tascam-244-special-4-track'],
  maxSimultaneousRecordings: {
    sync: 2,
    'four-channel': 4,
  },
  machineBuses: TASCAM_244_MACHINE_BUSES,
  insertionPoints: buildTascam244InsertionPoints(),
};

export const TASCAM_244_HARDWARE_CONFIG: PortastudioHardwareConfig = {
  identity: {
    machineId: 'tascam-244',
    displayName: TASCAM_244_CAPABILITIES.displayName,
    shortName: 'TASCAM 244',
    manufacturer: 'TEAC / TASCAM',
    releaseYear: TASCAM_244_CAPABILITIES.releaseYear,
    implementationStatus: 'full-dsp',
  },
  tapeSpeed: {
    nominalSpeedIps: TASCAM_244_CONFIG.transport.nominalSpeedIps.value,
    nominalSpeedCmPerSec: TASCAM_244_CONFIG.transport.nominalSpeedCmPerSec.value,
    nominalSpeedMetersPerSec: TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec,
  },
  cassette: {
    supportedFormats: ['tascam-244-special-4-track'],
    defaultFormatSpec: TASCAM_244_CASSETTE_FORMAT,
    supportedLengths: ['C-60', 'C-90'],
    defaultLengthCode: 'C-60',
    recommendedFormulations: ['tdk-sa', 'maxell-udxl-ii'],
  },
  transport: TASCAM_244_CONFIG.transport,
  heads: TASCAM_244_CONFIG.heads,
  bias: TASCAM_244_CONFIG.bias,
  preamp: TASCAM_244_CONFIG.preamp,
  equalizer: {
    topology: 'two-band-parametric',
    ...TASCAM_244_CONFIG.equalizer,
  },
  noiseReduction: {
    system: 'dbx-type-ii',
    type: TASCAM_244_CONFIG.dbx.type,
    enabledByDefault: true,
    switchable: true,
    encoderCount: TASCAM_244_CONFIG.dbx.encoderCount,
    decoderCount: TASCAM_244_CONFIG.dbx.decoderCount,
    measuredCurveCalibration: TASCAM_244_CONFIG.dbx.measuredCurveCalibration,
  },
  busesAndInserts: {
    auxFormat: 'stereo',
    machineBuses: TASCAM_244_MACHINE_BUSES,
    insertionPoints: TASCAM_244_CAPABILITIES.insertionPoints,
  },
  recording: {
    supportedModes: ['sync', 'four-channel'],
    defaultMode: 'sync',
    maxSimultaneousRecordings: TASCAM_244_CAPABILITIES.maxSimultaneousRecordings,
    maxBouncesPerSession: 3,
    requireFourChannelPreErase: true,
    resolveRouting: resolveRecordingRouting,
  },
  controls: {
    hasPitchControl: true,
    hasZeroReturn: true,
    hasDirectAccessJacks: true,
    hasDedicatedTapeCueMixer: true,
    hasDbxSwitch: true,
    hasFourChannelRecMode: true,
    meterType: 'vu-mechanical',
    channelCount: TASCAM_244_CAPABILITIES.channelCount,
    trackCount: TASCAM_244_CAPABILITIES.trackCount,
  },
  capabilities: TASCAM_244_CAPABILITIES,
  validationTargets: TASCAM_244_CONFIG.validationTargets,
};

export class Tascam244Machine implements Machine {
  public readonly capabilities = TASCAM_244_CAPABILITIES;
  public readonly config = TASCAM_244_CONFIG;
  public readonly hardwareConfig = TASCAM_244_HARDWARE_CONFIG;

  public getMaxSimultaneousRecordings(mode: RecordingMode, availablePhysicalInputs: number): number {
    const machineCap = this.capabilities.maxSimultaneousRecordings[mode];
    return Math.max(0, Math.min(machineCap, Math.floor(availablePhysicalInputs)));
  }
}
