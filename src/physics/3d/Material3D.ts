import type { Vector3Like } from '#math/Vector3';
import { coefficient, ContactMaterial, type MaterialCombine, type MaterialOptions, mix, rule } from '#physics/ContactMaterial';

/** Extends contact material settings with surface velocity and resistance to twisting around the contact normal. */
export interface ContactMaterialOptions3D extends MaterialOptions {
  /** World velocity in m/s projected onto the contact tangent plane. */
  surfaceVelocity?: Vector3Like;
  /** Spin coefficient on a finite patch. Null follows sliding friction. */
  torsionalFriction?: number | null;
  /** Defaults to geometric mean for explicit spin coefficients. */
  torsionCombine?: MaterialCombine;
}

/** One confirmed solid patch. Normal points from A towards B. Only the numeric response coefficients are writable. */
export interface ContactModifierContext3D {
  readonly colliderA: number;
  readonly colliderB: number;
  readonly bodyA: number;
  readonly bodyB: number;
  readonly normal: Vector3Like;
  readonly pointCount: number;
  friction: number;
  staticFriction: number;
  restitution: number;
  rollingResistance: number;
  torsionalFriction: number;
}

/** Receives the current contact context so a simulation can adjust its response for that contact. */
export type ContactModifier3D = (contact: ContactModifierContext3D) => void;

export class Material3D extends ContactMaterial {
  private readonly _spin: number | null;
  private readonly _rule: number;

  public constructor(options: ContactMaterialOptions3D, previous?: Material3D) {
    super(options, 0.5, previous);
    this._spin = options.torsionalFriction === undefined ? (previous?._spin ?? null) : options.torsionalFriction;

    if (this._spin !== null) {
      coefficient(this._spin);
    }

    this._rule = rule(options.torsionCombine, previous?._rule);
  }

  public torsion(b: Material3D, sliding: number): number {
    const mode = Math.max(this._rule, b._rule);

    if (mode < 0 && this._spin === null && b._spin === null) {
      return sliding;
    }

    return mix(this._spin ?? this.friction, b._spin ?? b.friction, mode, 0);
  }
}
