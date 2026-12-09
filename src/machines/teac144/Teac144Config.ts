import { TEAC_144_CASSETTE_FORMAT } from '../../cassette/CassetteFormat';
import { CalibratedParam, param } from '../Machine';
import type { PortastudioHardwareConfig } from '../MachineHardwareConfig';
import { TEAC_144_CAPABILITIES, TEAC_144_MACHINE_BUSES } from './Teac144Profile';
import { resolveTeac144RecordingRouting } from './Teac144Routing';

export interface Teac144ProfileConfig {
  readonly transport: {
    readonly nominalSpeedIps: CalibratedParam<number>;
    readonly nominalSpeedCmPerSec: CalibratedParam<number>;
    readonly pitchRangeFraction: CalibratedParam<number>;
    readonly motorCount: CalibratedParam<number>;
    readonly wowFlutterPeakDinPercent: CalibratedParam<number>;
    readonly wowFlutterRmsJisPercent: CalibratedParam<number>;
    readonly standardSpeed1875Ips: CalibratedParam<number>;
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
    readonly headBumpFreqHz: CalibratedParam<number>;
    readonly headBumpGainDb: CalibratedParam<number>;
  };
  readonly tapeStage: {
    readonly hfSplitterHz: CalibratedParam<number>;
    readonly playbackEqCornerHz: CalibratedParam<number>;
    readonly playbackEqShelfDb: CalibratedParam<number>;
    readonly solDriveScale: CalibratedParam<number>;
    readonly noiseScale: CalibratedParam<number>;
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
    readonly lowShelfCornerHz: CalibratedParam<number>;
    readonly highShelfCornerHz: CalibratedParam<number>;
    readonly gainRangeDb: CalibratedParam<number>;
    readonly defaultQ: CalibratedParam<number>;
  };
  readonly noiseReduction: {
    readonly type: CalibratedParam<string>;
    readonly encoderCount: CalibratedParam<number>;
    readonly decoderCount: CalibratedParam<number>;
    readonly measuredCurveCalibration: CalibratedParam<null>;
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
    readonly publishedSnrDbxIhfADb: CalibratedParam<null>;
  };
}

/**
 * Independent hardware profile for the TEAC 144 Portastudio (1979).
 * Confirmed facts are marked VERIFIED; unconfirmed service-manual figures
 * are explicitly labeled APPROXIMATION or PENDING so historical limits stay honest.
 */
export const TEAC_144_CONFIG: Teac144ProfileConfig = {
  transport: {
    nominalSpeedIps: param(
      1.875,
      'VERIFIED',
      'Spec 3 & 23 (directiva de proyecto): Velocidad nominal compact cassette 1⅞ ips',
      'Nota histórica de auditoría: manuales comerciales de producción del TEAC 144 citan 3¾ ips; en este motor se conserva 1⅞ ips (4,7625 cm/s) según especificación arquitectónica comparativa.'
    ),
    nominalSpeedCmPerSec: param(
      4.7625,
      'VERIFIED',
      'Spec 3 & 23: 4,7625 cm/s (C-60 = 30 min, C-90 = 45 min a 1⅞ ips)'
    ),
    pitchRangeFraction: param(
      0.15,
      'VERIFIED',
      'Manual TEAC 144: Control de tono/velocidad Pitch ±15 % en panel frontal'
    ),
    motorCount: param(
      1,
      'APPROXIMATION',
      'Transporte mecánico de teclas con servo DC (pendiente confirmar detalle de submotores)'
    ),
    wowFlutterPeakDinPercent: param(
      0.10,
      'APPROXIMATION',
      'Estimación conservadora a 1⅞ ips (mayor que 0,06 % DIN a 3¾ ips del 244)'
    ),
    wowFlutterRmsJisPercent: param(
      0.07,
      'APPROXIMATION',
      'Estimación conservadora WRMS a 1⅞ ips (pendiente medición/manual de servicio TEAC 144)'
    ),
    standardSpeed1875Ips: param(1.875, 'VERIFIED', 'Spec 3 & 23: Velocidad nominal fijada a 1⅞ ips'),
    capstanRampSeconds: param(
      0.24,
      'APPROXIMATION',
      'Rampa de estabilización de capstan/inercia a 1⅞ ips (pendiente calibración)'
    ),
    shuttleMaxSpeedMultiplier: param(
      12,
      'APPROXIMATION',
      'Bobinado rápido FF/REW mecánico (sin Zero Return automático; pendiente calibración)'
    ),
    shuttleAccelMetersPerSec2: param(2.0, 'APPROXIMATION', 'Aceleración estimada de carretes del TEAC 144'),
    headActuationSeconds: param(
      0.16,
      'APPROXIMATION',
      'Accionamiento mecánico directo de puente de cabezales por teclas piano'
    ),
  },
  heads: {
    recPlayMaterial: param('Permalloy 4-ch', 'APPROXIMATION', 'Cabezal combinable R/P Permalloy de 4 pistas unidireccionales'),
    eraseMaterial: param('Ferrite 4-ch', 'APPROXIMATION', 'Cabezal de borrado Ferrite de 4 pistas'),
    tapeEqMicroseconds: param(70, 'VERIFIED', 'Cinta High Bias Type II (CrO2 / 70 μs)'),
    effectiveGapMeters: param(
      0.0000022,
      'APPROXIMATION',
      'Gap efectivo calibrado (2,2 µm -> corte Wallace ~9,6 kHz a 1⅞ ips) pendiente de plano de cabezal TEAC 144'
    ),
    eraseToRecGapMeters: param(
      0.012,
      'APPROXIMATION',
      'Separación física aproximada entre cabezal de borrado y R/P en bloque estándar de 4 pistas'
    ),
    crosstalkFloorDb: param(
      65,
      'APPROXIMATION',
      'Aislamiento inter-pista estimado a 1⅞ ips (pendiente especificación oficial TEAC 144)'
    ),
    headBumpFreqHz: param(58, 'APPROXIMATION', 'Resonancia de contorno a baja frecuencia estimada para cabezal 144'),
    headBumpGainDb: param(1.4, 'APPROXIMATION', 'Realce leve de contorno de baja frecuencia del cabezal Permalloy'),
  },
  tapeStage: {
    hfSplitterHz: param(
      2200,
      'APPROXIMATION',
      'Desplazamiento del punto de compresión/pérdida por auto-borrado magnético a velocidad 1⅞ ips (mitad que 3¾ ips)'
    ),
    playbackEqCornerHz: param(
      2274,
      'VERIFIED',
      'Constante de tiempo estándar 70 μs Type II (1 / (2π × 70 μs) ≈ 2274 Hz)'
    ),
    playbackEqShelfDb: param(
      -1.8,
      'APPROXIMATION',
      'De-énfasis neto y caída de agudos de cinta a 1⅞ ips (pendiente curva medida en banco)'
    ),
    solDriveScale: param(
      1.85,
      'APPROXIMATION',
      'Compresión HF / saturación temprana a 1⅞ ips respecto a 3¾ ips'
    ),
    noiseScale: param(
      1.15,
      'APPROXIMATION',
      'Piso de ruido magnético crudo a 1⅞ ips compensado luego por los 4 decoders Dolby B'
    ),
  },
  bias: {
    oscillatorFrequencyHz: param(
      null,
      'PENDING',
      'Frecuencia exacta del oscilador de bias/borrado del TEAC 144 pendiente de esquemático/manual de servicio'
    ),
    recommendedTapeType: param('High Bias Type II (CrO2, 70 μs)', 'VERIFIED', 'Spec histórica TEAC 144 (C-60 / C-90 CrO2)'),
  },
  preamp: {
    micNominalVolts: param(
      0.001,
      'APPROXIMATION',
      'Nivel nominal estimado de entrada MIC (~-60 dBV, pendiente confirmar tabla eléctrica exacta 144)'
    ),
    lineNominalVolts: param(
      0.3,
      'APPROXIMATION',
      'Nivel nominal estimado de entrada LINE (-10 dBV ≈ 0,316 V)'
    ),
    maxInputVolts: param(5.0, 'APPROXIMATION', 'Techo máximo estimado de entrada TRIM/LINE (pendiente medición)'),
    trimRangeDb: param(45, 'APPROXIMATION', 'Recorrido de potenciómetro TRIM MIC/LINE (pendiente manual TEAC 144)'),
    overloadLedAboveNominalDb: param(
      20,
      'APPROXIMATION',
      'Umbral estimado del indicador PEAK/OVERLOAD por canal (pendiente esquemático 144)'
    ),
  },
  equalizer: {
    lowMidMinHz: param(
      100,
      'VERIFIED',
      'Manual TEAC 144: frecuencia fija de shelving Bass a 100 Hz'
    ),
    lowMidMaxHz: param(
      100,
      'VERIFIED',
      'Banda fija LOW shelving del TEAC 144 (100 Hz, sin barrido paramétrico)'
    ),
    midHighMinHz: param(
      10000,
      'VERIFIED',
      'Manual TEAC 144: frecuencia fija de shelving Treble a 10 kHz'
    ),
    midHighMaxHz: param(
      10000,
      'VERIFIED',
      'Banda fija HIGH shelving del TEAC 144 (10 kHz, sin barrido paramétrico)'
    ),
    lowShelfCornerHz: param(
      100,
      'VERIFIED',
      'Manual TEAC 144: esquina Baxandall Bass en 100 Hz'
    ),
    highShelfCornerHz: param(
      10000,
      'VERIFIED',
      'Manual TEAC 144: esquina Baxandall Treble en 10 kHz'
    ),
    gainRangeDb: param(
      10,
      'VERIFIED',
      'Manual TEAC 144: rango Baxandall ±10 dB (Bass @ 100 Hz / Treble @ 10 kHz)'
    ),
    defaultQ: param(
      0.55,
      'APPROXIMATION',
      'Pendiente amortiguada de filtro shelving Baxandall (valores RC exactos del esquemático pendientes de trazado)'
    ),
  },
  noiseReduction: {
    type: param(
      'Dolby B NR (2 enc / 4 dec)',
      'VERIFIED',
      'Arquitectura histórica TEAC 144: Dolby Type B permanente (2 encoders de grabación + 4 decoders de reproducción, sin bypass frontal)'
    ),
    encoderCount: param(2, 'VERIFIED', '2 encoders Dolby B en buses de grabación L/R (máx. 2 pistas simultáneas)'),
    decoderCount: param(4, 'VERIFIED', '4 decoders Dolby B dedicados para reproducción simultánea de las 4 pistas'),
    measuredCurveCalibration: param(
      null,
      'PENDING',
      'Calibración fina de umbral/trazado Dolby B en hardware TEAC 144 pendiente de medición física'
    ),
  },
  dbx: {
    type: param('NONE (Usa Dolby B)', 'VERIFIED', 'El TEAC 144 original no incorpora DBX Type II; utiliza Dolby B integrado'),
    encoderCount: param(0, 'VERIFIED', '0 encoders DBX integrados en TEAC 144'),
    decoderCount: param(0, 'VERIFIED', '0 decoders DBX integrados en TEAC 144'),
    measuredCurveCalibration: param(null, 'NOT_APPLICABLE', 'No aplica DBX al TEAC 144 (sustituido por Dolby B integrado)'),
  },
  validationTargets: {
    publishedFreqMinHz: param(40, 'APPROXIMATION', 'Respuesta en frecuencia estimada a 1⅞ ips (pendiente hoja técnica exacta)'),
    publishedFreqMaxHz: param(10000, 'APPROXIMATION', 'Límite superior típico a 1⅞ ips (~10 kHz -3 dB, pendiente hoja técnica)'),
    publishedFreqToleranceDb: param(3, 'APPROXIMATION', 'Tolerancia ±3 dB estándar de medición en cinta'),
    publishedThdPercentAt315Hz0Vu: param(1.8, 'APPROXIMATION', 'Distorsión armónica total estimada a 0 VU (pendiente hoja técnica)'),
    publishedSnrDb: param(61, 'APPROXIMATION', 'SNR aproximado en cinta Type II con Dolby B integrado (pendiente especificación oficial)'),
    publishedSnrDbxIhfADb: param(null, 'NOT_APPLICABLE', 'El TEAC 144 no posee DBX Type II integrado'),
  },
};

export const TEAC_144_HARDWARE_CONFIG: PortastudioHardwareConfig = {
  identity: {
    machineId: 'teac-144',
    displayName: TEAC_144_CAPABILITIES.displayName,
    shortName: 'TEAC 144',
    manufacturer: 'TEAC',
    releaseYear: TEAC_144_CAPABILITIES.releaseYear,
    implementationStatus: 'full-dsp',
  },
  tapeSpeed: {
    nominalSpeedIps: TEAC_144_CONFIG.transport.nominalSpeedIps.value,
    nominalSpeedCmPerSec: TEAC_144_CONFIG.transport.nominalSpeedCmPerSec.value,
    nominalSpeedMetersPerSec: TEAC_144_CASSETTE_FORMAT.nominalSpeedMetersPerSec,
  },
  cassette: {
    supportedFormats: ['tascam-244-special-4-track'],
    defaultFormatSpec: TEAC_144_CASSETTE_FORMAT,
    supportedLengths: ['C-60', 'C-90'],
    defaultLengthCode: 'C-60',
    recommendedFormulations: ['tdk-sa', 'maxell-udxl-ii'],
  },
  transport: TEAC_144_CONFIG.transport,
  heads: TEAC_144_CONFIG.heads,
  tapeStage: TEAC_144_CONFIG.tapeStage,
  bias: TEAC_144_CONFIG.bias,
  preamp: TEAC_144_CONFIG.preamp,
  equalizer: {
    topology: 'two-band-shelving',
    ...TEAC_144_CONFIG.equalizer,
  },
  noiseReduction: {
    system: 'dolby-b',
    type: TEAC_144_CONFIG.noiseReduction.type,
    enabledByDefault: true,
    switchable: false,
    encoderCount: TEAC_144_CONFIG.noiseReduction.encoderCount,
    decoderCount: TEAC_144_CONFIG.noiseReduction.decoderCount,
    measuredCurveCalibration: TEAC_144_CONFIG.noiseReduction.measuredCurveCalibration,
  },
  busesAndInserts: {
    auxFormat: 'mono',
    machineBuses: TEAC_144_MACHINE_BUSES,
    insertionPoints: TEAC_144_CAPABILITIES.insertionPoints,
  },
  recording: {
    supportedModes: ['sync'],
    defaultMode: 'sync',
    maxSimultaneousRecordings: TEAC_144_CAPABILITIES.maxSimultaneousRecordings,
    maxBouncesPerSession: 3,
    requireFourChannelPreErase: false,
    resolveRouting: resolveTeac144RecordingRouting,
  },
  controls: {
    hasPitchControl: true,
    hasZeroReturn: false,
    hasDirectAccessJacks: false,
    hasDedicatedTapeCueMixer: false,
    hasDbxSwitch: false,
    hasFourChannelRecMode: false,
    meterType: 'vu-mechanical',
    channelCount: TEAC_144_CAPABILITIES.channelCount,
    trackCount: TEAC_144_CAPABILITIES.trackCount,
  },
  capabilities: TEAC_144_CAPABILITIES,
  validationTargets: TEAC_144_CONFIG.validationTargets,
};
