import { Color, type Seconds } from '@codexo/exojs';
import {
  BloomFilter,
  BlurFilter,
  ColorMatrixFilter,
  Container,
  CrtFilter,
  DisplacementFilter,
  DropShadowFilter,
  LutFilter,
  type Sprite,
  type Texture,
} from '@codexo/exojs/rendering';

// #region guide:filter-sprite
export const filterSprite = (sprite: Sprite) => {
  const blur = new BlurFilter({ strength: 3 });
  const tint = new ColorMatrixFilter().tint(new Color(140, 210, 255));

  sprite.filters = [blur, tint];
};
// #endregion guide:filter-sprite

// #region guide:animate-blur
export const animateBlur = (sprite: Sprite, tween: { progress: number }) => {
  const blur = new BlurFilter({ strength: 4 });
  sprite.filters = [blur];

  // Live. animate the strength without reconstructing anything
  blur.strength = tween.progress * 6;
};
// #endregion guide:animate-blur

// #region guide:grade-sprite
export const gradeSprite = (sprite: Sprite) => {
  const grade = new ColorMatrixFilter().grayscale().brightness(1.1);
  sprite.filters = [grade];

  // Live. every convenience concatenates and invalidates, no rebuild needed
  grade.reset().tint(new Color(255, 160, 120));

  // Or hand it a matrix directly: swap red and blue, leave alpha alone
  grade.matrix = [0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0];
};
// #endregion guide:grade-sprite

// #region guide:scan-lines
export const scanLines = (layer: Container, delta: Seconds) => {
  const crt = new CrtFilter({ strength: 0.8, rgbSeparation: 0.006 });
  layer.filters = [crt];

  // Advance from the scene's update; a fixed time freezes the grain.
  crt.time += delta;

  // Keep only chromatic aberration, or set both values to zero for unchanged input.
  crt.strength = 0;
};
// #endregion guide:scan-lines

// #region guide:cast-shadow
export const castShadow = (label: Sprite, orb: Sprite) => {
  label.filters = [new DropShadowFilter({ offsetX: 2, offsetY: 3, blur: 3 })];

  // A coloured glow: no offset, wide blur, saturated colour, drawn on its own
  // behind the sprite.
  const glow = new DropShadowFilter({ offsetX: 0, offsetY: 0, blur: 12, color: new Color(80, 200, 255, 0.8) });
  orb.filters = [glow];
};
// #endregion guide:cast-shadow

// #region guide:bloom-world
export const bloomWorld = (world: Container) => {
  const bloom = new BloomFilter({ threshold: 0.7, intensity: 1.4, strength: 12 });
  world.filters = [bloom];

  // Live - every setter invalidates, so the glow can be animated or tuned
  bloom.intensity = 2;
};
// #endregion guide:bloom-world

// #region guide:swap-lookup
export const swapLookup = (myPngImage: HTMLImageElement, differentLutTexture: Texture, sprite: Sprite) => {
  const lutTexture = LutFilter.fromImage(myPngImage);
  const filter = new LutFilter({ mode: '3d', size: 17 }).setLut(lutTexture);
  sprite.filters = [filter];

  // Switch LUTs live without rebuilding the filter
  filter.setLut(differentLutTexture);
};
// #endregion guide:swap-lookup

// #region guide:displace-water
export const displaceWater = (water: Sprite, rippleMap: Texture, delta: number) => {
  const haze = new DisplacementFilter({ map: rippleMap, scale: 24 });

  water.filters = [haze];

  // From the scene's update: scroll the map to animate the distortion.
  haze.offsetV += delta * 0.1;
};
// #endregion guide:displace-water

// #region guide:blur-group
export const blurGroup = (hero: Sprite, enemy: Sprite) => {
  const world = new Container();
  world.filters = [new BlurFilter({ strength: 2 })];
  world.addChild(hero); // hero is drawn into container's RT, then blurred
  world.addChild(enemy); // enemy is drawn into same RT, then blurred
};
// #endregion guide:blur-group

// #region guide:measure-blur
export const measureBlur = (sprite: Sprite) => {
  // 12 units of reach (3 x 4), then 6 more (3 x 2) out of that result: 18 units
  // on every edge, so the capture domain is 136 x 86 and the composite lands
  // 18 units up-left.
  sprite.filters = [new BlurFilter({ strength: 4 }), new BlurFilter({ strength: 2 })];
};
// #endregion guide:measure-blur
