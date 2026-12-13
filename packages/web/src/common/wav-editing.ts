import { MAX_EDIT_BYTES } from './editing';
import { t } from './Localization';

export interface WavDocument {
  frames: number;
  sampleRate: number;
  channels: number;
  trim(start: number, end: number): File;
}

export async function openWav(file: File): Promise<WavDocument> {
  if (file.size > MAX_EDIT_BYTES) throw new Error(t('editing-audio-size', 'WAV editing is limited to 5 MB.'));
  const bytes = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const invalid = () => new Error(t('editing-audio-invalid', 'Invalid or unsupported WAV. Use little-endian PCM (8/16/24/32-bit) or 32-bit float.'));
  const fourCC = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  if (bytes.length < 12 || fourCC(0) !== 'RIFF' || fourCC(8) !== 'WAVE' || view.getUint32(4, true) + 8 !== bytes.length) throw invalid();
  let format: Uint8Array | null = null;
  let samples: Uint8Array | null = null;
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const length = view.getUint32(offset + 4, true);
    const end = offset + 8 + length;
    if (end + (length % 2) > bytes.length) throw invalid();
    const name = fourCC(offset);
    if (name === 'fmt ') {
      if (format) throw invalid();
      format = bytes.slice(offset + 8, end);
    } else if (name === 'data') {
      if (samples) throw invalid();
      samples = bytes.slice(offset + 8, end);
    } else if (name === 'LIST' && length >= 4 && fourCC(offset + 8) === 'wavl') throw invalid();
    offset = end + (length % 2);
  }
  if (offset !== bytes.length || !format || !samples || format.length < 16) throw invalid();
  const fmt = new DataView(format.buffer);
  const encoding = fmt.getUint16(0, true);
  const channels = fmt.getUint16(2, true);
  const sampleRate = fmt.getUint32(4, true);
  const byteRate = fmt.getUint32(8, true);
  const alignment = fmt.getUint16(12, true);
  const bits = fmt.getUint16(14, true);
  if ((encoding !== 1 && encoding !== 3) || (encoding === 1 && ![8, 16, 24, 32].includes(bits))
    || (encoding === 3 && bits !== 32) || channels < 1 || channels > 8 || !sampleRate || sampleRate > 192000
    || alignment !== channels * bits / 8 || byteRate !== sampleRate * alignment || samples.length % alignment
    || (format.length !== 16 && (format.length < 18 || fmt.getUint16(16, true) + 18 !== format.length))) throw invalid();
  const frames = samples.length / alignment;
  const originalFormat = format;
  const originalSamples = samples;
  return {
    frames, sampleRate, channels,
    trim: (start, end) => {
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > frames || start >= end) {
        throw new Error(t('editing-audio-range', 'Choose a non-empty range within the current audio.'));
      }
      const data = originalSamples.subarray(start * alignment, end * alignment);
      const factLength = encoding === 3 ? 12 : 0;
      const formatLength = originalFormat.length + (originalFormat.length % 2);
      const output = new Uint8Array(12 + 8 + formatLength + factLength + 8 + data.length + (data.length % 2));
      const header = new DataView(output.buffer);
      const text = (offset: number, value: string) => { for (let index = 0; index < value.length; index++) output[offset + index] = value.charCodeAt(index); };
      text(0, 'RIFF');
      header.setUint32(4, output.length - 8, true);
      text(8, 'WAVE');
      text(12, 'fmt ');
      header.setUint32(16, originalFormat.length, true);
      output.set(originalFormat, 20);
      let position = 20 + formatLength;
      if (encoding === 3) {
        text(position, 'fact');
        header.setUint32(position + 4, 4, true);
        header.setUint32(position + 8, end - start, true);
        position += 12;
      }
      text(position, 'data');
      header.setUint32(position + 4, data.length, true);
      output.set(data, position + 8);
      if (output.length > MAX_EDIT_BYTES) throw new Error(t('editing-audio-size', 'WAV editing is limited to 5 MB.'));
      return new File([output], file.name, { type: 'audio/wav' });
    },
  };
}
