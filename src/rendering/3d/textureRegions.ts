import { TextureRegion } from '#rendering/texture/TextureRegion';

/** Preserve dynamic whole-texture descriptors and refresh explicit atlas UVs only when their source dimensions change. */
export const refreshSpatialRegion = (source: TextureRegion, previous: TextureRegion = source): TextureRegion => {
  const texture = source.texture;

  if (texture.width <= 0 || texture.height <= 0) {
    return source;
  }

  const u0 = source.x / texture.width;
  const v0 = source.y / texture.height;
  const u1 = (source.x + source.width) / texture.width;
  const v1 = (source.y + source.height) / texture.height;

  if (previous.u0 === u0 && previous.v0 === v0 && previous.u1 === u1 && previous.v1 === v1) {
    return previous;
  }

  return new TextureRegion(texture, {
    x: source.x,
    y: source.y,
    width: source.width,
    height: source.height,
    extrusion: source.extrusion,
  });
};
