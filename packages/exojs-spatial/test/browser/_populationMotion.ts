import { Color, RenderTexture } from '@codexo/exojs';
import type { WebGl2Backend, WebGpuBackend } from '@codexo/exojs/renderer-sdk';
import { expect, test } from 'vitest';

import { Camera3D } from '#Camera3D';
import type { Geometry3D } from '#Geometry3D';
import { createBox3D } from '#geometryPrimitives';
import { InstancedMesh3D } from '#InstancedMesh3D';
import { Material3D } from '#Material3D';
import { PbrMaterial3D } from '#pbr/PbrMaterial3D';
import { PointLight3D } from '#PointLight3D';
import { SpatialEnvironment } from '#SpatialEnvironment';
import { SpatialRenderer } from '#SpatialRenderer';
import { InstanceFlag, type SpatialRenderView } from '#spatialTypes';

type Backend = WebGl2Backend | WebGpuBackend;
type SpatialRendererOptions = NonNullable<ConstructorParameters<typeof SpatialRenderer>[1]>;

const count = 2048;
const size = 96;

const createPopulation = (
  geometry: Geometry3D,
  material: Material3D,
  frustumCulling: boolean,
  billboards: boolean,
  visibility: 'cpu' | 'gpu',
): InstancedMesh3D => {
  const source = new InstancedMesh3D(geometry, material, { initialCapacity: count, frustumCulling, visibility });

  for (let slot = 0; slot < count; slot++) {
    source.add({
      position: { x: (slot % 32) - 16, y: (slot % 7) * 0.5 - 1.5, z: Math.floor(slot / 32) * 0.7 - 30 },
      scale: { x: slot % 5 === 0 ? -1 : 1, y: 1 + (slot % 3) * 0.25, z: 0.75 },
      color: [(slot % 4) / 3, (slot % 5) / 4, 1, 1],
      flags:
        InstanceFlag.CastShadow |
        InstanceFlag.ReceiveShadow |
        (billboards ? [0, InstanceFlag.BillboardCylindrical, InstanceFlag.BillboardSpherical, 0][slot % 4]! : 0),
    });
  }

  return source;
};

export const populationMotion = (name: string, create: (size: number) => Promise<Backend>, options: SpatialRendererOptions = {}): void => {
  test.each([
    [false, false, false],
    [true, false, false],
    [true, true, false],
    [true, true, true],
  ])(
    `${name}: parent motion matches world records without rewriting instances (culling %s, billboards %s, PBR %s)`,
    async (frustumCulling, billboards, pbr) => {
      const backend = await create(size);
      const geometry = createBox3D(0.5, 0.7, 0.4);
      const material = pbr ? new PbrMaterial3D({ metallicFactor: 0.2, roughnessFactor: 0.6 }) : new Material3D({ color: 0xffffff });
      const environment = new SpatialEnvironment();
      environment.shadowEnabled = true;
      environment.pointLights.push(new PointLight3D({ position: { x: 1, y: 2, z: 0 }, color: [1, 0.4, 0.2], radius: 8, intensity: 3 }));
      const camera = new Camera3D({ position: { x: 0, y: 4, z: 14 }, near: 0.1, far: 60 });
      const view: SpatialRenderView = { camera, clear: Color.black, viewport: { x: 0, y: 0, width: 1, height: 1 } };
      const visibility = options.gpuVisibility === undefined ? 'cpu' : 'gpu';

      const build = () => ({
        source: createPopulation(geometry, material, frustumCulling, billboards, visibility),
        target: new RenderTexture(size, size, { depth: true }),
        renderer: new SpatialRenderer(backend, options),
      });

      const moved = build();
      const reference = build();

      const compare = async (edit: (source: InstancedMesh3D) => void, world = false): Promise<number> => {
        edit(moved.source);
        edit(reference.source);
        // Reading world records keeps the reference on the CPU path.
        reference.source.syncWorldData();
        moved.renderer.resetFrameMetrics();
        moved.renderer.renderView(view, moved.target, [moved.source], environment);
        reference.renderer.renderView(view, reference.target, [reference.source], environment);
        expect(moved.source._population !== null).toBe(!world);
        expect(reference.source._population).toBeNull();
        const actual = await backend.readPixels(moved.target, 0, 0, size, size);
        const expected = await backend.readPixels(reference.target, 0, 0, size, size);
        let different = 0;

        for (let index = 0; index < actual.length; index += 4) {
          if (
            Math.abs(actual[index]! - expected[index]!) +
              Math.abs(actual[index + 1]! - expected[index + 1]!) +
              Math.abs(actual[index + 2]! - expected[index + 2]!) >
            3
          ) {
            different++;
          }
        }

        expect(actual.some((value, index) => index % 4 === 0 && value > 0)).toBe(true);
        // Composition in single precision may move a silhouette sample, never an instance.
        expect(different).toBeLessThanOrEqual(4);

        return moved.renderer.metrics.instanceUploadedBytes;
      };

      try {
        await compare(() => undefined, true);
        expect(
          await compare(source => {
            source.setPosition(0.5, 0, 0);
          }),
        ).toBeGreaterThan(0);

        for (let frame = 1; frame < 4; frame++) {
          expect(
            await compare(source => {
              source.setPosition(frame * 0.7, frame * -0.3, frame);
              source.setRotationEuler(0.4 * frame, 0.1 * frame);
              source.setScale(1, billboards ? 1 : 1 + frame * 0.2, billboards ? 1 : 0.8);
            }),
          ).toBe(0);
        }

        expect(
          await compare(source => {
            source.setPositionFast(5, 1, 1, 4);
          }),
        ).toBe(48);

        // A reflected parent returns to complete world records.
        await compare(source => {
          source.setScale(-1, 1, 1);
        }, true);
      } finally {
        for (const { source, target, renderer } of [moved, reference]) {
          renderer.destroy();
          source.destroy();
          target.destroy();
        }

        material.destroy();
        geometry.destroy();
        camera.destroy();
        backend.destroy();
      }
    },
  );

  test(`${name}: local records survive the loss of their graphics device`, async () => {
    const first = await create(size);
    const geometry = createBox3D(0.5, 0.7, 0.4);
    const material = new Material3D({ color: 0xffffff });
    const environment = new SpatialEnvironment();
    environment.shadowEnabled = true;
    const camera = new Camera3D({ position: { x: 0, y: 4, z: 14 }, near: 0.1, far: 60 });
    const view: SpatialRenderView = { camera, clear: Color.black, viewport: { x: 0, y: 0, width: 1, height: 1 } };
    const source = createPopulation(geometry, material, true, false, options.gpuVisibility === undefined ? 'cpu' : 'gpu');
    const target = new RenderTexture(size, size, { depth: true });
    let backend = first;
    let renderer = new SpatialRenderer(backend, options);

    const draw = async (): Promise<{ pixels: number[]; uploaded: number }> => {
      renderer.resetFrameMetrics();
      renderer.renderView(view, target, [source], environment);
      const uploaded = renderer.metrics.instanceUploadedBytes;

      return { pixels: Array.from(await backend.readPixels(target, 0, 0, size, size)), uploaded };
    };

    try {
      await draw();
      source.setPosition(0.5, 0, 0);
      await draw();
      source.setPosition(1.5, -0.4, 2).setRotationEuler(0.5, 0.2);
      const before = await draw();
      expect(source._population).not.toBeNull();
      expect(before.uploaded).toBe(0);
      expect(before.pixels.some((value, index) => index % 4 === 0 && value > 0)).toBe(true);

      if (!('device' in first)) {
        const canvas = first.context.canvas as HTMLCanvasElement;
        document.body.append(canvas);
        const restored = new Promise<void>(resolve => first.onContextRestored.once(() => resolve()));
        first.context.getExtension('WEBGL_lose_context')!.loseContext();
        // Motion while the context is gone must be part of the first restored frame.
        source.setPosition(9, 9, 9);
        renderer.renderView(view, target, [source], environment);
        await restored;
        canvas.remove();
      } else {
        const lost = new Promise<void>(resolve => first.onDeviceLost.once(() => resolve()));
        first.device.destroy();
        await lost;
        source.setPosition(9, 9, 9);
        renderer.resetFrameMetrics();
        renderer.renderView(view, target, [source], environment);
        expect(renderer.metrics.drawCalls).toBe(0);
        renderer.destroy();
        backend = await create(size);
        renderer = new SpatialRenderer(backend, options);
      }

      source.setPosition(1.5, -0.4, 2);
      const after = await draw();
      expect(source._population).not.toBeNull();
      expect(after.pixels).toEqual(before.pixels);
      expect(after.uploaded).toBeGreaterThanOrEqual(count * 96);

      source.setPosition(0, 0, 1);
      const moved = await draw();
      expect(moved.uploaded).toBe(0);
      expect(moved.pixels).not.toEqual(before.pixels);
    } finally {
      renderer.destroy();
      source.destroy();
      target.destroy();
      material.destroy();
      geometry.destroy();
      camera.destroy();
      backend.destroy();

      if (backend !== first) {
        first.destroy();
      }
    }
  }, 30_000);
};
