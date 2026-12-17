import type { Seconds, SystemContext } from '@codexo/exojs';
import type { Vector3Like } from '@codexo/exojs/spatial';

import { watchClockReset } from '../TimeStepper';
import type { Body } from './Body';
import { bits, Child, type ColliderHandle } from './Collider3D';
import { Collision } from './Collision';
import type { ContactRefresh } from './ContactRefresh';
import { ConvexPairCacheStore, isConvexSatPair } from './ConvexCache';
import { type Aabb3D, Hull, overlaps } from './geometry';
import type { Joint, PhysicsJoint3D } from './Joint3D';
import { dot, identity, scalar, validate, Vec, zero } from './math';
import { ContactScratch, Pair } from './Pair';
import type { PhysicsBody3D } from './PhysicsBody3D';
import { type RayHit3D, RayQuery } from './RayQuery';
import { ShapeCast, type ShapeHit3D } from './ShapeCast';
import { dropJoint, prepareJoints, projectJoints, relax, releaseJoints, solve } from './SoftStep';
import { Tree } from './Tree';
import type { PhysicsEvent3D, QueryFilter3D, ShapeQuery3D, WorldOptions3D } from './WorldOptions3D';

const count = (n: number): number => {
  if (!Number.isInteger(n)) {
    throw new RangeError('Expected an integer.');
  }

  return scalar(n, 1, 128);
};

const root = (b: Body): Body => {
  while (b.island !== b) {
    b.island = b.island.island;
    b = b.island;
  }

  return b;
};

/** Synchronous, isolated rigid-body world. One unit is one meter. May be registered directly as a fixed-update system. */
export class PhysicsWorld3D {
  public readonly substeps;
  public readonly iterations;
  public readonly metrics = { broadphase: 0, narrowphase: 0, preparation: 0, solver: 0, integration: 0, islands: 0 };
  private readonly _gravity = new Vec();
  private readonly _live: Body[] = [];
  private readonly _settled: Body[] = [];
  private readonly _active: Body[] = [];
  private readonly _changed: Body[] = [];
  private readonly _queue: Body[] = [];
  private readonly _hits: number[] = [];
  private readonly _pairs: Pair[] = [];
  private _jointRows?: Joint[];
  private readonly _constraints: Pair[] = [];
  private _candidates = new Uint32Array(256);
  private _used = 0;
  private readonly _dynamic = new Tree();
  private readonly _fixed = new Tree();
  private readonly _collision = new Collision();
  private _convexCache?: ConvexPairCacheStore;
  private _refresh?: ContactRefresh;
  private readonly _contactScratch = new ContactScratch();
  private _sweep?: ShapeCast;
  private _continuous?: { displacement: Vec; hit?: ShapeHit3D };
  private readonly _probe = new Hull();
  private readonly _ray = new RayQuery();
  private readonly _listeners = new Set<(e: PhysicsEvent3D) => void>();
  private readonly _events: PhysicsEvent3D[] = [];
  private readonly _sleepTime;
  private readonly _threshold;
  private readonly _profile;
  private _id = 0;
  private _stamp = 0;
  private _outerStamp = 0;
  private _destroyed = false;
  private _busy = false;
  private _reading = false;
  private _host: SystemContext | null = null;
  private _unwatch: (() => void) | null = null;
  private _childId = 0;
  private readonly _owner = {
    nextCollider: (): number => {
      this._check();

      if (this._childId <= Number.MIN_SAFE_INTEGER) {
        throw new RangeError('Collider identity space exhausted.');
      }

      return --this._childId;
    },
    detach: (child: Child): void => {
      if (this._continuous?.hit?.collider === child.collider) {
        delete this._continuous.hit;
      }

      this._convexCache?.invalidateCollider(child);

      for (const p of child.links.values()) {
        this._unlink(p);
      }
    },
    change: (b: Body, kind: 'enable' | 'disable' | 'wake' | 'move' | 'teleport' | 'remove') => this._change(b, kind),
  };

  public constructor(options: WorldOptions3D = {}) {
    this.substeps = count(options.substeps ?? 4);
    this.iterations = count(options.iterations ?? 5);
    this._gravity.copy(validate(options.gravity ?? { x: 0, y: -9.81, z: 0 }));
    this._sleepTime = scalar(options.sleepTime ?? 0.5, 0);
    this._threshold = scalar(options.restitutionThreshold ?? 1, 0);
    this._profile = options.profile ?? false;
  }

  public get bodies(): readonly PhysicsBody3D[] {
    return this._live;
  }

  public get activeCount(): number {
    return this._active.length;
  }

  public get destroyed(): boolean {
    return this._destroyed;
  }

  public add(body: PhysicsBody3D): PhysicsBody3D {
    this._check();

    if (this._id >= Number.MAX_SAFE_INTEGER) {
      throw new RangeError('Physics identity space exhausted.');
    }

    const b = body as Body;
    b.attach(this._owner, this._id + 1);
    this._id++;
    b.index = this._live.length;
    this._live.push(b);

    if (b.active) {
      this._insert(b);
    }

    return b;
  }

  /** Detach the body and its incident joints. Re-add the joints explicitly. */
  public remove(body: PhysicsBody3D): void {
    this._check();
    const b = body as Body;

    if (this._live[b.index] !== b) {
      throw new Error('Body does not belong to this world.');
    }

    const active = b.active;
    releaseJoints(b.joints, false);
    this._retire(b, true);
    b.active = active;
    b.detach();
  }

  /** Connect two distinct live bodies in this world. At least one must be dynamic. */
  public addJoint(value: PhysicsJoint3D): PhysicsJoint3D {
    this._check();
    const joint = value as Joint;
    const { a, b } = joint;

    if (a === b || this._live[a.index] !== a || this._live[b.index] !== b || (!a.invMass && !b.invMass)) {
      throw new Error('Invalid joint endpoints.');
    }

    joint.attach(j => this._disconnect(j));
    (a.joints ??= []).push(joint);
    (b.joints ??= []).push(joint);
    this._jointRows ??= [];
    this._wake(a);
    this._wake(b);

    if (!joint.collideConnected) {
      this._convexCache?.invalidateBodyPair(a, b);

      for (const p of a.links.values()) {
        if (p.a === b || p.b === b) {
          this._unlink(p);
        }
      }
    }

    return joint;
  }

  public removeJoint(value: PhysicsJoint3D): void {
    this._check();
    const joint = value as Joint;

    if (this._live[joint.a.index] !== joint.a || joint.a.joints?.includes(joint) !== true) {
      throw new Error('Joint does not belong to this world.');
    }

    joint.detach();
  }

  private _disconnect(j: Joint): void {
    if (this._reading) {
      throw new Error('Cannot remove joints while visiting contacts.');
    }

    dropJoint(j.a.joints!, j);
    dropJoint(j.b.joints!, j);

    if (!this._destroyed) {
      this._wake(j.a);
      this._wake(j.b);
    }
  }

  public onEvent(listener: (event: PhysicsEvent3D) => void): () => void {
    this._check();
    this._listeners.add(listener);

    return () => {
      this._listeners.delete(listener);
    };
  }

  /** Visit borrowed contacts from the last collision pass. Mutations are disallowed during traversal. */
  public forEachContact(visit: (a: PhysicsBody3D, b: PhysicsBody3D, point: Vector3Like, normal: Vector3Like, depth: number) => void): void {
    this._check();
    this._reading = true;

    try {
      for (const base of this._pairs) {
        for (let j = -1; j < base.patchCount; j++) {
          const pair = j < 0 ? base : base.patches![j]!;

          for (let i = 0; i < pair.count; i++) {
            const c = pair.points[i]!;
            visit(pair.a, pair.b, c.p, pair.n, c.depth);
          }
        }
      }
    } finally {
      this._reading = false;
    }
  }

  public onAttach(context: SystemContext): void {
    this._check();
    this._unwatch = watchClockReset(context, () => this.resetInterpolation());
    this._host = context;
  }

  public onEnable(): void {
    this.resetInterpolation();
  }

  public onDetach(): void {
    this._unwatch?.();
    this._unwatch = null;
    this._host = null;

    if (!this.destroyed) {
      this.resetInterpolation();
    }
  }

  /** Collapse presentation history after a clock reset or pause without changing simulation state. */
  public resetInterpolation(): void {
    this._check();

    for (const body of this._live) {
      body.snapshot();
    }

    this._settled.length = 0;
  }

  /** System phase. The registry supplies the duration of one fixed step. */
  public fixedUpdate(dt: Seconds): void {
    if (!this._host) {
      throw new Error('Use step(seconds) outside a system registry.');
    }

    this._simulate(dt);
  }

  /** Simulate one interval of 1 microsecond to 1 second. Only valid outside a system registry. */
  public step(seconds: number): void {
    if (this._host) {
      throw new Error('A registered physics world is stepped by its host.');
    }

    this._simulate(seconds);
  }

  private _simulate(seconds: number): void {
    this._check();
    scalar(seconds, 1e-6, 1);

    if (this._busy) {
      throw new Error('Recursive physics step.');
    }

    this._busy = true;

    try {
      const m = this.metrics;
      m.broadphase = m.narrowphase = m.preparation = m.integration = m.islands = m.solver = 0;

      for (const b of this._settled) {
        b.snapshot();
      }

      this._settled.length = 0;

      for (const b of this._active) {
        b.begin(seconds);
      }

      const h = seconds / this.substeps;
      this._outerStamp++;

      for (let i = 0; i < this.substeps; i++) {
        if (this._refresh) {
          this._refresh.first = i === 0;
          this._refresh.interval = h;
        }

        this._tick(h, i === this.substeps - 1);
      }

      this._convexCache?.pruneStale(this._outerStamp - 2);

      const start = this._time();
      this._sleep(seconds);
      m.islands = this._time() - start;
      this._dispatch();
    } finally {
      this._busy = false;
    }
  }

  public destroy(): void {
    if (this.destroyed) {
      return;
    }

    this._check();
    this._destroyed = true;
    this._host?.systems.remove(this);
    this._listeners.clear();
    this._events.length = 0;

    while (this._live.length > 0) {
      this._live[this._live.length - 1]!.destroy();
    }

    this._settled.length = 0;
    this._candidates = new Uint32Array(0);
    this._dynamic.clear();
    this._fixed.clear();
    this._convexCache?.clear();
    delete this._continuous?.hit;
    this._changed.length = this._hits.length = this._constraints.length = this._queue.length = 0;
  }

  /** Overwrites the caller's array with exact AABB overlaps, in tree traversal order. */
  public overlapAabb(bounds: Aabb3D, filter?: QueryFilter3D, out: PhysicsBody3D[] = []): PhysicsBody3D[] {
    const a = validate(bounds.min),
      b = validate(bounds.max);

    if (a.x > b.x || a.y > b.y || a.z > b.z) {
      throw new RangeError('Inverted bounds.');
    }

    return this._overlap(bounds, filter, out, false);
  }

  public overlapShape(query: ShapeQuery3D, filter?: QueryFilter3D, out: PhysicsBody3D[] = []): PhysicsBody3D[] {
    this._probe.read(query.shape, query.position ?? zero, query.rotation ?? identity);

    return this._overlap(this._probe.bounds, filter, out, true);
  }

  /** Sweep a solid along a displacement at fixed orientation. Pass a previous result to reuse storage. */
  public castShape(query: ShapeQuery3D, translation: Vector3Like, filter?: QueryFilter3D, out?: ShapeHit3D): ShapeHit3D | null {
    this._check();
    this._probe.read(query.shape, query.position ?? zero, query.rotation ?? identity);

    return this._sweepSolid(this._probe, validate(translation), filter, out);
  }

  private _sweepSolid(probe: Hull, d: Vector3Like, f?: QueryFilter3D, out?: ShapeHit3D): ShapeHit3D | null {
    const cast = (this._sweep ??= new ShapeCast());
    cast.begin(probe, d, out);
    const size = this._fixed.query(cast.bounds, this._hits, this._dynamic.query(cast.bounds, this._hits));
    const mask = bits(f?.mask ?? -1);

    if (f?.layer !== undefined) {
      bits(f.layer);
    }

    for (let i = 0; i < size; i++) {
      const b = this._live[this._hits[i]!]!;

      if (f?.excludeBody === b) {
        continue;
      }

      const children = b.compound?.children;

      for (let j = -1; j < (children?.length ?? 0); j++) {
        const c = j < 0 ? b : children![j]!;

        if (this._matches(c, mask, f)) {
          cast.test(probe, b, c, f?.ignoreSeparating === true);
        }
      }
    }

    return cast.take();
  }

  private _matches(c: Body | Child, mask: number, f?: QueryFilter3D): boolean {
    return !!(mask & c.layer) && (!c.sensor || f?.includeSensors !== false) && (f?.layer === undefined || !!(bits(f.layer) & c.mask));
  }

  /** Caller-owned hit. A solid containing the origin hits at zero with normal opposite the ray. */
  public raycast(origin: Vector3Like, direction: Vector3Like, maxDistance: number, filter?: QueryFilter3D): RayHit3D | null {
    return this._cast(origin, direction, maxDistance, filter, null);
  }

  public raycastAll(origin: Vector3Like, direction: Vector3Like, maxDistance: number, filter?: QueryFilter3D): RayHit3D[] {
    const hits: RayHit3D[] = [];
    this._cast(origin, direction, maxDistance, filter, hits);

    return hits.sort((a, b) => a.distance - b.distance || a.body.id - b.body.id);
  }

  private _cast(p: Vector3Like, d: Vector3Like, max: number, f: QueryFilter3D | undefined, out: RayHit3D[] | null): RayHit3D | null {
    this._check();
    const ray = this._ray,
      mask = bits(f?.mask ?? -1);
    ray.set(p, d, max);
    const size = this._fixed.query(ray.bounds, this._hits, this._dynamic.query(ray.bounds, this._hits, 0, ray), ray);
    let result: RayHit3D | null = null;

    for (let i = 0; i < size; i++) {
      const b = this._live[this._hits[i]!]!;

      if (f?.excludeBody === b) {
        continue;
      }

      const children = b.compound?.children;

      for (let j = -1; j < (children?.length ?? 0); j++) {
        const c = j < 0 ? b : children![j]!;

        if (!this._matches(c, mask, f)) {
          continue;
        }

        const distance = ray.intersect(c);

        if (distance > max) {
          continue;
        }

        if (!out && result && distance === max && result.body.id <= b.id) {
          continue;
        }

        result = {
          body: b,
          collider: c.collider,
          distance,
          point: new Vec().copy(p).add(ray.direction, distance),
          normal: new Vec().copy(ray.normal),
        };

        if (out) {
          out.push(result);
        } else {
          max = distance;
        }
      }
    }

    return result;
  }

  private _overlap(bounds: Aabb3D, f: QueryFilter3D | undefined, out: PhysicsBody3D[], exact: boolean): PhysicsBody3D[] {
    this._check();
    const mask = bits(f?.mask ?? -1);
    out.length = 0;
    const size = this._fixed.query(bounds, this._hits, this._dynamic.query(bounds, this._hits));

    for (let i = 0; i < size; i++) {
      const b = this._live[this._hits[i]!]!;

      if (f?.excludeBody === b) {
        continue;
      }

      const children = b.compound?.children;

      for (let j = -1; j < (children?.length ?? 0); j++) {
        const c = j < 0 ? b : children![j]!;

        if (
          this._matches(c, mask, f) &&
          (exact ? this._collision.test(c, this._probe) : overlaps(bounds, c === b ? b.primaryBounds : c.bounds))
        ) {
          out.push(b);
          break;
        }
      }
    }

    return out;
  }

  private _check(): void {
    if (this._destroyed || this._reading) {
      throw new Error('Physics world is destroyed or visiting contacts.');
    }
  }

  private _time(): number {
    return this._profile ? performance.now() : 0;
  }

  private _tree(b: Body): Tree {
    return b.type === 'static' ? this._fixed : this._dynamic;
  }

  private _insert(b: Body): void {
    this._tree(b).move(b);

    if (b.invMass || b.moving() || b.targetPending) {
      this._activate(b);
    } else if (b.dirty < 0) {
      b.dirty = this._changed.length;
      this._changed.push(b);
    }
  }

  private _activate(b: Body): void {
    if (b.slot < 0) {
      b.slot = this._active.length;
      this._active.push(b);
    }

    b.sleeping = false;
    b.quiet = 0;
  }

  private _drop(b: Body): void {
    if (b.slot < 0) {
      return;
    }

    const tail = this._active.pop()!;

    if (tail !== b) {
      tail.slot = b.slot;
      this._active[b.slot] = tail;
    }

    b.slot = -1;
  }

  private _wake(b: Body): void {
    if (!b.active || !b.sleeping) {
      return;
    }

    this._activate(b);
    this._queue.push(b);

    for (let i = 0; i < this._queue.length; i++) {
      const a = this._queue[i]!;

      if (a.joints) {
        for (let k = 0; k < a.joints.length; k++) {
          const other = a.joints[k]!.other(a);

          if (other.sleeping) {
            this._activate(other);
            this._queue.push(other);
          }
        }
      }

      for (const p of a.links.values()) {
        const other = p.a === a ? p.b : p.a;

        if (other.sleeping && !p.sensor) {
          this._activate(other);
          this._queue.push(other);
        }
      }
    }

    this._queue.length = 0;
  }

  private _change(b: Body, kind: 'enable' | 'disable' | 'wake' | 'move' | 'teleport' | 'remove'): void {
    if (this._reading) {
      throw new Error('Cannot mutate while visiting contacts.');
    }

    if (kind === 'enable') {
      b.active = true;
      b.snapshot();
      this._insert(b);
      this._notifyJoints(b, true, true);

      return;
    }

    if (kind === 'wake' || kind === 'move' || kind === 'teleport') {
      const moved = kind !== 'wake';

      if (!b.active) {
        return;
      }

      this._wake(b);

      if (b.type !== 'static') {
        this._activate(b);
      }

      if (!b.invMass || moved) {
        this._notifyJoints(b, moved, kind === 'teleport');
      }

      if (moved) {
        this._convexCache?.invalidateBody(b);
        this._tree(b).move(b);

        for (const p of b.links.values()) {
          const other = p.a === b ? p.b : p.a;
          p.invalidate();

          if (!p.sensor) {
            this._wake(other);
          }
        }

        if (b.dirty < 0) {
          b.dirty = this._changed.length;
          this._changed.push(b);
        }
      }

      return;
    }

    this._retire(b, kind === 'remove');
  }

  private _notifyJoints(b: Body, reset: boolean, discontinuous: boolean): void {
    if (!b.joints) {
      return;
    }

    for (const j of b.joints) {
      if (reset) {
        j.reset(discontinuous);
      }

      this._wake(j.other(b));
    }
  }

  private _retire(b: Body, remove: boolean): void {
    this._convexCache?.invalidateBody(b);

    if (remove) {
      releaseJoints(b.joints, true);
    } else if (b.active) {
      this._notifyJoints(b, true, true);
    }

    if (this._continuous?.hit?.body === b) {
      delete this._continuous.hit;
    }

    if (b.active) {
      if (b.dirty >= 0) {
        const tail = this._changed.pop()!;

        if (tail !== b) {
          tail.dirty = b.dirty;
          this._changed[b.dirty] = tail;
        }

        b.dirty = -1;
      }

      this._drop(b);
      b.island = b;
      b.sleeping = false;
      this._tree(b).remove(b);

      for (const p of b.links.values()) {
        const other = p.a === b ? p.b : p.a;

        if (!p.sensor && !this._destroyed) {
          this._wake(other);
        }

        this._unlink(p);
      }

      b.active = false;
      b.sleeping = false;
      b.force.copy(zero);
      b.torque.copy(zero);
    }

    if (remove) {
      // A settled body may be stepped by a different world before our next snapshot.
      const settled = this._settled.indexOf(b);

      if (settled !== -1) {
        this._settled.splice(settled, 1);
      }

      const tail = this._live.pop()!;

      if (tail !== b) {
        tail.index = b.index;
        this._live[b.index] = tail;
      }

      b.index = -1;
    }
  }

  private _emit(p: Pair, enter: boolean): void {
    if (this._listeners.size > 0) {
      const contact = enter ? 'collisionenter' : 'collisionexit';
      const trigger = enter ? 'triggerenter' : 'triggerexit';
      this._events.push({
        colliderA: p.x.collider,
        colliderB: p.y.collider,
        a: p.a,
        b: p.b,
        type: p.sensor ? trigger : contact,
      });
    }
  }

  private _unlink(p: Pair): void {
    if (p.x === p.a && p.y === p.b) {
      p.a.links.delete(p.b);
      p.b.links.delete(p.a);
    } else {
      p.a.links.delete(p);
      p.b.links.delete(p);

      if (p.x instanceof Child) {
        p.x.links.delete(p.y);
      }

      if (p.y instanceof Child) {
        p.y.links.delete(p.x);
      }
    }

    const tail = this._pairs.pop()!;

    if (tail !== p) {
      tail.index = p.index;
      this._pairs[p.index] = tail;
    }

    this._emit(p, false);
  }

  private _dispatch(): void {
    if (this._events.length === 0) {
      return;
    }

    const events = this._events.splice(0),
      listeners = [...this._listeners];

    for (const event of events) {
      for (const listener of listeners) {
        if (this._listeners.has(listener)) {
          listener(event);
        }
      }
    }
  }

  private _scan(a: Body): void {
    if (a.stamp === this._stamp || !a.active) {
      return;
    }

    a.stamp = this._stamp;
    const hits = this._hits;
    let size = a.type === 'static' ? this._dynamic.query(a.bounds, hits) : this._dynamic.queryNeighbors(a, hits);

    if (a.type !== 'static') {
      size = this._fixed.query(this._refresh?.bounds(a) ?? a.bounds, hits, size);
    }

    for (let i = 0; i < size; i++) {
      const b = this._live[hits[i]!]!;

      if (b.stamp === this._stamp || (!a.compound && !b.compound && !this._eligible(a, b, a, b))) {
        continue;
      }

      if (this._used === this._candidates.length) {
        const next = new Uint32Array(this._used * 2);
        next.set(this._candidates);
        this._candidates = next;
      }

      this._candidates[this._used++] = a.id < b.id ? a.index : b.index;
      this._candidates[this._used++] = a.id < b.id ? b.index : a.index;
    }
  }

  private _eligible(a: Body, b: Body, x: Body | Child, y: Body | Child): boolean {
    const aj = a.joints;

    if (aj && b.joints) {
      for (let i = 0; i < aj.length; i++) {
        const j = aj[i]!;

        if (!j.collideConnected && j.other(a) === b) {
          return false;
        }
      }
    }

    return !!(x.mask & y.layer && y.mask & x.layer && (a.invMass || b.invMass || x.sensor || y.sensor));
  }

  private _children(a: Body, b: Body): void {
    const left = a.compound?.children,
      right = b.compound?.children;

    for (let i = -1; i < (left?.length ?? 0); i++) {
      const x = i < 0 ? a : left![i]!;

      for (let j = -1; j < (right?.length ?? 0); j++) {
        const y = j < 0 ? b : right![j]!;

        if (this._eligible(a, b, x, y) && overlaps(x === a ? a.primaryBounds : x.bounds, y === b ? b.primaryBounds : y.bounds)) {
          this._contact(a, b, x, y);
        }
      }
    }
  }

  private _contact(a: Body, b: Body, x: Body | Child, y: Body | Child): void {
    if (this._refresh?.reuse(a, b, this._stamp, this._contactScratch, this._constraints) === true) {
      return;
    }

    const cache = isConvexSatPair(x, y) ? (this._convexCache ??= new ConvexPairCacheStore()).acquire(x, y, this._outerStamp) : undefined;

    if (!this._collision.test(x, y, cache)) {
      this._refresh?.predict(a, b, this._constraints);

      return;
    }

    const before = this._pairs.length;
    const p = this._link(a, b, x, y);

    if (!p.sensor && (a.slot >= 0 || b.slot >= 0 || this._pairs.length !== before)) {
      this._capture(p);
    }
  }

  private _link(a: Body, b: Body, x: Body | Child, y: Body | Child): Pair {
    let p: Pair | undefined;

    if (x instanceof Child) {
      p = x.links.get(y);
    } else if (y instanceof Child) {
      p = y.links.get(x);
    } else {
      p = a.links.get(b);
    }

    if (!p) {
      p = new Pair(a, b, x, y);
      p.index = this._pairs.length;
      this._pairs.push(p);

      if (x === a && y === b) {
        a.links.set(b, p);
        b.links.set(a, p);
      } else {
        a.links.set(p, p);
        b.links.set(p, p);

        if (x instanceof Child) {
          x.links.set(y, p);
        }

        if (y instanceof Child) {
          y.links.set(x, p);
        }
      }

      this._emit(p, true);
    }

    p.stamp = this._stamp;

    return p;
  }

  private _capture(p: Pair): void {
    const { a, b, x, y } = p;
    const before = this._active.length;
    this._wake(a);
    this._wake(b);

    for (let j = before; j < this._active.length; j++) {
      this._scan(this._active[j]!);
    }

    if (x.surface || y.surface) {
      const group = this._collision.surface!;
      p.capture(group.patches[0]!);
      p.resizePatches(group.count - 1);

      for (let k = 0; k < p.patchCount; k++) {
        const extra = ((p.patches ??= [])[k] ??= new Pair(a, b, x, y));
        extra.capture(group.patches[k + 1]!);
        this._constraints.push(extra);
      }
    } else {
      p.capture(this._collision);
    }

    this._constraints.push(p);
  }

  // Sphere rotation leaves its swept volume unchanged. Solve the contact at
  // impact with the same restitution threshold and friction disk as resting pairs.
  private _advanceSphere(b: Body, h: number): void {
    const cast = (this._sweep ??= new ShapeCast());
    const scratch = (this._continuous ??= { displacement: new Vec() });
    let remaining = h;

    for (let i = 0; i < 8 && remaining > 0; i++) {
      const d = scratch.displacement.copy(b.linearVelocity).add(b.push).scale(remaining);

      if (dot(d, d) < 1e-20) {
        b.integrate(remaining, false);

        return;
      }

      cast.begin(b, d, scratch.hit, true);
      const size = this._fixed.query(cast.bounds, this._hits);

      for (let k = 0; k < size; k++) {
        const fixed = this._live[this._hits[k]!]!;
        const children = fixed.compound?.children;

        for (let j = -1; j < (children?.length ?? 0); j++) {
          const c = j < 0 ? fixed : children![j]!;

          if (!c.sensor && this._eligible(b, fixed, b, c)) {
            cast.test(b, fixed, c, true);
          }
        }
      }

      const hit = cast.take();

      if (!hit) {
        b.integrate(remaining, false);

        return;
      }

      scratch.hit = hit;
      const dt = remaining * hit.fraction;
      b.integrate(dt, false);
      remaining -= dt;

      // Preserve the pair across the exact discrete overlap test. Limit the
      // inward rounding allowance to a small fraction of the sphere radius.
      if (hit.depth === 0) {
        const center = b.centerOfMass;
        const scale = Math.max(Math.abs(center.x), Math.abs(center.y), Math.abs(center.z));
        b.position.add(hit.normal, -Math.min(b.radius * 0.003, 1.1e-9 + 4 * Number.EPSILON * scale));
        b.refresh();
      }

      const target = hit.body as Body;
      const c = hit.collider === target.collider ? target : (hit.collider as ColliderHandle).child!;
      const p = b.id < target.id ? this._link(b, target, b, c) : this._link(target, b, c, b);
      const m = this._collision;
      m.count = 0;
      m.normal.copy(hit.normal).scale(p.a === b ? -1 : 1);
      m.point(0).copy(b.centerOfMass).add(hit.normal, -b.radius);
      p.invalidate();
      p.capture(m);
      p.prepare(h, this._threshold, this._contactScratch);
      p.solve(false);
    }

    // A pathological sequence of simultaneous impacts consumes the motion budget.
    // Stop at the last safe location and discard unintegrated pseudo-velocities.
    b.push.copy(zero);
    b.turn.copy(zero);
    b.split = false;
  }

  private _tick(h: number, last: boolean): void {
    const m = this.metrics;
    let time = this._time();
    this._stamp++;

    const active = this._active,
      changed = this._changed,
      contacts = this._constraints;

    for (let i = 0; i < active.length; i++) {
      this._scan(active[i]!);
    }

    for (let i = 0; i < changed.length; i++) {
      this._scan(changed[i]!);
    }

    m.broadphase += this._time() - time;
    time = this._time();

    for (let i = 0; i < this._used; i += 2) {
      const a = this._live[this._candidates[i]!]!,
        b = this._live[this._candidates[i + 1]!]!;

      if (!a.compound && !b.compound) {
        this._contact(a, b, a, b);
      } else {
        this._children(a, b);
      }
    }

    this._used = 0;

    for (let i = 0; i < active.length; i++) {
      this._expire(active[i]!);
    }

    for (let i = 0; i < changed.length; i++) {
      const b = changed[i]!;
      this._expire(b);
      b.dirty = -1;
    }

    changed.length = 0;
    m.narrowphase += this._time() - time;
    time = this._time();

    // Sample impact speeds before gravity, motors or cached loads change them.
    for (let i = 0; i < contacts.length; i++) {
      contacts[i]!.prepare(h, this._threshold, this._contactScratch);
    }

    m.preparation += this._time() - time;
    time = this._time();

    for (let i = 0; i < active.length; i++) {
      active[i]!.accelerate(this._gravity, h);
    }

    m.integration += this._time() - time;
    time = this._time();

    const joints = this._jointRows;

    if (joints) {
      prepareJoints(active, this._stamp, joints, h);
    }

    for (let i = 0; i < contacts.length; i++) {
      contacts[i]!.warm();
    }

    m.preparation += this._time() - time;
    time = this._time();

    solve(this.iterations, joints, contacts);

    m.solver += this._time() - time;
    time = this._time();

    for (let i = 0; i < active.length; i++) {
      const b = active[i]!;

      if (b.ccd === 'static') {
        this._advanceSphere(b, h);
      } else {
        b.integrate(h, last);
      }
    }

    projectJoints(joints, h);

    for (let i = 0; i < active.length; i++) {
      this._dynamic.move(active[i]!);
    }

    m.integration += this._time() - time;

    time = this._time();

    relax(joints, contacts);
    m.solver += this._time() - time;

    if (!last) {
      contacts.length = 0;
    }
  }

  private _expire(b: Body): void {
    if (b.stamp !== this._stamp || b.links.size === 0) {
      return;
    }

    b.links.forEach(this._expirePair);
  }

  private readonly _expirePair = (p: Pair): void => {
    if (p.stamp !== this._stamp) {
      this._unlink(p);
    }
  };

  // Rebuild only awake connectivity. Sleeping components retain their
  // contact graph and pay traversal cost only on an explicit wake.
  private _union(a: Body, b: Body): void {
    if (a.invMass && b.invMass) {
      const x = root(a),
        y = root(b);

      if (x !== y) {
        if (x.rank > y.rank) {
          y.island = x;
        } else {
          x.island = y;

          if (x.rank === y.rank) {
            y.rank++;
          }
        }
      }
    }
  }

  private _connectJoints(): void {
    if (this._jointRows) {
      for (const j of this._jointRows) {
        this._union(j.a, j.b);

        if (j.driven || (!j.a.invMass && j.a.moving()) || (!j.b.invMass && j.b.moving())) {
          j.a.quiet = j.b.quiet = 0;
        }
      }

      for (const j of this._jointRows) {
        if (!j.a.invMass && j.supports(this._gravity, j.b.gravityScale)) {
          root(j.b).supported = true;
        }

        if (!j.b.invMass && j.supports(this._gravity, -j.a.gravityScale)) {
          root(j.a).supported = true;
        }
      }

      this._jointRows.length = 0;
    }
  }

  private _connect(seconds: number): void {
    for (const b of this._active) {
      b.force.copy(zero);
      b.torque.copy(zero);
      b.island = b;
      b.rank = 0;
      b.ready = true;
      b.supported = false;
      b.quiet =
        b.allowSleep &&
        Math.sqrt(dot(b.linearVelocity, b.linearVelocity)) + b.reach * Math.sqrt(dot(b.angularVelocity, b.angularVelocity)) <
          ((b.joints?.length ?? 0) > 0 ? 0.001 : 0.04)
          ? b.quiet + seconds
          : 0;
    }

    for (const p of this._constraints) {
      const a = p.a,
        b = p.b;

      if (p.points[0]!.depth < 0) {
        continue;
      }

      this._union(a, b);

      for (let i = 0; i < p.count; i++) {
        if (p.points[i]!.depth > 0.006) {
          a.quiet = b.quiet = 0;
          break;
        }
      }
    }

    this._connectJoints();

    for (const p of this._constraints) {
      if (p.points[0]!.depth < 0) {
        continue;
      }

      if (!p.a.invMass && p.b.gravityScale * dot(p.n, this._gravity) < 0) {
        root(p.b).supported = true;
      }

      if (!p.b.invMass && p.a.gravityScale * dot(p.n, this._gravity) > 0) {
        root(p.a).supported = true;
      }
    }

    this._constraints.length = 0;
  }

  private _sleep(seconds: number): void {
    this._connect(seconds);
    const gravity = dot(this._gravity, this._gravity) > 0;

    for (const b of this._active) {
      if (b.quiet === 0 || b.quiet < this._sleepTime || (gravity && b.gravityScale !== 0 && !root(b).supported)) {
        root(b).ready = false;
      }
    }

    for (let i = this._active.length - 1; i >= 0; i--) {
      const b = this._active[i]!;

      if (!b.invMass) {
        // The last relaxation still needs the prescribed velocity. Clearing
        // it at pose integration would undo an inelastic contact impulse.
        if (b.targetPending) {
          b.targetPending = false;
          b.linearVelocity.copy(zero);
          b.angularVelocity.copy(zero);
        }

        if (!b.moving()) {
          this._settled.push(b);
          this._drop(b);
          this._insert(b);
        }

        continue;
      }

      if (root(b).ready) {
        b.linearVelocity.copy(zero);
        b.angularVelocity.copy(zero);
        this._settled.push(b);
        // Reconcile the final integrated pose exactly once. Existing
        // stationary pairs keep their impulses without waking the island.
        b.dirty = this._changed.length;
        this._changed.push(b);
        b.sleeping = true;
        this._drop(b);
      }
    }
  }
}
