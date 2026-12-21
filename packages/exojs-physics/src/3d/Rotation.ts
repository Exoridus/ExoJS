import type { Body } from './Body';
import type { Child } from './Collider3D';
import type { BodyPoseSampler, SweepMotion } from './ConservativeAdvancement';
import { dot, Rot, Vec } from './math';

// Each principal Hamiltonian rotates about the current world axis. Keeping L
// fixed in world space implicitly applies the inverse rotation to body L.
const flow = (delta: Rot, initial: Vec, momentum: Vec, dtOverI: number): void => {
  const qx = delta.x;
  const qy = delta.y;
  const qz = delta.z;
  const qw = delta.w;
  const tx = 2 * (qy * initial.z - qz * initial.y);
  const ty = 2 * (qz * initial.x - qx * initial.z);
  const tz = 2 * (qx * initial.y - qy * initial.x);
  const ax = initial.x + qw * tx + qy * tz - qz * ty;
  const ay = initial.y + qw * ty + qz * tx - qx * tz;
  const az = initial.z + qw * tz + qx * ty - qy * tx;
  const l = Math.sqrt(ax * ax + ay * ay + az * az);

  if (l === 0) {
    return;
  }

  const h = dtOverI * (ax * momentum.x + ay * momentum.y + az * momentum.z);
  const half = h * l * 0.5;
  const k = Math.sin(half) / l;
  const w = Math.cos(half);
  const nx = w * qx + k * (qw * ax + ay * qz - az * qy);
  const ny = w * qy + k * (qw * ay + az * qx - ax * qz);
  const nz = w * qz + k * (qw * az + ax * qy - ay * qx);
  const nw = w * qw - k * (qx * ax + qy * ay + qz * az);
  const inv = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz + nw * nw);
  delta.x = nx * inv;
  delta.y = ny * inv;
  delta.z = nz * inv;
  delta.w = nw * inv;
};

type Frame = Pick<Body, 'inertiaClass' | 'inertia' | 'inverseMoments' | 'axes'>;
type Axes = Frame['axes'];

const recover = (w: Vec, delta: Rot, axis: Vec, momentum: Vec, axes: Axes, inv: Vec): void => {
  const [x, y, z] = axes;
  axis.rotate(x, delta);
  w.copy(axis).scale(inv.x * dot(momentum, axis));
  axis.rotate(y, delta);
  w.add(axis, inv.y * dot(momentum, axis));
  axis.rotate(z, delta);
  w.add(axis, inv.z * dot(momentum, axis));
};

const compose = (q: Rot, delta: Rot): void => {
  q.mul(delta, q);
  const scale = 1 / Math.sqrt(dot(q, q) + q.w * q.w);
  q.set(q.x * scale, q.y * scale, q.z * scale, q.w * scale);
};

// A stationary hinge supplies the gyroscopic reaction continuously.
// Free precession followed by projection would dissipate axial motion.
const fixedSpin = (body: Body): boolean => {
  if (body.rotatingInertia && body.joints?.length === 1) {
    return body.joints[0]!.fixedSpin(body);
  }

  return false;
};

export const drift = (body: Body, h: number, delta: Rot, axis: Vec, momentum: Vec): void => {
  if (fixedSpin(body)) {
    body.rotation.integrate(body.angularVelocity, h);

    return;
  }

  advance(body, body.compound?.axes ?? body.axes, body.rotation, body.angularVelocity, h, delta, axis, momentum);
};

const advance = (body: Frame, axes: Axes, q: Rot, w: Vec, h: number, delta: Rot, axis: Vec, momentum: Vec, nodes?: Rot[]): number => {
  const kind = body.inertiaClass;

  if (kind === 'locked' || kind === 'isotropic') {
    q.integrate(w, h);

    return 0;
  }

  const [x, y, z] = axes;
  const i = body.inertia;
  delta.set(0, 0, 0, 1);

  if (kind !== 'triaxial') {
    const yz = kind === 'axisymmetric-y' ? y : z;
    const n = kind === 'axisymmetric-x' ? x : yz;
    const other = n === y ? i.y : i.z;
    const parallel = n === x ? i.x : other;
    const transverse = n === x ? i.y : i.x;
    const spin = (1 - parallel / transverse) * dot(n, w);
    // Euler-Poinsot: local spin followed by world precession about L/I_perp.
    q.integrate(n, h * spin);
    delta.integrate(axis.copy(w).add(n, -spin), h);
    w.rotate(w, delta);
  } else {
    momentum
      .copy(x)
      .scale(i.x * dot(x, w))
      .add(y, i.y * dot(y, w))
      .add(z, i.z * dot(z, w));
    const twiceEnergy = dot(momentum, w);
    const inv = body.inverseMoments;
    // Energy bounds angular travel even if spin transfers to the lightest axis.
    const steps = Math.max(1, Math.ceil((h * Math.sqrt(twiceEnergy * Math.max(inv.x, inv.y, inv.z))) / 0.125));

    if (steps > 64) {
      // Unresolved phase: retain only precession along L, preserving energy and L.
      delta.integrate(momentum, (h * twiceEnergy) / dot(momentum, momentum));
      w.rotate(w, delta);
    } else {
      const dt = h / steps;

      for (let j = 0; j < steps; j++) {
        flow(delta, x, momentum, 0.5 * dt * inv.x);
        flow(delta, y, momentum, 0.5 * dt * inv.y);
        flow(delta, z, momentum, dt * inv.z);
        flow(delta, y, momentum, 0.5 * dt * inv.y);
        flow(delta, x, momentum, 0.5 * dt * inv.x);

        if (nodes) {
          (nodes[j + 1] ??= new Rot()).copy(delta);
        }
      }

      recover(w, delta, axis, momentum, axes, inv);
      compose(q, delta);

      return steps;
    }
  }

  compose(q, delta);

  return kind === 'triaxial' ? -1 : 0;
};

/** One post-impulse free flight. Discard on any motion or mass-frame change. */
export class FrozenRotation {
  private readonly _frame: Frame = {
    inertiaClass: 'locked',
    axes: [new Vec(), new Vec(), new Vec()],
    inertia: new Vec(),
    inverseMoments: new Vec(),
  };
  private readonly _start = new Rot();
  private readonly _spin = new Vec();
  private readonly _axis = new Vec();
  private readonly _delta = new Rot();
  private readonly _momentum = new Vec();
  private readonly _nodes = [new Rot()];
  private readonly _rates: Vec[] = [];
  private _h = 0;
  private _steps = 0;
  public maxAngularSpeed = 0;

  public freeze(b: Body, h: number): void {
    if (!(h > 0 && Number.isFinite(h))) {
      throw new RangeError('Invalid flight interval.');
    }

    this._h = h;
    const frame = this._frame;
    frame.inertiaClass = fixedSpin(b) ? 'locked' : b.inertiaClass;
    frame.inertia.copy(b.inertia);
    frame.inverseMoments.copy(b.inverseMoments);
    const axes = b.compound?.axes ?? b.axes;

    for (let i = 0; i < 3; i++) {
      frame.axes[i]!.copy(axes[i]!);
    }

    this._start.copy(b.rotation);
    const w = this._spin.copy(b.angularVelocity);
    const wSq = w.x * w.x + w.y * w.y + w.z * w.z;
    let speed = wSq < 1e150 ? Math.sqrt(wSq) : Math.hypot(w.x, w.y, w.z);
    this._steps = 0;

    if (frame.inertiaClass === 'triaxial' && speed > 0) {
      this._steps = advance(
        frame,
        frame.axes,
        this._end.copy(this._start),
        this._endSpin.copy(w),
        h,
        this._delta,
        this._axis,
        this._momentum,
        this._nodes,
      );

      for (let j = 0; j < this._steps; j++) {
        const q = this._delta.inverse(this._nodes[j]!);
        q.mul(this._nodes[j + 1]!, q);
        const size = Math.sqrt(dot(q, q));
        const rate = (this._rates[j] ??= new Vec());
        const angle = 2 * Math.atan2(size, Math.abs(q.w));
        rate.copy(q).scale(size > 0 ? (((q.w < 0 ? -1 : 1) * angle) / size) * (this._steps / h) : 0);
        const rSq = rate.x * rate.x + rate.y * rate.y + rate.z * rate.z;
        const rLen = rSq < 1e150 ? Math.sqrt(rSq) : Math.hypot(rate.x, rate.y, rate.z);
        speed = Math.max(speed, rLen);
      }
    }

    this.maxAngularSpeed = speed * (1 + 64 * Number.EPSILON);
  }

  private readonly _end = new Rot();
  private readonly _endSpin = new Vec();

  /** The geodesic rate bounds pose travel. Impact spin comes from the transported inertia and conserved momentum. */
  public sample(t: number, q: Rot, w: Vec): void {
    if (!(this._h > 0 && t >= 0 && t <= this._h)) {
      throw new RangeError('Time outside frozen flight.');
    }

    q.copy(this._start);
    w.copy(this._spin);

    if (!t || !dot(w, w)) {
      return;
    }

    const frame = this._frame;

    if (this._steps === 0) {
      advance(frame, frame.axes, q, w, t, this._delta, this._axis, this._momentum);

      return;
    }

    if (t === this._h) {
      q.copy(this._end);
      w.copy(this._endSpin);

      return;
    }

    const delta = this._delta,
      L = this._momentum;

    if (this._steps < 0) {
      // The fallback choice belongs to the entire interval, even for short prefixes.
      delta.set(0, 0, 0, 1).integrate(L, (t * dot(L, w)) / dot(L, L));
      w.rotate(w, delta);
    } else {
      const j = Math.min(this._steps - 1, Math.floor((t / this._h) * this._steps));
      delta.copy(this._nodes[j]!).integrate(this._rates[j]!, t - (j * this._h) / this._steps);
      recover(w, delta, this._axis, L, frame.axes, frame.inverseMoments);
    }

    compose(q, delta);
  }
}

/**
 * Reusable Contract A frozen-trajectory adapter bridging `FrozenRotation` and `SweepMotion`.
 *
 * Allocates zero per-query scratch, evaluates the exact same piecewise geodesic curve in both
 * conservative advancement (`sampleBodyPose`) and fractional pose commit (`commit`), and tracks
 * `motionEpoch` / `valid` invalidation state for Modernization IV hybrid CCD orchestration.
 */
export class FrozenBodyMotion {
  private readonly _flight = new FrozenRotation();
  private readonly _startCom = new Vec();
  private readonly _startRot = new Rot();
  private readonly _velocity = new Vec();
  private readonly _physicalSpin = new Vec();
  private readonly _turn = new Vec();
  private readonly _localCom = new Vec();
  private readonly _turnRot = new Rot();
  private readonly _sampleQ = new Rot();
  private readonly _sampleW = new Vec();
  private readonly _scratch = new Vec();
  private _duration = 0;
  private _hasTurn = false;
  public motionEpoch = 0;
  private _body?: Body;
  private _epoch = -1;

  public get valid(): boolean {
    return this._body?.motionEpoch === this._epoch;
  }

  public maxAngularSpeed = 0;

  public readonly sampleBodyPose: BodyPoseSampler = (t, outPos, outRot) => {
    this.samplePose(t, outPos, outRot);
  };

  public invalidate(): void {
    this._epoch = -1;
    this.motionEpoch++;
  }

  public freeze(body: Body, duration: number): void {
    this._flight.freeze(body, duration);
    this._duration = duration;
    this._startCom.copy(body.centerOfMass);
    this._startRot.copy(body.rotation);
    this._velocity.copy(body.linearVelocity).add(body.push);
    this._physicalSpin.copy(body.angularVelocity);
    this._turn.copy(body.turn);
    this._localCom.copy(body.compound ? body.compound.offset : body.offset);
    const tx = this._turn.x,
      ty = this._turn.y,
      tz = this._turn.z;
    const tSq = tx * tx + ty * ty + tz * tz;
    const turnSpeed = tSq < 1e150 ? Math.sqrt(tSq) : Math.hypot(tx, ty, tz);
    this._hasTurn = turnSpeed > 0;
    this.maxAngularSpeed = (this._flight.maxAngularSpeed + turnSpeed) * (1 + 64 * Number.EPSILON);
    this.motionEpoch++;
    this._body = body;
    this._epoch = body.motionEpoch;
  }

  public get duration(): number {
    return this._duration;
  }

  public samplePose(t: number, outPos: { x: number; y: number; z: number }, outRot: { x: number; y: number; z: number; w: number }): void {
    this.sampleState(t, outPos, this._sampleQ, this._sampleW);
    outRot.x = this._sampleQ.x;
    outRot.y = this._sampleQ.y;
    outRot.z = this._sampleQ.z;
    outRot.w = this._sampleQ.w;
  }

  public sampleState(t: number, outCom: { x: number; y: number; z: number }, outRot: Rot, outSpin: Vec): void {
    if (!this.valid) {
      throw new Error('Frozen body motion certificate has been invalidated.');
    }

    this._flight.sample(t, outRot, outSpin);
    outCom.x = this._startCom.x + t * this._velocity.x;
    outCom.y = this._startCom.y + t * this._velocity.y;
    outCom.z = this._startCom.z + t * this._velocity.z;

    if (this._hasTurn && t > 0) {
      this._turnRot.set(0, 0, 0, 1).integrate(this._turn, t);
      outSpin.rotate(outSpin, this._turnRot);
      compose(outRot, this._turnRot);
    }
  }

  /** Commit the exact frozen pose and physical spin at `t in [0, duration]` onto `body`. */
  public commit(body: Body, t: number): void {
    this.sampleState(t, this._scratch, body.rotation, body.angularVelocity);
    body.position.copy(this._scratch).add(this._sampleW.rotate(this._localCom, body.rotation), -1);
    body.refresh();
  }

  /** Build a `SweepMotion` view for `body` or one of its `Child` colliders with zero integration mismatch. */
  private readonly _reusableView: SweepMotion & { localOffset: Vec; localRotation: Rot; maxAngularSpeed: number };
  private _viewGen = -1;

  public constructor() {
    const isValid = (): boolean => this.valid && this._viewGen === this.motionEpoch;
    this._reusableView = {
      position: this._startCom,
      rotation: this._startRot,
      linearVelocity: this._velocity,
      angularVelocity: this._physicalSpin,
      localOffset: new Vec(),
      localRotation: new Rot(),
      maxAngularSpeed: 0,
      extraLinearSpeedBound: 0,
      integrationErrorBound: 0,
      get boundsValid() {
        return isValid();
      },
      sampleBodyPose: this.sampleBodyPose,
    };
  }

  /** Zero-allocation sweep view bound to this entry's current frozen generation. */
  public borrowSweepMotion(collider: Body | Child): SweepMotion {
    const view = this._reusableView;
    view.localOffset.sub(collider.offset, this._localCom);
    view.localRotation.copy(collider.localRotation);
    view.maxAngularSpeed = this.maxAngularSpeed;
    this._viewGen = this.motionEpoch;

    return view;
  }

  public toSweepMotion(collider: Body | Child, localOffsetOut: Vec): SweepMotion {
    localOffsetOut.sub(collider.offset, this._localCom);

    const generation = this.motionEpoch;
    const valid = (): boolean => this.valid && generation === this.motionEpoch;

    return {
      position: this._startCom,
      rotation: this._startRot,
      linearVelocity: this._velocity,
      angularVelocity: this._physicalSpin,
      localOffset: localOffsetOut,
      localRotation: collider.localRotation,
      maxAngularSpeed: this.maxAngularSpeed,
      extraLinearSpeedBound: 0,
      integrationErrorBound: 0,
      get boundsValid() {
        return valid();
      },
      sampleBodyPose: this.sampleBodyPose,
    };
  }
}
