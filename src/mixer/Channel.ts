import { BaxandallEq144 } from '../dsp/equalizers/BaxandallEq144';
import type { ChannelEqualizer } from '../dsp/equalizers/ChannelEqualizer';
import { ParametricEq244 } from '../dsp/equalizers/ParametricEq244';
import { BiquadFilter } from '../dsp/filters/BiquadFilter';
import { NOMINAL_0VU_INTERNAL, TascamPreamp } from '../dsp/preamps/TascamPreamp';
import type { EqualizerHardwareConfig, PreampHardwareConfig } from '../machines/MachineHardwareConfig';
import { UniversalRoutingEngine } from '../routing/UniversalRoutingEngine';
import { ChannelMixerState } from '../session/Session';

export type AccessInsertType = 'bypass' | 'hpf-80hz' | 'soft-limiter' | 'warm-tilt';

export interface ChannelProcessOutput {
  preStageSample: number; // Post-Preamp + Access Send/Return
  preFaderPreInsert: number; // Post-Preamp before channel insert points
  postFaderPreInsert: number; // Post-Fader scaled clean preamp signal before channel inserts
  postEqFaderSample: number; // Post-EQ + Input Fader + post-fader inserts
  postEqSample: number; // Post-EQ pre-fader tap (post inserts)
  busL: number;
  busR: number;
  directToTrack: number;
  auxL: number;
  auxR: number;
}

const CHANNEL_ZERO_OUTPUT: ChannelProcessOutput = {
  preStageSample: 0,
  preFaderPreInsert: 0,
  postFaderPreInsert: 0,
  postEqFaderSample: 0,
  postEqSample: 0,
  busL: 0,
  busR: 0,
  directToTrack: 0,
  auxL: 0,
  auxR: 0,
};

interface CachedChannelPointIds {
  prePreamp: string;
  postPreamp: string;
  preEq: string;
  postEq: string;
  preFader: string;
  postFader: string;
  preRecordBus: string;
}

function makeChannelPointIds(chNum: number): CachedChannelPointIds {
  return {
    prePreamp: `ch-${chNum}:pre-preamp`,
    postPreamp: `ch-${chNum}:post-preamp`,
    preEq: `ch-${chNum}:pre-eq`,
    postEq: `ch-${chNum}:post-eq`,
    preFader: `ch-${chNum}:pre-fader`,
    postFader: `ch-${chNum}:post-fader`,
    preRecordBus: `ch-${chNum}:pre-record-bus`,
  };
}

/**
 * Complete Portastudio Channel Strip DSP + Universal Insertion Hooks:
 *   Input (MIC/LINE | OFF | TAPE)
 *     -> [Insert: pre-preamp]
 *     -> Preamp + Trim
 *     -> [Insert: post-preamp / Access Send/Return]
 *     -> [Insert: pre-eq] -> Parametric (244) or Baxandall Shelving (144) EQ -> [Insert: post-eq]
 *     -> [Insert: pre-fader] -> Input Fader -> [Insert: post-fader]
 *     -> PAN -> BUS L / BUS R | [Insert: pre-record-bus] -> Direct Track
 */
export class MixerChannel {
  public readonly preamp: TascamPreamp;
  public readonly eq: ChannelEqualizer;
  private readonly insertHpf: BiquadFilter;
  private readonly insertTilt: BiquadFilter;
  private readonly auxFormat: 'mono' | 'stereo';
  private readonly pointIdsByChNum: Record<number, CachedChannelPointIds> = {};
  private readonly outputScratch: ChannelProcessOutput = { ...CHANNEL_ZERO_OUTPUT };

  private insertType: AccessInsertType = 'bypass';
  private state: ChannelMixerState;

  private smoothedFader = 0.7;
  private smoothedPan = 0;
  private smoothedAuxGain = 0;
  private smoothedAuxPan = 0;

  constructor(
    sampleRate: number,
    initialState: ChannelMixerState,
    hardware?: {
      preamp?: PreampHardwareConfig;
      equalizer?: EqualizerHardwareConfig;
      auxFormat?: 'mono' | 'stereo';
    }
  ) {
    this.preamp = new TascamPreamp(sampleRate, hardware?.preamp);
    this.eq =
      hardware?.equalizer?.topology === 'two-band-shelving'
        ? new BaxandallEq144(sampleRate, hardware.equalizer)
        : new ParametricEq244(sampleRate, hardware?.equalizer);
    this.auxFormat = hardware?.auxFormat ?? 'stereo';
    this.insertHpf = new BiquadFilter(sampleRate);
    this.insertTilt = new BiquadFilter(sampleRate);

    this.insertHpf.setParameters('highpass', 80, 0.707, 0, true);
    this.insertTilt.setParameters('highshelf', 2500, 0.707, -2.5, true);

    for (let ch = 1; ch <= 4; ch++) {
      this.pointIdsByChNum[ch] = makeChannelPointIds(ch);
    }

    this.state = { ...initialState };
    this.applyState(initialState, true);
  }

  public setAccessInsert(type: AccessInsertType): void {
    this.insertType = type;
  }

  public getAccessInsert(): AccessInsertType {
    return this.insertType;
  }

  public applyState(next: ChannelMixerState, immediate = false): void {
    this.state = { ...next };
    this.preamp.setTrimDb(next.trimDb, immediate);
    this.eq.update(
      next.eqLowMidFreqHz,
      next.eqLowMidGainDb,
      next.eqMidHighFreqHz,
      next.eqMidHighGainDb,
      immediate
    );
    if (immediate) {
      this.smoothedFader = next.fader;
      this.smoothedPan = next.pan;
      this.smoothedAuxGain = next.auxGain;
      this.smoothedAuxPan = next.auxPan;
    }
  }

  public getState(): ChannelMixerState {
    return this.state;
  }

  public reset(): void {
    this.preamp.reset();
    this.eq.reset();
    this.insertHpf.resetState();
    this.insertTilt.resetState();
  }

  private processLegacyAccessInsert(x: number): number {
    switch (this.insertType) {
      case 'bypass':
        return x;
      case 'hpf-80hz':
        return this.insertHpf.processSample(x);
      case 'warm-tilt':
        return this.insertTilt.processSample(x);
      case 'soft-limiter': {
        const thresh = NOMINAL_0VU_INTERNAL * 2.2;
        if (Math.abs(x) <= thresh) return x;
        return Math.sign(x) * (thresh + thresh * 0.5 * Math.tanh((Math.abs(x) - thresh) / thresh));
      }
    }
  }

  private getPointIds(chNum: number): CachedChannelPointIds {
    let ids = this.pointIdsByChNum[chNum];
    if (!ids) {
      ids = makeChannelPointIds(chNum);
      this.pointIdsByChNum[chNum] = ids;
    }
    return ids;
  }

  public processSample(
    rawInput: number,
    routingEngine?: UniversalRoutingEngine,
    channelNumber?: number
  ): ChannelProcessOutput {
    if (this.state.inputSelect === 'off') {
      return CHANNEL_ZERO_OUTPUT;
    }

    const chNum = channelNumber ?? this.state.id;
    const ids = routingEngine ? this.getPointIds(chNum) : null;
    const prePreampSig =
      routingEngine && ids ? routingEngine.processMonoInsertionPoint(ids.prePreamp, rawInput) : rawInput;

    // In TAPE mode, tape output enters post-Trim at nominal 0 VU; Trim operates exclusively on MIC/LINE
    const preamped = this.preamp.processSample(prePreampSig, this.state.inputSelect === 'mic-line');

    const postAccess =
      routingEngine && ids
        ? routingEngine.processMonoInsertionPoint(ids.postPreamp, preamped)
        : this.processLegacyAccessInsert(preamped);

    const preEqSig =
      routingEngine && ids ? routingEngine.processMonoInsertionPoint(ids.preEq, postAccess) : postAccess;

    const eqOut = this.eq.processSample(preEqSig);

    const postEqSig =
      routingEngine && ids ? routingEngine.processMonoInsertionPoint(ids.postEq, eqOut) : eqOut;

    const preFaderSig =
      routingEngine && ids ? routingEngine.processMonoInsertionPoint(ids.preFader, postEqSig) : postEqSig;

    this.smoothedFader += (this.state.fader - this.smoothedFader) * 0.015;
    this.smoothedPan += (this.state.pan - this.smoothedPan) * 0.015;
    this.smoothedAuxGain += (this.state.auxGain - this.smoothedAuxGain) * 0.015;
    this.smoothedAuxPan += (this.state.auxPan - this.smoothedAuxPan) * 0.015;

    const faderGain = this.smoothedFader <= 0.005 ? 0 : Math.pow(this.smoothedFader / 0.7, 1.8);
    const faderRawOut = preFaderSig * faderGain;
    const postFaderPreInsert = preamped * faderGain;

    const postFader =
      routingEngine && ids ? routingEngine.processMonoInsertionPoint(ids.postFader, faderRawOut) : faderRawOut;

    // Equal-power stereo pan into BUS L / BUS R
    const panAngle = ((this.smoothedPan + 1) * Math.PI) / 4;
    const busL = postFader * Math.cos(panAngle);
    const busR = postFader * Math.sin(panAngle);

    // AUX Send (Stereo on 244, Mono on 144; PRE takes before EQ & Fader, POST takes after EQ & Fader)
    let auxL = 0;
    let auxR = 0;
    if (this.state.auxMode !== 'off' && this.smoothedAuxGain > 0.001) {
      const auxSrc = this.state.auxMode === 'pre' ? postAccess : postFader;
      const auxAmp = auxSrc * this.smoothedAuxGain;
      if (this.auxFormat === 'mono') {
        auxL = auxAmp;
        auxR = auxAmp;
      } else {
        const auxAngle = ((this.smoothedAuxPan + 1) * Math.PI) / 4;
        auxL = auxAmp * Math.cos(auxAngle);
        auxR = auxAmp * Math.sin(auxAngle);
      }
    }

    const directToTrack =
      routingEngine && ids
        ? routingEngine.processMonoInsertionPoint(ids.preRecordBus, postFader)
        : postFader;

    const out = this.outputScratch;
    out.preStageSample = postAccess;
    out.preFaderPreInsert = preamped;
    out.postFaderPreInsert = postFaderPreInsert;
    out.postEqFaderSample = postFader;
    out.postEqSample = preFaderSig;
    out.busL = busL;
    out.busR = busR;
    out.directToTrack = directToTrack;
    out.auxL = auxL;
    out.auxR = auxR;
    return out;
  }
}
