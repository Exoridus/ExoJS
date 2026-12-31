import { Color, type Scene, type Seconds } from '@codexo/exojs';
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
export const filterSprite = (scene: Scene, sprite: Sprite) => {
  const blur = scene.track(new BlurFilter({ strength: 3 }));
  const tint = scene.track(new ColorMatrixFilter().tint(new Color(140, 210, 255)));

  sprite.filters = [blur, tint];
};
// #endregion guide:filter-sprite

// #region guide:animate-blur
export const animateBlur = (scene: Scene, sprite: Sprite) => {
  const blur = scene.track(new BlurFilter({ strength: 4 }));
  sprite.filters = [blur];

  return (progress: number) => {
    blur.strength = progress * 6;
  };
};
// #endregion guide:animate-blur

// #region guide:grade-sprite
export const gradeSprite = (scene: Scene, sprite: Sprite) => {
  const grade = scene.track(new ColorMatrixFilter().grayscale().brightness(1.1));
  sprite.filters = [grade];

  return grade;
};
// #endregion guide:grade-sprite

// #region guide:scan-lines
export const scanLines = (scene: Scene, layer: Container) => {
  const crt = scene.track(new CrtFilter({ strength: 0.8, rgbSeparation: 0.006 }));
  layer.filters = [crt];

  return (delta: Seconds) => {
    crt.time += delta;
  };
};
// #endregion guide:scan-lines

// #region guide:cast-shadow
export const castShadow = (scene: Scene, label: Sprite, orb: Sprite) => {
  label.filters = [scene.track(new DropShadowFilter({ offsetX: 2, offsetY: 3, blur: 3 }))];

  // A coloured glow: no offset, wide blur, saturated colour, drawn on its own
  // behind the sprite.
  const glow = scene.track(new DropShadowFilter({ offsetX: 0, offsetY: 0, blur: 12, color: new Color(80, 200, 255, 0.8) }));
  orb.filters = [glow];
};
// #endregion guide:cast-shadow

// #region guide:bloom-world
export const bloomWorld = (scene: Scene, world: Container) => {
  const bloom = scene.track(new BloomFilter({ threshold: 0.7, intensity: 1.4, strength: 12 }));
  world.filters = [bloom];

  return bloom;
};
// #endregion guide:bloom-world

// #region guide:swap-lookup
export const applyLookup = (scene: Scene, sprite: Sprite, image: HTMLImageElement) => {
  const table = scene.track(LutFilter.fromImage(image));
  const filter = scene.track(new LutFilter({ mode: '3d', size: 17 }));
  filter.setLut(table);
  sprite.filters = [filter];

  return filter;
};
// #endregion guide:swap-lookup

// #region guide:displace-water
export const displaceWater = (scene: Scene, water: Sprite, rippleMap: Texture) => {
  const haze = scene.track(new DisplacementFilter({ map: rippleMap, scale: 24 }));

  water.filters = [haze];

  return (delta: Seconds) => {
    haze.offsetV += delta * 0.1;
  };
};
// #endregion guide:displace-water

// #region guide:blur-group
export const blurGroup = (scene: Scene, hero: Sprite, enemy: Sprite) => {
  const world = new Container();
  world.filters = [scene.track(new BlurFilter({ strength: 2 }))];
  world.addChild(hero); // hero is drawn into container's RT, then blurred
  world.addChild(enemy);

  return world;
};
// #endregion guide:blur-group

// #region guide:measure-blur
export const measureBlur = (scene: Scene, sprite: Sprite) => {
  // 12 units of reach (3 x 4), then 6 more (3 x 2) out of that result: 18 units
  // on every edge, so the capture domain is 136 x 86 and the composite lands
  // 18 units up-left.
  sprite.filters = [scene.track(new BlurFilter({ strength: 4 })), scene.track(new BlurFilter({ strength: 2 }))];
};
// #endregion guide:measure-blur
