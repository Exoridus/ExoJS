import type { Body } from './Body';
import type { Aabb3D } from './geometry';
import { Manifold } from './Manifold';
import { dot, squared, Vec } from './math';
import { type ContactScratch, Pair } from './Pair';

// Experimental until the narrowphase supplies signed feature validity.
export class ContactRefresh {
  public first = true;
  public interval = 0;
  private readonly _bounds = { min: new Vec(), max: new Vec() };
  private readonly _m = new Manifold();
  private readonly _delta = new Vec();

  public bounds(b: Body): Aabb3D {
    const h = this.interval;
    const v = this._delta.copy(b.linearVelocity).scale(h);
    const angular = b.reach * Math.min(2, h * Math.sqrt(dot(b.angularVelocity, b.angularVelocity)));
    const { min, max } = b.bounds;
    this._bounds.min.set(min.x + Math.min(0, v.x) - angular, min.y + Math.min(0, v.y) - angular, min.z + Math.min(0, v.z) - angular);
    this._bounds.max.set(max.x + Math.max(0, v.x) + angular, max.y + Math.max(0, v.y) + angular, max.z + Math.max(0, v.z) + angular);

    return this._bounds;
  }

  public reuse(a: Body, b: Body, stamp: number, scratch: ContactScratch, contacts: Pair[]): boolean {
    if (this.first || a.compound || b.compound || a.surface || b.surface || a.ccd === 'static' || b.ccd === 'static') {
      return false;
    }

    const p = a.links.get(b);

    if (!p || p.count === 0 || p.stamp !== stamp - 1 || p.impact) {
      return false;
    }

    if (
      squared(a.rotation, p.rotationA) ||
      squared(b.rotation, p.rotationB) ||
      a.rotation.w !== p.rotationA.w ||
      b.rotation.w !== p.rotationB.w
    ) {
      return false;
    }

    const displacement = this._delta.sub(a.centerOfMass, p.originA);

    displacement.add(scratch.axis.sub(b.centerOfMass, p.originB), -1);

    if (dot(displacement, displacement) > 0 && !this._axialSpheres(p, displacement)) {
      return false;
    }

    p.updateAnchors(scratch);
    p.stamp = stamp;
    contacts.push(p);

    return true;
  }

  private _axialSpheres(p: Pair, displacement: Vec): boolean {
    const { a, b, n } = p;

    if (a.shape.type !== 'sphere' || b.shape.type !== 'sphere') {
      return false;
    }

    const distance = dot(n, b.centerOfMass) - dot(n, a.centerOfMass);

    if (distance <= 0 || distance > a.radius + b.radius) {
      return false;
    }

    displacement.add(n, -dot(n, displacement));

    return dot(displacement, displacement) === 0;
  }

  public predict(a: Body, b: Body, contacts: Pair[]): void {
    // Inelastic spheres against a static sphere have a separating plane
    // valid for the entire linear sweep. No pair link, wake or event.
    if (
      a.shape.type !== 'sphere' ||
      b.shape.type !== 'sphere' ||
      a.compound ||
      b.compound ||
      a.sensor ||
      b.sensor ||
      a.restitution ||
      b.restitution
    ) {
      return;
    }

    const moving = a.type === 'static' ? b : a;

    if ((a.type !== 'static' && b.type !== 'static') || !moving.invMass || moving.slot < 0 || moving.ccd === 'static') {
      return;
    }

    const m = this._m,
      n = m.normal.sub(b.centerOfMass, a.centerOfMass);
    const length = Math.sqrt(dot(n, n)),
      gap = length - a.radius - b.radius;

    if (gap <= 0) {
      return;
    }

    n.scale(1 / length);

    if ((dot(a.linearVelocity, n) - dot(b.linearVelocity, n)) * this.interval < gap) {
      return;
    }

    m.count = 0;
    m.point(-gap)
      .copy(a.centerOfMass)
      .add(n, a.radius + gap * 0.5);
    const p = new Pair(a, b);
    p.capture(m);
    contacts.push(p);
  }
}
