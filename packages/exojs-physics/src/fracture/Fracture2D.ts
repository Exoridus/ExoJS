import type { PointLike } from '@codexo/exojs';

import { Collider } from '../Collider';
import { PhysicsBody } from '../PhysicsBody';
import type { PhysicsWorld } from '../PhysicsWorld';
import { PolygonShape } from '../shapes/PolygonShape';
import {
  checkResidual,
  checkTarget,
  component,
  type FractureCut,
  type FractureImpact,
  type FragmentGroup,
  partition,
  replaceBody,
} from './partition';

export interface Fragment2D {
  /** A centered hull and its centroid in the intact polygon's local frame. */
  readonly shape: PolygonShape;
  readonly center: Readonly<PointLike>;
}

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

    const children = this.fragments.map(({ center, shape }) => {
      const position = { x: x + cos * center.x - sin * center.y, y: y + sin * center.x + cos * center.y };
      const collider = new Collider({ shape, density: c.density, filter: c.filter });
      collider._inheritMaterial(c);
      const b = new PhysicsBody({
        position,
        angle,
        colliders: [collider],
        gravityScale: parent.gravityScale,
        linearDamping: parent.linearDamping,
        angularDamping: parent.angularDamping,
        isBullet: parent.isBullet,
      });
      b.allowSleep = parent.allowSleep;

      return b;
    });

    return replaceBody(
      world,
      parent,
      children,
      b => world.destroyBody(b),
      () => {
        for (const b of children) {
          if (parent.type === 'dynamic') {
            b.angularVelocity = component(parent.angularVelocity);
            b.linearVelocityX = parent.linearVelocityX - b.angularVelocity * (b.worldCenterOfMassY - parent.worldCenterOfMassY);
            b.linearVelocityY = parent.linearVelocityY + b.angularVelocity * (b.worldCenterOfMassX - parent.worldCenterOfMassX);
          }
        }

        if (impact) {
          const { point, impulse } = impact;
          children[impact.fragment]!.applyImpulse(impulse.x, impulse.y, point.x, point.y);
        }

        for (const b of children) {
          component(b.linearVelocityX);
          component(b.linearVelocityY);
          component(b.angularVelocity);

          if (!(b.mass > 0 && b.inertia > 0 && Number.isFinite(b.mass + b.inertia))) {
            throw new RangeError('Invalid fragment mass.');
          }
        }
      },
    );
  }
}
