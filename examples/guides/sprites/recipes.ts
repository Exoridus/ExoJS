import { Color } from '@codexo/exojs';
import { Rectangle } from '@codexo/exojs/math';
import { BlendModes, type Container, RenderTexture, Sprite, Spritesheet, type Texture, type Video } from '@codexo/exojs/rendering';

// #region guide:tint-hero
export const tintHero = (hero: Sprite) => {
  hero.tint = new Color(255, 128, 128, 1); // reddish tint
  hero.tint = new Color(128, 128, 255, 0.8); // blue tint, 80% opacity
};
// #endregion guide:tint-hero

// #region guide:crop-frame
export const cropFrame = (sprite: Sprite) => {
  // Show only the top-left 32x32 pixels of a 128x128 texture
  sprite.setTextureFrame(new Rectangle(0, 0, 32, 32));
};
// #endregion guide:crop-frame

// #region guide:replace-frame
export const replaceFrame = (sprite: Sprite) => {
  sprite.setTextureFrame(new Rectangle(32, 0, 32, 32), false);
};
// #endregion guide:replace-frame

// #region guide:add-glow
export const addGlow = (glow: Sprite) => {
  glow.blendMode = BlendModes.Additive;
};
// #endregion guide:add-glow

// #region guide:create-atlas
export const createAtlas = (atlasTexture: Texture, sceneRoot: Container) => {
  const sheet = new Spritesheet(atlasTexture, {
    frames: {
      walk_01: { frame: { x: 0, y: 0, w: 32, h: 32 } },
      walk_02: { frame: { x: 32, y: 0, w: 32, h: 32 } },
      walk_03: { frame: { x: 64, y: 0, w: 32, h: 32 } },
    },
    animations: {
      walk: ['walk_01', 'walk_02', 'walk_03'],
    },
  });

  // Pre-built Sprite for a single frame
  const sprite = sheet.sprites.get('walk_01');

  if (sprite) {
    sceneRoot.addChild(sprite);
  }

  // Rectangle for a single frame (useful for textureFrame)
  const frame = sheet.frames.get('walk_01');

  return sheet;
};
// #endregion guide:create-atlas

// #region guide:show-video
export const showVideo = (video: Video) => {
  // Video as a sprite texture

  const { texture: videoTexture } = video;
  const sprite = new Sprite(videoTexture);

  // A RenderTexture (offscreen render) as a sprite texture
  const rt = new RenderTexture(256, 256);
  // ... render something into rt ...
  const offscreenSprite = new Sprite(rt);

  return sprite;
};
// #endregion guide:show-video
