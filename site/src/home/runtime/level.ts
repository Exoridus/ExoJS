import { BoxShape3D, createConvexHull3D, PhysicsBody3D, PhysicsWorld3D, type RayHit3D } from '@codexo/exojs/physics/3d';

import forms from '../../brand/letterforms.json';
import solids from '../../brand/solids.json';
import type { Ground } from './figure';
import type { Vec3 } from './math';

export const UNIT = forms.metresPerUnit;
export const LAYER = { letters: 1, blocks: 2, figure: 4, guards: 8 } as const;
export const STEP = 1 / 60;
const DEPTH = (forms.depth / 2) * UNIT;
const SHIFT = forms.width / 2;

export type LetterId = 'E' | 'x' | 'o' | 'J' | 'S';
export interface LetterPlace {
  readonly id: LetterId;
  /** Left and right edge and centre in metres. */
  readonly left: number;
  readonly right: number;
  readonly centre: number;
}

export const metres = (x: number) => (x - SHIFT) * UNIT;
export const LETTERS: readonly LetterPlace[] = forms.letters.map(letter => ({
  id: letter.id as LetterId,
  left: metres(letter.x),
  right: metres(letter.x + letter.width),
  centre: metres(letter.x + letter.width / 2),
}));

export const place = (id: LetterId) => {
  const found = LETTERS.find(letter => letter.id === id);

  if (!found) {
    throw new Error(`Unknown letter ${id}.`);
  }

  return found;
};

const ringForm = forms.letters.find(letter => letter.ring)?.ring;

if (!ringForm) {
  throw new Error('The wordmark has no ring.');
}

export const RING = {
  x: place('o').left + ringForm.cx * UNIT,
  y: ringForm.cy * UNIT,
  inner: ringForm.inner * UNIT,
  outer: ringForm.outer * UNIT,
  depth: DEPTH,
};

interface Solid {
  readonly points: readonly (readonly number[])[];
  readonly z: readonly [number, number];
}

/** The letters as solid bodies, straight from the letterforms of the logo. */
export class Level {
  readonly physics = new PhysicsWorld3D({ gravity: { x: 0, y: -9.81, z: 0 } });
  readonly blocks: PhysicsBody3D[] = [];
  alpha = 0;
  private left = 0;

  constructor() {
    this.box([-60, -1, -60], [60, 0, 60]);
    // Invisible edges keep the visitor within reach of the letters.
    const [wide, near, far] = [19, 15, -11];
    this.box([-wide - 1, 0, far], [-wide, 12, near]);
    this.box([wide, 0, far], [wide + 1, 12, near]);
    this.box([-wide, 0, near], [wide, 12, near + 1]);
    this.box([-wide, 0, far - 1], [wide, 12, far]);

    for (const { points, z } of Object.values(solids).flat() as unknown as Solid[]) {
      this.hull(points, z[0] * UNIT, z[1] * UNIT);
    }

    // Between two letters there is less room than a visitor needs, and under the x it narrows to
    // nothing. These fillers only exist for the figure, so nobody walks into a place without a way out.
    const top = forms.xHeight * UNIT;
    LETTERS.slice(1).forEach(({ left }, i) => {
      const before = LETTERS[i]?.right ?? left;
      this.guard([
        [before - 0.35, 0],
        [left + 0.35, 0],
        [left + 0.35, top],
        [before - 0.35, top],
      ]);
    });

    // Each bar of the x fills only half of the depth. The wedge below it stays closed.
    for (const { points, z } of solids.x as unknown as Solid[]) {
      const [from, to] = [points[0]?.[0] ?? 0, points[3]?.[0] ?? 0];
      const [foot, head] = to > from ? [points[1], points[2]] : [points[0], points[3]];

      if (!foot || !head) {
        continue;
      }

      this.hull([foot, [head[0] ?? 0, 0], head], z[0] * UNIT, z[1] * UNIT, LAYER.guards);
    }

    // So does the one below the cut foot of the E.
    const [, heel, tip] = solids.E[0]?.points ?? [];

    if (heel && tip) {
      this.hull([heel, [tip[0] ?? 0, 0], tip], -DEPTH, DEPTH, LAYER.guards);
    }

    this.guard([
      [RING.x - RING.outer, 0],
      [RING.x + RING.outer, 0],
      [RING.x + RING.inner * 0.7, RING.y - RING.inner],
      [RING.x - RING.inner * 0.7, RING.y - RING.inner],
    ]);
  }

  /** A filler that stops the figure and nothing else. */
  private guard(outline: readonly (readonly [number, number])[]) {
    this.hull(
      outline.map(([x, y]) => [x / UNIT + SHIFT, y / UNIT]),
      -DEPTH,
      DEPTH,
      LAYER.guards,
    );
  }

  private box(low: Vec3, high: Vec3) {
    const half = {
      x: (high[0] - low[0]) / 2,
      y: (high[1] - low[1]) / 2,
      z: (high[2] - low[2]) / 2,
    };
    this.physics.add(
      new PhysicsBody3D({
        type: 'static',
        shape: new BoxShape3D(half),
        position: { x: low[0] + half.x, y: low[1] + half.y, z: low[2] + half.z },
        layer: LAYER.letters,
        friction: 0.8,
      }),
    );
  }

  /** A convex outline in letter units, extruded between two depths in metres. */
  private hull(units: readonly (readonly number[])[], near: number, far: number, layer: number = LAYER.letters) {
    const outline = units.map(([x = 0, y = 0]) => [metres(x), y * UNIT] as const);
    const x = outline.reduce((sum, p) => sum + p[0], 0) / outline.length;
    const y = outline.reduce((sum, p) => sum + p[1], 0) / outline.length;
    const z = (near + far) / 2;
    this.physics.add(
      new PhysicsBody3D({
        type: 'static',
        shape: createConvexHull3D(outline.flatMap(([px, py]) => [near, far].map(pz => ({ x: px - x, y: py - y, z: pz - z })))),
        position: { x, y, z },
        layer,
        friction: 0.8,
      }),
    );
  }

  addBlock(position: Vec3, half: number, spin: number): PhysicsBody3D {
    const body = this.physics.add(
      new PhysicsBody3D({
        shape: new BoxShape3D({ x: half, y: half, z: half }),
        mass: 14,
        position: { x: position[0], y: position[1], z: position[2] },
        rotation: {
          x: Math.sin(spin / 2) * 0.6,
          y: Math.sin(spin / 2) * 0.8,
          z: 0,
          w: Math.cos(spin / 2),
        },
        layer: LAYER.blocks,
        friction: 0.6,
        restitution: 0.15,
        angularDamping: 0.2,
      }),
    );
    this.blocks.push(body);

    return body;
  }

  /** Runs whole steps and calls back once per step. */
  advance(seconds: number, each: (step: number) => void) {
    this.left = Math.min(this.left + seconds, STEP * 5);

    while (this.left >= STEP) {
      this.left -= STEP;
      this.physics.step(STEP);
      each(STEP);
    }

    this.alpha = this.left / STEP;
  }

  ray(from: Vec3, direction: Vec3, length: number, mask: number): RayHit3D | null {
    return this.physics.raycast({ x: from[0], y: from[1], z: from[2] }, { x: direction[0], y: direction[1], z: direction[2] }, length, {
      mask,
      includeSensors: false,
    });
  }

  ground(point: Vec3, up = 0.5, down = 0.6): Ground | null {
    const hit = this.ray([point[0], point[1] + up, point[2]], [0, -1, 0], up + down, LAYER.letters | LAYER.blocks);

    return hit && { y: hit.point.y, normal: [hit.normal.x, hit.normal.y, hit.normal.z] };
  }

  destroy() {
    this.physics.destroy();
  }
}
