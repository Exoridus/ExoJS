/**
 * Read the original WAV sample rate before decodeAudioData resamples PCM.
 * Unknown encodings return null; the decoded rate is never substituted for it.
 */
export const encodedSampleRate = (bytes: ArrayBuffer): number | null => {
  if (bytes.byteLength < 12) {
    return null;
  }

  const view = new DataView(bytes);
  const riff = view.getUint32(0);

  if ((riff !== 0x52494646 && riff !== 0x52494658 && riff !== 0x52463634) || view.getUint32(8) !== 0x57415645) {
    return null;
  }

  const little = riff !== 0x52494658;
  let position = 12;

  // Metadata before fmt is bounded independently of the recording's length.
  for (let chunks = 0; chunks < 128 && position <= 1024 * 1024 && position + 8 <= bytes.byteLength; chunks++) {
    const type = view.getUint32(position);
    const length = view.getUint32(position + 4, little);
    position += 8;

    if (length > bytes.byteLength - position) {
      return null;
    }

    if (type === 0x666d7420) {
      if (length < 16) {
        return null;
      }

      const sampleRate = view.getUint32(position + 4, little);

      return sampleRate > 0 ? sampleRate : null;
    }

    position += length + (length & 1);
  }

  return null;
};
