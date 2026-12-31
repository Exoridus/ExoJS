import { Matrix4 } from '#math/Matrix4';
import { Vector3, type Vector3Like } from '#math/Vector3';
import type { Graphics } from '#rendering/primitives/Graphics';
import type { SpatialView } from '#rendering/3d/SpatialView';

import type { Body } from '#physics/3d/Body';
import type { Collider3D } from '#physics/3d/Collider3D';
import type { Joint } from '#physics/3d/joint3D';
import { dot, Rot, Vec } from '#physics/3d/math';
import type { PhysicsBody3D } from '#physics/3d/PhysicsBody3D';
import type { PhysicsWorld3D } from '#physics/3d/PhysicsWorld3D';
import { surfaceData } from '#physics/3d/surface3D';
import type { SwingEllipse } from '#physics/3d/SwingEllipse';

/**
 * Project solver geometry onto a dedicated Graphics in view texture pixels.
 * The caller owns all three inputs. Attach the overlay above the view with the
 * same presentation transform. Draw at the latest fixed pose (binding alpha 1).
 * Lines are frustum-clipped but deliberately visible through other objects.
 */
export class PhysicsDebug3D {
  /** Draw cone-twist axes, swing rims and twist intervals in the current pose. */
  public drawCones = false;
  public drawShapes = true;
  public drawAabb = false;
  public drawContacts = true;
  public drawNormals = true;

  private readonly _axis = new Vec();
  private readonly _u = new Vec();
  private readonly _v = new Vec();
  private readonly _point = new Vec();
  private readonly _q = new Rot();
  private readonly _inverse = new Rot();
  private readonly _model = new Matrix4();
  private readonly _unit = new Vector3(1, 1, 1);
  private readonly _a = new Vector3();
  private readonly _b = new Vector3();
  private readonly _from = new Vector3();
  private readonly _to = new Vector3();
  private readonly _start = new Vector3();
  private readonly _end = new Vector3();

  public constructor(
    public readonly world: PhysicsWorld3D,
    public readonly view: SpatialView,
    public readonly graphics: Graphics,
  ) {}

  /** Clear and redraw. Clear the graphics once to switch the overlay off. */
  public draw(): void {
    const g = this.graphics;
    g.clear();
    g.lineWidth = 1;
    // Synchronize this view's aspect and frustum even when sharing a camera.
    this.view.worldToScreen(this._unit, this._start);

    if (this.drawShapes || this.drawAabb || this.drawCones) {
      for (const body of this.world.bodies) {
        if (!body.active) {
          continue;
        }

        if (this.drawCones) {
          const joints = (body as Body).joints;

          if (joints) {
            for (const joint of joints) {
              if (joint.cone && joint.a === body && joint.b.active) {
                this._cone(joint, joint.cone);
              }
            }
          }
        }

        if (this.drawAabb) {
          this._model.identity();
          g.lineColor.setHex(0xf59eff, 0.75);
          const { min, max } = body.bounds;
          this._box(min.x, min.y, min.z, max.x, max.y, max.z);
        }

        if (this.drawShapes) {
          for (const collider of body.colliders) {
            this._shape(body, collider);
          }
        }
      }
    }

    if (this.drawContacts || this.drawNormals) {
      this._model.identity();
      g.lineWidth = 2;
      this.world.forEachContact(this._contact);
    }
  }

  private _cone(joint: Joint, cone: NonNullable<Joint['cone']>): void {
    const { axis, anchor, reference, swing, min, max } = cone;
    const a = joint.a;
    this._model.compose(this._point.rotate(anchor, a.rotation).add(a.position), a.rotation, this._unit);
    const q = this._q.mul(this._inverse.inverse(a.rotation), joint.b.rotation);
    q.mul(q, reference);
    const other = this._axis.rotate(axis, q);
    const u = this._u.set(0, 0, 0);

    if (Math.abs(axis.x) < 0.8) {
      u.x = 1;
    } else {
      u.y = 1;
    }

    u.cross(axis, u).normalize();
    this._v.cross(axis, u);
    const g = this.graphics;
    g.lineWidth = 1;
    g.lineColor.setHex(0x46edff);
    this._line(0, 0, 0, axis.x * 0.26, axis.y * 0.26, axis.z * 0.26);
    this._arc(axis, 0.23 * Math.cos(swing), 0.23 * Math.sin(swing), -Math.PI, Math.PI, cone.ellipse);
    g.lineColor.setHex(0xffbb4a);
    this._arc(axis, 0, 0.12, Math.max(min, -Math.PI), Math.min(max, Math.PI));
    g.lineWidth = 2;
    g.lineColor.setHex(0xffffff);
    this._line(0, 0, 0, other.x * 0.28, other.y * 0.28, other.z * 0.28);
    const t = 2 * Math.atan2(dot(q, axis), q.w);
    const p = this._point
      .copy(u)
      .scale(0.13 * Math.cos(t))
      .add(this._v, 0.13 * Math.sin(t));
    this._line(0, 0, 0, p.x, p.y, p.z);
    g.lineWidth = 1;
  }

  private _arc(axis: Vector3Like, height: number, radius: number, min: number, max: number, ellipse?: SwingEllipse): void {
    const p = this._point;

    for (let i = 0; i <= 24; i++) {
      const { x, y, z } = p;
      const t = min + ((max - min) * i) / 24;

      if (ellipse) {
        ellipse.rim(axis, t, p);
        p.scale(0.23);
      } else {
        p.copy(axis)
          .scale(height)
          .add(this._u, radius * Math.cos(t))
          .add(this._v, radius * Math.sin(t));
      }

      if (i > 0) {
        this._line(x, y, z, p.x, p.y, p.z);
      }

      if (i === 0 || i === 24 || (height !== 0 && i % 6 === 0)) {
        this._line(0, 0, 0, p.x, p.y, p.z);
      }
    }
  }

  private readonly _contact = (_a: PhysicsBody3D, _b: PhysicsBody3D, point: Vector3Like, normal: Vector3Like): void => {
    const g = this.graphics;

    if (this.drawNormals) {
      g.lineColor.setHex(0xff4664);
      this._a.copy(point);
      this._b.copy(point).addScaledVector(normal, 0.3);
      this._segment();
    }

    if (this.drawContacts && this.view.worldToScreen(point, this._start)) {
      g.lineColor.setHex(0xffffff);
      const { x, y } = this._start;
      g.drawLine(x - 2, y, x + 2, y);
      g.drawLine(x, y - 2, x, y + 2);
    }
  };

  private _shape(body: PhysicsBody3D, collider: Collider3D): void {
    let color = body.sleeping ? 0x99a3ae : 0xffec6a;

    if (collider.sensor) {
      color = 0xff70de;
    } else if (body.type === 'static') {
      color = 0x84a8cf;
    } else if (body.type === 'kinematic') {
      color = 0x59fbeb;
    }

    this.graphics.lineColor.setHex(color);
    this._model.compose(collider.colliderPosition, collider.colliderRotation, this._unit);
    const shape = collider.shape;

    if (shape.type === 'convex') {
      for (let i = 0; i < shape.edges.length; i += 2) {
        const a = shape.vertices[shape.edges[i]!]!,
          b = shape.vertices[shape.edges[i + 1]!]!;
        this._line(a.x, a.y, a.z, b.x, b.y, b.z);
      }

      return;
    }

    if (shape.type === 'box') {
      const { x, y, z } = shape.halfExtents;
      this._box(-x, -y, -z, x, y, z);

      return;
    }

    if (!('radius' in shape)) {
      const surface = surfaceData(shape),
        u = new Vec(),
        v = new Vec();

      for (let i = 0; i < shape.triangleCount; i++) {
        for (let j = 0; j < 3; j++) {
          const a = surface.read(i, j, u),
            b = surface.read(i, (j + 1) % 3, v);
          this._line(a.x, a.y, a.z, b.x, b.y, b.z);
        }
      }

      return;
    }

    const height = shape.type === 'capsule' ? shape.halfHeight : 0;
    const r = shape.radius;

    // Equatorial rings, hemisphere meridians, then the four straight sides.
    for (let i = 0; i < 24; i++) {
      const a = (i * Math.PI) / 12;
      const b = ((i + 1) * Math.PI) / 12;
      const ax = r * Math.cos(a);
      const ay = r * Math.sin(a);
      const bx = r * Math.cos(b);
      const by = r * Math.sin(b);
      const h = i < 12 ? height : -height;
      this._line(ax, height, ay, bx, height, by);

      if (height > 0) {
        this._line(ax, -height, ay, bx, -height, by);
      }

      this._line(ax, ay + h, 0, bx, by + h, 0);
      this._line(0, ay + h, ax, 0, by + h, bx);

      if (height > 0 && i % 6 === 0) {
        this._line(ax, height, ay, ax, -height, ay);
      }
    }
  }

  private _box(x: number, y: number, z: number, maxX: number, maxY: number, maxZ: number): void {
    for (let i = 0; i < 4; i++) {
      const row = i >= 2;
      const column = i % 2 === 1;
      const u = column ? maxX : x;
      const v = row ? maxY : y;
      const w = column ? maxZ : z;
      const t = row ? maxZ : z;
      this._line(u, v, z, u, v, maxZ);
      this._line(x, v, w, maxX, v, w);
      this._line(u, y, t, u, maxY, t);
    }
  }

  private _line(x: number, y: number, z: number, endX: number, endY: number, endZ: number): void {
    this._model.transformPoint(this._a.set(x, y, z), this._a);
    this._model.transformPoint(this._b.set(endX, endY, endZ), this._b);
    this._segment();
  }

  private _segment(): void {
    let lo = 0;
    let hi = 1;

    for (const plane of this.view.camera.frustum.planes) {
      const a = plane.distanceToPoint(this._a);
      const b = plane.distanceToPoint(this._b);

      if (a < 0 && b < 0) {
        return;
      }

      if (a < 0) {
        lo = Math.max(lo, a / (a - b));
      }

      if (b < 0) {
        hi = Math.min(hi, a / (a - b));
      }
    }

    if (lo >= hi) {
      return;
    }

    this.view.worldToScreen(this._from.copy(this._a).lerp(this._b, lo), this._start);
    this.view.worldToScreen(this._to.copy(this._a).lerp(this._b, hi), this._end);
    this.graphics.drawLine(this._start.x, this._start.y, this._end.x, this._end.y);
  }
}
