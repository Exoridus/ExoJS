import { Color } from '@codexo/exojs';
import { Loader } from '@codexo/exojs/assets';
import { RenderTexture } from '@codexo/exojs/rendering';
import type { WebGl2Backend, WebGpuBackend } from '@codexo/exojs/rendering/sdk';
import { expect } from 'vitest';

import { GltfAssetType } from '#importers/gltf/GltfAssetType';
import { SpatialEnvironment } from '#lighting/3d/SpatialEnvironment';
import { Camera3D } from '#rendering/3d/Camera3D';
import { Node3D } from '#rendering/3d/Node3D';
import { SpatialPreparation } from '#rendering/3d/scene/SpatialPreparation';
import { SpatialRenderer } from '#rendering/3d/SpatialRenderer';

/** Reuse the licensed Khronos BoxTextured geometry. Alternate the textured and solid pipelines on live batches. */
export const qualifyGltfScene = async (backend: WebGl2Backend | WebGpuBackend): Promise<void> => {
  const source = (await (await fetch(new URL('../../../../examples/assets/models/BoxTextured.gltf', import.meta.url))).json()) as {
    meshes: Array<{ primitives: Array<Record<string, unknown>> }>;
    buffers: unknown[];
    bufferViews: unknown[];
    accessors: unknown[];
  };
  const box = await (await fetch(new URL('../../../../examples/assets/models/BoxTextured0.bin', import.meta.url))).arrayBuffer();
  const data = new Float32Array([-0.5, 0, 0, 0.5, 0, 0, 100, 0, 0, 0.75, 0.75, 0.75, -0.75, 0.75, 0.75, 1, 1, 1]);
  const instancing = 'EXT_mesh_gpu_instancing';
  const variants = 'KHR_materials_variants';
  const unlit = 'KHR_materials_unlit';
  const extensionsUsed = [instancing, variants, unlit, 'KHR_materials_transmission', 'KHR_materials_volume'];
  const buffer = source.buffers.push({ byteLength: data.byteLength }) - 1;

  const attribute = (byteOffset: number): number => {
    const bufferView = source.bufferViews.push({ buffer, byteOffset, byteLength: 36 }) - 1;

    return source.accessors.push({ bufferView, type: 'VEC3', componentType: 5126, count: 3 }) - 1;
  };

  source.meshes[0]!.primitives[0]!.extensions = {
    [variants]: {
      mappings: [
        { material: 1, variants: [0] },
        { material: 2, variants: [1] },
      ],
    },
  };
  const json = {
    ...source,
    extensionsUsed,
    extensionsRequired: extensionsUsed,
    extensions: { [variants]: { variants: [{ name: 'Mint' }, { name: 'Glass' }] } },
    nodes: [{ mesh: 0, extensions: { [instancing]: { attributes: { TRANSLATION: attribute(0), SCALE: attribute(36) } } } }],
    images: [
      {
        uri: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAE0lEQVR4nGNscFBggAEmOAsvBwAtJADoOvXbvQAAAABJRU5ErkJggg==',
      },
    ],
    materials: [
      { extensions: { [unlit]: {} }, pbrMetallicRoughness: { baseColorTexture: { index: 0 }, baseColorFactor: [1, 0, 0, 1] } },
      { extensions: { [unlit]: {} }, pbrMetallicRoughness: { baseColorFactor: [0, 1, 0, 1] } },
      {
        extensions: {
          KHR_materials_transmission: { transmissionFactor: 1 },
          KHR_materials_volume: { thicknessFactor: 1, attenuationDistance: 0.75, attenuationColor: [0.5, 1, 1] },
        },
        pbrMetallicRoughness: { metallicFactor: 0, roughnessFactor: 0 },
      },
    ],
  };
  const loader = new Loader();
  const scope = loader.createScope();
  const renderer = new SpatialRenderer(backend);
  const root = new Node3D();
  const prepared = SpatialPreparation.acquire(root);
  const environment = new SpatialEnvironment();
  environment.shadowEnabled = false;
  const target = new RenderTexture(128, 64, { depth: true });
  const camera = new Camera3D({ projection: 'orthographic', orthoHeight: 2, position: { x: 0, y: 0, z: 5 }, target: { x: 0, y: 0, z: 0 } });

  const draw = async (clear = Color.black): Promise<number[][]> => {
    renderer.resetFrameMetrics();
    prepared.prepare();
    renderer.renderView({ camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear }, target, prepared.layers, environment);
    const pixels = await backend.readPixels(target, 0, 32, 128, 1);

    return [16, 48, 80, 112].map(x => Array.from(pixels.slice(x * 4, x * 4 + 3)));
  };

  try {
    const model = await scope.load({ type: GltfAssetType, source: { json, buffers: [box, data.buffer] } });
    const left = model.instantiate();
    const right = model.instantiate().selectVariant('Mint');
    left.position.x = -1;
    right.position.x = 1;
    root.addChild(left, right);
    scope.destroy();
    const first = await draw();
    const [red, , green] = first;
    expect(red![0]).toBeGreaterThan(30);
    expect(red![1]).toBe(0);
    expect(green![1]).toBeGreaterThan(200);
    expect(green![0]).toBe(0);
    expect(first).toEqual([red, red, green, green]);
    expect(renderer.metrics.visibleInstances).toBe(4);
    expect(renderer.metrics.culledInstances).toBe(2);
    expect(renderer.metrics.sceneColorPasses).toBe(0);

    const original = left.getInstancedMesh(0);
    left.selectVariant('Glass');
    environment.sunIntensity = 0;
    environment.ambientIntensity = 0;
    const glass = await draw(Color.white);
    expect(renderer.metrics.sceneColorPasses).toBe(1);
    expect(left.getInstancedMesh(0)).toBe(original);
    expect(glass[0]).toEqual(glass[1]);
    // Both instances span one attenuation distance. Red transmits 0.5 × 0.96 after dielectric reflection.
    expect(glass[0]![0]).toBeGreaterThan(118);
    expect(glass[0]![0]).toBeLessThan(126);
    expect(glass[0]![1]).toBeGreaterThan(240);
    expect(glass.slice(2)).toEqual([green, green]);

    left.selectVariant(0);
    right.resetVariant();
    expect(await draw()).toEqual([green, green, red, red]);
    expect(await draw()).toEqual([green, green, red, red]);
    expect(renderer.metrics.instanceUploadedBytes).toBe(0);
    expect(renderer.metrics.sceneColorPasses).toBe(0);
    left.destroy();
    expect(await draw()).toEqual([[0, 0, 0], [0, 0, 0], red, red]);
    right.destroy();
    await draw();
    expect(model.destroyed).toBe(true);
  } finally {
    loader.destroy();
    renderer.destroy();
    prepared.release();
    root.destroy();
    target.destroy();
    camera.destroy();
  }
};
