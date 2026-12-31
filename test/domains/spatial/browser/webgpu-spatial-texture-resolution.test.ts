import { Color } from '@codexo/exojs';
import { RenderingContext, RenderTexture, ScaleModes, Sprite, Texture, TextureFormat, WrapModes } from '@codexo/exojs/rendering';
import { DataTexture } from '@codexo/exojs/rendering';
import { expect, test, vi } from 'vitest';

import { SpatialEnvironment } from '#lighting/3d/SpatialEnvironment';
import { Camera3D } from '#rendering/3d/Camera3D';
import { createQuad3D } from '#rendering/3d/geometryPrimitives';
import { InstancedMesh3D } from '#rendering/3d/InstancedMesh3D';
import { Material3D } from '#rendering/3d/Material3D';
import { SpatialRenderer } from '#rendering/3d/SpatialRenderer';
import { InstanceFlag, type SpatialRenderView } from '#rendering/3d/spatialTypes';

import { createWebGpuTestBackend } from '../../../rendering/browser/_backendSetup';

test('shared table textures resolve once per run and refresh live pixels, samplers and resized targets', async () => {
  const backend = await createWebGpuTestBackend(32);
  const geometry = createQuad3D(0.75, 1.5, { centeredY: true });
  const material = new Material3D({ unlit: true, castShadow: false });
  const source = new InstancedMesh3D(geometry, material);
  source.add({ position: { x: -0.5, y: 0, z: 0 } });
  source.add({ position: { x: 0.5, y: 0, z: 0 } });
  const camera = new Camera3D({ projection: 'orthographic', orthoHeight: 2, position: { x: 0, y: 0, z: 5 } });
  const target = new RenderTexture(32, 32, { depth: true });
  const environment = new SpatialEnvironment();
  environment.shadowEnabled = false;
  const view: SpatialRenderView = { camera, clear: Color.black, viewport: { x: 0, y: 0, width: 1, height: 1 } };
  const renderer = new SpatialRenderer(backend);
  const values = new Float32Array([1, 0, 0, 1]);
  const data = new DataTexture({ width: 1, height: 1, format: TextureFormat.Rgba32F, data: values });
  const input = new RenderTexture(2, 2);
  const content = new Sprite(Texture.white);
  const context = new RenderingContext(backend);
  const resolve = vi.spyOn(backend, 'getTextureBinding');
  const groups = vi.spyOn(backend.device, 'createBindGroup');
  const nativeNonfilterable = backend.isNonFilterableTexture.bind(backend);
  // Exercise the nonfilterable path even when this adapter grants optional float filtering.
  const filterability = vi
    .spyOn(backend, 'isNonFilterableTexture')
    .mockImplementation(texture => texture === data || nativeNonfilterable(texture));
  const resolutions = (texture: Texture | RenderTexture): number => resolve.mock.calls.filter(([value]) => value === texture).length;

  const draw = (): void => {
    resolve.mockClear();
    groups.mockClear();
    renderer.renderView(view, target, [source], environment);
  };

  const pixels = async (): Promise<number[][]> => [
    Array.from(await backend.readPixels(target, 8, 16, 1, 1)),
    Array.from(await backend.readPixels(target, 24, 16, 1, 1)),
  ];
  backend.device.pushErrorScope('validation');

  try {
    draw();
    expect(resolutions(Texture.white)).toBe(1);
    expect(await pixels()).toEqual([
      [255, 255, 255, 255],
      [255, 255, 255, 255],
    ]);

    source.textureBindings = { textures: [data, data] };
    source.setMaterialMeta(1, 1, InstanceFlag.Unlit);
    draw();
    expect(resolutions(data)).toBe(1);
    expect(resolutions(Texture.white)).toBe(1);
    expect(await pixels()).toEqual([
      [255, 0, 0, 255],
      [255, 0, 0, 255],
    ]);
    values.set([0, 1, 0, 1]);
    data.commit();
    const previousSampler = backend.getTextureSampler(data);
    data.wrapMode = WrapModes.Repeat;
    const nextSampler = backend.getTextureSampler(data);
    expect(nextSampler).not.toBe(previousSampler);
    draw();
    expect(resolutions(data)).toBe(1);
    expect(
      groups.mock.calls.some(([descriptor]) => {
        const entries = Array.from(descriptor.entries);

        return (
          entries.some(entry => entry.binding === 12 && entry.resource === nextSampler) &&
          entries.some(entry => entry.binding === 13 && entry.resource === nextSampler)
        );
      }),
    ).toBe(true);
    expect(await pixels()).toEqual([
      [0, 255, 0, 255],
      [0, 255, 0, 255],
    ]);

    content.width = content.height = 2;
    content.tint = Color.red;
    context.renderTo(content, { target: input, clear: Color.black });
    source.textureBindings = { textures: [input, input] };
    draw();
    expect(resolutions(input)).toBe(1);
    expect(await pixels()).toEqual([
      [255, 0, 0, 255],
      [255, 0, 0, 255],
    ]);
    input.resize(4, 4);
    content.width = content.height = 4;
    content.tint = Color.blue;
    context.renderTo(content, { target: input, clear: Color.black });
    draw();
    expect(resolutions(input)).toBe(1);
    expect(await pixels()).toEqual([
      [0, 0, 255, 255],
      [0, 0, 255, 255],
    ]);
    source.textureBindings = null;
    source.setMaterialMeta(1, 0, InstanceFlag.Unlit);
    input.destroy();
    data.destroy();
    draw();
    expect(resolutions(Texture.white)).toBe(1);
    expect(await pixels()).toEqual([
      [255, 255, 255, 255],
      [255, 255, 255, 255],
    ]);
    expect(await backend.device.popErrorScope()).toBeNull();
  } finally {
    resolve.mockRestore();
    groups.mockRestore();
    filterability.mockRestore();
    renderer.destroy();
    source.destroy();
    material.destroy();
    geometry.destroy();
    target.destroy();
    camera.destroy();
    input.destroy();
    data.destroy();
    content.destroy();
    context.destroy();
    backend.destroy();
  }
});

test('a later texture binding failure preserves invalidation for a resized earlier target', async () => {
  const backend = await createWebGpuTestBackend(32);
  const geometry = createQuad3D(0.75, 1.5, { centeredY: true });
  const material = new Material3D({ unlit: true, castShadow: false });
  const input = new RenderTexture(2, 2);
  const data = new DataTexture({ width: 1, height: 1, format: TextureFormat.Rgba32F, data: new Float32Array([0, 1, 0, 1]) });
  const source = new InstancedMesh3D(geometry, material, { textures: { textures: [input, data] } });
  source.add({ position: { x: -0.5, y: 0, z: 0 } });
  source.add({ position: { x: 0.5, y: 0, z: 0 } });
  source.setMaterialMeta(1, 1, InstanceFlag.Unlit);
  const camera = new Camera3D({ projection: 'orthographic', orthoHeight: 2, position: { x: 0, y: 0, z: 5 } });
  const target = new RenderTexture(32, 32, { depth: true });
  const environment = new SpatialEnvironment();
  environment.shadowEnabled = false;
  const view: SpatialRenderView = { camera, clear: Color.black, viewport: { x: 0, y: 0, width: 1, height: 1 } };
  const renderer = new SpatialRenderer(backend);
  const content = new Sprite(Texture.white);
  const context = new RenderingContext(backend);
  const nativeCapabilities = backend.getColorFormatCapabilities.bind(backend);
  const capabilities = vi.spyOn(backend, 'getColorFormatCapabilities').mockImplementation(format => {
    const value = nativeCapabilities(format);

    return format === TextureFormat.Rgba32F ? { ...value, filterable: false } : value;
  });
  backend.device.pushErrorScope('validation');

  try {
    content.width = content.height = 2;
    content.tint = Color.red;
    context.renderTo(content, { target: input, clear: Color.black });
    renderer.renderView(view, target, [source], environment);
    expect(Array.from(await backend.readPixels(target, 8, 16, 1, 1))).toEqual([255, 0, 0, 255]);
    expect(Array.from(await backend.readPixels(target, 24, 16, 1, 1))).toEqual([0, 255, 0, 255]);

    input.resize(4, 4);
    content.width = content.height = 4;
    content.tint = Color.blue;
    context.renderTo(content, { target: input, clear: Color.black });
    data.scaleMode = ScaleModes.Linear;
    expect(() => renderer.renderView(view, target, [source], environment)).toThrow(/float32-filterable/);
    data.scaleMode = ScaleModes.Nearest;
    renderer.renderView(view, target, [source], environment);
    backend.flushPending();
    const validation = await backend.device.popErrorScope();
    expect(validation === null ? null : validation.message).toBeNull();
    expect(Array.from(await backend.readPixels(target, 8, 16, 1, 1))).toEqual([0, 0, 255, 255]);
    expect(Array.from(await backend.readPixels(target, 24, 16, 1, 1))).toEqual([0, 255, 0, 255]);
  } finally {
    capabilities.mockRestore();
    renderer.destroy();
    source.destroy();
    material.destroy();
    geometry.destroy();
    target.destroy();
    camera.destroy();
    input.destroy();
    data.destroy();
    content.destroy();
    context.destroy();
    backend.destroy();
  }
});
