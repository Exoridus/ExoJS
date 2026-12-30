import { type Application, Color, Time } from '@codexo/exojs';
import { TweenSystem } from '@codexo/exojs/animation';
import { Music } from '@codexo/exojs/audio';
import { type RenderingContext, Sprite, Text, Texture } from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';

import type { SceneScope } from '#core/scene/SceneScope';
import { SceneState } from '#core/scene/SceneState';
import { SceneTweens } from '#core/scene/SceneTweens';

import { CinematicScene } from '../../examples/guides/cinematics/cinematic-scene';

class SkippableCinematic extends CinematicScene {
  public skip(): void {
    this.stopAndSnap();
  }
}

test('skipping a cinematic snaps its visible state and stops only its own tweens', async () => {
  const system = new TweenSystem();
  const voice = { volume: 0.2 };
  const app = { tweens: system, clearColor: Color.black.clone(), audio: { play: () => voice } } as unknown as Application;
  const tweens = new SceneTweens(app, () => SceneState.Active);
  tweens.activate();
  const texture = Texture.fromColor(Color.white, 1);
  const music = new Music(document.createElement('audio'));
  const play = vi.fn(() => voice);
  const scope = {
    tweens,
    loader: {
      load: async (asset: unknown) => {
        if (asset === assets.textures.spaceBossRed) {
          return texture;
        }

        if (asset === assets.music.loopA) {
          return music;
        }

        throw new Error('Unexpected cinematic asset');
      },
    },
    audio: { play },
  } as unknown as SceneScope<void>;
  const scene = new SkippableCinematic();
  scene._attach(app, scope);
  await scene.load();
  scene.init();
  expect(play).toHaveBeenCalledExactlyOnceWith(music, { loop: true, volume: 0.2 });
  const unrelated = { value: 0 };
  system.create(unrelated).to({ value: 1 }, 2).start();
  system.preFrame(Time.seconds(0.5));

  scene.skip();
  system.preFrame(Time.seconds(0.5));
  expect(unrelated.value).toBeCloseTo(0.5);
  expect(voice.volume).toBe(0.85);
  system.preFrame(Time.seconds(1));
  const nodes: unknown[] = [];
  scene.draw({ render: (node: unknown) => nodes.push(node) } as unknown as RenderingContext);
  const boss = nodes.find(node => node instanceof Sprite);
  expect(boss?.texture).toBe(texture);
  expect(boss).toMatchObject({ scale: { x: 2.1, y: 2.1 } });
  expect(nodes.find(node => node instanceof Text)).toMatchObject({ text: 'VOID EMPEROR' });

  tweens.destroy();
  scene._teardownInternals();
  system.destroy();
  texture.destroy();
  music.destroy();
});
