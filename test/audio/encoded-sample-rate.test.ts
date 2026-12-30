import { encodedSampleRate } from '#audio/encodedSampleRate';

const wave = (rate: number, little = true): ArrayBuffer => {
  const buffer = new ArrayBuffer(44);
  const view = new DataView(buffer);
  view.setUint32(0, little ? 0x52494646 : 0x52494658);
  view.setUint32(4, 36, little);
  view.setUint32(8, 0x57415645);
  view.setUint32(12, 0x666d7420);
  view.setUint32(16, 16, little);
  view.setUint16(20, 1, little);
  view.setUint16(22, 1, little);
  view.setUint32(24, rate, little);
  view.setUint32(36, 0x64617461);

  return buffer;
};

test.each([44100, 48000, 96000])('preserves %s Hz source-rate metadata independent of decoder output', sampleRate => {
  expect(encodedSampleRate(wave(sampleRate))).toBe(sampleRate);
  expect(encodedSampleRate(wave(sampleRate, false))).toBe(sampleRate);
});

test('skips padded RIFF metadata and rejects truncated or unknown encodings', () => {
  const original = new Uint8Array(wave(44100));
  const withJunk = new Uint8Array(original.length + 10);
  withJunk.set(original.subarray(0, 12));
  withJunk.set([0x4a, 0x55, 0x4e, 0x4b, 1, 0, 0, 0, 7, 0], 12);
  withJunk.set(original.subarray(12), 22);
  expect(encodedSampleRate(withJunk.buffer)).toBe(44100);
  expect(encodedSampleRate(original.slice(0, 30).buffer)).toBeNull();
  expect(encodedSampleRate(new Uint8Array([0x49, 0x44, 0x33]).buffer)).toBeNull();
  expect(encodedSampleRate(wave(0))).toBeNull();
});
