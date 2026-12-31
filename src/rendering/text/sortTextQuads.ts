import type { Texture } from '#rendering/texture/Texture';
import type { BlendModes } from '#rendering/types';

interface TextQuad {
  readonly atlasTexture: Texture;
  readonly shaderType: 'color' | 'msdf' | 'sdf';
  readonly blendMode: BlendModes;
}

export const sortTextQuads = (quads: TextQuad[], keys: Map<Texture, number>): void => {
  const first = quads[0];

  if (!first) {
    return;
  }

  let i = 1;

  for (; i < quads.length; i++) {
    const quad = quads[i]!;

    if (quad.atlasTexture !== first.atlasTexture || quad.shaderType !== first.shaderType || quad.blendMode !== first.blendMode) {
      break;
    }
  }

  if (i === quads.length) {
    return;
  }

  keys.set(first.atlasTexture, 0);

  for (; i < quads.length; i++) {
    const texture = quads[i]!.atlasTexture;

    if (!keys.has(texture)) {
      keys.set(texture, keys.size);
    }
  }

  quads.sort((a, b) => {
    if (a.blendMode !== b.blendMode) {
      return a.blendMode - b.blendMode;
    }

    if (a.shaderType !== b.shaderType) {
      return a.shaderType < b.shaderType ? -1 : 1;
    }

    const left = a.atlasTexture;
    const right = b.atlasTexture;

    return left === right ? 0 : left.width - right.width || left.height - right.height || keys.get(left)! - keys.get(right)!;
  });
};
