import { Color } from '@codexo/exojs';
import { Loader } from '@codexo/exojs/assets';
import { WebGl2Backend, type WebGpuBackend } from '@codexo/exojs/rendering/sdk';
import { RenderTexture } from '@codexo/exojs/rendering';
import { expect } from 'vitest';
import { page, server } from 'vitest/browser';

import { Camera3D } from '#rendering/3d/Camera3D';
import { GltfAssetType } from '#importers/gltf/GltfAssetType';
import { Node3D } from '#rendering/3d/Node3D';
import { SpatialPreparation } from '#rendering/3d/scene/SpatialPreparation';
import { SpatialEnvironment } from '#lighting/3d/SpatialEnvironment';
import { SpatialRenderer } from '#rendering/3d/SpatialRenderer';

const png =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAE0lEQVR4nGNscFBggAEmOAsvBwAtJADoOvXbvQAAAABJRU5ErkJggg==';
const webp = 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvA8AAAAdQoAIWpP+BiOh/AAA=';

/** Render identical unlit color patches over the actual Khronos mesh with each image route. */
export const qualifyGltfTextureLifetime = async (backend: WebGl2Backend | WebGpuBackend): Promise<void> => {
  const width = 128;
  const height = 64;
  const kind = backend instanceof WebGl2Backend ? 'webgl2' : 'webgpu';
  const jsonUrl = new URL('../../../../examples/assets/models/BoxTextured.gltf', import.meta.url);
  const binUrl = new URL('../../../../examples/assets/models/BoxTextured0.bin', import.meta.url);
  const basisUrl = new URL('../../../fixtures/basis/uastc-opaque-srgb.ktx2', import.meta.url);
  const avifUrl = new URL('../../../fixtures/modern-images/color.avif', import.meta.url);
  const documentSource = (await (await fetch(jsonUrl)).json()) as { materials: Array<Record<string, unknown>> };
  const buffer = await (await fetch(binUrl)).arrayBuffer();
  documentSource.materials[0]!.extensions = { KHR_materials_unlit: {} };
  const loader = new Loader();
  loader.variants.profile = { resolution: backend.rootResolution, textureFormats: backend.supportedTextureFormats };
  const renderer = new SpatialRenderer(backend);
  const root = new Node3D();
  const prepared = SpatialPreparation.acquire(root);
  const environment = new SpatialEnvironment();
  environment.shadowEnabled = false;
  const target = new RenderTexture(width, height, { depth: true });
  const camera = new Camera3D({ projection: 'orthographic', orthoHeight: 2, position: { x: 0, y: 0, z: 5 }, target: { x: 0, y: 0, z: 0 } });
  const view = { camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: Color.black };

  const draw = (): void => {
    prepared.prepare();
    renderer.renderView(view, target, prepared.layers, environment);
  };

  const pixel = async (x: number): Promise<number[]> => Array.from(await backend.readPixels(target, x, height / 2, 1, 1));
  let reference: number[] | undefined;
  let idleBytes: number | undefined;

  try {
    for (const [label, uri, extension] of [
      ['png', png, undefined],
      ['webp', webp, 'EXT_texture_webp'],
      ['avif', avifUrl.href, 'EXT_texture_avif'],
      ['basis', basisUrl.href, 'KHR_texture_basisu'],
    ] as const) {
      const scope = loader.createScope();
      const start = performance.now();
      const model = await scope.load({
        type: GltfAssetType,
        source: {
          json: {
            ...documentSource,
            images: label === 'avif' ? [{ uri: png }, { uri }] : [{ uri }],
            textures: [
              extension === undefined
                ? { source: 0 }
                : label === 'avif'
                  ? { source: 0, extensions: { [extension]: { source: 1 } } }
                  : { extensions: { [extension]: { source: 0 } } },
            ],
            extensionsUsed: ['KHR_materials_unlit', ...(extension === undefined ? [] : [extension])],
            extensionsRequired: extension === undefined || label === 'avif' ? [] : [extension],
          },
          buffers: [buffer],
        },
      });
      const importMs = performance.now() - start;
      const left = model.instantiate();
      const right = model.instantiate();
      left.position.x = -0.75;
      right.position.x = 0.75;
      root.addChild(left, right);
      scope.destroy();
      draw();
      const sample = await pixel(40);
      expect(await pixel(88)).toEqual(sample);
      expect(sample[0]).toBeGreaterThan(30);
      reference ??= sample;
      expect(Math.max(...sample.map((value, index) => Math.abs(value - reference![index]!)))).toBeLessThanOrEqual(
        label === 'basis' || label === 'avif' ? 8 : 0,
      );

      if ((import.meta as ImportMeta & { env: Record<string, unknown> }).env.VITE_EXOJS_CAPTURE_ASSET_FOUNDATION === '1') {
        const pixels = await backend.readPixels(target, 0, 0, width, height);
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        document.body.appendChild(canvas);

        try {
          canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(pixels), width, height), 0, 0);
          await page.screenshot({
            element: canvas,
            path: `../../../../.workspace/visual-review/current/gltf-${label}-${kind}-${server.browser}.png`,
          });
        } finally {
          canvas.remove();
        }
      }

      const residentBytes = backend.stats.gpuMemoryBytes;
      const texture = model.textures[0]!;
      let releases = 0;
      texture.addReleaseListener(() => {
        releases++;
      });
      left.destroy();
      draw();
      expect(await pixel(40)).toEqual([0, 0, 0, 255]);
      expect(await pixel(88)).toEqual(sample);
      expect(releases).toBe(0);
      right.destroy();
      draw();
      expect(await pixel(88)).toEqual([0, 0, 0, 255]);
      expect(model.destroyed).toBe(true);
      expect(releases).toBe(1);
      expect(texture.width).toBe(0);
      expect(loader.inspect()).toHaveLength(0);
      expect(backend.stats.gpuMemoryBytes).toBeLessThan(residentBytes);
      idleBytes ??= backend.stats.gpuMemoryBytes;
      expect(backend.stats.gpuMemoryBytes).toBe(idleBytes);
      console.info(
        JSON.stringify({
          kind,
          label,
          image: model.textureDefinitions[0]?.sourceMimeType ?? 'core',
          importMs,
          sample,
          residentBytes,
          releasedBytes: backend.stats.gpuMemoryBytes,
        }),
      );
    }
  } finally {
    loader.destroy();
    renderer.destroy();
    prepared.release();
    root.destroy();
    target.destroy();
    camera.destroy();
  }
};
