import type { UniformValue } from '#rendering/material/Material';
import type { RenderTexture } from '#rendering/texture/RenderTexture';
import type { Texture } from '#rendering/texture/Texture';

/** Preserve typed-array identity and marshal scalar/tuple material values for native GLSL uniforms. @internal */
export const marshalMaterialUniform = (value: Exclude<UniformValue, Texture | RenderTexture>): Float32Array | Int32Array => {
  if (value instanceof Float32Array || value instanceof Int32Array) {
    return value;
  }

  return new Float32Array(typeof value === 'number' ? [value] : value);
};
