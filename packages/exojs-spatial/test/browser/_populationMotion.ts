import { Color, RenderTexture } from '@codexo/exojs';
import type { WebGl2Backend, WebGpuBackend } from '@codexo/exojs/renderer-sdk';
import { expect, test } from 'vitest';

import { Camera3D } from '#Camera3D';
import { createBox3D } from '#geometryPrimitives';
import { InstancedMesh3D } from '#InstancedMesh3D';
import { Material3D } from '#Material3D';
import { SpatialEnvironment } from '#SpatialEnvironment';
import { SpatialRenderer } from '#SpatialRenderer';
import { InstanceFlag, type SpatialRenderView } from '#spatialTypes';

type Backend = WebGl2Backend | WebGpuBackend;
type SpatialRendererOptions = NonNullable<ConstructorParameters<typeof SpatialRenderer>[1]>;

const count = 2048;
const size = 96;

export const populationMotion = (name: string, create: (size: number) => Promise<Backend>, options: SpatialRendererOptions = {}): void => {
  test.each([
    [false, false],
    [true, false],
    [true, true],
  ])(
    `${name}: parent motion matches world records without rewriting instances (culling %s, billboards %s)`,
    async (frustumCulling, billboards) => {
      const backend = await create(size);
      const geometry = createBox3D(0.5, 0.7, 0.4);
      const material = new Material3D({ color: 0xffffff });
      const environment = new SpatialEnvironment();
      environment.shadowEnabled = true;
      const camera = new Camera3D({ position: { x: 0, y: 4, z: 14 }, near: 0.1, far: 60 });
      const view: SpatialRenderView = { camera, clear: Color.black, viewport: { x: 0, y: 0, width: 1, height: 1 } };
      const visibility = options.gpuVisibility === undefined ? 'cpu' : 'gpu';

      const build = () => {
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

        return { source, target: new RenderTexture(size, size, { depth: true }), renderer: new SpatialRenderer(backend, options) };
      };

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
};
