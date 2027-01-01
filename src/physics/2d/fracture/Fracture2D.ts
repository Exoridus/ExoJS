import type { PointLike } from '#math/PointLike';
import { Collider } from '#physics/2d/Collider';
import { PhysicsBody } from '#physics/2d/PhysicsBody';
import type { PhysicsWorld } from '#physics/2d/PhysicsWorld';
import { PolygonShape } from '#physics/2d/shapes/PolygonShape';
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

/** Pairs a planar fragment's shape with the center used to position it. */
export interface Fragment2D {
  /** A centered hull and its centroid in the intact polygon's local frame. */
  readonly shape: PolygonShape;
  readonly center: Readonly<PointLike>;
}

/** Limits how many fragments a planar fracture produces and excludes pieces below a minimum area. */
export interface FractureOptions2D {
  maxFragments?: number;
  /** Reject the entire cut below this area in square pixels. */
  minArea?: number;
}

const cook = (points: PointLike[], min: number): Fragment2D => {
  const origin = points[0]!;
  const local = points.map(p => ({ x: p.x - origin.x, y: p.y - origin.y }));
  const { centroidX: x, centroidY: y, area } = new PolygonShape(local).massProperties;

  if (area < min) {
    throw new RangeError('Cut produces a sub-minimum area.');
  }

  const shape = new PolygonShape(local.map(p => ({ x: p.x - x, y: p.y - y })));

  return Object.freeze({ shape, center: Object.freeze({ x: origin.x + x, y: origin.y + y }) });
};

const split = (cell: Fragment2D, { point, normal }: FractureCut<PointLike>, min: number): readonly [Fragment2D, Fragment2D] | null => {
  const length = Math.hypot(component(normal.x), component(normal.y));

  if (!length) {
    throw new RangeError('Expected a nonzero cut normal.');
  }

  const nx = normal.x / length,
    ny = normal.y / length;
  const { shape, center } = cell;
  const px = component(point.x) - center.x,
    py = component(point.y) - center.y;
  const eps = 64 * Number.EPSILON * Math.max(shape.boundingRadius, Math.abs(px), Math.abs(py));
  const points = Array.from({ length: shape.count }, (_, i) => ({ x: shape.vertices[2 * i]!, y: shape.vertices[2 * i + 1]! }));
  const distances = points.map(p => {
    const d = (p.x - px) * nx + (p.y - py) * ny;

    return Math.abs(d) <= eps ? 0 : d;
  });

  if (Math.min(...distances) >= 0 || Math.max(...distances) <= 0) {
    return null;
  }

  const low: PointLike[] = [],
    high: PointLike[] = [];

  for (let i = 0; i < points.length; i++) {
    const j = (i + 1) % points.length,
      p = points[i]!,
      q = points[j]!,
      a = distances[i]!,
      b = distances[j]!;
    const vertex = { x: p.x + center.x, y: p.y + center.y };

    if (a <= 0) {
      low.push(vertex);
    }

    if (a >= 0) {
      high.push(vertex);
    }

    if (a * b < 0) {
      const t = a / (a - b);
      const edge = { x: vertex.x + t * (q.x - p.x), y: vertex.y + t * (q.y - p.y) };
      low.push(edge);
      high.push(edge);
    }
  }

  return [cook(low, min), cook(high, min)];
};

const verify = (source: PolygonShape, pieces: readonly Fragment2D[]): void => {
  const m = source.massProperties;
  let area = 0,
    x = 0,
    y = 0,
    inertia = 0;

  for (const { shape, center } of pieces) {
    const p = shape.massProperties;
    const dx = center.x + p.centroidX - m.centroidX,
      dy = center.y + p.centroidY - m.centroidY;
    area += p.area;
    x += dx * p.area;
    y += dy * p.area;
    inertia += p.unitInertia + p.area * (dx * dx + dy * dy);
  }

  checkResidual(area - m.area, m.area);
  checkResidual(Math.hypot(x, y), Math.sqrt(m.area * m.unitInertia));
  checkResidual(inertia - m.unitInertia, m.unitInertia);
};

// Measure momentum in the parent's translating frame so a large common velocity
// cannot mask loss of orbital motion. The impact is external to this balance.
const verifyActivation = (
  children: readonly PhysicsBody[],
  origin: PointLike,
  mass: number,
  inertia: number,
  vx: number,
  vy: number,
  spin: number,
  impact?: FractureImpact<PointLike>,
  inheritedScale = 0,
): number => {
  const jx = impact?.impulse.x ?? 0,
    jy = impact?.impulse.y ?? 0;
  const rx = impact ? impact.point.x - origin.x : 0,
    ry = impact ? impact.point.y - origin.y : 0;
  const torque = rx * jy - ry * jx;
  const impulse = Math.hypot(jx, jy);
  let total = 0,
    mx = 0,
    my = 0,
    mxTail = 0,
    myTail = 0,
    px = -jx,
    py = -jy,
    angular = -inertia * spin - torque,
    worldAngular = angular,
    spinRoundoff = 0,
    linearScale = impulse,
    angularScale = Math.abs(inertia * spin) + Math.abs(torque);
  // Opposing spin and orbital terms from an impulse can dwarf its net torque.
  const inputAngularScale = angularScale;

  for (const b of children) {
    const x = b.worldCenterOfMassX - origin.x,
      y = b.worldCenterOfMassY - origin.y;
    const dx = b.mass * (component(b.linearVelocityX) - vx),
      dy = b.mass * (component(b.linearVelocityY) - vy);
    const rotation = b.inertia * component(b.angularVelocity);
    total += b.mass;
    mxTail += weightedTail(mx, b.mass, b.worldCenterOfMassX, origin.x);
    myTail += weightedTail(my, b.mass, b.worldCenterOfMassY, origin.y);
    mx += b.mass * x;
    my += b.mass * y;
    px += dx;
    py += dy;
    angular += rotation + (x * dy - y * dx);

    // Mass weighting and subtracting the common velocity can round differently.
    worldAngular += rotation + (x * (b.mass * b.linearVelocityY) - y * (b.mass * b.linearVelocityX));

    // Add the lost part only after the large orbital and spin terms cancel.
    if (impact && b === children[impact.fragment]) {
      const correction =
        crossTail(b.worldCenterOfMassX, b.worldCenterOfMassY, origin.x, origin.y, dx, dy) +
        (x * weightedTail(0, b.mass, b.linearVelocityY, vy) - y * weightedTail(0, b.mass, b.linearVelocityX, vx));
      angular += correction;

      // An inexact orbital term must leave room for rounding the opposing spin.
      if (correction !== 0) {
        spinRoundoff = Number.EPSILON * Math.abs(rotation);
      }
    }

    const momentum = Math.hypot(dx, dy);
    linearScale += momentum;
    // A radial impulse can have zero torque. Scale by both vector lengths, independent of orientation.
    angularScale += Math.abs(rotation) + Math.hypot(x, y) * momentum;
  }

  // The impact arm can lose the parent offset. Balance its low part against
  // the corrected orbital terms only after the large contributions cancel.
  if (impact) {
    angular -= crossTail(impact.point.x, impact.point.y, origin.x, origin.y, jx, jy);
  }

  mx += mxTail;
  my += myTail;
  const firstMomentScale = Math.sqrt(mass) * Math.sqrt(inertia);
  checkResidual(total - mass, mass);
  checkResidual(Math.hypot(mx, my), firstMomentScale);
  checkResidual(Math.hypot(px, py), linearScale);
  // Keep the inherited spin tolerance. Only net torque can increase it.
  checkResidual(angular, impact && spin !== 0 ? Math.min(angularScale, inheritedScale + Math.abs(torque)) : angularScale);
  // Restore the common velocity about the original center. A small first
  // moment error can carry significant angular momentum at high speed.
  const restored = angular + (mx * vy - my * vx);
  checkWorldAngular(
    Math.max(Math.abs(restored) + spinRoundoff, Math.abs(worldAngular)),
    inputAngularScale,
    inertia,
    2 * firstMomentScale * Math.hypot(vx, vy) + Math.hypot(rx, ry) * impulse,
  );

  return angularScale;
};

/** Reusable polygon fracture asset. Cook before play or from local line cuts between ticks. */
export class Fracture2D {
  public readonly fragments;

  public constructor(
    public readonly source: PolygonShape,
    cuts: ReadonlyArray<FractureCut<PointLike>>,
    options: FractureOptions2D = {},
  ) {
    const min = component(options.minArea ?? 0);

    if (min < 0) {
      throw new RangeError('Expected nonnegative minimum area.');
    }

    this.fragments = partition<Fragment2D, PointLike>(
      { shape: source, center: { x: 0, y: 0 } },
      cuts,
      options.maxFragments ?? 32,
      (cell, cut) => split(cell, cut, min),
    );
    verify(source, this.fragments);
  }

  /** Replace one solid polygon between ticks. Static sources release with their collider density. */
  public activate(world: PhysicsWorld, parent: PhysicsBody, impact?: FractureImpact<PointLike>): FragmentGroup<PhysicsBody> {
    world._assertBetweenSteps();
    const c = parent.colliders[0];

    if (
      parent.colliders.length !== 1 ||
      c?.shape !== this.source ||
      c.isSensor ||
      !(c.density > 0) ||
      parent.type === 'kinematic' ||
      parent.fixedRotation
    ) {
      throw new RangeError('Expected the source polygon on one solid, unlocked static or dynamic body.');
    }

    const { x, y, angle, cos, sin } = c.worldTransform;
    const origin = this.source.massProperties;

    if (parent.type === 'dynamic') {
      checkResidual(parent.mass - origin.area * c.density, parent.mass);
      checkResidual(parent.inertia - origin.unitInertia * c.density, parent.inertia);
    }

    if (impact) {
      checkTarget(impact.fragment, this.fragments.length);
      component(impact.point.x);
      component(impact.point.y);
      component(impact.impulse.x);
      component(impact.impulse.y);
    }

    const dynamic = parent.type === 'dynamic';
    const com = {
      x: dynamic ? parent.worldCenterOfMassX : x + (cos * origin.centroidX - sin * origin.centroidY),
      y: dynamic ? parent.worldCenterOfMassY : y + (sin * origin.centroidX + cos * origin.centroidY),
    };
    const vx = dynamic ? parent.linearVelocityX : 0,
      vy = dynamic ? parent.linearVelocityY : 0,
      spin = dynamic ? component(parent.angularVelocity) : 0;

    const children = this.fragments.map(({ center, shape }) => {
      const localX = center.x - origin.centroidX,
        localY = center.y - origin.centroidY;
      const dx = cos * localX - sin * localY,
        dy = sin * localX + cos * localY;
      const collider = new Collider({ shape, density: c.density, filter: c.filter });
      collider._inheritMaterial(c);
      const b = new PhysicsBody({
        position: { x: com.x + dx, y: com.y + dy },
        angle,
        colliders: [collider],
        gravityScale: parent.gravityScale,
        linearDamping: parent.linearDamping,
        angularDamping: parent.angularDamping,
        isBullet: parent.isBullet,
      });
      b.allowSleep = parent.allowSleep;
      // Use the same mass computation as registration before allocating any world ids.
      b._recomputeMass();
      checkResponse(b.mass, b.invMass);
      checkResponse(b.inertia, b.invInertia);
      const rx = b.worldCenterOfMassX - com.x,
        ry = b.worldCenterOfMassY - com.y;
      // A long axis must not hide a lost offset across a thin fragment.
      const thickness = shape.massProperties.area / (2 * shape.boundingRadius);
      checkResidual(Math.hypot(rx - dx, ry - dy), Math.min(thickness, shape.boundingRadius));
      b.angularVelocity = spin;
      b.linearVelocityX = vx - spin * ry;
      b.linearVelocityY = vy + spin * rx;

      return b;
    });

    const mass = dynamic ? parent.mass : origin.area * c.density;
    const inertia = dynamic ? parent.inertia : origin.unitInertia * c.density;
    // An external impulse must not conceal a loss in the inherited velocity field.
    const inheritedScale = verifyActivation(children, com, mass, inertia, vx, vy, spin);

    if (impact) {
      const { point, impulse } = impact;
      const b = children[impact.fragment]!;
      const { linearVelocityX, linearVelocityY } = b;
      b.applyImpulse(impulse.x, impulse.y, point.x, point.y);
      // A small impact can disappear in a large orbital velocity.
      checkResidual(
        Math.hypot((b.linearVelocityX - linearVelocityX) * b.mass - impulse.x, (b.linearVelocityY - linearVelocityY) * b.mass - impulse.y),
        Math.hypot(impulse.x, impulse.y),
      );
      verifyActivation(children, com, mass, inertia, vx, vy, spin, impact, inheritedScale);
    }

    return replaceBody(world, parent, children, b => world.destroyBody(b));
  }
}
