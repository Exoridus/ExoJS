import { describe, expect, test } from 'vitest';

import { Camera3D } from '#rendering/3d/Camera3D';
import { createBox3D, createQuad3D } from '#rendering/3d/geometryPrimitives';
import { InstancedMesh3D } from '#rendering/3d/InstancedMesh3D';
import { SpatialOcclusion } from '#rendering/3d/rendering/SpatialOcclusion';
import { PreparedLayer } from '#rendering/3d/rendering/spatialRendering';
import { InstanceFlag } from '#rendering/3d/spatialTypes';

describe('conservative spatial occlusion', () => {
  test.each(['webgl2', 'webgpu'] as const)('continuous sphere oracle, moving eye, doorway and hierarchy (%s)', depth => {
    const walls = new InstancedMesh3D(createQuad3D(2.2, 3.7, { centeredY: true }));
    walls.add({ position: { x: -2.1, y: 0, z: -4 } });
    walls.add({ position: { x: 2.1, y: 0, z: -4 } });
    const occlusion = new SpatialOcclusion([
      { layer: walls, slot: 0 },
      { layer: walls, slot: 1 },
    ]);
    const props = new InstancedMesh3D(createBox3D(0.28 / 3, 0.28 / 3, 0.28 / 3), undefined, { initialCapacity: 4096 });
    const camera = new Camera3D({ fovY: Math.PI / 2, far: Infinity });

    for (let k = 0; k < 4096; k++) {
      const i = (k >> 9) * 8 + (k % 8);
      const j = ((k >> 6) % 8) * 8 + ((k >> 3) % 8);
      props.add({ position: { x: (i - 31.5) * 0.24, y: (j - 31.5) * 0.14, z: -8 - (j % 4) }, scale: { x: i % 2 ? 1 : -1, y: 1, z: 1 } });
    }

    const layers = [props, walls];
    const selection = new PreparedLayer(props, props.textureBindings);

    for (const eye of [0, -1, 1, 0.05, -0.05, 0]) {
      camera.position.x = eye;
      camera.sync(depth, 16 / 9);
      expect(occlusion._prepare(camera, depth, 1920, 1080, layers)).toBe(occlusion);
      expect(occlusion._applies(walls)).toBe(false);
      expect(occlusion._applies(props)).toBe(true);
      expect(selection.prepare(camera, false, camera.frustum, occlusion)).toBe(true);
      expect(props.lastVisibilityStrategy).toBe('hierarchical');
      expect(props.lastTestedInstances).toBeLessThan(4096);
      const visible = new Set(selection.mainOrder.subarray(0, selection.mainCount));
      let exact = 0;

      for (let i = 0; i < props.count; i++) {
        const x = props._centers[i * 4]! - eye,
          y = props._centers[i * 4 + 1]!,
          z = -props._centers[i * 4 + 2]!,
          r = props._centers[i * 4 + 3]!;
        const edge = (t: number, a: number, b: number) => 4 * t - a * z > r * Math.hypot(4, a) && b * z - 4 * t > r * Math.hypot(4, b);
        const covered = z - r > 4 && edge(y, -1.85, 1.85) && (edge(x, -3.2 - eye, -1 - eye) || edge(x, 1 - eye, 3.2 - eye));

        if (covered) {
          exact++;
        }

        if (!visible.has(i) && !covered) {
          throw new Error(`Partly exposed slot ${i}`);
        }

        if (visible.has(i) === occlusion._hidden(props._centers, i * 4)) {
          throw new Error(`Tree differs at slot ${i}`);
        }
      }

      if (eye === 0) {
        expect(exact).toBe(2286);
      }

      expect(4096 - visible.size).toBeGreaterThan(exact * 0.94);
      expect(selection.prepare(camera, false, camera.frustum, occlusion)).toBe(false);
    }

    expect(props._prepareVisibility(camera, true, camera.frustum, occlusion)).toBe(4096);
    walls.visible = false;
    expect(occlusion._prepare(camera, depth, 1920, 1080, layers)).toBeNull();
    selection.prepare(camera, false, camera.frustum);
    expect(selection.mainCount).toBe(4096);
    walls.destroy();
    walls.geometry.destroy();
    props.destroy();
    props.geometry.destroy();
    camera.destroy();
  });
  test('opening, changing and withdrawing a face never reuses a stale selection', () => {
    const wall = new InstancedMesh3D(createQuad3D(2, 2, { centeredY: true }));
    wall.add({ position: { x: 0, y: 0, z: -2 } });
    const props = new InstancedMesh3D(createBox3D(0.1, 0.1, 0.1));

    for (const [x, z] of [
      [0, -4],
      [0.99, -4],
      [0, -2],
      [0, -1.5],
      [1.5, -4],
    ] as const) {
      props.add({ position: { x, y: 0, z } });
    }

    const camera = new Camera3D({ projection: 'orthographic', orthoHeight: 6 }).sync();
    const selection = new PreparedLayer(props, props.textureBindings);
    const coverage = new SpatialOcclusion([{ layer: wall, slot: 0 }]);
    const layers = [props, wall];

    const read = () => {
      const active = coverage._prepare(camera, 'webgl2', 640, 640, layers);
      selection.prepare(camera, false, camera.frustum, active);

      return Array.from(selection.mainOrder.subarray(0, selection.mainCount));
    };

    expect(read()).toEqual([1, 2, 3, 4]);
    wall.setPositionFast(0, 2, 0, -2);
    expect(read()).toEqual([0, 1, 2, 3]);
    props.frustumCulling = false;
    expect(read()).toHaveLength(5);
    props.frustumCulling = true;
    wall.material.transparency = 'cutout';
    expect(read()).toHaveLength(5);
    wall.material.transparency = 'opaque';
    wall.setMaterialMeta(0, 0, InstanceFlag.AlphaCutout);
    expect(read()).toHaveLength(5);
    wall.setMaterialMeta(0, 0, InstanceFlag.BillboardSpherical);
    expect(read()).toHaveLength(5);
    wall.setMaterialMeta(0, 0, 0);
    expect(read()).toHaveLength(4);
    wall.setPositionFast(0, 0, 0, -0.05);
    expect(read()).toHaveLength(5);
    wall.setPositionFast(0, 0, 0, -2);
    expect(coverage._prepare(camera, 'webgl2', 640, 640, [props])).toBeNull();
    wall.material.cullMode = 'front';
    expect(read()).toHaveLength(5);
    wall.material.cullMode = 'back';
    expect(read()).toHaveLength(4);
    const indices = new Uint16Array([0, 1, 2, 0, 1, 3]);
    wall.geometry.update(wall.geometry.vertices, indices);
    expect(read()).toHaveLength(5);
    wall.remove(0);
    expect(read()).toHaveLength(5);
    wall.destroy();
    wall.geometry.destroy();
    props.destroy();
    props.geometry.destroy();
    camera.destroy();
  });
});
