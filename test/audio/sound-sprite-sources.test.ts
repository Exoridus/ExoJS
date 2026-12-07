import { _readMeta } from '#assets/assetMeta';
import { Sound } from '#audio/Sound';

describe('Sound sprite sources', () => {
  test('a path-backed sound forwards a sprite-sheet path to the loader with its options', () => {
    const sound = new Sound('audio/ui.ogg', { sprites: 'audio/ui.json', poolSize: 4 });

    expect(_readMeta(sound)).toMatchObject({ kind: 'sound', src: 'audio/ui.ogg', opts: { sprites: 'audio/ui.json', poolSize: 4 } });
    expect(sound.state).toBe('idle');
  });

  test('a path-backed sound forwards an inline table unchanged', () => {
    const sprites = { click: { start: 0, end: 0.1 } };
    const sound = new Sound('audio/ui.ogg', { sprites });

    expect(_readMeta(sound)?.opts).toMatchObject({ sprites });
  });

  test('a sound without a path rejects a sprite-sheet path', () => {
    expect(() => new Sound(null, { sprites: 'audio/ui.json' } as never)).toThrow('A sprite-sheet path needs a path-backed Sound');
  });
});
