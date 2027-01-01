import type { Vector3Like as V } from '#math/Vector3';
import {
  checkResidual,
  checkResponse,
  checkTarget,
  checkWorldAngular,
  component,
  crossTail,
  type FractureCut,
  type FractureImpact,
  type FragmentGroup,
  partition,
  replaceBody,
  weightedTail,
} from '#physics/fracture/partition';

import { Body } from './Body';
import { checkedHull, type ConvexHull3D, createConvexHull3D } from './ConvexHull3D';
import { BoxShape3D } from './geometry';
import { dot, Rot, validate, Vec, zero } from './math';
import type { PhysicsBody3D } from './PhysicsBody3D';
import type { PhysicsWorld3D } from './PhysicsWorld3D';

/** Bounds the number of solid fragments and sets the minimum volume for a piece. */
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

// The body's axes are the principal axes in world space, including the hull's local rotation.
const spinMomentum = (body: Body, out: Vec): Vec => {
  const [x, y, z] = body.axes;
  const { angularVelocity: w, inertia: i } = body;

  return out
    .copy(x)
    .scale(i.x * dot(x, w))
    .add(y, i.y * dot(y, w))
    .add(z, i.z * dot(z, w));
};

const norm = (v: V): number => Math.hypot(v.x, v.y, v.z);

const verifyActivation = (source: Body, children: Body[], impact?: FractureImpact<V>, inheritedScale = 0): number => {
  const center = new Vec(),
    centerTail = new Vec(),
    offset = new Vec(),
    momentum = new Vec(),
    spin = new Vec();
  const linear = new Vec().sub(zero, impact?.impulse ?? zero);
  const angular = spinMomentum(source, new Vec()).scale(-1);
  const spinSpeed = norm(source.angularVelocity);
  const linearScale = norm(linear) + source.primaryMass * source.reach * spinSpeed;
  let total = 0,
    angularScale = norm(angular),
    spinRoundoff = 0,
    impactScale = 0,
    torqueMagnitude = 0;

  if (impact) {
    offset.sub(impact.point, source.centerOfMass);
    impactScale = norm(offset) * norm(impact.impulse);
    const torque = offset.cross(offset, impact.impulse);
    angular.add(torque, -1);
    torqueMagnitude = norm(torque);
    angularScale += torqueMagnitude;
  }

  // Opposing spin and orbital terms from an impulse can dwarf its net torque.
  const inputAngularScale = angularScale;
  const worldAngular = new Vec().copy(angular);

  // Subtract the common velocity before summation. A world-space sum can
  // otherwise hide an unrepresentable rotational contribution to velocity.
  for (const child of children) {
    const position = child.centerOfMass,
      origin = source.centerOfMass;
    offset.sub(position, origin);
    centerTail.x += weightedTail(center.x, child.mass, position.x, origin.x);
    centerTail.y += weightedTail(center.y, child.mass, position.y, origin.y);
    centerTail.z += weightedTail(center.z, child.mass, position.z, origin.z);
    total += child.mass;
    center.add(offset, child.mass);
    momentum.sub(child.linearVelocity, source.linearVelocity).scale(child.mass);
    linear.add(momentum);
    spinMomentum(child, spin);
    // A radial impulse or axial spin can have a vanishing cross product.
    // Scale by its inputs, before cancellation.
    const spinMagnitude = norm(spin);
    angularScale += spinMagnitude + norm(offset) * norm(momentum);
    // Cancel within this fragment before adding to the smaller running balance.
    const { x: px, y: py, z: pz } = momentum;
    angular.add(momentum.cross(offset, momentum).add(spin));

    // Mass weighting and subtracting the common velocity can round differently.
    momentum.copy(child.linearVelocity).scale(child.mass);
    worldAngular.add(momentum.cross(offset, momentum).add(spin));

    if (impact && child === children[impact.fragment]) {
      const v = child.linearVelocity,
        u = source.linearVelocity;
      momentum.set(weightedTail(0, child.mass, v.x, u.x), weightedTail(0, child.mass, v.y, u.y), weightedTail(0, child.mass, v.z, u.z));
      const correction = spin.cross(offset, momentum);
      correction.x += crossTail(position.y, position.z, origin.y, origin.z, py, pz);
      correction.y += crossTail(position.z, position.x, origin.z, origin.x, pz, px);
      correction.z += crossTail(position.x, position.y, origin.x, origin.y, px, py);
      angular.add(correction);

      // An inexact orbital term must leave room for rounding the opposing spin.
      if (correction.x !== 0 || correction.y !== 0 || correction.z !== 0) {
        spinRoundoff = Number.EPSILON * spinMagnitude;
      }
    }
  }

  // Balance the low part of the applied torque against the corrected
  // orbital terms after cancellation, leaving the direct world sum intact.
  if (impact) {
    const { point, impulse } = impact;
    const origin = source.centerOfMass;
    angular.x -= crossTail(point.y, point.z, origin.y, origin.z, impulse.y, impulse.z);
    angular.y -= crossTail(point.z, point.x, origin.z, origin.x, impulse.z, impulse.x);
    angular.z -= crossTail(point.x, point.y, origin.x, origin.y, impulse.x, impulse.y);
  }

  center.add(centerTail);
  const firstMomentScale = source.primaryMass * source.reach;
  checkResidual(total - source.primaryMass, source.primaryMass);
  checkResidual(norm(center), firstMomentScale);
  checkResidual(norm(linear), linearScale);
  // Keep the inherited spin tolerance. Only net torque can increase it.
  checkResidual(norm(angular), impact && spinSpeed !== 0 ? Math.min(angularScale, inheritedScale + torqueMagnitude) : angularScale);
  // Include the angular momentum of the first moment error in the world frame.
  angular.add(offset.cross(center, source.linearVelocity));
  // Near zero torque, bound spurious spin using the smallest principal moment.
  const { x, y, z } = source.inertia;
  const error = Math.max(norm(angular) + spinRoundoff, norm(worldAngular));
  checkWorldAngular(error, inputAngularScale, Math.min(x, y, z), 2 * firstMomentScale * norm(source.linearVelocity) + impactScale);

  return angularScale;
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
      const position = new Vec().copy(parent.colliderPosition).add(delta);
      const offset = new Vec().sub(position, parent.centerOfMass);
      const b = new Body({
        shape,
        mass: source.primaryMass * (shape.volume / this._volume),
        position,
        rotation: parent.colliderRotation,
        linearVelocity: new Vec().cross(parent.angularVelocity, offset).add(parent.linearVelocity),
        angularVelocity: parent.angularVelocity,
        gravityScale: source.gravityScale,
        linearDamping: source.linearDamping,
        angularDamping: source.angularDamping,
        allowSleep: source.allowSleep,
        layer: source.layer,
        mask: source.mask,
        group: source.group,
      });
      checkResidual(norm(delta.add(offset, -1)), Math.min(b.minThickness, source.reach));
      checkResponse(b.mass, b.invMass);
      checkResponse(b.inertia.x, b.inverseMoments.x);
      checkResponse(b.inertia.y, b.inverseMoments.y);
      checkResponse(b.inertia.z, b.inverseMoments.z);
      b.material = source.material;

      return b;
    });

    // An external impulse must not conceal a loss in the inherited velocity field.
    const inheritedScale = verifyActivation(source, children);

    if (impact) {
      checkTarget(impact.fragment, children.length);
      const b = children[impact.fragment]!;
      const before = new Vec().copy(b.linearVelocity);
      b.applyImpulse(impact.impulse, impact.point);
      validate(b.linearVelocity);
      validate(b.angularVelocity);
      // A small impact can disappear in a large orbital velocity.
      const error = before.sub(b.linearVelocity, before).scale(b.mass).add(impact.impulse, -1);
      checkResidual(norm(error), norm(impact.impulse));
      verifyActivation(source, children, impact, inheritedScale);
    }

    return replaceBody<PhysicsBody3D>(world, parent, children, b => b.destroy());
  }
}
