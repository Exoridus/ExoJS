import { Color } from '@codexo/exojs';
import { BoxShape, Cloth2D, Fracture2D, PhysicsBody, PhysicsWorld } from '@codexo/exojs/physics/2d';
import { Cloth3D } from '@codexo/exojs/physics/3d';
import { WebGl2Backend, type WebGpuBackend } from '@codexo/exojs/rendering/sdk';
import { Container, Graphics, Mesh, RenderingContext } from '@codexo/exojs/rendering';
import { Camera3D, Geometry3D, LitMaterial3D, Mesh3D, Node3D, SpatialView, UnlitMaterial3D } from '@codexo/exojs/rendering/3d';
import { expect, test } from 'vitest';
import { page, server } from 'vitest/browser';

import { readWebGl2Frame, readWebGpuFrame, renderWebGl2Encoded, renderWebGpuEncoded } from './_backendSetup';

const size = 256;
const point = { x: 0, y: 0, z: 0 };

export const clothContracts = (name: string, create: (size: number) => Promise<WebGl2Backend | WebGpuBackend>, available = true): void => {
  test.skipIf(!available)(`${name} refreshes cloth geometry and replaces an intact collider between fixed frames`, async ctx => {
    const backend = await create(size);
    const canvas = document.createElement('canvas');
    canvas.width = size * 2;
    canvas.height = size;
    canvas.style.maxWidth = '100%';
    canvas.style.height = 'auto';
    canvas.style.display = 'block';
    const pen = canvas.getContext('2d')!;
    document.body.append(canvas);
    const sheet = new Cloth2D({
      columns: 9,
      rows: 9,
      width: 80,
      height: 80,
      origin: { x: 16, y: 24 },
      pins: [0, 4, 8],
      acceleration: { x: 160, y: 250 },
    });
    const plane = new Container();
    const mesh = new Mesh({
      vertices: new Float32Array(81 * 2),
      indices: sheet.indices,
      colors: new Uint32Array(81).fill(new Color(0xff954d).toRgba8()),
    });
    const glass = new Graphics();
    plane.addChild(mesh, glass);
    const shape = new BoxShape(64, 64);
    const world = new PhysicsWorld({ gravity: { x: 0, y: 280 } });
    const parent = world.add(new PhysicsBody({ type: 'static', position: { x: 180, y: 64 }, colliders: [{ shape, density: 1 / 2048 }] }));
    const plan = new Fracture2D(shape, [{ point, normal: { x: 1, y: 0 } }]);
    const cloth = new Cloth3D({
      columns: 13,
      rows: 13,
      width: 1,
      height: 1,
      origin: { x: -0.8, y: 0.5, z: 0 },
      pins: [0, 6, 12],
      acceleration: { x: 14, y: -6, z: 5 },
    });
    const geometry = new Geometry3D(new Float32Array(169 * 12).fill(1), cloth.indices);
    const material = new UnlitMaterial3D({ color: 0x40ddc1, cullMode: 'none' });
    const root = new Node3D();
    root.addChild(new Mesh3D(geometry, material));
    const camera = new Camera3D({
      projection: 'orthographic',
      orthoHeight: 2,
      position: { ...point, z: 4 },
      target: point,
      near: 0.1,
      far: 10,
    });
    const view = new SpatialView(root, camera, { width: size, height: size, clear: Color.black, onDemand: true });
    const context = new RenderingContext(backend);

    try {
      for (const frame of [0, 30]) {
        if (frame === 30) {
          plan.activate(world, parent, { fragment: 1, impulse: { x: 48, y: 0 }, point: { x: 196, y: 64 } });

          for (let i = 0; i < frame; i++) {
            for (const column of [0, 4, 8]) {
              sheet.pin(column, { x: 16 + column * 10 + i, y: 24 });
            }

            world.step(1 / 60);
            sheet.step(1 / 60);
            cloth.step(1 / 60);
          }
        }

        sheet.sync(mesh);
        glass.clear();
        glass.fillColor = new Color(0x40ddc1);

        for (const b of world.bodies) {
          glass.drawPolygon([...b.colliders[0]!.worldVertices]);
        }

        if (backend instanceof WebGl2Backend) {
          renderWebGl2Encoded(backend, plane);
        } else if (!(await renderWebGpuEncoded(ctx, backend, plane))) {
          return;
        }

        const pixels = backend instanceof WebGl2Backend ? readWebGl2Frame(backend, size) : readWebGpuFrame(backend, size);
        expect(pixels[4 * (64 * size + 56)]).toBeGreaterThan(180);
        expect(pixels[4 * (33 * size + 25)]! > 180).toBe(frame === 0);
        expect(pixels[4 * (94 * size + 218) + 1]! > 100).toBe(frame === 30);
        expect(pixels[4 * (64 * size + 190) + 1]! > 100).toBe(frame === 0);
        pen.putImageData(new ImageData(new Uint8ClampedArray(pixels), size), 0, 0);

        cloth.sync(geometry);
        expect(view.render(context)).toBe(true);
        const spatial = await backend.readPixels(view.texture, 0, 0, size, size);
        expect(spatial[4 * (75 * size + 90) + 1]).toBeGreaterThan(100);
        expect(spatial[4 * (170 * size + 45) + 1]! > 100).toBe(frame === 0);
        pen.putImageData(new ImageData(new Uint8ClampedArray(spatial), size), size, 0);
        await page.screenshot({
          element: canvas,
          path: `../../../.workspace/visual-review/current/cloth-fracture-${name}-${server.browser}-${frame}.png`,
        });
      }
    } finally {
      canvas.remove();

      for (const resource of [view, root, camera, geometry, material, plane, world, sheet, cloth, context, backend]) {
        resource.destroy();
      }
    }
  });

  test.skipIf(!available)(`${name} lights a bent two-sided sheet consistently across opposite windings`, async () => {
    const backend = await create(size);
    const context = new RenderingContext(backend);
    const cloth = new Cloth3D({ columns: 2, rows: 2, width: 1, height: 1, origin: { x: -0.5, y: 0.5, z: 0 }, pins: [0, 1, 2, 3] });
    cloth.pin(3, { x: 0.5, y: -0.5, z: 0.5 });
    cloth.step(1 / 60);
    const geometry = new Geometry3D(new Float32Array(48).fill(1), cloth.indices);
    const material = new LitMaterial3D({ color: 0xffffff, cullMode: 'none', specular: 0 });
    const root = new Node3D();
    root.addChild(new Mesh3D(geometry, material));
    const camera = new Camera3D({
      projection: 'orthographic',
      orthoHeight: 2,
      position: { ...point, z: 4 },
      target: point,
      near: 0.1,
      far: 10,
    });
    const view = new SpatialView(root, camera, { width: size, height: size, clear: Color.black });
    view.environment.ambientIntensity = 0;
    view.environment.shadowEnabled = false;
    view.environment.sunDirection.set(0, 0, 1);
    view.environment.sunIntensity = 1;
    view.environment.sunColor = [1, 1, 1];

    const draw = async () => {
      cloth.sync(geometry);
      expect(view.render(context)).toBe(true);

      return backend.readPixels(view.texture, 0, 0, size, size);
    };

    try {
      const front = await draw();
      geometry.update(geometry.vertices, new Uint16Array([0, 3, 2, 0, 1, 3]));
      const back = await draw();

      for (const [x, y] of [
        [96, 160],
        [160, 96],
      ] as const) {
        const offset = (y * size + x) * 4;
        expect(front[offset]).toBeGreaterThan(200);
        expect(Math.abs(front[offset]! - back[offset]!)).toBeLessThanOrEqual(1);
      }
    } finally {
      for (const resource of [view, root, camera, geometry, material, cloth, context, backend]) {
        resource.destroy();
      }
    }
  });
};
