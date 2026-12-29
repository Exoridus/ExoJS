import { type Application, Color, Signal, Time } from '@codexo/exojs';
import { Sound } from '@codexo/exojs/audio';
import { Text, Texture } from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';

import type { SceneScope } from '#core/scene/SceneScope';

import { DialogScene } from '../../examples/guides/ui-patterns/dialog';

test('dialog tap completes the visible line immediately and detaches when the scene ends', async () => {
  const taps = new Signal<[]>();
  const texture = Texture.fromColor(Color.white, 1);
  const beep = new Sound();
  const play = vi.fn();
  const app = { input: { onPointerTap: taps }, audio: { play: vi.fn() } } as unknown as Application;
  const scope = {
    loader: {
      load: async (descriptor: unknown) => {
        if (descriptor === assets.textures.spaceBossRed) {
          return texture;
        }

        if (descriptor === assets.sounds.uiClick) {
          return beep;
        }

        throw new Error('Unexpected dialog asset');
      },
    },
    audio: { play },
  } as unknown as SceneScope<void>;
  const scene = new DialogScene();
  scene._attach(app, scope);
  await scene.load();
  scene.init();
  scene.update(Time.seconds(0.08));
  const text = scene.root.children.find(node => node instanceof Text)!;

  expect(text?.text).toBe('Co');
  expect(play).toHaveBeenCalledExactlyOnceWith(beep, { playbackRate: 1.9, volume: 0.14 });
  taps.dispatch();
  expect(text.text).toBe('Commander, the anomaly has entered low orbit.');
  scene.update(Time.seconds(1));
  expect(text.text).toBe('Commander, the anomaly has entered low orbit.');
  taps.dispatch();
  expect(text.text).toBe('');
  scene.update(Time.seconds(0.04));
  expect(text.text).toBe('A');

  scene._teardownInternals();
  expect(taps.count).toBe(0);
  texture.destroy();
  beep.destroy();
});
