import { PROJECT_PCM_BIT_DEPTH } from './AudioStandard';

export type SupportedWavBitDepth = 16 | 24;

/**
 * Encodes multi-channel Float32Array audio directly (DOM-free) into a PCM WAV ArrayBuffer.
 * Defaults to the project standard: 24-bit signed integer PCM.
 */
export function encodePcmWav(
  channels: readonly Float32Array[],
  sampleRate: number,
  bitDepth: SupportedWavBitDepth = PROJECT_PCM_BIT_DEPTH
): ArrayBuffer {
  const numChannels = Math.max(1, Math.min(2, channels.length));
  const left = channels[0] ?? new Float32Array(0);
  const right = numChannels > 1 ? (channels[1] ?? left) : left;
  const numSamples = left.length;
  const bytesPerSample = bitDepth === 24 ? 3 : 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = numSamples * blockAlign;
  const arrayBuffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(arrayBuffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // IEEE/PCM linear format tag = 1
  view.setUint16(22, numChannels, true);
  view.setUint32(24, Math.round(sampleRate), true);
  view.setUint32(28, Math.round(sampleRate) * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);
  writeString(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  if (bitDepth === 24) {
    const scalePos = 0x7fffff; // +8,388,607
    const scaleNeg = 0x800000; // -8,388,608
    for (let i = 0; i < numSamples; i++) {
      const l = Math.max(-1, Math.min(1, left[i]));
      const li = Math.round(l < 0 ? l * scaleNeg : l * scalePos);
      const lSigned = Math.max(-0x800000, Math.min(0x7fffff, li));
      view.setUint8(offset, lSigned & 0xff);
      view.setUint8(offset + 1, (lSigned >> 8) & 0xff);
      view.setUint8(offset + 2, (lSigned >> 16) & 0xff);
      offset += 3;

      if (numChannels > 1) {
        const r = Math.max(-1, Math.min(1, right[i]));
        const ri = Math.round(r < 0 ? r * scaleNeg : r * scalePos);
        const rSigned = Math.max(-0x800000, Math.min(0x7fffff, ri));
        view.setUint8(offset, rSigned & 0xff);
        view.setUint8(offset + 1, (rSigned >> 8) & 0xff);
        view.setUint8(offset + 2, (rSigned >> 16) & 0xff);
        offset += 3;
      }
    }
  } else {
    for (let i = 0; i < numSamples; i++) {
      const lSample = Math.max(-1, Math.min(1, left[i]));
      view.setInt16(offset, Math.round(lSample < 0 ? lSample * 0x8000 : lSample * 0x7fff), true);
      offset += 2;

      if (numChannels > 1) {
        const rSample = Math.max(-1, Math.min(1, right[i]));
        view.setInt16(offset, Math.round(rSample < 0 ? rSample * 0x8000 : rSample * 0x7fff), true);
        offset += 2;
      }
    }
  }

  return arrayBuffer;
}

/**
 * Encodes an AudioBuffer into a standard 24-bit PCM WAV Blob (or optional 16-bit).
 */
export function encodeAudioBufferToWav(
  buffer: AudioBuffer,
  bitDepth: SupportedWavBitDepth = PROJECT_PCM_BIT_DEPTH
): Blob {
  const numChannels = Math.min(2, buffer.numberOfChannels);
  const channels: Float32Array[] = [buffer.getChannelData(0)];
  if (numChannels > 1) {
    channels.push(buffer.getChannelData(1));
  }
  const arrayBuffer = encodePcmWav(channels, buffer.sampleRate, bitDepth);
  return new Blob([arrayBuffer], { type: 'audio/wav' });
}
