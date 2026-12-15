import { expect } from 'vitest';

import { Color } from '#core/Color';
import { MeshMaterial } from '#rendering/material/MeshMaterial';
import { Mesh } from '#rendering/mesh/Mesh';
import { MultiRenderTarget } from '#rendering/MultiRenderTarget';
import { Shader } from '#rendering/shader/Shader';
import { Sprite } from '#rendering/sprite/Sprite';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { Texture } from '#rendering/texture/Texture';
import { TextureFormat } from '#rendering/types';
import type { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';
import type { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';

type NativeBackend = WebGl2Backend | WebGpuBackend;
const size = 16;
const vertex = (z: number) => `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_position;
out vec2 v_uv;
void main() { gl_Position = vec4(a_position, ${z}, 1.0); v_uv = a_position * 0.5 + 0.5; }`;
const wgslVertex = (z: number) => `
struct VertexOutput { @builtin(position) position: vec4<f32>, @location(0) uv: vec2<f32> };
@vertex fn vertexMain(@location(0) position: vec2<f32>) -> VertexOutput {
  var out: VertexOutput;
  out.position = vec4<f32>(position, ${z}, 1.0);
  out.uv = position * 0.5 + 0.5;
  return out;
}`;
const quad = (material: MeshMaterial): Mesh =>
  new Mesh({
    vertices: new Float32Array([-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1]),
    material,
  });
const writer = (z: number, red: number, blue: number): MeshMaterial =>
  new MeshMaterial({
    pipeline: { depthTest: true, depthWrite: true },
    shader: new Shader({
      glsl: {
        vertex: vertex(z),
        fragment: `#version 300 es
precision highp float;
layout(location = 0) out vec4 color;
void main() { color = vec4(${red}, 0.0, ${blue}, 1.0); }`,
      },
      wgsl: `${wgslVertex(z)}
@fragment fn fragmentMain() -> @location(0) vec4<f32> { return vec4<f32>(${red}, 0.0, ${blue}, 1.0); }`,
    }),
  });
const reader = (source: RenderTexture): MeshMaterial =>
  new MeshMaterial({
    textures: { u_depth: source.depthTexture! },
    shader: new Shader({
      glsl: {
        vertex: vertex(0),
        fragment: `#version 300 es
precision highp float;
uniform sampler2D u_depth;
in vec2 v_uv;
layout(location = 0) out vec4 color;
void main() { float d = texture(u_depth, v_uv).r; color = vec4(d, d, d, 1.0); }`,
      },
      wgsl: `${wgslVertex(0)}
@group(2) @binding(1) var u_depth: texture_depth_2d;
@group(2) @binding(2) var u_depthSampler: sampler;
@fragment fn fragmentMain(input: VertexOutput) -> @location(0) vec4<f32> {
 let d = textureSample(u_depth, u_depthSampler, input.uv); return vec4<f32>(d, d, d, 1.0);
}`,
    }),
  });

const middle = (pixels: Uint8ClampedArray): number[] => {
  const offset = ((size / 2) * size + size / 2) * 4;

  return Array.from(pixels.subarray(offset, offset + 4));
};

/** Exercises real attachment contents, including a target sampled during the preceding frame. */
export const qualifyDepthClear = async (backend: NativeBackend): Promise<void> => {
  const source = new RenderTexture(size, size, { depth: true });
  const output = new RenderTexture(size, size);
  const nearMaterial = writer(0.1, 1, 0);
  const near = quad(nearMaterial);
  const readMaterial = reader(source);
  const display = quad(readMaterial);
  const ordinary = new Sprite(Texture.white);

  ordinary.width = size;
  ordinary.height = size;

  const sample = async (): Promise<number[]> => {
    backend.setRenderTarget(output).clear(Color.black);
    display.render(backend);

    return middle(await backend.readPixels(output, 0, 0, size, size));
  };

  try {
    backend.setRenderTarget(source).clear(Color.black).flushPending();
    expect(await sample()).toEqual([255, 255, 255, 255]);

    backend.setRenderTarget(source).clear(Color.black);
    near.render(backend);
    backend.flushPending();
    expect((await sample())[0]).toBeLessThan(200);

    backend.setRenderTarget(source).clear(Color.black).flushPending();
    expect(await sample()).toEqual([255, 255, 255, 255]);

    // Non-depth sprite pipelines must keep their ordinary pass shape while
    // still clearing the target's owned depth, including after depth sampling.
    backend.setRenderTarget(source).clear(Color.black);
    ordinary.render(backend);
    backend.flushPending();
    expect(await sample()).toEqual([255, 255, 255, 255]);
  } finally {
    near.destroy();
    nearMaterial.destroy();
    display.destroy();
    readMaterial.destroy();
    ordinary.destroy();
    source.destroy();
    output.destroy();
  }
};

/** The far draw deliberately follows the near draw, so painter order would fail. */
export const qualifyMultisampleDepth = async (backend: NativeBackend): Promise<void> => {
  const target = new RenderTexture(size, size, { depth: 'attachment' });
  const nearMaterial = writer(0.1, 1, 0);
  const farMaterial = writer(0.9, 0, 1);
  const near = quad(nearMaterial);
  const far = quad(farMaterial);

  try {
    for (const sampleCount of [4, 1, 4]) {
      target.sampleCount = sampleCount;
      backend.setRenderTarget(target).clear(Color.black);
      near.render(backend);
      far.render(backend);
      expect(middle(await backend.readPixels(target, 0, 0, size, size))).toEqual([255, 0, 0, 255]);
    }

    // Public RenderTarget resize must resize the sampled color storage too,
    // including while depth/color sample counts change or remain multisampled.
    for (const [width, height, samples] of [
      [32, 48, 1],
      [24, 12, 4],
      [12, 24, 4],
      [16, 16, 1],
    ] as const) {
      target.resize(width, height);
      target.sampleCount = samples;
      backend.setRenderTarget(target).clear(Color.black);
      near.render(backend);
      far.render(backend);
      expect(Array.from(await backend.readPixels(target, width / 2, height / 2, 1, 1))).toEqual([255, 0, 0, 255]);
    }
  } finally {
    near.destroy();
    far.destroy();
    nearMaterial.destroy();
    farMaterial.destroy();
    target.destroy();
  }
};

/** Multi-attachment color storage is single-sample, so its owned depth must be too. */
export const qualifyMultiTargetMultisampleDepth = async (backend: NativeBackend): Promise<void> => {
  const target = new MultiRenderTarget(size, size, { formats: [TextureFormat.Rgba8, TextureFormat.Rgba8], depth: 'attachment' });

  try {
    target.sampleCount = 4;
    backend.setRenderTarget(target).clear(Color.red);
    backend.flush();
    expect(middle(await backend.readPixels(target.attachment(1), 0, 0, size, size))).toEqual([255, 0, 0, 255]);
  } finally {
    target.destroy();
  }
};

/** Validates the public DataView source contract against actual native upload APIs. */
export const qualifyRenderTextureSources = async (backend: NativeBackend): Promise<void> => {
  const inputs = [
    [TextureFormat.Rgba8, new Uint8Array([255, 0, 0, 255]), 'uint8', [255, 0, 0, 255]],
    [TextureFormat.Rgba16F, new Uint16Array([0x3c00, 0, 0, 0x3c00]), 'float32', [1, 0, 0, 1]],
    [TextureFormat.Rgba32F, new Float32Array([1, 0, 0, 1]), 'float32', [1, 0, 0, 1]],
  ] as const;

  for (const [format, bytes, dataType, expected] of inputs) {
    const target = new RenderTexture(1, 1, { format });

    try {
      target.source = new DataView(bytes.buffer);
      const pixel =
        dataType === 'float32' ? await backend.readPixels(target, 0, 0, 1, 1, 'float32') : await backend.readPixels(target, 0, 0, 1, 1);
      expect(Array.from(pixel)).toEqual(expected);
    } finally {
      target.destroy();
    }
  }
};
