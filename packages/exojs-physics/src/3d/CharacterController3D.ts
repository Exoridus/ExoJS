import type { Vector3Like as V } from '@codexo/exojs/spatial';

import type { Body } from './Body';
import { bits, type Collider3D, signedGroup } from './Collider3D';
import { dot, Rot, scalar, validate, Vec, zero } from './math';
import type { PhysicsBody3D } from './PhysicsBody3D';
import type { PhysicsWorld3D } from './PhysicsWorld3D';
import type { RayHit3D } from './RayQuery';
import type { ShapeHit3D } from './ShapeCast';
import type { QueryFilter3D, ShapeQuery3D } from './WorldOptions3D';
import { matchesQuery } from './WorldQueries3D';

/** Capsule dimensions are in meters. Position is the center of the capsule. Positive Y is up. */
export interface CharacterOptions3D {
  radius: number;
  halfHeight: number;
  position?: V;
  /** Maximum walkable slope in radians. Defaults to 45 degrees. */
  maxSlope?: number;
  /** Maximum automatic step up, in meters. Zero disables stepping. */
  stepHeight?: number;
  /** Maximum downward follow distance while grounded. Defaults to one sixth of the radius. */
  snapDistance?: number;
  /** Maximum horizontal pushing force on a dynamic obstacle. Defaults to zero. */
  pushForce?: number;
  layer?: number;
  mask?: number;
  group?: number;
  /** Separation margin in meters, at most a tenth of the capsule radius. */
  skinWidth?: number;
}

/** Query-based, upright capsule. Call move once after each fixed step with the intended world displacement and the same step duration in seconds. */
export class CharacterController3D {
  private readonly _position = new Vec();
  private readonly _velocity = new Vec();
  private readonly _carry = new Vec();
  private readonly _correction = new Vec();
  private _groundEpoch = 0;
  private _blocked = false;
  private readonly _normal = new Vec();
  private readonly _query: ShapeQuery3D;
  private readonly _filter: QueryFilter3D;
  private readonly _travel = new Vec();
  private readonly _step = new Vec();
  private readonly _probe = new Vec();
  private readonly _point = new Vec();
  private readonly _foot = new Vec();
  private readonly _toe = new Vec();
  private _perched = false;
  private readonly _local = new Vec();
  private readonly _inverse = new Rot();
  private readonly _direction = new Vec();
  private readonly _wall = new Vec();
  private readonly _cos;
  private readonly _height;
  private readonly _snap;
  private readonly _force;
  private readonly _radius;
  private readonly _bottom;
  private readonly _skin;
  private _out?: ShapeHit3D;
  private _ground: Collider3D | null = null;
  private _groundBodyId = 0;
  private _ceiling = false;

  public constructor(
    private readonly _world: PhysicsWorld3D,
    options: CharacterOptions3D,
  ) {
    const radius = scalar(options.radius, 1e-5, 1e6),
      halfHeight = scalar(options.halfHeight, 0, 1e6);
    this._radius = radius;
    this._bottom = radius + halfHeight;
    this._skin = scalar(options.skinWidth ?? Math.max(1e-7, radius * 0.00002), 1e-8, radius * 0.1);
    this._cos = Math.cos(scalar(options.maxSlope ?? Math.PI / 4, 0, Math.PI / 2 - 1e-5)) - 1e-10;
    this._height = scalar(options.stepHeight ?? 0, 0, this._bottom * 2);
    this._snap = scalar(options.snapDistance ?? radius / 6, 0);
    this._force = scalar(options.pushForce ?? 0, 0);
    this._query = { shape: { type: 'capsule', radius, halfHeight } };
    this._filter = {
      group: signedGroup(options.group ?? 0),
      mask: bits(options.mask ?? -1),
      layer: bits(options.layer ?? 1),
      includeSensors: false,
      ignoreSeparating: true,
    };
    this.teleport(options.position ?? zero);
  }

  /** Radius, center-to-sole distance and clearance of the actual movement capsule. */
  public get radius(): number {
    return this._radius;
  }

  public get centerHeight(): number {
    return this._bottom;
  }

  public get skinWidth(): number {
    return this._skin;
  }

  public get stepHeight(): number {
    return this._height;
  }

  public walkable(normal: V): boolean {
    return normal.y >= this._cos;
  }

  /** Probe solid geometry with this actor's collision filters. */
  public probe(origin: V, direction: V, distance: number): RayHit3D | null {
    return this._world.raycast(origin, direction, distance, this._filter);
  }

  /** Sweep the movement capsule without moving or pushing. The hit is borrowed until the next sweep or move. */
  public sweep(center: V, displacement: V): ShapeHit3D | null {
    return this._cast(center, displacement);
  }

  public get position(): V {
    return this._position;
  }

  /** Actual world displacement per second on the last move, including support motion and recovery. */
  public get velocity(): V {
    return this._velocity;
  }

  /** Requested support velocity during the last move. Includes the departure tick. */
  public get supportVelocity(): V {
    return this._carry;
  }

  /** True when the last move could not resolve a penetrating start. */
  public get stuck(): boolean {
    return this._blocked;
  }

  public get groundNormal(): V {
    return this._normal;
  }

  public get grounded(): boolean {
    return this.groundBody !== null;
  }

  public get groundBody(): PhysicsBody3D | null {
    if (!this._ground || this._ground.destroyed) {
      return null;
    }

    // IDs can repeat across worlds and a live body can acquire a new registration.
    const body = this._ground.body as Body;

    return body.active &&
      body.id === this._groundBodyId &&
      body.geometryEpoch === this._groundEpoch &&
      this._world.bodies[body.index] === body &&
      matchesQuery(this._ground, this._filter.mask!, this._filter)
      ? body
      : null;
  }

  public get ceiling(): boolean {
    return this._ceiling;
  }

  public teleport(p: V): void {
    this._position.copy(validate(p));
    this._velocity.copy(zero);
    this._carry.copy(zero);
    this._blocked = false;
    this._ground = null;
    this._ceiling = false;
    this._normal.copy(zero);
    this._perched = false;
    delete this._out;
  }

  private _cast(p: V, d: V): ShapeHit3D | null {
    this._query.position = p;
    const hit = this._world.castShape(this._query, d, this._filter, this._out);

    if (hit) {
      this._out = hit;
    }

    return hit;
  }

  public move(displacement: V, seconds: number): void {
    scalar(seconds, 1e-6, 1);
    const intent = this._direction.copy(validate(displacement));
    const support = this.groundBody;
    this._ceiling = false;
    this._blocked = false;
    this._velocity.copy(this._position);
    this._carry.copy(zero);

    if (support) {
      this._ride(support as Body, seconds);
    }

    this._ground = null;
    this._normal.copy(zero);

    if (this._perched && (!support || intent.y > 0)) {
      this._perched = false;
    }

    if (this._perched) {
      intent.y = 0;
    }

    this._slide(this._travel.copy(intent), !!support && intent.y <= 0, seconds);

    if (intent.y <= 0 && !this.stuck) {
      this._land(support ? this._snap : 0);
    }

    this._velocity.sub(this._position, this._velocity).scale(1 / seconds);
  }

  private _ride(support: Body, seconds: number): void {
    const delta = this._travel.rotate(this._local, support.rotation).add(support.position).add(this._position, -1);
    delta.y += this._bottom - this._radius;
    const material = support.material;
    const belt = this._point.set(material.vx, material.vy, material.vz);
    belt.add(this._normal, -dot(belt, this._normal));
    this._carry
      .copy(delta)
      .scale(1 / seconds)
      .add(belt);

    if (dot(delta, delta) > 1e-20) {
      this._filter.excludeBody = support;

      try {
        this._slide(delta, false, 0);
      } finally {
        delete this._filter.excludeBody;
      }
    }

    // A belt is relative to its own geometry, including walls on the support body.
    if (dot(belt, belt) > 0) {
      this._slide(this._travel.copy(belt).scale(seconds), false, 0);
    }
  }

  private _recover(depth: number, normal: Vec): boolean {
    const distance = depth + this._skin;
    const delta = this._correction.copy(normal).scale(distance);
    this._filter.ignoreDepartingOverlap = true;

    try {
      const obstruction = this._cast(this._position, delta);
      const allowed = obstruction ? Math.max(0, distance * obstruction.fraction - this._skin) : distance;
      this._position.add(normal, allowed);

      return allowed >= depth;
    } finally {
      this._filter.ignoreDepartingOverlap = false;
    }
  }

  private _slide(d: Vec, canStep: boolean, pushSeconds: number): void {
    const p = this._position;
    let pushed = false;

    for (let i = 0; i < 8; i++) {
      const len = Math.sqrt(dot(d, d));

      const hit = this._cast(p, d);

      if (!hit) {
        p.add(d);
        break;
      }

      const n = this._wall.copy(hit.normal);
      const body = hit.body;

      if (n.y < -0.01 && d.y > 0) {
        this._ceiling = true;
      }

      if (hit.depth > 0) {
        if (!this._recover(hit.depth, n)) {
          this._blocked = true;
          break;
        }

        continue;
      } else {
        if (len < 1e-10) {
          break;
        }

        p.add(d, Math.max(0, hit.fraction - this._skin / len));
        d.scale(1 - hit.fraction);
      }

      if (n.y < this._cos && n.y > -0.01) {
        if (canStep && this._height && this._tryStep(d)) {
          break;
        }

        if (pushSeconds && !pushed) {
          pushed = this._push(body, n, d, pushSeconds);
        }

        // Remove horizontal travel into a steep slope before resolving
        // gravity against its true normal. This allows downhill sliding.
        if (n.y > 0) {
          const inward = Math.min(0, n.x * d.x + n.z * d.z) / (n.x * n.x + n.z * n.z);
          d.x -= n.x * inward;
          d.z -= n.z * inward;
        }
      } else if (n.y >= this._cos && d.y < 0) {
        // A walkable plane supports vertical load without lateral drift.
        d.y = 0;
      }

      const speed = dot(n, d);

      if (speed < 0) {
        d.add(n, -speed);
      }
    }
  }

  private _push(body: PhysicsBody3D, n: Vec, d: Vec, seconds: number): boolean {
    if (!this._force || body.type !== 'dynamic') {
      return false;
    }

    const impulse = this._point.set(-n.x, 0, -n.z).normalize();
    const speed = dot(impulse, d) / seconds - dot(impulse, body.linearVelocity);

    if (speed <= 0) {
      return false;
    }

    body.applyImpulse(impulse.scale(Math.min(speed * body.mass, this._force * seconds)));

    return true;
  }

  private _tryStep(d: Vec): boolean {
    const distance = Math.sqrt(d.x * d.x + d.z * d.z);

    if (distance < this._skin) {
      return false;
    }

    const p = this._position,
      q = this._probe.copy(p),
      step = this._step.set(0, this._height + this._skin, 0);
    const up = this._cast(q, step);

    if (up) {
      step.y = step.y * up.fraction - this._skin;
    }

    if (step.y < this._skin) {
      return false;
    }

    q.add(step);
    step.set(d.x, 0, d.z);

    if (this._cast(q, step)) {
      return false;
    }

    q.add(step);

    // Inspect the tread ahead of the lower cap. Its center need not have
    // crossed the lip yet, especially at small fixed-step displacements.
    const foot = this._foot.copy(q);
    const n = this._wall;
    const offset = this._radius / Math.sqrt(n.x * n.x + n.z * n.z);
    foot.x -= offset * n.x;
    foot.z -= offset * n.z;
    const ray = this._world.raycast(foot, step.set(0, -1, 0), this._bottom + this._height + this._skin, this._filter);

    if (!ray || ray.normal.y < this._cos) {
      return false;
    }

    const rise = ray.point.y + this._bottom - p.y;

    if (rise <= this._skin || rise > this._height + this._skin || rise > q.y - p.y + this._skin) {
      return false;
    }

    step.y = p.y + rise + this._skin - q.y;

    if (step.y < 0 && this._cast(q, step)) {
      return false;
    }

    p.copy(q).add(step);
    this._perched = true;
    this._toe.copy(ray.point);
    this._toe.x -= p.x;
    this._toe.z -= p.z;
    this._ground = ray.collider;
    this._normal.copy(ray.normal);

    return true;
  }

  // While the capsule advances over a stair lip the leading edge of
  // the footprint supports it until the center can land on the tread.
  private _tread(): boolean {
    const p = this._position;
    const foot = this._foot;

    if (Math.abs(this._toe.y - p.y + this._bottom) > this._skin * 4) {
      return false;
    }

    foot.copy(this._toe);
    foot.x += p.x;
    foot.z += p.z;
    foot.y += 4 * this._skin;
    const ray = this._world.raycast(foot, this._step.set(0, -1, 0), 8 * this._skin, this._filter);

    if (!ray || ray.normal.y < this._cos) {
      return false;
    }

    this._ground = ray.collider;
    this._normal.copy(ray.normal);

    return true;
  }

  private _land(distance: number): void {
    if (this._perched) {
      this._perched = this._tread();

      if (this._perched) {
        distance = 0;
      }
    }

    const down = this._step.set(0, -distance - this._skin * 4, 0);
    const hit = this._cast(this._position, down);

    if (hit && hit.normal.y >= this._cos) {
      if (!this._ceiling || hit.depth === 0) {
        this._position.y += down.y * hit.fraction + this._skin + hit.depth / hit.normal.y;
      }

      this._perched = false;
      this._ground = hit.collider;
      this._normal.copy(hit.normal);
    }

    if (this._ground) {
      this._groundBodyId = this._ground.body.id;
      this._groundEpoch = (this._ground.body as Body).geometryEpoch;
      this._local.sub(this._position, this._ground.body.position);
      this._local.y -= this._bottom - this._radius;
      this._local.rotate(this._local, this._inverse.inverse(this._ground.body.rotation));
    }
  }
}
