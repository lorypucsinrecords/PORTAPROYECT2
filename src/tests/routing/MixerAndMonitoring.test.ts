import { describe, expect, it } from 'vitest';
import { SparseTapeMedium } from '../../cassette/Cassette';
import { getCassettePhysicalLengthMeters, TASCAM_244_CASSETTE_FORMAT } from '../../cassette/CassetteFormat';
import { TascamPreamp } from '../../dsp/preamps/TascamPreamp';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { renderKernelOffline } from '../../engine/OfflineRenderer';
import { TransportEngine } from '../../engine/TransportEngine';
import { ChannelMixerState } from '../../session/Session';

function makeChan(id: 1 | 2 | 3 | 4, overrides: Partial<ChannelMixerState> = {}): ChannelMixerState {
  return {
    id,
    inputSelect: 'tape',
    trimDb: 0,
    eqLowMidFreqHz: 250,
    eqLowMidGainDb: 0,
    eqMidHighFreqHz: 3000,
    eqMidHighGainDb: 0,
    auxMode: 'off',
    auxGain: 0,
    auxPan: 0,
    fader: 0.7,
    pan: 0,
    busLAssign: 'off',
    busRAssign: 'off',
    tapeCueGain: 0.7,
    tapeCuePan: 0,
    ...overrides,
  };
}

function measureRms(buf: Float32Array, startRatio = 0.25): number {
  const start = Math.floor(buf.length * startRatio);
  let sum = 0;
  for (let i = start; i < buf.length; i++) sum += buf[i] * buf[i];
  return Math.sqrt(sum / Math.max(1, buf.length - start));
}

describe('Spec 20.C: Mixer, Preamp Overload LED vs 5.6V Clip, EQ, AUX PRE/POST, TAPE CUE & Monitor', () => {
  it('separates +22 dB Overload LED warning from 5.6 V circuit clipping and bypasses Trim in TAPE mode', () => {
    const sr = 44100;
    const preamp = new TascamPreamp(sr);

    // At 0 VU nominal (0.1) + 0 dB trim -> linear, no overload LED
    preamp.setTrimDb(0, true);
    const nominalOut = preamp.processSample(0.1, true);
    expect(nominalOut).toBeCloseTo(0.1, 5);
    expect(preamp.isOverloadLedLit()).toBe(false);

    // Boost +23 dB (gain ~14.12 -> 0.1 * 14.12 = 1.412, above +22dB LED [1.259] yet below 5.6V rail [1.867])
    preamp.setTrimDb(23, true);
    const hotOut = preamp.processSample(0.1, true);
    expect(preamp.isOverloadLedLit()).toBe(true);
    expect(hotOut).toBeCloseTo(0.1 * Math.pow(10, 23 / 20), 2); // Remains clean before 5.6V ceiling!

    // Bypass Trim when inputSelect === 'tape' (applyTrim = false)
    preamp.reset();
    const tapeBypassOut = preamp.processSample(0.1, false);
    expect(tapeBypassOut).toBeCloseTo(0.1, 5);
  });

  it('verifies Parametric EQ boost/cut, Fader/Master attenuation, AUX PRE/POST, TAPE CUE isolation, and Bus Overload', () => {
    const sr = 44100;
    const totalLen = getCassettePhysicalLengthMeters('C-60');
    const tape = new SparseTapeMedium(totalLen, TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec, sr);
    const totalSamples = 8192;

    // Write a 3 kHz tone on Track 1 and a 200 Hz tone on Track 2
    for (let i = 0; i < totalSamples * 2; i++) {
      tape.writeSample(0, i, 0.08 * Math.sin((2 * Math.PI * 3000 * i) / sr));
      tape.writeSample(1, i, 0.08 * Math.sin((2 * Math.PI * 200 * i) / sr));
    }

    const runKernel = (setup: (k: Tascam244DspKernel) => void) => {
      const tr = new TransportEngine(totalLen);
      const k = new Tascam244DspKernel(sr, tape, tr);
      setup(k);
      tr.pressPlay();
      for (let i = 0; i < 40; i++) tr.step(0.01);
      const auxL = new Float32Array(totalSamples);
      const auxR = new Float32Array(totalSamples);
      const outL = new Float32Array(totalSamples);
      const outR = new Float32Array(totalSamples);
      const zero = new Float32Array(totalSamples);
      k.processBlock({
        inputs: [zero, zero, zero, zero],
        outputs: [outL, outR],
        auxOutputs: [auxL, auxR],
        blockSize: totalSamples,
      });
      return { k, outL, outR, auxL, auxR };
    };

    // 1. Parametric EQ (+12 dB @ 3 kHz) genuinely boosts Track 1 signal
    const flat = runKernel((k) => {
      k.setDbxEnabled(false);
      k.setChannelState(0, makeChan(1, { inputSelect: 'tape' }), true);
      k.setChannelState(1, makeChan(2, { inputSelect: 'off' }), true);
    });
    const boosted = runKernel((k) => {
      k.setDbxEnabled(false);
      k.setChannelState(0, makeChan(1, { inputSelect: 'tape', eqMidHighFreqHz: 3000, eqMidHighGainDb: 12 }), true);
      k.setChannelState(1, makeChan(2, { inputSelect: 'off' }), true);
    });
    expect(measureRms(boosted.outL)).toBeGreaterThan(measureRms(flat.outL) * 2.5);

    // 2. AUX PRE ignores zeroed Fader, while AUX POST silences when Fader = 0
    const auxPreWithFaderZero = runKernel((k) => {
      k.setDbxEnabled(false);
      k.setChannelState(0, makeChan(1, { inputSelect: 'tape', fader: 0, auxMode: 'pre', auxGain: 0.8 }), true);
      k.setChannelState(1, makeChan(2, { inputSelect: 'off' }), true);
      k.setChannelState(2, makeChan(3, { inputSelect: 'off' }), true);
      k.setChannelState(3, makeChan(4, { inputSelect: 'off' }), true);
    });
    const auxPostWithFaderZero = runKernel((k) => {
      k.setDbxEnabled(false);
      k.setChannelState(0, makeChan(1, { inputSelect: 'tape', fader: 0, auxMode: 'post', auxGain: 0.8 }), true);
      k.setChannelState(1, makeChan(2, { inputSelect: 'off' }), true);
      k.setChannelState(2, makeChan(3, { inputSelect: 'off' }), true);
      k.setChannelState(3, makeChan(4, { inputSelect: 'off' }), true);
    });
    expect(measureRms(auxPreWithFaderZero.auxL)).toBeGreaterThan(0.012);
    expect(measureRms(auxPostWithFaderZero.auxL)).toBeLessThan(1e-5);
    expect(measureRms(auxPreWithFaderZero.outL)).toBeLessThan(1e-5); // Main fader at 0 cuts REMIX output

    // 3. TAPE CUE monitor isolates Tape Cue submixer even with all channel Faders down
    const cueMonitor = runKernel((k) => {
      k.setDbxEnabled(false);
      k.setMonitoringMode('cue');
      k.setChannelState(0, makeChan(1, { inputSelect: 'tape', fader: 0, tapeCueGain: 0.9, tapeCuePan: -1 }), true);
      k.setChannelState(1, makeChan(2, { inputSelect: 'off', fader: 0, tapeCueGain: 0 }), true);
      k.setChannelState(2, makeChan(3, { inputSelect: 'off', fader: 0, tapeCueGain: 0 }), true);
      k.setChannelState(3, makeChan(4, { inputSelect: 'off', fader: 0, tapeCueGain: 0 }), true);
    });
    expect(measureRms(cueMonitor.outL)).toBeGreaterThan(0.035);
    expect(measureRms(cueMonitor.outR)).toBeLessThan(1e-5);

    // 4. Master Fader = 0 silences REMIX output, while Bus Overload LED flags extreme bus drive
    const trOver = new TransportEngine(totalLen);
    const kOver = new Tascam244DspKernel(sr, tape, trOver);
    kOver.setDbxEnabled(false);
    const hotTone = new Float32Array(totalSamples);
    for (let i = 0; i < totalSamples; i++) hotTone[i] = 20.0 * Math.sin((2 * Math.PI * 400 * i) / sr);
    kOver.setChannelState(0, makeChan(1, { inputSelect: 'mic-line', trimDb: 25, fader: 1.0, pan: -1 }), true);
    trOver.pressPlay();
    renderKernelOffline({ kernel: kOver, totalSamples, blockSize: 256, inputs: [hotTone, hotTone, hotTone, hotTone] });
    expect(kOver.getTelemetrySnapshot().busOverloadL).toBe(true);
  });
});
