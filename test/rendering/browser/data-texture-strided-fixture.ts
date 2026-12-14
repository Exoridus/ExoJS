import { ShaderFilter } from '#rendering/filters/ShaderFilter';
import { DataTexture, type DataTextureFormat } from '#rendering/texture/DataTexture';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { TextureFormat } from '#rendering/types';

export const stridedTextureWidth = 13;
export const stridedTextureHeight = 9;
export const stridedTextureFormats = [TextureFormat.R8, TextureFormat.Rgba8, TextureFormat.R32F, TextureFormat.Rgba32F] as const;

interface UpdateRectangle {
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export const stridedTextureUpdates: readonly UpdateRectangle[] = [
  { name: 'multirow inset', x: 2, y: 1, width: 7, height: 5 },
  { name: 'moved and smaller inset', x: 8, y: 5, width: 3, height: 2 },
  { name: 'single row', x: 4, y: 3, width: 6, height: 1 },
  { name: 'full-width band', x: 0, y: 6, width: 13, height: 2 },
  { name: 'bottom and right edges', x: 9, y: 6, width: 4, height: 3 },
  { name: 'last texel', x: 12, y: 8, width: 1, height: 1 },
  { name: 'moved narrow column', x: 1, y: 4, width: 2, height: 4 },
];

// Integer texel loads cover numeric float textures without the optional WebGPU
// float32-filterable feature. Both shaders address top-left logical pixels.
const glsl = `#version 300 es
precision highp float;
precision highp sampler2D;

uniform vec2 uResolution;
uniform sampler2D uTable;
out vec4 fragColor;

void main() {
    ivec2 pixel = ivec2(gl_FragCoord.xy);
    pixel.y = int(uResolution.y) - 1 - pixel.y;
    fragColor = texelFetch(uTable, pixel, 0);
}
`;

const wgsl = `
@group(0) @binding(0) var<uniform> uResolution: vec2<f32>;
@group(0) @binding(1) var uTexture: texture_2d<f32>;
@group(0) @binding(2) var uSampler: sampler;
@group(1) @binding(1) var uTable: texture_2d<f32>;
@group(1) @binding(2) var uTableSampler: sampler;

@fragment
fn fragmentMain(@builtin(position) position: vec4<f32>) -> @location(0) vec4<f32> {
    return textureLoad(uTable, vec2<i32>(position.xy), 0);
}
`;

// Binary channels survive normalized-byte output exactly, independently of
// float quantization. The pattern varies within rows and between generations.
const colorAt = (x: number, y: number, generation: number, channels: number): readonly [number, number, number, number] => {
  const seed = ((x + 1) * 0x45d_9f3b) ^ ((y + 1) * 0x119d_e1f3) ^ (generation * 0x27d4_eb2d);
  const bits = seed ^ (seed >>> 16);

  return [(bits & 1) * 255, channels === 4 ? ((bits >>> 2) & 1) * 255 : 0, channels === 4 ? ((bits >>> 4) & 1) * 255 : 0, 255];
};

export const createStridedTextureFixture = (format: DataTextureFormat) => {
  const channels = format === TextureFormat.R8 || format === TextureFormat.R32F ? 1 : 4;
  const floating = format === TextureFormat.R32F || format === TextureFormat.Rgba32F;
  const elements = stridedTextureWidth * stridedTextureHeight * channels;
  const prefix = 7;
  const suffix = 11;
  const storage = floating ? new Float32Array(prefix + elements + suffix) : new Uint8Array(prefix + elements + suffix);

  storage.fill(floating ? 0.25 : 173);

  // The upload must address the view, not its backing ArrayBuffer. Prefix and
  // suffix contain values that never occur in the independent expected image.
  const data = floating
    ? new Float32Array(storage.buffer, prefix * Float32Array.BYTES_PER_ELEMENT, elements)
    : new Uint8Array(storage.buffer, prefix, elements);
  const texture = new DataTexture({ width: stridedTextureWidth, height: stridedTextureHeight, format, data });
  const input = new RenderTexture(stridedTextureWidth, stridedTextureHeight);
  const target = new RenderTexture(stridedTextureWidth, stridedTextureHeight);
  const filter = new ShaderFilter({ glsl: { fragment: glsl }, wgsl, textures: { uTable: texture } });
  const generations = new Uint8Array(stridedTextureWidth * stridedTextureHeight);
  let uncommittedValue: number | undefined;

  const writePixel = (x: number, y: number, generation: number): void => {
    const color = colorAt(x, y, generation, channels);
    const offset = (y * stridedTextureWidth + x) * channels;

    for (let channel = 0; channel < channels; channel++) {
      data[offset + channel] = floating ? color[channel]! / 255 : color[channel]!;
    }
  };

  for (let y = 0; y < stridedTextureHeight; y++) {
    for (let x = 0; x < stridedTextureWidth; x++) {
      writePixel(x, y, 0);
    }
  }

  const expectedPixels = (): Uint8ClampedArray => {
    const expected = new Uint8ClampedArray(stridedTextureWidth * stridedTextureHeight * 4);

    // Reconstruct from logical committed generations, never from uploaded data,
    // packing code, backend state or a previous GPU readback.
    for (let index = 0; index < generations.length; index++) {
      expected.set(colorAt(index % stridedTextureWidth, Math.floor(index / stridedTextureWidth), generations[index]!, channels), index * 4);
    }

    return expected;
  };

  const update = (rectangle: UpdateRectangle, generation: number): void => {
    if (rectangle.x === 0 && rectangle.y === 0) {
      throw new Error('The update must leave the uncommitted corner outside its rectangle.');
    }

    for (let y = rectangle.y; y < rectangle.y + rectangle.height; y++) {
      for (let x = rectangle.x; x < rectangle.x + rectangle.width; x++) {
        writePixel(x, y, generation);
        generations[y * stridedTextureWidth + x] = generation;
      }
    }

    // A mistakenly widened/full upload must fail even when it would reproduce
    // all committed pixels: this CPU mutation is deliberately not committed.
    uncommittedValue = data[0]!;
    data[0] = (floating ? 1 : 255) - uncommittedValue;
    texture.commitRect(rectangle.x, rectangle.y, rectangle.width, rectangle.height);
  };

  const restoreUncommitted = (): void => {
    if (uncommittedValue !== undefined) {
      data[0] = uncommittedValue;
      uncommittedValue = undefined;
    }
  };

  const destroy = (): void => {
    filter.destroy();
    texture.destroy();
    input.destroy();
    target.destroy();
  };

  return { texture, input, target, filter, expectedPixels, update, restoreUncommitted, destroy };
};
