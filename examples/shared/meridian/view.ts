// Cameras: over the shoulder with collision, and a free orbit for inspection.
import type { Camera3D } from '@codexo/exojs/rendering/3d';

import type { Player } from './player.js';
import { clamp, ease, V, wrap } from './pose.js';
import type { Vec3 } from './types.js';
import { LAYER, type World } from './world.js';

/** Parts for close-ups: height of the aim as a share of the figure, distance in metres. */
export const PARTS: Record<string, [string, number, number]> = {
  whole: ['Whole figure', 0.53, 4.6],
  head: ['Head', 0.92, 1.25],
  chest: ['Chest', 0.72, 1.9],
  hips: ['Hips', 0.52, 1.9],
  feet: ['Feet', 0.1, 1.7],
};
export const SIDES: Record<string, [string, number]> = {
  front: ['Front', 0],
  quarter: ['Three-quarter', 0.75],
  side: ['Side', Math.PI / 2],
  back: ['Back', Math.PI],
};
const START = { pitch: 0.12, distance: 3.4 };

export class View {
  readonly camera: Camera3D;
  yaw = 0;
  pitch = START.pitch;
  distance = START.distance;
  near = 3.4;
  aim: Vec3 = [0, 1.4, 0];
  fov = 0.86;
  mode: 'follow' | 'orbit' = 'follow';
  orbit = { yaw: 0.5, pitch: 0.08, distance: 4.6, height: 0.95 };

  constructor(camera: Camera3D) {
    this.camera = camera;
  }

  /** Direction in which "forward" on the stick points. */
  get heading(): number {
    return wrap(this.yaw + Math.PI);
  }

  drag(dx: number, dy: number): void {
    const o = this.mode === 'follow' ? this : this.orbit;
    o.yaw = wrap(o.yaw - dx * 0.0046);
    o.pitch = clamp(o.pitch + dy * 0.0038, this.mode === 'follow' ? -0.55 : -0.6, this.mode === 'follow' ? 1.25 : 1.45);
  }

  zoom(d: number): void {
    const o = this.mode === 'follow' ? this : this.orbit;
    o.distance = clamp(o.distance * Math.exp(d * 0.0011), this.mode === 'follow' ? 1.2 : 0.35, 9);
  }

  /** Raises or lowers the aim of the free camera. */
  pan(dy: number): void {
    const o = this.orbit;

    if (this.mode === 'follow') {
      return;
    }

    o.height = clamp(o.height + dy * o.distance * 0.0006, 0, 2.4);
  }

  /** Frames a part of the figure from its front, side or back. Without a side the direction stays. */
  frame(player: Player, part = 'whole', side?: string): void {
    const [, share, distance] = PARTS[part],
      o = this.orbit;
    Object.assign(
      o,
      { height: player.figure.info.height * share, distance, pitch: 0.06 },
      side ? { yaw: player.heading + SIDES[side][1] } : {},
    );
  }

  reset(player: Player): void {
    if (this.mode === 'follow') {
      Object.assign(this, START, { yaw: player.heading + Math.PI });
    } else {
      this.frame(player, 'whole', 'quarter');
    }
  }

  update(dt: number, player: Player, world: World): void {
    const f = player.figure,
      p = f.root.position,
      I = f.info;

    if (this.mode === 'follow') {
      const back: Vec3 = [Math.sin(this.yaw) * Math.cos(this.pitch), Math.sin(this.pitch), Math.cos(this.yaw) * Math.cos(this.pitch)],
        right: Vec3 = [Math.cos(this.yaw), 0, -Math.sin(this.yaw)];
      const base: Vec3 = player.ragdoll ? f.joints.position('pelvis') : [p.x, p.y + I.height * 0.8, p.z];
      this.aim = [0, 1, 2].map(i => ease(this.aim[i], base[i], i === 1 ? 9 : 16, dt)) as Vec3;

      if (V.len(V.sub(this.aim, base)) > 3) {
        this.aim = base;
      }

      const side = 0.32 * clamp(this.distance / 3, 0, 1),
        beside = world.ray(this.aim, right, side + 0.2, LAYER.scene),
        pivot = V.add(this.aim, V.mul(right, beside ? Math.max(0, beside.distance - 0.2) : side));
      let free = this.distance;

      // The middle ray decides, the outer ones only keep corners out of the picture.
      for (const [x, y, least] of [
        [0, 0, 0.55],
        [0.18, 0, 1.6],
        [-0.18, 0, 1.6],
        [0, 0.16, 1.6],
      ]) {
        const hit = world.ray(V.add(pivot, [right[0] * x, y, right[2] * x]), back, this.distance + 0.25, LAYER.scene);

        if (hit) {
          free = Math.min(free, Math.max(least, hit.distance - 0.25));
        }
      }

      this.near = free < this.near ? free : ease(this.near, free, 4, dt);
      const at = V.add(pivot, V.mul(back, this.near));
      at[1] = Math.max(at[1], 0.15);
      this.camera.position.set(...at);
      this.camera.lookAt({ x: pivot[0], y: pivot[1], z: pivot[2] });
      const s = player.speed;
      this.fov = ease(this.fov, 0.86 + clamp((s - 4) * 0.05, 0, 0.12), 4, dt);
      this.camera.fovY = this.fov;
    } else if (this.mode === 'orbit') {
      const o = this.orbit,
        base: Vec3 = [p.x, p.y + o.height, p.z],
        yaw = o.yaw,
        at = V.add(base, [
          Math.sin(yaw) * Math.cos(o.pitch) * o.distance,
          Math.sin(o.pitch) * o.distance,
          Math.cos(yaw) * Math.cos(o.pitch) * o.distance,
        ]);
      at[1] = Math.max(at[1], p.y + 0.06);
      this.camera.position.set(...at);
      this.camera.lookAt({ x: base[0], y: base[1], z: base[2] });
      this.camera.fovY = 0.5;
    }
  }
}
