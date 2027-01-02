import { Sound } from '@codexo/exojs/audio';
import { type Rectangle } from '@codexo/exojs/math';
import { AnimatedSprite, Spritesheet, type Texture } from '@codexo/exojs/rendering';

// #region guide:create-clips
export const createClips = (texture: Texture, frames: Rectangle[]) => {
  const ui = new Sound('audio/ui.ogg', {
    sprites: { click: { start: 0, end: 0.15 }, hover: { start: 0.2, end: 0.4 } },
  });
  ui.sprite('click'); // ok; ui.sprite('clik') is a compile error

  const frame = (x: number) => ({ frame: { x, y: 0, w: 16, h: 16 } });
  const sheet = new Spritesheet(texture, {
    frames: { idle_0: frame(0), idle_1: frame(16) },
    animations: { idle: ['idle_0', 'idle_1'] },
  });
  sheet.getAnimationFrameNames('idle');

  const hero = new AnimatedSprite(texture, { idle: { frames }, attack: { frames, repeat: 1 } });
  hero.play('attack');

  return { hero, ui, sheet };
};
// #endregion guide:create-clips
