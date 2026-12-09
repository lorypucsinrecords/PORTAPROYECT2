import { CalibratedParam, param } from '../../machines/Machine';

export type TapeFormulationId = 'tdk-sa' | 'maxell-udxl-ii' | 'maxell-xlii';

export interface TapeFormulationProfile {
  readonly id: TapeFormulationId;
  readonly displayName: string;
  readonly statusNote: string;
  readonly sensitivityDb: CalibratedParam<number>;
  readonly optimalBias: CalibratedParam<number>; // normalized 0..1 around 0.5 machine nominal
  readonly mol315HzOver0VuDb: CalibratedParam<number>; // Low/mid saturation ceiling
  readonly sol10kHzOver0VuDb: CalibratedParam<number>; // HF self-erasure/saturation ceiling
  readonly thdDriveCoeff: CalibratedParam<number>; // Calibrated to hit ~1.5% THD @ 315Hz 0 VU
  readonly noiseFloorInternal: CalibratedParam<number>; // Base magnetic noise amplitude (relative to 0.1 = 0 VU)
  readonly modulationNoiseCoeff: CalibratedParam<number>;
  readonly hfContourDb: CalibratedParam<number>; // Natural formulation HF presence vs rolloff
  readonly dropoutSusceptibility: CalibratedParam<number>;
  readonly frictionCoeff: CalibratedParam<number>;
}

export const TAPE_PROFILES: Record<TapeFormulationId, TapeFormulationProfile> = {
  'tdk-sa': {
    id: 'tdk-sa',
    displayName: 'TDK SA (High Bias CrO₂)',
    statusNote: 'Perfil inicial V1 calibrado para TASCAM 244 (aproximación centralizada).',
    sensitivityDb: param(0.0, 'APPROXIMATION', 'Spec 11.1/13.2: Referencia nominal TDK SA'),
    optimalBias: param(0.5, 'APPROXIMATION', 'Spec 11.4: Bias nominal centrado para TDK SA'),
    mol315HzOver0VuDb: param(4.5, 'APPROXIMATION', 'Spec 11.1/11.3: Techo MOL 315 Hz'),
    sol10kHzOver0VuDb: param(-3.5, 'APPROXIMATION', 'Spec 11.1/11.3: Techo SOL 10 kHz (pérdida HF dependiente de nivel)'),
    thdDriveCoeff: param(0.24, 'APPROXIMATION', 'Spec 3: Calibrado para ~1,5% THD a 315 Hz, 0 VU'),
    noiseFloorInternal: param(0.000022, 'APPROXIMATION', 'Spec 3: Base > 70 dB SNR respecto a nivel nominal'),
    modulationNoiseCoeff: param(0.0018, 'APPROXIMATION', 'Spec 11.1: Ruido de modulación proporcional a señal'),
    hfContourDb: param(0.8, 'APPROXIMATION', 'Spec 11.1: Ligero realce en medios-agudos característico TDK SA'),
    dropoutSusceptibility: param(0.15, 'APPROXIMATION', 'Spec 11.1'),
    frictionCoeff: param(1.0, 'APPROXIMATION', 'Spec 11.1'),
  },
  'maxell-udxl-ii': {
    id: 'maxell-udxl-ii',
    displayName: 'Maxell UDXL-II (Epitaxial Type II)',
    statusNote: 'Perfil inicial V1 calibrado para TASCAM 244 (aproximación centralizada).',
    sensitivityDb: param(0.4, 'APPROXIMATION', 'Spec 11.1/13.2: Ligera mayor sensibilidad Maxell UDXL-II'),
    optimalBias: param(0.54, 'APPROXIMATION', 'Spec 11.4: Requiere bias ligeramente superior'),
    mol315HzOver0VuDb: param(5.2, 'APPROXIMATION', 'Spec 11.1/11.3: Mayor headroom MOL en graves/medios'),
    sol10kHzOver0VuDb: param(-2.8, 'APPROXIMATION', 'Spec 11.1/11.3: Mejor retención SOL en agudos'),
    thdDriveCoeff: param(0.21, 'APPROXIMATION', 'Spec 3: Distorsión ligeramente más suave a 0 VU'),
    noiseFloorInternal: param(0.000019, 'APPROXIMATION', 'Spec 3: Piso magnético levemente más bajo'),
    modulationNoiseCoeff: param(0.0015, 'APPROXIMATION', 'Spec 11.1'),
    hfContourDb: param(0.3, 'APPROXIMATION', 'Spec 11.1: Respuesta suave en banda alta'),
    dropoutSusceptibility: param(0.12, 'APPROXIMATION', 'Spec 11.1'),
    frictionCoeff: param(0.95, 'APPROXIMATION', 'Spec 11.1'),
  },
  'maxell-xlii': {
    id: 'maxell-xlii',
    displayName: 'Maxell XLII (Pendiente de caracterización)',
    statusNote: 'Spec 13.2: Perfil ampliado sujeto a caracterización pendiente.',
    sensitivityDb: param(0.5, 'PENDING', 'Spec 13.2: Sujeto a caracterización'),
    optimalBias: param(0.55, 'PENDING', 'Spec 13.2: Sujeto a caracterización'),
    mol315HzOver0VuDb: param(5.5, 'PENDING', 'Spec 13.2: Sujeto a caracterización'),
    sol10kHzOver0VuDb: param(-2.5, 'PENDING', 'Spec 13.2: Sujeto a caracterización'),
    thdDriveCoeff: param(0.2, 'PENDING', 'Spec 13.2: Sujeto a caracterización'),
    noiseFloorInternal: param(0.000018, 'PENDING', 'Spec 13.2: Sujeto a caracterización'),
    modulationNoiseCoeff: param(0.0014, 'PENDING', 'Spec 13.2: Sujeto a caracterización'),
    hfContourDb: param(0.5, 'PENDING', 'Spec 13.2: Sujeto a caracterización'),
    dropoutSusceptibility: param(0.12, 'PENDING', 'Spec 13.2: Sujeto a caracterización'),
    frictionCoeff: param(0.95, 'PENDING', 'Spec 13.2: Sujeto a caracterización'),
  },
};
