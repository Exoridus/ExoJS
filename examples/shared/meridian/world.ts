// Collision world of a stage: fixed step, static scenery, loose crates and queries for the figures.
import { BoxShape3D, createConvexHull3D, PhysicsBody3D, PhysicsWorld3D, type Shape3D } from '@codexo/exojs/physics/3d';
import { Node3D } from '@codexo/exojs/spatial';
import type { GltfModel } from '@codexo/exojs/spatial/gltf';

import { LAYER } from './cast.js';
import type { Ground, Vec3 } from './types.js';

export type Collider = { type: 'box'; at: Vec3; half: Vec3; yaw: number } | { type: 'hull'; points: Vec3[] };

export interface WorldStage {
  colliders: Collider[];
  crates?: Array<[number, number, number, number]>;
  crateHalf?: Vec3;
  crateModel?: GltfModel;
}

interface Crate {
  node: Node3D;
  home: { position: { x: number; y: number; z: number }; rotation: { x: number; y: number; z: number; w: number } };
  body: PhysicsBody3D;
}

export { LAYER };
export const STEP = 1 / 60,
  GRAVITY = 13;

export class World {
  readonly physics: PhysicsWorld3D;
  readonly crates: Crate[] = [];
  left = 0;
  alpha = 0;

  constructor(stage: WorldStage, root: Node3D) {
    // Above the defaults: the light lower legs of a ragdoll are otherwise pushed past their joint stops under its own weight.
    this.physics = new PhysicsWorld3D({ gravity: { x: 0, y: -9.81, z: 0 }, substeps: 8, iterations: 24 });
    const fixed = (shape: Shape3D, position: { x: number; y: number; z: number }, yaw = 0) =>
      this.physics.add(
        new PhysicsBody3D({
          type: 'static',
          shape,
          position,
          rotation: { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) },
          layer: LAYER.scene,
          friction: 0.8,
        }),
      );

    if (!stage.colliders.length) {
      fixed(new BoxShape3D({ x: 9.9, y: 0.5, z: 9.9 }), { x: 0, y: -0.5, z: 0 });
    }

    for (const c of stage.colliders) {
      if (c.type === 'box') {
        fixed(new BoxShape3D({ x: c.half[0], y: c.half[1], z: c.half[2] }), { x: c.at[0], y: c.at[1], z: c.at[2] }, c.yaw);
      } else {
        const m = [0, 1, 2].map(i => c.points.reduce((s, p) => s + p[i], 0) / c.points.length);
        fixed(createConvexHull3D(c.points.map(p => ({ x: p[0] - m[0], y: p[1] - m[1], z: p[2] - m[2] }))), { x: m[0], y: m[1], z: m[2] });
      }
    }

    for (const [x, y, z, yaw] of stage.crates ?? []) {
      const [hx, hy, hz] = stage.crateHalf!,
        node = new Node3D('crate');
      node.addChild(stage.crateModel!.instantiate({ name: 'crate' }));
      root.addChild(node);
      const home = { position: { x, y, z }, rotation: { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) } };
      this.crates.push({
        node,
        home,
        body: this.physics.add(
          new PhysicsBody3D({
            shape: new BoxShape3D({ x: hx, y: hy, z: hz }),
            mass: 14,
            ...home,
            layer: LAYER.crate,
            friction: 0.6,
            linearDamping: 0.05,
            angularDamping: 0.2,
          }),
        ),
      });
    }
  }

  /** Runs whole steps and calls back once per step. */
  advance(dt: number, each: (step: number) => void): void {
    this.left = Math.min(this.left + dt, STEP * 5);

    while (this.left >= STEP) {
      this.left -= STEP;
      this.physics.step(STEP);
      each(STEP);
    }

    this.alpha = this.left / STEP;

    for (const { node, body } of this.crates) {
      const a = body.previousPosition,
        b = body.position,
        k = this.alpha,
        r = body.rotation;
      node.setPosition(a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k, a.z + (b.z - a.z) * k);
      node.rotation.set(r.x, r.y, r.z, r.w);

      if (b.y < -4) {
        body.teleport(this.crates[0].home.position);
      }
    }
  }

  /** First solid along a ray from p to p + d * length. Points are arrays. */
  ray(p: Vec3, d: Vec3, length: number, mask = LAYER.scene | LAYER.crate) {
    return this.physics.raycast({ x: p[0], y: p[1], z: p[2] }, { x: d[0], y: d[1], z: d[2] }, length, { mask, includeSensors: false });
  }

  /** Ground height and normal below a point. */
  ground(p: Vec3, up = 0.55, down = 0.75): Ground | null {
    const h = this.ray([p[0], p[1] + up, p[2]], [0, -1, 0], up + down);

    return h && { y: h.point.y, normal: [h.normal.x, h.normal.y, h.normal.z], distance: h.distance };
  }

  /** Pushes loose crates in front of a blow. */
  strike(p: Vec3, d: Vec3, power: number): Vec3 | null {
    let hit: Vec3 | null = null;

    for (const c of this.crates) {
      const b = c.body.position,
        v = [b.x - p[0], b.y - p[1], b.z - p[2]],
        l = Math.hypot(...v);

      if (l < 1.15 && (v[0] * d[0] + v[2] * d[2]) / l > 0.25) {
        c.body.wake();
        c.body.applyImpulse(
          { x: d[0] * power, y: power * 0.35, z: d[2] * power },
          { x: b.x - d[0] * 0.2, y: b.y + 0.12, z: b.z - d[2] * 0.2 },
        );
        hit = [b.x - d[0] * 0.3, b.y + 0.15, b.z - d[2] * 0.3];
      }
    }

    return hit;
  }

  dispose(): void {
    this.physics.destroy();
  }
}
