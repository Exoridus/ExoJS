import { AudioInstrument, Sound } from '@codexo/exojs';
import { describe, expect, it, vi } from 'vitest';

import { loadSfz, parseSfz, SfzFormatError, type SfzSampleLoader } from '../src/sfz';

const percussion = `
<control> default_path=Kit Parts/
<global> loop_mode=one_shot amp_veltrack=0
<group> lokey=36 hikey=38 pitch_keycenter=36
<region> sample=Low Kick.wav lovel=1 hivel=63
<region> sample=High Kick.wav lovel=64 hivel=127
<group> volume=-6
<region> sample=Low Kick.wav key=40 tune=-10 transpose=1
`;

describe('SFZ sampled instrument import', () => {
  it('resolves inherited key/velocity ranges, relative sample paths and gain without losing order', () => {
    const instrument = parseSfz(percussion);

    expect(instrument.velocityGain).toBe('fixed');
    expect(instrument.regions).toMatchObject([
      {
        sample: 'Kit Parts/Low Kick.wav',
        keyRange: [36, 38],
        velocityRange: [1 / 127, 63 / 127],
        rootNote: 36,
        gain: 1,
        oneShot: true,
      },
      {
        sample: 'Kit Parts/High Kick.wav',
        keyRange: [36, 38],
        velocityRange: [64 / 127, 1],
        rootNote: 36,
      },
      {
        sample: 'Kit Parts/Low Kick.wav',
        keyRange: [40, 40],
        velocityRange: [0, 1],
        rootNote: 40,
        tune: -10,
        transpose: 1,
        gain: 10 ** (-6 / 20),
      },
    ]);
  });

  it('keeps independent overlapping regions and applies the SFZ gated defaults', () => {
    const definition = parseSfz(`
      // Comments can appear between or after opcodes.
      <group> loop_mode=no_loop <region> sample=a.wav key=60 // first layer
      <region> sample=b.wav key=60
    `);

    expect(definition.velocityGain).toBe('squared');
    expect(definition.regions).toHaveLength(2);
    expect(definition.regions[1]).toMatchObject({
      sample: 'b.wav',
      oneShot: false,
      keyRange: [60, 60],
      envelope: { attack: 0, decay: 0, sustainLevel: 1, release: 0.001 },
    });
  });

  it.each([
    ['<region> sample=a.wav', /loop_mode/],
    ['<region> sample=a.wav loop_mode=loop_sustain', /loop_mode/],
    ['<region> sample=a.wav loop_mode=no_loop seq_length=2', /seq_length/],
    ['<region> sample=a.wav loop_mode=no_loop volume=1', /volume/],
    ['<region> sample=a.wav loop_mode=no_loop key=60 lokey=50', /key/],
    ['<region> sample=a.wav loop_mode=no_loop lokey=90 hikey=40', /key range/],
    ['<region> sample=a.wav loop_mode=no_loop hivel=12 lovel=63', /velocity range/],
    ['<region> sample=a.wav loop_mode=no_loop pitch_keycenter=sample', /pitch_keycenter/],
    ['<region> sample=../a.wav loop_mode=no_loop', /relative/],
    ['<region> sample=C:\\a.wav loop_mode=no_loop', /relative/],
    ['<region> sample=%2e%2e/a.wav loop_mode=no_loop', /relative/],
    ['<region> sample=a.flac loop_mode=no_loop', /WAV/],
    ['<master> sample=a.wav loop_mode=no_loop', /master/],
    ['#include "another.sfz"', /directive/],
    ['<control> default_path=/bad/ <region> sample=a.wav loop_mode=no_loop', /relative/],
    ['<group> loop_mode=no_loop <region> sample=a.wav amp_veltrack=0 <region> sample=b.wav', /amp_veltrack/],
  ])('rejects unsupported or invalid mapping %s', async (text, diagnostic) => {
    const loadSample = vi.fn<SfzSampleLoader>();

    await expect(loadSfz(text, loadSample)).rejects.toThrow(diagnostic);
    expect(() => parseSfz(text)).toThrow(SfzFormatError);
    expect(loadSample).not.toHaveBeenCalled();
  });

  it('loads each sample once and builds a native instrument from borrowed sounds', async () => {
    const sound = new Sound({
      duration: 0.5,
      length: 24000,
      numberOfChannels: 1,
      sampleRate: 48000,
    } as AudioBuffer);
    const loadSample = vi.fn(async () => sound);
    const instrument = await loadSfz(percussion, loadSample);

    expect(instrument).toBeInstanceOf(AudioInstrument);
    expect(instrument.velocityGain).toBe('fixed');
    expect(instrument.regions).toHaveLength(3);
    expect(instrument.regions[0]?.matches(36, 63 / 127)).toBe(true);
    expect(instrument.regions[0]?.matches(36, 64 / 127)).toBe(false);
    expect(instrument.regions[0]?.oneShot).toBe(true);
    expect(instrument.regions[0]?.sound).toBe(sound);
    expect(instrument.regions[2]?.sound).toBe(sound);
    expect(loadSample.mock.calls).toEqual([
      ['Kit Parts/Low Kick.wav', undefined],
      ['Kit Parts/High Kick.wav', undefined],
    ]);
    expect(sound.audioBuffer).not.toBeNull();
  });

  it('cancels the import promptly when a pending sample resolver keeps running', async () => {
    const abort = new AbortController();
    const loadSample = vi.fn(() => {
      abort.abort();

      return new Promise<Sound>(() => undefined);
    });

    await expect(loadSfz(percussion, loadSample, { signal: abort.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(loadSample).toHaveBeenCalledTimes(1);
  }, 1000);

  it('keeps an aborted load from reaching later samples or disposing borrowed sounds', async () => {
    const sound = new Sound({ duration: 0.5 } as AudioBuffer);
    const abort = new AbortController();
    const loadSample = vi.fn((_sample: string, signal?: AbortSignal) => {
      expect(signal).toBe(abort.signal);
      abort.abort();

      return sound;
    });

    await expect(loadSfz(percussion, loadSample, { signal: abort.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(loadSample).toHaveBeenCalledTimes(1);
    expect(sound.audioBuffer).not.toBeNull();

    await expect(loadSfz(percussion, loadSample, { signal: abort.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(loadSample).toHaveBeenCalledTimes(1);
  });
});
