/** When two explicit rules differ, the later rule in this list wins. */
export type MaterialCombine = 'geometricMean' | 'average' | 'min' | 'max';

/** Sets friction, restitution and rolling resistance for a contact. The default sliding friction in 2D is 0.2. */
export interface MaterialOptions {
  /** Sliding coefficient. Defaults to 0.2 in 2D and 0.5 in 3D. */
  friction?: number;
  /** Sticking coefficient, at least friction. Null tracks friction (default). */
  staticFriction?: number | null;
  /** Fraction of closing speed restored, between zero and one. */
  restitution?: number;
  /** Maximum rolling torque divided by normal force, in world length units. */
  rollingResistance?: number;
  /** Applies to both friction coefficients. Defaults to geometric mean. */
  frictionCombine?: MaterialCombine;
  /** Defaults to maximum. */
  restitutionCombine?: MaterialCombine;
  /** Defaults to maximum. */
  rollingCombine?: MaterialCombine;
}

const modes = ['geometricMean', 'average', 'min', 'max'] as const;

export const rule = (mode: MaterialCombine | undefined, previous: number | undefined): number => {
  if (mode === undefined) {
    return previous ?? -1;
  }

  const index = modes.indexOf(mode);

  if (index === -1) {
    throw new RangeError('Unknown material combination rule.');
  }

  return index;
};

export const coefficient = (n: number, max = 1e4): number => {
  if (!Number.isFinite(n) || n < 0 || n > max) {
    throw new RangeError('Invalid contact coefficient.');
  }

  return n;
};

export const mix = (a: number, b: number, mode: number, fallback: number): number => {
  switch (mode < 0 ? fallback : mode) {
    case 0:
      return Math.sqrt(a * b);
    case 1:
      return (a + b) * 0.5;
    case 2:
      return Math.min(a, b);
    default:
      return Math.max(a, b);
  }
};

interface Surface extends MaterialOptions {
  surfaceVelocity?: { readonly x: number; readonly y: number; readonly z?: number };
}

const zeroVelocity = { vx: 0, vy: 0, vz: 0 };

const speed = (value: number): number => {
  if (!Number.isFinite(value) || Math.abs(value) > 1e12) {
    throw new RangeError('Invalid surface velocity.');
  }

  return value;
};

const sticking = (value: number | null | undefined, previous: ContactMaterial | undefined, friction: number): number | null => {
  const resolved = value === undefined ? (previous?.staticFriction ?? null) : value;

  if (resolved !== null && coefficient(resolved) < friction) {
    throw new RangeError('Static friction must be at least sliding friction.');
  }

  return resolved;
};

export class ContactMaterial {
  public readonly friction;
  public readonly staticFriction: number | null;
  public readonly restitution;
  public readonly rollingResistance;
  public readonly vx: number;
  public readonly vy: number;
  public readonly vz: number;
  private readonly _friction;
  private readonly _restitution;
  private readonly _rolling;

  public constructor(options: Surface, defaultFriction: number, previous?: ContactMaterial) {
    this.friction = coefficient(options.friction ?? previous?.friction ?? defaultFriction);
    this.staticFriction = sticking(options.staticFriction, previous, this.friction);
    this.restitution = coefficient(options.restitution ?? previous?.restitution ?? 0, 1);
    this.rollingResistance = coefficient(options.rollingResistance ?? previous?.rollingResistance ?? 0);
    this._friction = rule(options.frictionCombine, previous?._friction);
    this._restitution = rule(options.restitutionCombine, previous?._restitution);
    this._rolling = rule(options.rollingCombine, previous?._rolling);
    const velocity = options.surfaceVelocity;
    const prior = previous ?? zeroVelocity;
    this.vx = velocity ? speed(velocity.x) : prior.vx;
    this.vy = velocity ? speed(velocity.y) : prior.vy;
    this.vz = velocity ? speed(velocity.z ?? 0) : prior.vz;
  }

  public sliding(b: ContactMaterial): number {
    return mix(this.friction, b.friction, Math.max(this._friction, b._friction), 0);
  }

  public sticking(b: ContactMaterial): number {
    return mix(this.staticFriction ?? this.friction, b.staticFriction ?? b.friction, Math.max(this._friction, b._friction), 0);
  }

  public bounce(b: ContactMaterial): number {
    return mix(this.restitution, b.restitution, Math.max(this._restitution, b._restitution), 3);
  }

  public rolling(b: ContactMaterial): number {
    return mix(this.rollingResistance, b.rollingResistance, Math.max(this._rolling, b._rolling), 3);
  }
}
