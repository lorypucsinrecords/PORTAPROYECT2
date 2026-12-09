/**
 * Synthesizes an authentic 4-track vintage 1982 analog demo cassette session
 * at the given sampleRate so the Portastudio plays rich music immediately.
 * Progression: Am7 -> D9 -> Fmaj7 -> E7 (8 bars @ 120 BPM = 16.0 seconds).
 */
export function generateDemoFourTrackSession(sampleRate: number): [Float32Array, Float32Array, Float32Array, Float32Array] {
  const bpm = 114;
  const beatSec = 60 / bpm;
  const barSec = beatSec * 4;
  const numBars = 8;
  const duration = barSec * numBars;
  const totalSamples = Math.floor(duration * sampleRate);

  const track1 = new Float32Array(totalSamples); // Analog Drum Machine
  const track2 = new Float32Array(totalSamples); // Electric / Analog Bass
  const track3 = new Float32Array(totalSamples); // Warm Vintage Rhodes Chords
  const track4 = new Float32Array(totalSamples); // Analog Mono Synth / Guitar Lead

  // Deterministic pseudo-random for crisp hi-hat / snare noise
  let seed = 19820424;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };

  // Helper to add a grain/hit at a time offset
  const addDrumKick = (timeSec: number, amp: number) => {
    const start = Math.floor(timeSec * sampleRate);
    const len = Math.floor(0.26 * sampleRate);
    for (let i = 0; i < len && start + i < totalSamples; i++) {
      const t = i / sampleRate;
      const freq = 135 * Math.exp(-t * 26) + 46;
      const env = Math.exp(-t * 14);
      const click = Math.exp(-t * 140) * 0.35;
      const sample = (Math.sin(2 * Math.PI * freq * t) + click) * env * amp;
      track1[start + i] += Math.tanh(sample * 1.15);
    }
  };

  const addDrumSnare = (timeSec: number, amp: number) => {
    const start = Math.floor(timeSec * sampleRate);
    const len = Math.floor(0.22 * sampleRate);
    let lp = 0;
    for (let i = 0; i < len && start + i < totalSamples; i++) {
      const t = i / sampleRate;
      const body = Math.sin(2 * Math.PI * (185 * Math.exp(-t * 12) + 120) * t) * Math.exp(-t * 20);
      const rawNoise = rand();
      lp = lp * 0.45 + rawNoise * 0.55;
      const wires = (rawNoise - lp * 0.5) * Math.exp(-t * 16);
      track1[start + i] += (body * 0.55 + wires * 0.7) * amp;
    }
  };

  const addHiHat = (timeSec: number, open: boolean, amp: number) => {
    const start = Math.floor(timeSec * sampleRate);
    const len = Math.floor((open ? 0.24 : 0.065) * sampleRate);
    let prev = 0;
    for (let i = 0; i < len && start + i < totalSamples; i++) {
      const t = i / sampleRate;
      const n = rand();
      const hp = n - prev * 0.92;
      prev = n;
      const metallic = Math.sin(2 * Math.PI * 3420 * t) * 0.2 + Math.sin(2 * Math.PI * 5180 * t) * 0.2;
      const env = Math.exp(-t * (open ? 11 : 48));
      track1[start + i] += (hp * 0.8 + metallic) * env * amp;
    }
  };

  // Track 1: 8 bars of crisp 1982 analog drum pattern
  const sixteenth = beatSec / 4;
  const totalSixteenths = numBars * 16;
  for (let s = 0; s < totalSixteenths; s++) {
    const t = s * sixteenth;
    const step = s % 16;
    const bar = Math.floor(s / 16);

    // Kick
    if (step === 0 || step === 7 || step === 10 || (bar % 2 === 1 && step === 14)) {
      addDrumKick(t, step === 0 ? 0.82 : 0.68);
    }
    // Snare
    if (step === 4 || step === 12 || (bar === 7 && (step === 14 || step === 15))) {
      addDrumSnare(t, step === 4 || step === 12 ? 0.65 : 0.42);
    }
    // Hi-hats
    if (step % 2 === 0) {
      const isOpen = step === 14 && bar % 2 === 0;
      addHiHat(t, isOpen, step % 4 === 0 ? 0.34 : 0.2);
    } else if (step === 11 || step === 15) {
      addHiHat(t, false, 0.14);
    }
  }

  // Chord progression: Am7 | D9 | Fmaj7 | E7 (repeats twice for 8 bars)
  const midiToFreq = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

  // Track 2: Warm electric bass notes
  const bassPattern: Array<{ step: number; midi: number; durSteps: number; vel: number }> = [
    // Bar 0 (Am)
    { step: 0, midi: 45, durSteps: 3, vel: 0.75 },
    { step: 6, midi: 45, durSteps: 1.5, vel: 0.58 },
    { step: 8, midi: 48, durSteps: 2, vel: 0.65 },
    { step: 10, midi: 52, durSteps: 3, vel: 0.7 },
    { step: 14, midi: 50, durSteps: 1.5, vel: 0.55 },
    // Bar 1 (D)
    { step: 16, midi: 38, durSteps: 3, vel: 0.78 },
    { step: 22, midi: 45, durSteps: 1.5, vel: 0.6 },
    { step: 24, midi: 48, durSteps: 2, vel: 0.66 },
    { step: 26, midi: 50, durSteps: 3, vel: 0.72 },
    { step: 30, midi: 45, durSteps: 1.5, vel: 0.58 },
    // Bar 2 (Fmaj7)
    { step: 32, midi: 41, durSteps: 3, vel: 0.75 },
    { step: 38, midi: 41, durSteps: 1.5, vel: 0.58 },
    { step: 40, midi: 45, durSteps: 2, vel: 0.65 },
    { step: 42, midi: 48, durSteps: 3, vel: 0.7 },
    { step: 46, midi: 45, durSteps: 1.5, vel: 0.55 },
    // Bar 3 (E7)
    { step: 48, midi: 40, durSteps: 3, vel: 0.78 },
    { step: 54, midi: 40, durSteps: 1.5, vel: 0.6 },
    { step: 56, midi: 44, durSteps: 2, vel: 0.66 },
    { step: 58, midi: 47, durSteps: 3, vel: 0.72 },
    { step: 62, midi: 43, durSteps: 1.5, vel: 0.62 },
  ];

  for (let rep = 0; rep < 2; rep++) {
    const stepOffset = rep * 64;
    for (const note of bassPattern) {
      const start = Math.floor((note.step + stepOffset) * sixteenth * sampleRate);
      const len = Math.floor(note.durSteps * sixteenth * sampleRate);
      const f = midiToFreq(note.midi);
      for (let i = 0; i < len && start + i < totalSamples; i++) {
        const t = i / sampleRate;
        const attack = Math.min(1, t / 0.008);
        const release = i > len - sampleRate * 0.03 ? Math.max(0, (len - i) / (sampleRate * 0.03)) : 1;
        const env = attack * release * Math.exp(-t * 2.2);
        const harmEnv = Math.exp(-t * 8);
        const tone =
          Math.sin(2 * Math.PI * f * t) * 0.75 +
          Math.sin(2 * Math.PI * f * 2 * t) * (0.3 + 0.25 * harmEnv) +
          Math.sin(2 * Math.PI * f * 3 * t) * 0.14 * harmEnv;
        track2[start + i] += Math.tanh(tone * 1.1) * env * note.vel;
      }
    }
  }

  // Track 3: Warm Vintage Electric Piano (Rhodes-like additive tines + tremolo)
  const chords: Array<{ step: number; notes: number[]; durSteps: number; vel: number }> = [
    { step: 0, notes: [57, 60, 64, 67], durSteps: 10, vel: 0.34 }, // Am7
    { step: 11, notes: [57, 60, 64, 67], durSteps: 4.5, vel: 0.24 },
    { step: 16, notes: [54, 60, 64, 69], durSteps: 10, vel: 0.34 }, // D9
    { step: 27, notes: [54, 60, 64, 69], durSteps: 4.5, vel: 0.24 },
    { step: 32, notes: [53, 57, 60, 64], durSteps: 10, vel: 0.34 }, // Fmaj7
    { step: 43, notes: [53, 57, 60, 64], durSteps: 4.5, vel: 0.24 },
    { step: 48, notes: [52, 56, 59, 62], durSteps: 10, vel: 0.34 }, // E7
    { step: 59, notes: [52, 56, 59, 62], durSteps: 4.5, vel: 0.24 },
  ];

  for (let rep = 0; rep < 2; rep++) {
    const stepOffset = rep * 64;
    for (const chord of chords) {
      const start = Math.floor((chord.step + stepOffset) * sixteenth * sampleRate);
      const len = Math.floor(chord.durSteps * sixteenth * sampleRate);
      for (const midi of chord.notes) {
        const f = midiToFreq(midi);
        for (let i = 0; i < len && start + i < totalSamples; i++) {
          const t = i / sampleRate;
          const attack = Math.min(1, t / 0.012);
          const release = i > len - sampleRate * 0.06 ? Math.max(0, (len - i) / (sampleRate * 0.06)) : 1;
          const env = attack * release * Math.exp(-t * 1.35);
          const tine = Math.sin(2 * Math.PI * f * 7 * t) * Math.exp(-t * 28) * 0.14;
          const body = Math.sin(2 * Math.PI * f * t) * 0.8 + Math.sin(2 * Math.PI * f * 2 * t) * 0.18;
          const trem = 0.86 + 0.14 * Math.sin(2 * Math.PI * 3.8 * t);
          track3[start + i] += (body + tine) * env * trem * chord.vel;
        }
      }
    }
  }

  // Track 4: Analog Mono Synth / Chorus Lead Melody
  const leadNotes: Array<{ step: number; midi: number; durSteps: number; vel: number }> = [
    { step: 2, midi: 72, durSteps: 3, vel: 0.42 },
    { step: 6, midi: 74, durSteps: 2, vel: 0.38 },
    { step: 8, midi: 76, durSteps: 4, vel: 0.46 },
    { step: 14, midi: 74, durSteps: 2, vel: 0.36 },

    { step: 18, midi: 72, durSteps: 3, vel: 0.42 },
    { step: 22, midi: 69, durSteps: 4, vel: 0.44 },
    { step: 28, midi: 72, durSteps: 3, vel: 0.38 },

    { step: 34, midi: 76, durSteps: 3, vel: 0.45 },
    { step: 38, midi: 79, durSteps: 3, vel: 0.48 },
    { step: 42, midi: 76, durSteps: 4, vel: 0.42 },

    { step: 50, midi: 74, durSteps: 3, vel: 0.44 },
    { step: 54, midi: 72, durSteps: 2, vel: 0.38 },
    { step: 56, midi: 71, durSteps: 5, vel: 0.46 },
    { step: 62, midi: 69, durSteps: 2, vel: 0.34 },
  ];

  for (let rep = 0; rep < 2; rep++) {
    const stepOffset = rep * 64;
    for (const note of leadNotes) {
      const start = Math.floor((note.step + stepOffset) * sixteenth * sampleRate);
      const len = Math.floor(note.durSteps * sixteenth * sampleRate);
      // Slight octave lift on second repeat
      const f = midiToFreq(note.midi + (rep === 1 && note.step >= 32 ? 12 : 0));
      let lp = 0;
      for (let i = 0; i < len && start + i < totalSamples; i++) {
        const t = i / sampleRate;
        const attack = Math.min(1, t / 0.025);
        const release = i > len - sampleRate * 0.05 ? Math.max(0, (len - i) / (sampleRate * 0.05)) : 1;
        const vib = 1 + 0.004 * Math.sin(2 * Math.PI * 5.2 * t) * Math.min(1, t / 0.15);
        const phase = (f * vib * t) % 1;
        // Soft analog saw/pulse blend
        const saw = 2 * phase - 1;
        const pulse = phase < 0.35 ? 0.8 : -0.8;
        const raw = saw * 0.55 + pulse * 0.45;
        const cutoff = 0.08 + 0.18 * Math.exp(-t * 3.5);
        lp = lp + cutoff * (raw - lp);
        track4[start + i] += lp * attack * release * note.vel;
      }
    }
  }

  return [track1, track2, track3, track4];
}
