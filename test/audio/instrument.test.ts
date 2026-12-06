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
