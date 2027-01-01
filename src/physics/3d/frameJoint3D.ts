import type { QuaternionLike } from '#math/Quaternion';

import type { Body } from './Body';
import { Joint, type JointAnchors3D, type JointDrive3D, type PhysicsJoint3D } from './joint3D';
import { clamp, dot, identity, Rot, scalar, Vec, zero } from './math';

export interface JointFrames3D extends JointAnchors3D {
  /** Local orientation in A. Defaults to identity. */
  frameA?: QuaternionLike;
  /** Local orientation in B. Omit to align with A at creation. */
  frameB?: QuaternionLike;
}

/** Selects a joint translation axis (x, y, z) or rotation axis (rx, ry, rz). */
export type JointAxis3D = 'x' | 'y' | 'z' | 'rx' | 'ry' | 'rz';
/** Controls one translation or rotation axis. For example, lock translation while allowing a driven rotation between two limits. */
export type AxisConstraint3D = 'free' | 'locked' | { min?: number; max?: number; drive?: JointDrive3D };

export interface GenericJointOptions3D extends JointFrames3D {
  /** Unspecified axes are free. Locks hold coordinate zero. Angular coordinates are components of the relative rotation vector. */
  axes: Partial<Record<JointAxis3D, AxisConstraint3D>>;
}

export interface GenericJoint3D extends PhysicsJoint3D {
  readonly type: 'generic';
  /** Copy a target onto an unlocked axis. Pass null to disengage it without removing limits. */
  setAxisDrive(axis: JointAxis3D, drive: JointDrive3D | null): void;
}

const names = ['x', 'y', 'z', 'rx', 'ry', 'rz'] as const;
const basis = [new Vec(1), new Vec(0, 1), new Vec(0, 0, 1)];

const copyDrive = (drive: JointDrive3D): JointDrive3D | undefined => {
  const position = scalar(drive.position);
  const velocity = scalar(drive.velocity ?? 0);
  const stiffness = scalar(drive.stiffness, 0);
  const damping = scalar(drive.damping, 0);
  const maxForce = scalar(drive.maxForce, 0);

  return maxForce && (stiffness || damping) ? { position, velocity, stiffness, damping, maxForce } : undefined;
};

class Axis {
  public readonly direction = new Vec();
  public readonly locked;
  public readonly min;
  public readonly max;
  public drive: JointDrive3D | undefined;
  public position = 0;

  public constructor(
    public readonly angular: boolean,
    public readonly unit: Vec,
    config: AxisConstraint3D,
  ) {
    if (config !== 'free' && config !== 'locked' && typeof config !== 'object') {
      throw new TypeError('Expected an axis constraint.');
    }

    const options = typeof config === 'object' ? config : undefined;
    this.min = options?.min === undefined ? -Infinity : scalar(options.min);
    this.max = options?.max === undefined ? Infinity : scalar(options.max);

    if (this.min > this.max) {
      throw new RangeError('Inverted axis interval.');
    }

    this.locked = config === 'locked' || this.min === this.max;

    if (options?.drive) {
      if (this.locked) {
        throw new RangeError('Cannot drive a locked axis.');
      }

      this.drive = copyDrive(options.drive);
    }
  }

  public error(): number {
    if (this.locked) {
      return this.position - (this.min === this.max ? this.min : 0);
    }

    return this.position - Math.max(this.min, Math.min(this.max, this.position));
  }
}

type Kind = 'generic' | 'planar' | 'cylindrical' | 'universal';

class FrameJoint extends Joint {
  private readonly _localA = new Rot();
  private readonly _localB = new Rot();
  private readonly _worldA = new Rot();
  private readonly _worldB = new Rot();
  private readonly _relative = new Rot();
  private readonly _phi = new Vec();
  private readonly _cross = new Vec();
  private readonly _axes: Axis[];
  private _winding = NaN;
  private readonly _spin: Axis | undefined;

  public constructor(type: Kind, options: JointFrames3D, axes: GenericJointOptions3D['axes']) {
    super(options.a as Body, options.b as Body, { ...options, type });
    this._localA.read(options.frameA ?? identity);

    if (options.frameB) {
      this._localB.read(options.frameB);
    } else {
      this._worldA.mul(this.a.rotation, this._localA);
      this._localB.inverse(this.b.rotation).mul(this._localB, this._worldA);
    }

    for (const key of Object.keys(axes)) {
      if (!names.includes(key as JointAxis3D)) {
        throw new RangeError('Invalid joint axis.');
      }
    }

    this._axes = names.map((name, i) => new Axis(i >= 3, basis[i % 3]!, axes[name] ?? 'free'));
    const rotations = this._axes.filter(axis => axis.angular && !axis.locked);
    this._spin = rotations.length === 1 ? rotations[0] : undefined;
    this.driven = this._axes.some(axis => axis.drive !== undefined);
  }

  public setAxisDrive(name: JointAxis3D, drive: JointDrive3D | null): void {
    const axis = this._axes[names.indexOf(name)];

    if (this.destroyed || !axis || axis.locked) {
      throw new Error('Expected an unlocked axis on a live joint.');
    }

    const next = drive === null ? undefined : copyDrive(drive);
    this.a.wake();
    this.b.wake();

    if (!axis.drive || !next) {
      this.reset();
    }

    axis.drive = next;
    this.driven = this._axes.some(item => item.drive !== undefined);
  }

  public override reset(discontinuous = false): void {
    super.reset(discontinuous);

    if (discontinuous) {
      this._winding = NaN;
    }
  }

  public override supports(gravity: Vec, scale: number): boolean {
    for (let i = 0; i < 3; i++) {
      const axis = this._axes[i]!;
      const pull = dot(axis.direction, gravity) * scale;

      if (!axis.locked && ((pull < 0 && axis.position > axis.min + 1e-5) || (pull > 0 && axis.position < axis.max - 1e-5))) {
        return false;
      }
    }

    return true;
  }

  private _linearFrame(): void {
    this._worldA.mul(this.a.rotation, this._localA);
    // Differentiating a coordinate expressed in A translates A's moment arm to B's anchor.
    this._ra.add(this._delta);

    for (let i = 0; i < 3; i++) {
      const axis = this._axes[i]!;
      axis.direction.rotate(axis.unit, this._worldA);
      axis.position = dot(axis.direction, this._delta);
    }
  }

  private _angularFrame(): void {
    this._worldB.mul(this.b.rotation, this._localB);

    if (this.type === 'universal') {
      const a = this._axes[0]!.direction;
      const b = this._phi.rotate(basis[1]!, this._worldB);
      const axis = this._axes[5]!;
      const n = axis.direction.cross(a, b);
      const length = Math.sqrt(dot(n, n));

      if (length > 1e-12) {
        n.scale(1 / length);
      } else {
        n.copy(this._axes[2]!.direction);
      }

      axis.position = Math.atan2(length, dot(a, b)) - Math.PI / 2;

      return;
    }

    const q = this._relative.inverse(this._worldA).mul(this._relative, this._worldB);
    const sign = q.w < 0 || (q.w === 0 && (q.x || q.y || q.z) < 0) ? -1 : 1;
    const sin = Math.sqrt(dot(q, q));
    const theta = 2 * Math.atan2(sin, Math.abs(q.w));
    const phi = this._phi.copy(q).scale(sign * (sin > 0 ? theta / sin : 2));
    const coefficient = theta < 1e-4 ? 1 / 12 + (theta * theta) / 720 : (1 - (0.5 * theta * Math.abs(q.w)) / sin) / (theta * theta);

    for (let i = 3; i < 6; i++) {
      const axis = this._axes[i]!;
      axis.position = dot(phi, axis.unit);
      // The transpose inverse left Jacobian maps log-coordinate loads to world torques.
      const first = this._cross.cross(phi, axis.unit);
      const n = axis.direction.cross(phi, first).scale(coefficient).add(first, 0.5).add(axis.unit);
      n.rotate(n, this._worldA);
    }

    if (this._spin) {
      const angle = this._spin.position;
      const turn = 2 * Math.PI;
      this._winding = Number.isFinite(this._winding) ? angle + turn * Math.round((this._winding - angle) / turn) : angle;
      this._spin.position = this._winding;
    }
  }

  public override prepare(h: number): void {
    this._beginRows(h);
    this._linearFrame();
    this._angularFrame();
    this._correct = false;

    for (let i = 0; i < 6; i++) {
      const axis = this._axes[i]!;

      if (axis.locked) {
        const target = clamp((-0.22 * axis.error()) / h, 10);
        this._row(axis.direction, axis.angular, target);
        this._correct ||= target !== 0;
      }
    }

    this._bilateral = this._count;

    for (let i = 0; i < 6; i++) {
      const axis = this._axes[i]!;

      if (!axis.locked) {
        this._prepareAxis(axis, h);
      }
    }
  }

  private _prepareAxis(axis: Axis, h: number): void {
    const { direction, angular, position, drive, min, max } = axis;

    if (drive) {
      const row = this._row(direction, angular, 0);
      row.drive(h, position, drive);
      // Log-coordinate gradients need not have unit length. Cap the actual row torque.
      row.high = (drive.maxForce * h) / (angular ? Math.sqrt(dot(direction, direction)) : 1);
      row.low = -row.high;
    }

    if (Number.isFinite(min)) {
      const row = this._row(direction, angular, Math.min(0, (min - position) / h));
      row.low = 0;
      row.bias = Math.min(10, (0.22 * Math.max(0, min - position)) / h);
    }

    if (Number.isFinite(max)) {
      const row = this._row(direction, angular, Math.max(0, (max - position) / h));
      row.high = 0;
      row.bias = Math.max(-10, (0.22 * Math.min(0, max - position)) / h);
    }
  }

  public override refreshResponses(): void {
    this._anchors();
    this._linearFrame();
    this._angularFrame();
    let index = 0;

    for (let i = 0; i < 6; i++) {
      const axis = this._axes[i]!;

      if (axis.locked) {
        const row = this._rows[index++]!;

        // Account for basis changes without modifying the solver's warm impulse.
        const sum = axis.angular ? this.load?.angular : this.load?.linear;
        sum?.add(row._axis, row._impulse);
        row.prepare(this.a, this.b, axis.direction, this._ra, this._rb, axis.angular, 0);
        sum?.add(row._axis, -row._impulse);
      }
    }
  }

  public override projectPivot(h: number, guard?: (body: Body, dx: number, dy: number, dz: number) => void): void {
    if (this.a.ccd === 'static' || this.b.ccd === 'static') {
      return;
    }

    this._anchors();
    this._linearFrame();
    this._delta.copy(zero);

    for (let i = 0; i < 3; i++) {
      const axis = this._axes[i]!;
      this._delta.add(axis.direction, axis.error());
    }

    this._projectOffset(h, guard);
  }
}

/** Constrain six relative frame coordinates. Use a single unlocked angular axis for multi-turn motion. */
export const GenericJoint3D: new (options: GenericJointOptions3D) => GenericJoint3D = class extends FrameJoint {
  declare public readonly type: 'generic';

  public constructor(options: GenericJointOptions3D) {
    super('generic', options, options.axes);
  }
};

export interface CylindricalJoint3D extends PhysicsJoint3D {
  readonly type: 'cylindrical';
}

/** Allow translation and spin along the local frame Z axis. */
export const CylindricalJoint3D: new (options: JointFrames3D) => CylindricalJoint3D = class extends FrameJoint {
  declare public readonly type: 'cylindrical';

  public constructor(options: JointFrames3D) {
    super('cylindrical', options, { x: 'locked', y: 'locked', rx: 'locked', ry: 'locked' });
  }
};

export interface PlanarJoint3D extends PhysicsJoint3D {
  readonly type: 'planar';
}

/** Allow translation in the local XY plane and rotation about its normal. */
export const PlanarJoint3D: new (options: JointFrames3D) => PlanarJoint3D = class extends FrameJoint {
  declare public readonly type: 'planar';

  public constructor(options: JointFrames3D) {
    super('planar', options, { z: 'locked', rx: 'locked', ry: 'locked' });
  }
};

export interface UniversalJoint3D extends PhysicsJoint3D {
  readonly type: 'universal';
}

/** Hold the anchors together and keep frame A's X axis perpendicular to frame B's Y axis. */
export const UniversalJoint3D: new (options: JointFrames3D) => UniversalJoint3D = class extends FrameJoint {
  declare public readonly type: 'universal';

  public constructor(options: JointFrames3D) {
    super('universal', options, { x: 'locked', y: 'locked', z: 'locked', rz: 'locked' });
  }
};
