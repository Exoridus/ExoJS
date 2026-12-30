import { Sound } from '#audio/Sound';

test('rejects source-rate overrides on loader-owned path sounds', () => {
  expect(() => Reflect.construct(Sound, ['sample.wav', { sourceSampleRate: 44100 }])).toThrow(/loader/);
});

const buffer = (sampleRate: number): AudioBuffer => ({ duration: 2, sampleRate }) as AudioBuffer;

test('preserves original-rate metadata independently from decoder resampling and clip windows', () => {
  const sound = new Sound(buffer(48000), { sourceSampleRate: 44100 });
  const clip = sound.clip(0.5, 1);
  expect(sound.audioBuffer!.sampleRate).toBe(48000);
  expect(clip.sourceSampleRate).toBe(44100);
  expect(new Sound(buffer(96000)).sourceSampleRate).toBe(96000);
  expect(new Sound(buffer(48000), { sourceSampleRate: null }).sourceSampleRate).toBeNull();
});

test('does not retain stale source-rate metadata across eviction, replacement or destruction', () => {
  const sound = new Sound(buffer(48000), { sourceSampleRate: 44100 });
  const clip = sound.clip(0.5, 1);
  sound._evictBuffer();
  expect(clip.sourceSampleRate).toBeNull();
  sound._fillFrom(new Sound(buffer(48000), { sourceSampleRate: 22050 }));
  expect(clip.sourceSampleRate).toBe(22050);
  sound._setBuffer(buffer(44100));
  expect(clip.sourceSampleRate).toBeNull();
  sound.destroy();
  expect(sound.sourceSampleRate).toBeNull();
  expect(clip.sourceSampleRate).toBeNull();
});

test.each([0, -1, NaN, Infinity])('rejects invalid original source rate %s without replacing a ready buffer', rate => {
  const sound = new Sound(buffer(48000));
  expect(() => new Sound(buffer(48000), { sourceSampleRate: rate })).toThrow(/sourceSampleRate/);
  expect(() => sound._setBuffer(buffer(44100), rate)).toThrow(/sourceSampleRate/);
  expect(sound.audioBuffer!.sampleRate).toBe(48000);
  expect(sound.sourceSampleRate).toBe(48000);
});
