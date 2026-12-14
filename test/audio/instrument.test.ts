import { getAudioContext } from '#audio/audioContext';
import { AudioInstrument } from '#audio/AudioInstrument';
import { AudioInstrumentBank } from '#audio/AudioInstrumentBank';
import { AudioRegion } from '#audio/AudioRegion';
import { AudioSystem } from '#audio/AudioSystem';
import { InstrumentPerformance } from '#audio/InstrumentPerformance';
import { Sound } from '#audio/Sound';
import { seconds } from '#core/units';

const context = () => getAudioContext() as AudioContext & { currentTime: number; state: AudioContextState };
const sources: AudioBufferSourceNode[] = [];
let audio: AudioSystem;
let sound: Sound;

beforeEach(() => {
  const ctx = context();
  ctx.currentTime = 0;
  ctx.state = 'running';
  const create = ctx.createBufferSource.bind(ctx);
  vi.spyOn(ctx, 'createBufferSource').mockImplementation(() => {
    const source = create();
    vi.spyOn(source, 'start');
    vi.spyOn(source, 'stop');
    sources.push(source);

    return source;
  });
  audio = new AudioSystem();
  sound = new Sound({ duration: 10 } as AudioBuffer);
});

afterEach(() => {
  audio.destroy();
  sound.destroy();
  sources.length = 0;
  context().currentTime = 0;
  context().state = 'running';
  vi.restoreAllMocks();
});

test('accepts a single borrowed sample and plain region configuration without intermediary objects', () => {
  const simple = new AudioInstrument(sound);
  const mapped = new AudioInstrument({ regions: [{ sound, rootNote: 48, start: 1, end: 3 }] });
  audio.play(simple, { note: 60 });
  audio.play(mapped, { note: 60 });
  expect(simple.regions[0]!.sound).toBe(sound);
  expect(sources[0]!.start).toHaveBeenCalledWith(0, 0, 10);
  expect(sources[1]!.start).toHaveBeenCalledWith(0, 1, 2);
  expect(sources[1]!.playbackRate.value).toBe(2);
  expect(() => new AudioRegion({ sound, start: 3, end: 3 })).toThrow(/positive length/);
  expect(() => new AudioRegion({ sound, start: 3, loop: [0, 4] })).toThrow(/loop/);
});

test('keeps already sounding PCM alive across sample eviction, pause and resume', async () => {
  const buffer = sound.audioBuffer;
  const instrument = new AudioInstrument(sound);
  const voice = audio.play(instrument);
  sound.destroy();
  expect(sound.audioBuffer).toBeNull();
  expect(voice.ended).toBe(false);
  context().currentTime = 0.5;
  voice.pause();
  context().currentTime = 1;
  voice.resume();
  expect(sources[1]!.buffer).toBe(buffer);
  expect(sources[1]!.start).toHaveBeenCalledWith(1, 0.5, 9.5);
  await expect(instrument.prepare()).rejects.toThrow(/playable/);
  expect(audio.play(instrument).ended).toBe(true);
});

test('selects one alternative per named group while keeping independent velocity layers', () => {
  const instrument = new AudioInstrument({
    regions: [
      { sound, variation: 'body', start: 1, end: 2 },
      { sound, variation: 'body', start: 2, end: 3 },
      { sound, start: 3, end: 4, velocityRange: [0.8, 1] },
    ],
  });
  audio.play(instrument, { note: 60, noteVelocity: 0.5 });
  audio.play(instrument, { note: 61, noteVelocity: 0.5 });
  audio.play(instrument, { note: 60, noteVelocity: 0.9 });
  expect(sources.map(source => vi.mocked(source.start).mock.calls[0]![1])).toEqual([1, 1, 3, 2]);
});

test.each(['round-robin', 'random', 'shuffle'] as const)('reproduces %s choices from explicit seed and occurrence index', selection => {
  const instrument = new AudioInstrument({
    regions: [0, 1, 2, 3].map(index => ({ sound, start: index, end: index + 1, variation: 'body' })),
    selection,
  });

  const capture = () => {
    const offsets: number[] = [];

    for (let index = 0; index < 12; index++) {
      audio.play(instrument, { note: 60, variationSeed: 984124, variationIndex: index });
      offsets.push(vi.mocked(sources.at(-1)!.start).mock.calls[0]![1]!);
    }

    return offsets;
  };

  const first = capture();
  expect(capture()).toEqual(first);

  if (selection === 'shuffle') {
    expect(new Set(first.slice(0, 4)).size).toBe(4);
    expect(first.every((offset, index) => index === 0 || offset !== first[index - 1])).toBe(true);
  }
});

test('combines round-robin positions with seeded random ranges and explicit legato mappings', () => {
  const instrument = new AudioInstrument({
    regions: [
      { sound, start: 1, end: 2, sequence: [1, 2], trigger: 'first' },
      { sound, start: 2, end: 3, sequence: [2, 2], trigger: 'first' },
      { sound, start: 3, end: 4, trigger: 'legato' },
    ],
  });
  const performer = new InstrumentPerformance(audio, instrument);
  performer.noteOn(60);
  performer.noteOn(62);
  performer.allNotesOff();
  performer.noteOn(60);
  expect(sources.map(source => vi.mocked(source.start).mock.calls[0]![1])).toEqual([1, 3, 2]);
  performer.destroy();
});

test('owns release samples with the original note and retimes their still-future attack', () => {
  const instrument = new AudioInstrument({
    regions: [
      { sound, start: 0, end: 1 },
      { sound, start: 3, end: 4, trigger: 'release' },
    ],
  });
  const voice = audio.play(instrument, { startAt: 1 });
  expect(sources).toHaveLength(1);
  voice.noteOff(2);
  expect(sources[1]!.start).toHaveBeenCalledWith(2, 3, 1);
  voice.noteOff(3);
  expect(sources[1]!.stop).toHaveBeenCalled();
  expect(sources[2]!.start).toHaveBeenCalledWith(3, 3, 1);
  context().currentTime = 3.1;
  voice.noteOff(4);
  expect(sources).toHaveLength(3);
  voice.stop();
  expect(sources[2]!.stop).toHaveBeenCalled();
});

test('chokes only matching old layers at the scheduled attack, retaining the deadline during pause', () => {
  const instrument = new AudioInstrument({
    regions: [
      { sound, keyRange: [60, 60], offBy: 7, oneShot: true },
      { sound, keyRange: [60, 60], oneShot: true },
      { sound, keyRange: [62, 62], group: 7, oneShot: true },
    ],
  });
  const old = audio.play(instrument, { note: 60 });
  audio.play(instrument, { note: 62, startAt: 1 });
  expect(sources[0]!.stop).toHaveBeenLastCalledWith(1.005);
  expect(sources[1]!.stop).not.toHaveBeenCalled();
  context().currentTime = 0.5;
  old.pause();
  context().currentTime = 2;
  old.resume();
  expect(sources[3]!.start).toHaveBeenCalledWith(2, 0.5, 9.5);
  expect(sources[3]!.stop).toHaveBeenLastCalledWith(2.505);
});

test('integrates live pitch-bend automation before resuming a retained sample', () => {
  const instrument = new AudioInstrument(sound);
  const voice = audio.play(instrument);
  voice.setExpression({ pitchBend: 12 }, 0.25, 0);
  context().currentTime = 0.75;
  voice.pause();
  context().currentTime = 2;
  voice.resume();
  const quantum = 128 / context().sampleRate;
  const switched = Math.ceil(0.25 / quantum) * quantum;
  const expectedOffset = switched + (0.75 - switched) * 2;
  expect(vi.mocked(sources[1]!.start).mock.calls[0]![1]).toBeCloseTo(expectedOffset, 9);
  expect(sources[1]!.playbackRate.value).toBe(2);
  expect(voice.pitchBend).toBe(12);
});

test('layers matching regions and reuses the decoded buffer without touching the Sound pool', () => {
  const instrument = new AudioInstrument({
    regions: [
      new AudioRegion({ sound, rootNote: 60, keyRange: [48, 72] }),
      new AudioRegion({ sound, rootNote: 60, velocityRange: [0.5, 1], tune: 100 }),
    ],
  });
  audio.play(instrument, { note: 72, noteVelocity: 0.3 });
  audio.play(instrument, { note: 72, noteVelocity: 0.8 });
  expect(sources).toHaveLength(3);
  expect(sources.every(source => source.buffer === sound.audioBuffer)).toBe(true);
  expect(sources[0]!.playbackRate.value).toBe(2);
  expect(sources[2]!.playbackRate.value).toBeCloseTo(2 ** (13 / 12));
  expect(audio.play(instrument, { note: 72, noteVelocity: 0 }).ended).toBe(true);
});

test('preserves the waiting attack and release when the audio clock advances during pause', () => {
  const instrument = new AudioInstrument({
    regions: [
      new AudioRegion({
        sound: sound.clip(2, 4),
        loop: [0.5, 2],
        envelope: { attack: seconds(0), release: seconds(0.1) },
      }),
    ],
  });
  const note = audio.play(instrument, { note: 60, startAt: 4 });
  note.noteOff(5);
  expect(sources[0]!.start).toHaveBeenCalledWith(4, 2);
  expect(sources[0]!.loopStart).toBe(2.5);
  expect(sources[0]!.loopEnd).toBe(4);
  context().currentTime = 1;
  note.pause();
  context().currentTime = 10;
  note.resume();
  expect(sources[1]!.start).toHaveBeenCalledWith(13, 2);
  expect(vi.mocked(sources[1]!.stop).mock.calls[0]![0]).toBeCloseTo(14.1, 8);
});

test('skips locked and late attacks and steals only inside the same system', () => {
  const instrument = new AudioInstrument({ regions: [new AudioRegion({ sound })], maxVoices: 1 });
  context().state = 'suspended';
  expect(audio.play(instrument, { note: 60 }).ended).toBe(true);
  expect(sources).toHaveLength(0);
  context().state = 'running';
  context().currentTime = 2;
  const first = audio.play(instrument, { note: 60 });
  expect(audio.play(instrument, { note: 61, startAt: 1, late: 'skip' }).ended).toBe(true);
  expect(first.ended).toBe(false);
  const next = audio.play(instrument, { note: 61 });
  expect(first.ended).toBe(true);
  expect(next.ended).toBe(false);
  instrument.destroy();
  expect(next.ended).toBe(true);
  expect(sound.destroyed).toBe(false);
});

test('releasing a bank keeps borrowed instruments and active notes alive; sustain is local', () => {
  const instrument = new AudioInstrument({ regions: [new AudioRegion({ sound })] });
  const bank = new AudioInstrumentBank([
    [4, instrument],
    ['lead', instrument],
  ]);
  expect(bank.get('lead')).toBe(bank.get(4));
  const performance = new InstrumentPerformance(audio, instrument);
  const note = performance.noteOn(60);
  performance.sustain = true;
  performance.noteOff(60);
  bank.destroy();
  expect(note.ended).toBe(false);
  expect(sources[0]!.stop).not.toHaveBeenCalled();
  performance.sustain = false;
  expect(sources[0]!.stop).toHaveBeenCalled();
  performance.destroy();
  expect(note.ended).toBe(true);
  expect(audio.play(instrument, { note: 62 }).ended).toBe(false);
});

test('cancels sample readiness without claiming the sound', async () => {
  const pending = new Sound();
  const controller = new AbortController();
  const instrument = new AudioInstrument({ regions: [new AudioRegion({ sound: pending })] });
  const reason = new Error('left scene');
  controller.abort(reason);
  await expect(instrument.prepare({ signal: controller.signal })).rejects.toBe(reason);
  expect(pending.destroyed).toBe(false);
  pending.destroy();
});

test('does not retain a replacement voice if an eviction destroys the performer', () => {
  const instrument = new AudioInstrument({
    regions: [new AudioRegion({ sound, loop: [0.2, 1] })],
    maxVoices: 1,
  });
  const performance = new InstrumentPerformance(audio, instrument);
  const old = performance.noteOn(60);
  old.onEnd.add(() => performance.destroy());
  const replacement = performance.noteOn(62);
  expect(old.ended).toBe(true);
  expect(replacement.ended).toBe(true);
  expect(sources[1]!.stop).toHaveBeenCalled();
});

test('keeps a prepared release on its absolute clock deadline', async () => {
  const instrument = new AudioInstrument({
    regions: [
      new AudioRegion({
        sound,
        loop: [0.2, 1],
        envelope: { attack: seconds(0), release: seconds(0.1) },
      }),
    ],
  });
  const prepared = audio.prepare(instrument, { note: 60, startAt: 4 });
  await prepared.ready;
  context().currentTime = 3;
  prepared.voice.noteOff(5);
  prepared.start();
  expect(sources[0]!.start).toHaveBeenCalledWith(4, 0);
  expect(sources[0]!.stop).toHaveBeenCalledWith(5.1);
});
