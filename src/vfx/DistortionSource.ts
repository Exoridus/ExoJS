/** The reusable analytic kernels accepted by {@link DistortionSource}. */
export type DistortionKind = 'lens' | 'swirl' | 'wave' | 'noise' | 'directional';

/** Construction values for a mutable, borrowed distortion contribution. */
export interface DistortionSourceOptions {
  readonly kind?: DistortionKind;
  readonly x?: number;
  readonly y?: number;
  /** Radius in field-domain units. A wave's radius is the center of its ring. */
  readonly radius?: number;
  /** Signed displacement in domain units, before the field's safety limit. */
  readonly strength?: number;
  readonly falloff?: number;
  /** Wave half-width as a fraction of radius. */
  readonly thickness?: number;
  /** Noise cycles across a radius. */
  readonly frequency?: number;
  readonly speed?: number;
  readonly phase?: number;
  readonly directionX?: number;
  readonly directionY?: number;
  /** Relative RGB separation, in [0, 0.25]. Zero preserves the original colors. */
  readonly chromatic?: number;
  /** Vertical-to-horizontal radius ratio. */
  readonly aspect?: number;
  /** Ellipse rotation in radians. */
  readonly rotation?: number;
}

/**
 * One analytic contribution to a shared {@link DistortionField}. Positions and
 * displacement use that field's domain coordinates, with positive y down.
 * The field borrows the source; moving it allocates no texture or background capture.
 * These kernels are artistic, physically inspired effects, not optical ray tracing.
 */
export class DistortionSource {
  public kind: DistortionKind;
  public x: number;
  public y: number;
  public radius: number;
  public strength: number;
  public falloff: number;
  public thickness: number;
  public frequency: number;
  public speed: number;
  public phase: number;
  public directionX: number;
  public directionY: number;
  public chromatic: number;
  public aspect: number;
  public rotation: number;
  public enabled = true;

  public constructor(options: DistortionSourceOptions = {}) {
    this.kind = options.kind ?? 'lens';
    this.x = options.x ?? 0;
    this.y = options.y ?? 0;
    this.radius = options.radius ?? 100;
    this.strength = options.strength ?? 20;
    this.falloff = options.falloff ?? 2;
    this.thickness = options.thickness ?? 0.2;
    this.frequency = options.frequency ?? 4;
    this.speed = options.speed ?? 1;
    this.phase = options.phase ?? 0;
    this.directionX = options.directionX ?? 0;
    this.directionY = options.directionY ?? -1;
    this.chromatic = options.chromatic ?? 0;
    this.aspect = options.aspect ?? 1;
    this.rotation = options.rotation ?? 0;
  }

  /** @internal Validate live values and write the fixed four-texel source record. */
  public _pack(data: Float32Array, offset: number, originX: number, originY: number): boolean {
    const kind = kinds.indexOf(this.kind);

    if (kind === -1) {
      throw new RangeError(`Unknown distortion kind: ${String(this.kind)}.`);
    }

    let changed = false;
    changed = put(data, offset, checked(this.x, -1e12, 1e12, 'x') - originX) || changed;
    changed = put(data, offset + 1, checked(this.y, -1e12, 1e12, 'y') - originY) || changed;
    changed = put(data, offset + 2, checked(this.radius, 0, 1_000_000, 'radius')) || changed;
    changed = put(data, offset + 3, checked(this.strength, -16_000, 16_000, 'strength')) || changed;
    changed = put(data, offset + 4, kind) || changed;
    changed = put(data, offset + 5, checked(this.falloff, 0.01, 32, 'falloff')) || changed;
    changed = put(data, offset + 6, checked(this.thickness, 0.001, 2, 'thickness')) || changed;
    changed = put(data, offset + 7, checked(this.frequency, 0, 128, 'frequency')) || changed;
    changed = put(data, offset + 8, checked(this.speed, -100, 100, 'speed')) || changed;
    changed = put(data, offset + 9, this.phase) || changed;
    changed = put(data, offset + 10, checked(this.directionX, -16_000, 16_000, 'directionX')) || changed;
    changed = put(data, offset + 11, checked(this.directionY, -16_000, 16_000, 'directionY')) || changed;
    changed = put(data, offset + 12, checked(this.chromatic, 0, 0.25, 'chromatic')) || changed;
    changed = put(data, offset + 13, checked(this.aspect, 0.01, 100, 'aspect')) || changed;
    changed = put(data, offset + 14, this.rotation) || changed;
    changed = put(data, offset + 15, this.enabled ? 1 : 0) || changed;

    return changed;
  }
}

const kinds: readonly DistortionKind[] = ['lens', 'swirl', 'wave', 'noise', 'directional'];

const checked = (value: number, min: number, max: number, name: string): number => {
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new RangeError(`DistortionSource ${name} must be finite and in [${min}, ${max}].`);
  }

  return value;
};

const put = (data: Float32Array, index: number, value: number): boolean => {
  if (!Number.isFinite(value) || Math.abs(value) > 1e12) {
    throw new RangeError('DistortionSource values must be finite and have magnitude at most 1e12.');
  }

  const rounded = Math.fround(value);
  const changed = data[index] !== rounded;
  data[index] = rounded;

  return changed;
};
