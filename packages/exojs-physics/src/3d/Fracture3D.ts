import type { Vector3Like as V } from '@codexo/exojs/spatial';

import {
  checkResidual,
  checkTarget,
  component,
  type FractureCut,
  type FractureImpact,
  type FragmentGroup,
  partition,
  replaceBody,
} from '../fracture/partition';
import { Body } from './Body';
import { checkedHull, type ConvexHull3D, createConvexHull3D } from './ConvexHull3D';
import { BoxShape3D } from './geometry';
import { dot, Rot, validate, Vec, zero } from './math';
import type { PhysicsBody3D } from './PhysicsBody3D';
import type { PhysicsWorld3D } from './PhysicsWorld3D';

export interface FractureOptions3D {
  maxFragments?: number;
  /** Reject the entire cut below this volume in cubic meters. */
  minVolume?: number;
}

const matches = (source: BoxShape3D | ConvexHull3D, body: PhysicsBody3D): boolean => {
  const shape = body.shape;

  // Structural box descriptors are copied by PhysicsBody3D.
  if (source.type === 'box' && shape.type === 'box') {
    const a = source.halfExtents,
      b = shape.halfExtents;

    return a.x === b.x && a.y === b.y && a.z === b.z;
  }

  return source === shape;
};

const solid = (shape: BoxShape3D | ConvexHull3D): ConvexHull3D => {
  if (shape.type === 'convex') {
    return checkedHull(shape);
  }

  const { x, y, z } = shape.halfExtents;

  return createConvexHull3D([x, -x].flatMap(a => [y, -y].flatMap(b => [z, -z].map(c => new Vec(a, b, c)))));
};

const split = (
  cell: ConvexHull3D,
  origin: V,
  { point, normal }: FractureCut<V>,
  min: number,
): readonly [ConvexHull3D, ConvexHull3D] | null => {
  const n = new Vec().copy(validate(normal));
  const length = Math.hypot(n.x, n.y, n.z);

  if (!length) {
    throw new RangeError('Expected a nonzero cut normal.');
  }

  n.set(n.x / length, n.y / length, n.z / length);
  const p = validate(point);
  const points = cell.vertices.map(v => new Vec().copy(v).add(origin));
  let scale = Math.max(Math.abs(p.x), Math.abs(p.y), Math.abs(p.z));

  for (const v of points) {
    scale = Math.max(scale, Math.abs(v.x), Math.abs(v.y), Math.abs(v.z));
  }

  const eps = 64 * Number.EPSILON * scale;
  const distances = points.map(v => {
    const d = n.x * (v.x - p.x) + n.y * (v.y - p.y) + n.z * (v.z - p.z);

    return Math.abs(d) <= eps ? 0 : d;
  });

  if (Math.min(...distances) >= 0 || Math.max(...distances) <= 0) {
    return null;
  }

  const low = points.filter((_, i) => distances[i]! <= 0);
  const high = points.filter((_, i) => distances[i]! >= 0);

  // Generate each crossing once. The existing hull cooker closes both caps and validates oriented edge pairs.
  for (let i = 0; i < cell.edges.length; i += 2) {
    const j = cell.edges[i]!,
      k = cell.edges[i + 1]!;
    const a = distances[j]!,
      b = distances[k]!;

    if (a * b < 0) {
      const edge = new Vec()
        .sub(points[k]!, points[j]!)
        .scale(a / (a - b))
        .add(points[j]!);
      low.push(edge);
      high.push(edge);
    }
  }

  const left = createConvexHull3D(low),
    right = createConvexHull3D(high);

  if (Math.min(left.volume, right.volume) < min) {
    throw new RangeError('Cut produces a sub-minimum volume.');
  }

  return [left, right];
};

// Six independent quadratic forms reconstruct the symmetric tensor, including products of inertia.
const moment = (h: ConvexHull3D, axis: V): number => {
  const v = new Vec().rotate(axis, new Rot().inverse(h.principalRotation));

  return h.inertia.x * v.x * v.x + h.inertia.y * v.y * v.y + h.inertia.z * v.z * v.z;
};

const verify = (source: ConvexHull3D, cells: readonly ConvexHull3D[]): void => {
  let volume = 0;
  const center = new Vec();

  for (const cell of cells) {
    volume += cell.volume;
    center.add(cell.center, cell.volume);
  }

  checkResidual(volume - source.volume, source.volume);
  const trace = source.inertia.x + source.inertia.y + source.inertia.z;
  checkResidual(Math.sqrt(dot(center, center)), source.volume * Math.sqrt(trace));

  for (const axis of [new Vec(1), new Vec(0, 1), new Vec(0, 0, 1), new Vec(1, 1), new Vec(1, 0, 1), new Vec(0, 1, 1)]) {
    let total = 0;

    for (const cell of cells) {
      const arm = new Vec().cross(cell.center, axis);
      total += cell.volume * (moment(cell, axis) + dot(arm, arm));
    }

    checkResidual(total - source.volume * moment(source, axis), source.volume * trace);
  }
};

/** Reusable convex fracture asset. Fragment centers are in the centered collider frame, independent of the source cooking offset. */
export class Fracture3D {
  public readonly fragments;
  private readonly _volume;

  public constructor(
    public readonly source: BoxShape3D | ConvexHull3D,
    cuts: ReadonlyArray<FractureCut<V>>,
    options: FractureOptions3D = {},
  ) {
    if (source.type === 'box') {
      this.source = new BoxShape3D(source.halfExtents);
    }

    const root = solid(this.source);
    this._volume = root.volume;
    const min = component(options.minVolume ?? 0);

    if (min < 0) {
      throw new RangeError('Expected nonnegative minimum volume.');
    }

    this.fragments = partition(root, cuts, options.maxFragments ?? 32, (h, cut) => split(h, h === root ? zero : h.center, cut, min));
    verify(root, this.fragments);
  }

  /** Replace one live solid between ticks. A static source releases its authored mass. */
  public activate(world: PhysicsWorld3D, parent: PhysicsBody3D, impact?: FractureImpact<V>): FragmentGroup<PhysicsBody3D> {
    world._assertBetweenSteps();
    const source = parent as Body;

    if (parent.colliders.length !== 1 || !matches(this.source, parent) || parent.type === 'kinematic' || parent.sensor || !parent.active) {
      throw new RangeError('Expected the source hull on one active solid static or dynamic body.');
    }

    const children = this.fragments.map(shape => {
      const delta = new Vec().rotate(shape.center, parent.colliderRotation);
      const b = new Body({
        shape,
        mass: source.primaryMass * (shape.volume / this._volume),
        position: new Vec().copy(parent.colliderPosition).add(delta),
        rotation: parent.colliderRotation,
        linearVelocity: new Vec().cross(parent.angularVelocity, delta).add(parent.linearVelocity),
        angularVelocity: parent.angularVelocity,
        gravityScale: source.gravityScale,
        linearDamping: source.linearDamping,
        angularDamping: source.angularDamping,
        allowSleep: source.allowSleep,
        layer: source.layer,
        mask: source.mask,
        group: source.group,
      });
      b.material = source.material;

      return b;
    });

    if (impact) {
      checkTarget(impact.fragment, children.length);
      const b = children[impact.fragment]!;
      b.applyImpulse(impact.impulse, impact.point);
      validate(b.linearVelocity);
      validate(b.angularVelocity);
    }

    return replaceBody<PhysicsBody3D>(
      world,
      parent,
      children,
      b => b.destroy(),
      () => undefined,
    );
  }
}
