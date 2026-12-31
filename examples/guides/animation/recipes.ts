import { type Application, Time } from '@codexo/exojs';
import { Ease } from '@codexo/exojs/animation';
import { Rectangle } from '@codexo/exojs/math';
import { AnimatedSprite, type Sprite, Spritesheet, type SpritesheetData, type Texture } from '@codexo/exojs/rendering';

// #region guide:chain-movement
export const chainMovement = (application: Application, sprite: Sprite) => {
  const moveRight = application.tweens.create(sprite.position).to({ x: 700 }, 1).easing(Ease.cubicInOut);

  const moveDown = application.tweens.create(sprite.position).to({ y: 500 }, 0.8).easing(Ease.cubicOut);

  const fadeOut = application.tweens
    .create(sprite.tint)
    .to({ a: 0 }, 0.5)
    .onUpdate(() => sprite.invalidateContent());

  moveRight.chain(moveDown);
  moveDown.chain(fadeOut);
  moveRight.play();
};
// #endregion guide:chain-movement

// #region guide:group-tweens
export const groupTweens = (application: Application, sprite: Sprite) => {
  const fadeIn = application.tweens
    .create(sprite.tint)
    .to({ a: 1 }, 0.4)
    .onUpdate(() => sprite.invalidateContent());

  const moveLeft = application.tweens.create(sprite.position).to({ x: 200 }, 0.6).easing(Ease.cubicOut);

  const scaleUp = application.tweens.create(sprite.scale).to({ x: 1.2, y: 1.2 }, 0.6).easing(Ease.cubicOut);

  const fadeOut = application.tweens
    .create(sprite.tint)
    .to({ a: 0 }, 0.4)
    .onUpdate(() => sprite.invalidateContent());

  application.tweens
    .createSequencer()
    .then(fadeIn)
    .wait(0.5)
    .then([moveLeft, scaleUp])
    .then(fadeOut)
    .onComplete(() => console.log('sequence done'))
    .start();
};
// #endregion guide:group-tweens

// #region guide:create-player
export const createPlayer = (spriteTexture: Texture) => {
  const player = new AnimatedSprite(spriteTexture);

  player.addClip('walk', {
    frames: [new Rectangle(0, 0, 32, 32), new Rectangle(32, 0, 32, 32), new Rectangle(64, 0, 32, 32), new Rectangle(96, 0, 32, 32)],
    fps: 10, // frames per second (default 12)
    repeat: -1, // full cycles to play; -1 loops indefinitely (default)
  });

  return player;
};
// #endregion guide:create-player

// #region guide:add-clips
export const addClips = (player: AnimatedSprite) => {
  player.addClip('idle', { frames: [new Rectangle(0, 32, 32, 32)], fps: 1 }); // repeat: -1 (default). loops forever
  player.addClip('jump', { frames: [new Rectangle(128, 0, 32, 32)], fps: 1, repeat: 1 }); // plays once
};
// #endregion guide:add-clips

// #region guide:add-hit-clip
export const addHitClip = (player: AnimatedSprite, frame0: Rectangle, frame1: Rectangle, frame2: Rectangle) => {
  player.addClip('hit', {
    frames: [frame0, frame1, frame2],
    frameDurations: [Time.seconds(0.08), Time.seconds(0.04), Time.seconds(0.2)], // frame1 is a quick flash, frame2 lingers
    frameOffsets: [
      { x: 0, y: 0 },
      { x: -2, y: 1 },
      { x: 0, y: 0 },
    ], // keep the trimmed frame1 anchored
  });
};
// #endregion guide:add-hit-clip

// #region guide:control-playback
export const controlPlayback = (player: AnimatedSprite) => {
  player.play('walk'); // start from frame 0
  player.play('walk', { restart: false }); // resume if same clip
  player.play('walk', { repeat: 1 }); // override repeat count for this play

  player.pause(); // freeze playback
  player.resume(); // continue
  player.stop(); // stop and rewind to frame 0
};
// #endregion guide:control-playback

// #region guide:watch-frames
export const watchFrames = (player: AnimatedSprite) => {
  player.onFrame.add((clip, frame) => {
    console.log(`Frame ${frame} of clip "${clip}"`);
  });

  player.onComplete.add(clip => {
    player.play('idle');
  });
};
// #endregion guide:watch-frames

// #region guide:advance-player
export const advancePlayer = (detached: AnimatedSprite, frameSeconds: number) => {
  detached.update(frameSeconds);
};
// #endregion guide:advance-player

// #region guide:create-hero
export const createHero = (spriteTexture: Texture, sheetData: SpritesheetData) => {
  const sheet = new Spritesheet(spriteTexture, sheetData);
  const hero = AnimatedSprite.fromSpritesheet(sheet);
  hero.play('walk');

  return hero;
};
// #endregion guide:create-hero
