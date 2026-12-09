import { BiquadFilter } from '../filters/BiquadFilter';
import { NOMINAL_0VU_INTERNAL } from '../preamps/TascamPreamp';
import {
  DspProcessorInstance,
  ProcessorParamSpec,
  StereoSamplePair,
  UniversalProcessorDescriptor,
  universalProcessorRegistry,
} from './ProcessorRegistry';

export type { StereoSamplePair, ProcessorParamSpec, UniversalProcessorDescriptor };

export type BuiltinUniversalProcessorType =
  | 'bypass'
  | 'hpf-80hz'
  | 'warm-tilt'
  | 'soft-limiter'
  | 'opto-compressor'
  | 'tape-saturator'
  | 'spring-reverb'
  | 'bbd-delay'
  | 'stereo-chorus'
  | 'parametric-bus-eq';

export type UniversalProcessorType = BuiltinUniversalProcessorType | (string & {});

export const UNIVERSAL_PROCESSOR_CATALOG: readonly UniversalProcessorDescriptor[] = [
  {
    type: 'bypass',
    name: 'Bypass (Directo)',
    category: 'utility',
    description: 'Paso directo sin alteración de señal.',
    stereoCapable: true,
    defaultLatencySamples: 0,
    params: [],
  },
  {
    type: 'hpf-80hz',
    name: 'Filtro Pasa-Altos (HPF)',
    category: 'eq',
    description: 'Elimina subgraves y retumbo mecánico antes de EQ o cinta.',
    stereoCapable: true,
    defaultLatencySamples: 0,
    params: [
      { key: 'cutoffHz', label: 'Frecuencia', min: 30, max: 320, step: 5, defaultValue: 80, unit: 'Hz' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'warm-tilt',
    name: 'Tilt Analógico Cálido',
    category: 'eq',
    description: 'Modelado suave de agudos estilo consola analógica.',
    stereoCapable: true,
    defaultLatencySamples: 0,
    params: [
      { key: 'freqHz', label: 'Pivote', min: 800, max: 6000, step: 100, defaultValue: 2500, unit: 'Hz' },
      { key: 'gainDb', label: 'Inclinación', min: -9, max: 9, step: 0.5, defaultValue: -2.5, unit: 'dB' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'soft-limiter',
    name: 'Limitador Analógico Suave',
    category: 'dynamics',
    description: 'Control de picos suave con lookahead opcional para proteger buses o Master.',
    stereoCapable: true,
    defaultLatencySamples: 0,
    params: [
      { key: 'thresholdMult', label: 'Umbral', min: 0.8, max: 4.0, step: 0.1, defaultValue: 2.2, unit: '×VU' },
      { key: 'drive', label: 'Empuje', min: 0.5, max: 2.5, step: 0.05, defaultValue: 1.0, unit: '×' },
      { key: 'lookaheadMs', label: 'Lookahead', min: 0, max: 5, step: 0.5, defaultValue: 0, unit: 'ms' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'opto-compressor',
    name: 'Compresor Óptico de Estudio',
    category: 'dynamics',
    description: 'Compresión musical dependiente de RMS con ataque suave y recuperación natural.',
    stereoCapable: true,
    defaultLatencySamples: 0,
    params: [
      { key: 'thresholdDb', label: 'Umbral', min: -28, max: 6, step: 0.5, defaultValue: -10, unit: 'dB' },
      { key: 'ratio', label: 'Ratio', min: 1.5, max: 10, step: 0.5, defaultValue: 4, unit: ':1' },
      { key: 'attackMs', label: 'Ataque', min: 5, max: 80, step: 1, defaultValue: 16, unit: 'ms' },
      { key: 'releaseMs', label: 'Release', min: 40, max: 450, step: 10, defaultValue: 160, unit: 'ms' },
      { key: 'makeupDb', label: 'Makeup', min: -6, max: 12, step: 0.5, defaultValue: 2, unit: 'dB' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'tape-saturator',
    name: 'Saturador Armónico Válvula/Cinta',
    category: 'saturation',
    description: 'Generación asimétrica de armónicos pares e impares con contorno tonal.',
    stereoCapable: true,
    defaultLatencySamples: 0,
    params: [
      { key: 'drive', label: 'Saturación', min: 0.5, max: 6.0, step: 0.1, defaultValue: 2.2, unit: '×' },
      { key: 'biasColor', label: 'Asimetría', min: -1, max: 1, step: 0.05, defaultValue: 0.25, unit: '' },
      { key: 'outputDb', label: 'Nivel Salida', min: -12, max: 6, step: 0.5, defaultValue: 0, unit: 'dB' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'spring-reverb',
    name: 'Reverb de Muelles / Placa Externa',
    category: 'time',
    description: 'Tanque estéreo con difusores allpass, amortiguación y dispersión natural.',
    stereoCapable: true,
    defaultLatencySamples: 0,
    params: [
      { key: 'decay', label: 'Cola', min: 0.15, max: 0.92, step: 0.02, defaultValue: 0.62, unit: '%' },
      { key: 'damping', label: 'Amortiguación', min: 0.1, max: 0.9, step: 0.02, defaultValue: 0.45, unit: '%' },
      { key: 'width', label: 'Amplitud Estéreo', min: 0, max: 1, step: 0.05, defaultValue: 0.85, unit: '%' },
      { key: 'mix', label: 'Mezcla (Wet)', min: 0, max: 1, step: 0.02, defaultValue: 0.65, unit: '%' },
    ],
  },
  {
    type: 'bbd-delay',
    name: 'Delay Cinta / BBD Analógico',
    category: 'time',
    description: 'Eco de línea analógica con filtrado de agudos y modulación sutil en retroalimentación.',
    stereoCapable: true,
    defaultLatencySamples: 0,
    params: [
      { key: 'timeMs', label: 'Tiempo', min: 20, max: 750, step: 5, defaultValue: 240, unit: 'ms' },
      { key: 'feedback', label: 'Feedback', min: 0, max: 0.85, step: 0.02, defaultValue: 0.42, unit: '%' },
      { key: 'toneHz', label: 'Tono LP', min: 600, max: 8000, step: 100, defaultValue: 2800, unit: 'Hz' },
      { key: 'mix', label: 'Mezcla (Wet)', min: 0, max: 1, step: 0.02, defaultValue: 0.5, unit: '%' },
    ],
  },
  {
    type: 'stereo-chorus',
    name: 'Chorus Estéreo BBD',
    category: 'modulation',
    description: 'Modulación en cuadratura L/R para ensanchar voces, guitarras y buses.',
    stereoCapable: true,
    defaultLatencySamples: 0,
    params: [
      { key: 'rateHz', label: 'Velocidad', min: 0.15, max: 4.5, step: 0.05, defaultValue: 0.85, unit: 'Hz' },
      { key: 'depthMs', label: 'Profundidad', min: 0.5, max: 7.0, step: 0.2, defaultValue: 2.8, unit: 'ms' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 0.55, unit: '%' },
    ],
  },
  {
    type: 'parametric-bus-eq',
    name: 'EQ Estéreo de Bus (2 Bandas)',
    category: 'eq',
    description: 'Realce/corte paramétrico de graves y agudos para subgrupos, retornos y Master.',
    stereoCapable: true,
    defaultLatencySamples: 0,
    params: [
      { key: 'lowFreqHz', label: 'Graves Freq', min: 45, max: 400, step: 5, defaultValue: 110, unit: 'Hz' },
      { key: 'lowGainDb', label: 'Graves Ganancia', min: -12, max: 12, step: 0.5, defaultValue: 0, unit: 'dB' },
      { key: 'highFreqHz', label: 'Agudos Freq', min: 1500, max: 10000, step: 100, defaultValue: 5000, unit: 'Hz' },
      { key: 'highGainDb', label: 'Agudos Ganancia', min: -12, max: 12, step: 0.5, defaultValue: 0, unit: 'dB' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
];

export function getRegisteredUniversalCatalog(): readonly UniversalProcessorDescriptor[] {
  return universalProcessorRegistry.listDescriptors();
}

export function getProcessorDescriptor(type: UniversalProcessorType): UniversalProcessorDescriptor {
  if (universalProcessorRegistry.has(type)) {
    return universalProcessorRegistry.getDescriptor(type);
  }
  return UNIVERSAL_PROCESSOR_CATALOG.find((p) => p.type === type) ?? UNIVERSAL_PROCESSOR_CATALOG[0];
}

export function getDefaultParamsForProcessor(type: UniversalProcessorType): Record<string, number> {
  if (universalProcessorRegistry.has(type)) {
    return universalProcessorRegistry.getDefaultParams(type);
  }
  const desc = getProcessorDescriptor(type);
  const out: Record<string, number> = {};
  for (let i = 0; i < desc.params.length; i++) {
    out[desc.params[i].key] = desc.params[i].defaultValue;
  }
  return out;
}

/**
 * Stateful, DOM-free, zero-runtime-allocation DSP processor instance
 * backing every universal rack slot across all portastudio emulations.
 */
export class UniversalDspProcessorInstance implements DspProcessorInstance {
  public readonly sampleRate: number;
  private type: UniversalProcessorType = 'bypass';
  private bypassed = false;
  private params: Record<string, number> = {};
  private latencySamples = 0;

  // Pre-allocated biquad stages for EQ/HPF/Tone
  private readonly hpfL: BiquadFilter;
  private readonly hpfR: BiquadFilter;
  private readonly tiltL: BiquadFilter;
  private readonly tiltR: BiquadFilter;
  private readonly busEqLowL: BiquadFilter;
  private readonly busEqLowR: BiquadFilter;
  private readonly busEqHighL: BiquadFilter;
  private readonly busEqHighR: BiquadFilter;

  // Compressor + Lookahead limiter state
  private compEnv = 0;
  private readonly lookaheadBufL: Float32Array;
  private readonly lookaheadBufR: Float32Array;
  private lookaheadWriteIdx = 0;
  private lookaheadGain = 1;

  // Reverb fixed delay lines (4 parallel Schroeder combs + 2 allpass per channel)
  private static readonly COMB_LENGTHS_L = [1387, 1613, 1879, 2111];
  private static readonly COMB_LENGTHS_R = [1439, 1667, 1931, 2179];
  private static readonly AP_LENGTHS_L = [225, 341];
  private static readonly AP_LENGTHS_R = [241, 373];

  private readonly combBufL: Float32Array[];
  private readonly combBufR: Float32Array[];
  private readonly combIdxL = [0, 0, 0, 0];
  private readonly combIdxR = [0, 0, 0, 0];
  private readonly combLpL = [0, 0, 0, 0];
  private readonly combLpR = [0, 0, 0, 0];
  private readonly apBufL: Float32Array[];
  private readonly apBufR: Float32Array[];
  private readonly apIdxL = [0, 0];
  private readonly apIdxR = [0, 0];

  // BBD Delay fixed circular buffers (up to 1.0 sec @ 48kHz)
  private readonly delayBufL: Float32Array;
  private readonly delayBufR: Float32Array;
  private delayWriteIdx = 0;
  private delayLpL = 0;
  private delayLpR = 0;
  private delayLfoPhase = 0;

  // Chorus fixed circular buffers (up to 64ms @ 48kHz)
  private readonly chorusBufL: Float32Array;
  private readonly chorusBufR: Float32Array;
  private chorusWriteIdx = 0;
  private chorusPhase = 0;

  constructor(sampleRate: number, type: UniversalProcessorType = 'bypass', params?: Record<string, number>) {
    this.sampleRate = sampleRate;
    this.hpfL = new BiquadFilter(sampleRate);
    this.hpfR = new BiquadFilter(sampleRate);
    this.tiltL = new BiquadFilter(sampleRate);
    this.tiltR = new BiquadFilter(sampleRate);
    this.busEqLowL = new BiquadFilter(sampleRate);
    this.busEqLowR = new BiquadFilter(sampleRate);
    this.busEqHighL = new BiquadFilter(sampleRate);
    this.busEqHighR = new BiquadFilter(sampleRate);

    const maxLookahead = Math.ceil(sampleRate * 0.01) + 8;
    this.lookaheadBufL = new Float32Array(maxLookahead);
    this.lookaheadBufR = new Float32Array(maxLookahead);

    const srScale = Math.max(1, sampleRate / 44100);
    this.combBufL = UniversalDspProcessorInstance.COMB_LENGTHS_L.map(
      (n) => new Float32Array(Math.ceil(n * srScale) + 8)
    );
    this.combBufR = UniversalDspProcessorInstance.COMB_LENGTHS_R.map(
      (n) => new Float32Array(Math.ceil(n * srScale) + 8)
    );
    this.apBufL = UniversalDspProcessorInstance.AP_LENGTHS_L.map(
      (n) => new Float32Array(Math.ceil(n * srScale) + 8)
    );
    this.apBufR = UniversalDspProcessorInstance.AP_LENGTHS_R.map(
      (n) => new Float32Array(Math.ceil(n * srScale) + 8)
    );

    const maxDelaySamples = Math.ceil(sampleRate * 1.0) + 16;
    this.delayBufL = new Float32Array(maxDelaySamples);
    this.delayBufR = new Float32Array(maxDelaySamples);

    const maxChorusSamples = Math.ceil(sampleRate * 0.08) + 16;
    this.chorusBufL = new Float32Array(maxChorusSamples);
    this.chorusBufR = new Float32Array(maxChorusSamples);

    this.configure(type, params, false, true);
  }

  public configure(
    type: UniversalProcessorType,
    params?: Record<string, number>,
    bypassed = false,
    immediate = false
  ): void {
    const typeChanged = type !== this.type;
    this.type = type;
    this.bypassed = bypassed;

    const defaults = getDefaultParamsForProcessor(type);
    this.params = { ...defaults, ...(params ?? {}) };

    if (typeChanged) {
      this.reset();
    }

    if (type === 'soft-limiter') {
      const lookaheadMs = this.clampParam('lookaheadMs', 0, 5, 0);
      this.latencySamples = Math.round((lookaheadMs / 1000) * this.sampleRate);
    } else {
      this.latencySamples = 0;
    }

    if (type === 'hpf-80hz') {
      const hz = this.clampParam('cutoffHz', 30, 320, 80);
      this.hpfL.setParameters('highpass', hz, 0.707, 0, immediate || typeChanged);
      this.hpfR.setParameters('highpass', hz, 0.707, 0, immediate || typeChanged);
    } else if (type === 'warm-tilt') {
      const hz = this.clampParam('freqHz', 800, 6000, 2500);
      const db = this.clampParam('gainDb', -9, 9, -2.5);
      this.tiltL.setParameters('highshelf', hz, 0.707, db, immediate || typeChanged);
      this.tiltR.setParameters('highshelf', hz, 0.707, db, immediate || typeChanged);
    } else if (type === 'parametric-bus-eq') {
      const lowHz = this.clampParam('lowFreqHz', 45, 400, 110);
      const lowDb = this.clampParam('lowGainDb', -12, 12, 0);
      const highHz = this.clampParam('highFreqHz', 1500, 10000, 5000);
      const highDb = this.clampParam('highGainDb', -12, 12, 0);
      this.busEqLowL.setParameters('peaking', lowHz, 0.9, lowDb, immediate || typeChanged);
      this.busEqLowR.setParameters('peaking', lowHz, 0.9, lowDb, immediate || typeChanged);
      this.busEqHighL.setParameters('peaking', highHz, 0.9, highDb, immediate || typeChanged);
      this.busEqHighR.setParameters('peaking', highHz, 0.9, highDb, immediate || typeChanged);
    }
  }

  public getType(): UniversalProcessorType {
    return this.type;
  }

  public getLatencySamples(): number {
    return this.bypassed || this.type === 'bypass' ? 0 : this.latencySamples;
  }

  public reset(): void {
    this.hpfL.resetState();
    this.hpfR.resetState();
    this.tiltL.resetState();
    this.tiltR.resetState();
    this.busEqLowL.resetState();
    this.busEqLowR.resetState();
    this.busEqHighL.resetState();
    this.busEqHighR.resetState();
    this.compEnv = 0;
    this.lookaheadBufL.fill(0);
    this.lookaheadBufR.fill(0);
    this.lookaheadWriteIdx = 0;
    this.lookaheadGain = 1;

    for (let i = 0; i < 4; i++) {
      this.combBufL[i].fill(0);
      this.combBufR[i].fill(0);
      this.combIdxL[i] = 0;
      this.combIdxR[i] = 0;
      this.combLpL[i] = 0;
      this.combLpR[i] = 0;
    }
    for (let i = 0; i < 2; i++) {
      this.apBufL[i].fill(0);
      this.apBufR[i].fill(0);
      this.apIdxL[i] = 0;
      this.apIdxR[i] = 0;
    }

    this.delayBufL.fill(0);
    this.delayBufR.fill(0);
    this.delayWriteIdx = 0;
    this.delayLpL = 0;
    this.delayLpR = 0;
    this.delayLfoPhase = 0;

    this.chorusBufL.fill(0);
    this.chorusBufR.fill(0);
    this.chorusWriteIdx = 0;
    this.chorusPhase = 0;
  }

  private clampParam(key: string, min: number, max: number, fallback: number): number {
    const v = this.params[key];
    if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
    return Math.max(min, Math.min(max, v));
  }

  public processStereo(inL: number, inR: number, out: StereoSamplePair): void {
    if (this.bypassed || this.type === 'bypass') {
      out.left = inL;
      out.right = inR;
      return;
    }

    const mix = this.clampParam('mix', 0, 1, 1);
    let wetL = inL;
    let wetR = inR;
    let dryRefL = inL;
    let dryRefR = inR;

    switch (this.type) {
      case 'hpf-80hz': {
        wetL = this.hpfL.processSample(inL);
        wetR = this.hpfR.processSample(inR);
        break;
      }

      case 'warm-tilt': {
        wetL = this.tiltL.processSample(inL);
        wetR = this.tiltR.processSample(inR);
        break;
      }

      case 'soft-limiter': {
        const threshMult = this.clampParam('thresholdMult', 0.8, 4.0, 2.2);
        const drive = this.clampParam('drive', 0.5, 2.5, 1.0);
        const thresh = NOMINAL_0VU_INTERNAL * threshMult;

        if (this.latencySamples > 0) {
          const bufLen = this.lookaheadBufL.length;
          const xL = inL * drive;
          const xR = inR * drive;
          this.lookaheadBufL[this.lookaheadWriteIdx] = xL;
          this.lookaheadBufR[this.lookaheadWriteIdx] = xR;

          const peakAhead = Math.max(Math.abs(xL), Math.abs(xR), 1e-9);
          const desiredGain = peakAhead > thresh ? thresh / peakAhead : 1;
          const coeff = desiredGain < this.lookaheadGain ? 0.25 : 0.004;
          this.lookaheadGain += (desiredGain - this.lookaheadGain) * coeff;

          let readIdx = this.lookaheadWriteIdx - this.latencySamples;
          if (readIdx < 0) readIdx += bufLen;
          const delayedL = this.lookaheadBufL[readIdx];
          const delayedR = this.lookaheadBufR[readIdx];
          this.lookaheadWriteIdx = (this.lookaheadWriteIdx + 1) % bufLen;

          dryRefL = delayedL / drive;
          dryRefR = delayedR / drive;
          wetL = delayedL * this.lookaheadGain;
          wetR = delayedR * this.lookaheadGain;
        } else {
          const limitSample = (s: number) => {
            const x = s * drive;
            if (Math.abs(x) <= thresh) return x;
            return Math.sign(x) * (thresh + thresh * 0.5 * Math.tanh((Math.abs(x) - thresh) / thresh));
          };
          wetL = limitSample(inL);
          wetR = limitSample(inR);
        }
        break;
      }

      case 'opto-compressor': {
        const threshDb = this.clampParam('thresholdDb', -28, 6, -10);
        const ratio = this.clampParam('ratio', 1.5, 10, 4);
        const attackMs = this.clampParam('attackMs', 5, 80, 16);
        const releaseMs = this.clampParam('releaseMs', 40, 450, 160);
        const makeupDb = this.clampParam('makeupDb', -6, 12, 2);

        const level = Math.max(Math.abs(inL), Math.abs(inR), 1e-7);
        const atkCoeff = 1 - Math.exp(-1 / ((attackMs / 1000) * this.sampleRate));
        const relCoeff = 1 - Math.exp(-1 / ((releaseMs / 1000) * this.sampleRate));
        const coeff = level > this.compEnv ? atkCoeff : relCoeff;
        this.compEnv += (level - this.compEnv) * coeff;

        const envDb = 20 * Math.log10(Math.max(this.compEnv, 1e-7) / NOMINAL_0VU_INTERNAL);
        let gainReductionDb = 0;
        if (envDb > threshDb) {
          gainReductionDb = (envDb - threshDb) * (1 - 1 / ratio);
        }
        const totalGain = Math.pow(10, (makeupDb - gainReductionDb) / 20);
        wetL = inL * totalGain;
        wetR = inR * totalGain;
        break;
      }

      case 'tape-saturator': {
        const drive = this.clampParam('drive', 0.5, 6.0, 2.2);
        const asym = this.clampParam('biasColor', -1, 1, 0.25);
        const outDb = this.clampParam('outputDb', -12, 6, 0);
        const trim = Math.pow(10, outDb / 20);
        const ref = NOMINAL_0VU_INTERNAL * 2.0;

        const sat = (x: number) => {
          const norm = (x / ref) * drive;
          const biased = norm + asym * 0.14 * norm * norm;
          const shaped = Math.tanh(biased);
          return (shaped / Math.max(1, Math.pow(drive, 0.55))) * ref * trim;
        };
        wetL = sat(inL);
        wetR = sat(inR);
        break;
      }

      case 'spring-reverb': {
        const decay = this.clampParam('decay', 0.15, 0.92, 0.62);
        const damp = this.clampParam('damping', 0.1, 0.9, 0.45);
        const width = this.clampParam('width', 0, 1, 0.85);
        const monoIn = (inL + inR) * 0.5;
        const fbBase = 0.62 + decay * 0.31;

        let sumL = 0;
        let sumR = 0;
        for (let c = 0; c < 4; c++) {
          const bufL = this.combBufL[c];
          const idxL = this.combIdxL[c];
          const yL = bufL[idxL];
          this.combLpL[c] = yL * (1 - damp) + this.combLpL[c] * damp;
          bufL[idxL] = monoIn + this.combLpL[c] * fbBase;
          this.combIdxL[c] = idxL + 1 >= bufL.length ? 0 : idxL + 1;
          sumL += yL;

          const bufR = this.combBufR[c];
          const idxR = this.combIdxR[c];
          const yR = bufR[idxR];
          this.combLpR[c] = yR * (1 - damp) + this.combLpR[c] * damp;
          bufR[idxR] = monoIn + this.combLpR[c] * fbBase;
          this.combIdxR[c] = idxR + 1 >= bufR.length ? 0 : idxR + 1;
          sumR += yR;
        }

        let diffL = sumL * 0.25;
        let diffR = sumR * 0.25;
        const apG = 0.5;
        for (let a = 0; a < 2; a++) {
          const bL = this.apBufL[a];
          const iL = this.apIdxL[a];
          const dL = bL[iL];
          bL[iL] = diffL + apG * dL;
          diffL = dL - apG * bL[iL];
          this.apIdxL[a] = iL + 1 >= bL.length ? 0 : iL + 1;

          const bR = this.apBufR[a];
          const iR = this.apIdxR[a];
          const dR = bR[iR];
          bR[iR] = diffR + apG * dR;
          diffR = dR - apG * bR[iR];
          this.apIdxR[a] = iR + 1 >= bR.length ? 0 : iR + 1;
        }

        const mid = (diffL + diffR) * 0.5;
        const side = (diffL - diffR) * 0.5 * width;
        wetL = mid + side;
        wetR = mid - side;
        break;
      }

      case 'bbd-delay': {
        const timeMs = this.clampParam('timeMs', 20, 750, 240);
        const feedback = this.clampParam('feedback', 0, 0.85, 0.42);
        const toneHz = this.clampParam('toneHz', 600, 8000, 2800);

        const len = this.delayBufL.length;
        this.delayLfoPhase += (2 * Math.PI * 0.6) / this.sampleRate;
        if (this.delayLfoPhase > 2 * Math.PI) this.delayLfoPhase -= 2 * Math.PI;
        const modSamples = Math.sin(this.delayLfoPhase) * (this.sampleRate * 0.0004);
        const delaySamples = Math.max(1, Math.min(len - 4, (timeMs / 1000) * this.sampleRate + modSamples));

        let readPos = this.delayWriteIdx - delaySamples;
        if (readPos < 0) readPos += len;
        const r0 = Math.floor(readPos) % len;
        const r1 = (r0 + 1) % len;
        const frac = readPos - Math.floor(readPos);

        const delayedL = this.delayBufL[r0] + (this.delayBufL[r1] - this.delayBufL[r0]) * frac;
        const delayedR = this.delayBufR[r0] + (this.delayBufR[r1] - this.delayBufR[r0]) * frac;

        const lpAlpha = Math.min(0.98, (2 * Math.PI * toneHz) / (this.sampleRate + 2 * Math.PI * toneHz));
        this.delayLpL += (delayedL - this.delayLpL) * lpAlpha;
        this.delayLpR += (delayedR - this.delayLpR) * lpAlpha;

        const fbLimit = NOMINAL_0VU_INTERNAL * 3.0;
        const fbL = fbLimit * Math.tanh((inL + this.delayLpL * feedback) / fbLimit);
        const fbR = fbLimit * Math.tanh((inR + this.delayLpR * feedback) / fbLimit);

        this.delayBufL[this.delayWriteIdx] = fbL;
        this.delayBufR[this.delayWriteIdx] = fbR;
        this.delayWriteIdx = (this.delayWriteIdx + 1) % len;

        wetL = this.delayLpL;
        wetR = this.delayLpR;
        break;
      }

      case 'stereo-chorus': {
        const rateHz = this.clampParam('rateHz', 0.15, 4.5, 0.85);
        const depthMs = this.clampParam('depthMs', 0.5, 7.0, 2.8);

        const len = this.chorusBufL.length;
        this.chorusBufL[this.chorusWriteIdx] = inL;
        this.chorusBufR[this.chorusWriteIdx] = inR;

        this.chorusPhase += (2 * Math.PI * rateHz) / this.sampleRate;
        if (this.chorusPhase > 2 * Math.PI) this.chorusPhase -= 2 * Math.PI;

        const baseDelay = (8.0 / 1000) * this.sampleRate;
        const depthSamp = (depthMs / 1000) * this.sampleRate;

        const dL = baseDelay + depthSamp * (0.5 + 0.5 * Math.sin(this.chorusPhase));
        const dR = baseDelay + depthSamp * (0.5 + 0.5 * Math.cos(this.chorusPhase));

        const readInterp = (buf: Float32Array, delay: number) => {
          let rp = this.chorusWriteIdx - delay;
          while (rp < 0) rp += len;
          const idx0 = Math.floor(rp) % len;
          const idx1 = (idx0 + 1) % len;
          const f = rp - Math.floor(rp);
          return buf[idx0] + (buf[idx1] - buf[idx0]) * f;
        };

        wetL = readInterp(this.chorusBufL, dL);
        wetR = readInterp(this.chorusBufR, dR);
        this.chorusWriteIdx = (this.chorusWriteIdx + 1) % len;
        break;
      }

      case 'parametric-bus-eq': {
        wetL = this.busEqHighL.processSample(this.busEqLowL.processSample(inL));
        wetR = this.busEqHighR.processSample(this.busEqLowR.processSample(inR));
        break;
      }
    }

    out.left = dryRefL * (1 - mix) + wetL * mix;
    out.right = dryRefR * (1 - mix) + wetR * mix;
  }
}

let builtinRegistered = false;

export function ensureBuiltinUniversalProcessorsRegistered(): void {
  if (builtinRegistered) return;
  builtinRegistered = true;
  for (const descriptor of UNIVERSAL_PROCESSOR_CATALOG) {
    if (!universalProcessorRegistry.has(descriptor.type)) {
      universalProcessorRegistry.register({
        descriptor,
        createInstance: (sampleRate, params) =>
          new UniversalDspProcessorInstance(sampleRate, descriptor.type, params),
      });
    }
  }
}

// Register all built-in universal catalog processors into the decoupled registry
ensureBuiltinUniversalProcessorsRegistered();
