import { PhysicsDebug3D } from '@codexo/exojs/debug/physics';
import { ConeTwistJoint3D, createConvexHull3D, PhysicsBody3D, PhysicsWorld3D } from '@codexo/exojs/physics/3d';
import { Graphics } from '@codexo/exojs/rendering';
import { Node3D, SpatialView } from '@codexo/exojs/rendering/3d';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('PhysicsDebug3D', () => {
  const cleanup: Array<() => void> = [];
  afterEach(() => {
    for (const destroy of cleanup) {
      destroy();
    }

    cleanup.length = 0;
  });

  const setup = () => {
    const world = new PhysicsWorld3D({ gravity: { x: 0, y: 0, z: 0 } });
    const graphics = new Graphics();
    const root = new Node3D();
    const view = new SpatialView(root, undefined, { width: 400, height: 200, viewport: { x: 0.25, y: 0, width: 0.5, height: 1 } });
    view.camera.projection = 'orthographic';
    view.camera.orthoHeight = 10;
    view.camera.position.set(0, 0, 10);
    const lines = vi.spyOn(graphics, 'drawLine');
    const overlay = new PhysicsDebug3D(world, view, graphics);
    cleanup.push(() => {
      lines.mockRestore();
      graphics.destroy();
      view.destroy();
      root.destroy();
      world.destroy();
    });

    return { world, lines, overlay };
  };

  it('draws one live cone in the authored frame and removes it on disconnect', () => {
    const { world, lines, overlay } = setup();
    const shape = { type: 'sphere', radius: 0.1 } as const;
    const a = world.add(new PhysicsBody3D({ shape }));
    const b = world.add(new PhysicsBody3D({ shape }));
    const j = world.addJoint(
      new ConeTwistJoint3D({
        a,
        b,
        anchorA: { x: 1, y: 0, z: 0 },
        axis: { x: 0, y: 1, z: 0 },
        swing: 0.6,
        min: -1,
        max: 1,
      }),
    );
    overlay.drawShapes = false;
    overlay.drawCones = true;
    overlay.draw();
    expect(lines.mock.calls[0]![0]).toBeCloseTo(220);
    expect(lines.mock.calls.length).toBeGreaterThan(48);
    expect(lines.mock.calls.length).toBeLessThan(64);
    lines.mockClear();
    j.destroy();
    overlay.draw();
    expect(lines).not.toHaveBeenCalled();
  });

  it('projects both signed radii of an elliptical swing rim', () => {
    const { world, lines, overlay } = setup();
    const shape = { type: 'sphere', radius: 0.1 } as const;
    const a = world.add(new PhysicsBody3D({ shape }));
    const b = world.add(new PhysicsBody3D({ shape }));
    world.addJoint(
      new ConeTwistJoint3D({
        a,
        b,
        axis: { x: 0, y: 0, z: 1 },
        swing: { direction: { x: 1, y: 0, z: 0 }, positive: 0.9, negative: 0.7, sidePositive: 0.3 },
      }),
    );
    overlay.drawShapes = false;
    overlay.drawCones = true;
    overlay.draw();
    const xs = lines.mock.calls.flatMap(([x, , endX]) => [x, endX]);
    expect(Math.max(...xs)).toBeCloseTo(200 + 20 * 0.23 * Math.sin(0.9), 4);
    expect(Math.min(...xs)).toBeCloseTo(200 - 20 * 0.23 * Math.sin(0.7), 4);
  });

  it('uses the collider pose, not the body origin, in view-local pixels', () => {
    const { world, lines, overlay } = setup();
    const body = world.add(
      new PhysicsBody3D({
        shape: { type: 'box', halfExtents: { x: 1, y: 2, z: 1 } },
        offset: { x: 2, y: 0, z: 0 },
        localRotation: { x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 },
      }),
    );
    overlay.draw();
    const xs = lines.mock.calls.flatMap(([x, , endX]) => [x, endX]);
    const ys = lines.mock.calls.flatMap(([, y, , endY]) => [y, endY]);
    expect(Math.min(...xs)).toBeCloseTo(200);
    expect(Math.max(...xs)).toBeCloseTo(280);
    expect(Math.min(...ys)).toBeCloseTo(80);
    expect(Math.max(...ys)).toBeCloseTo(120);
    lines.mockClear();
    body.setActive(false);
    overlay.draw();
    expect(lines).not.toHaveBeenCalled();
  });

  it('draws convex edges at the composed child pose', () => {
    const { world, lines, overlay } = setup();
    const b = world.add(new PhysicsBody3D({ shape: { type: 'sphere', radius: 1 }, position: { x: 30, y: 0, z: 0 } }));
    const shape = createConvexHull3D([1, -1].flatMap(x => [1, -1].flatMap(y => [1, -1].map(z => ({ x, y, z })))));
    b.addCollider({ shape, offset: { x: -28, y: 0, z: 0 } });
    overlay.draw();
    const xs = lines.mock.calls.flatMap(([x, , right]) => [x, right]);
    expect(Math.min(...xs)).toBeCloseTo(220);
    expect(Math.max(...xs)).toBeCloseTo(260);
  });
  it('clips crossing segments and hides shapes behind the camera', () => {
    const { world, lines, overlay } = setup();
    world.add(new PhysicsBody3D({ shape: { type: 'sphere', radius: 8 } }));
    world.add(new PhysicsBody3D({ shape: { type: 'capsule', radius: 1, halfHeight: 2 }, position: { x: 0, y: 0, z: 20 } }));
    overlay.drawShapes = false;
    overlay.drawAabb = true;
    overlay.draw();
    expect(lines).not.toHaveBeenCalled();
    overlay.drawShapes = true;
    overlay.draw();
    expect(lines).toHaveBeenCalled();

    for (const [x, y, endX, endY] of lines.mock.calls) {
      for (const u of [x, endX]) {
        expect(Math.abs(u - 200)).toBeLessThanOrEqual(100.00001);
      }

      for (const v of [y, endY]) {
        expect(Math.abs(v - 100)).toBeLessThanOrEqual(100.00001);
      }
    }
  });

  it('draws the latest real contacts independently of wireframes', () => {
    const { world, lines, overlay } = setup();
    const shape = { type: 'sphere', radius: 1 } as const;
    world.add(new PhysicsBody3D({ shape, type: 'static' }));
    world.add(new PhysicsBody3D({ shape, position: { x: 1.99, y: 0, z: 0 } }));
    world.step(1 / 60);
    overlay.drawShapes = false;
    overlay.draw();
    expect(lines).toHaveBeenCalledTimes(3);
    lines.mockClear();
    overlay.drawContacts = false;
    overlay.draw();
    expect(lines).toHaveBeenCalledTimes(1);
  });
});
