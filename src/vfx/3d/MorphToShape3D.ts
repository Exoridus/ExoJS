import { Vector3 } from '#math/Vector3';

import type { ShapeCorrespondence3D } from './ShapeCorrespondence3D';
import { interpolateSpatialPackedColor, readSpatialNumber, spatialMorphUnitHash, validateSpatialSampleCount } from './spatialSampling';

/** Controls how particles arrive at a target shape, including travel duration, dispersion and delays between particles. */
export interface MorphToShapeOptions3D {
  /** Seconds per particle in age-driven mode. Default 2. */
  readonly duration?: number;
  /** Shared reversible progress in [0, 1]; null uses particle age. Default null. */
  readonly progress?: number | null;
  /** Maximum per-axis scatter at the morph midpoint, in shape coordinates. Default 0. */
  readonly dispersion?: number;
  /** Maximum seeded per-particle delay in seconds in age-driven mode. Default 0. */
  readonly stagger?: number;
  readonly seed?: number;
  /** Interpolate the authored packed source and target colors. Default true. */
  readonly blendColors?: boolean;
}
/** Selects the range and stride of the destination buffer and the time or progress to sample for a shape morph. */
export interface MorphWriteOptions3D {
  readonly count?: number;
  /** Scalar offset and stride in the destination Float32Array; defaults 0 and 3. */
  readonly offset?: number;
  readonly stride?: number;
  /** First stable sample identity, default 0. */
  readonly startIndex?: number;
  /** Optional identities preserve correspondence through population compaction. */
  readonly seeds?: ArrayLike<number>;
  /** Overrides shared progress for this write; null selects age-driven mode. */
  readonly progress?: number | null;
  /** Shared age for age-driven writes, default 0. */
  readonly elapsed?: number;
}
/** Independent tightly packed tables for a renderer-owned upload; neither storage nor device ownership is imposed. */
export interface MorphLookup3D {
  readonly count: number;
  readonly sourcePositions: Float32Array;
  readonly targetPositions: Float32Array;
  readonly sourceColors: Uint32Array;
  readonly targetColors: Uint32Array;
}
const finite = (value: number, fallback: number): number => (Number.isFinite(Math.fround(value)) ? value : fallback);
const clamp = (value: number): number => Math.min(1, Math.max(0, finite(value, 0)));

const validateWriteRange = (length: number, count: number, offset: number, stride: number, start: number): void => {
  validateSpatialSampleCount(count);

  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(stride) ||
    stride < 3 ||
    !Number.isSafeInteger(start) ||
    start < 0 ||
    start + count > 0x100000000 ||
    (count > 0 && offset + (count - 1) * stride + 3 > length) ||
    (count === 0 && offset > length)
  ) {
    throw new RangeError('MorphToShape3D destination, stride or sample range is invalid.');
  }
};

const validateWriteSeeds = (seeds: ArrayLike<number> | undefined, count: number): void => {
  if (seeds === undefined) {
    return;
  }

  if (seeds.length < count) {
    throw new RangeError('MorphToShape3D requires one sample identity per output.');
  }

  for (let index = 0; index < count; index++) {
    const seed = readSpatialNumber(seeds, index);

    if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
      throw new RangeError('MorphToShape3D sample identities must be unsigned 32-bit integers.');
    }
  }
};

/**
 * Stateless spatial morph addressed by stable uint32 sample identity, never slot index.
 *
 * Smoothstep interpolation and seeded polynomial dispersion have exact endpoints and
 * can be interrupted, sought and reversed without integrating previous positions.
 * Geometry is a sampled visual representation, not a continuous mesh deformation.
 * Consumers own their simulation buffers, GPU lookup resources and particle lifetime.
 */
export class MorphToShape3D {
  public readonly correspondence: ShapeCorrespondence3D;
  public readonly sourceOffset = new Vector3();
  public readonly targetOffset = new Vector3();
  public duration: number;
  public progress: number | null;
  public dispersion: number;
  public stagger: number;
  public seed: number;
  public blendColors: boolean;
  private readonly _point = new Vector3();

  public constructor(correspondence: ShapeCorrespondence3D, options: MorphToShapeOptions3D = {}) {
    this.correspondence = correspondence;
    this.duration = options.duration ?? 2;
    this.progress = options.progress ?? null;
    this.dispersion = options.dispersion ?? 0;
    this.stagger = options.stagger ?? 0;
    this.seed = options.seed ?? 0;
    this.blendColors = options.blendColors ?? true;
  }

  /** Resolves live shared progress or deterministic particle age without retaining history. */
  public progressAt(seed: number, elapsed: number, progress: number | null = this.progress): number {
    if (progress !== null) {
      return clamp(progress);
    }

    const duration = Math.max(0.000001, finite(this.duration, 2));
    const stagger = Math.max(0, finite(this.stagger, 0));
    const delay = spatialMorphUnitHash((seed >>> 0) ^ (this.seed >>> 0) ^ 0x68bc21eb) * stagger;

    return clamp((finite(elapsed, 0) - delay) / duration);
  }

  /** Evaluates explicit progress into out. Empty correspondences write zero. */
  public sample(seed: number, progress: number, out: Vector3): Vector3 {
    const { count, source, target } = this.correspondence;

    if (count === 0) {
      return out.set(0, 0, 0);
    }

    const identity = seed >>> 0;
    const index = identity % count;
    const randomSeed = identity ^ (this.seed >>> 0);
    const t = clamp(progress);
    const smooth = t * t * (3 - 2 * t);
    const arc = 4 * t * (1 - t) * finite(this.dispersion, 0);
    const x0 = source.getX(index) + finite(this.sourceOffset.x, 0);
    const y0 = source.getY(index) + finite(this.sourceOffset.y, 0);
    const z0 = source.getZ(index) + finite(this.sourceOffset.z, 0);
    const x1 = target.getX(index) + finite(this.targetOffset.x, 0);
    const y1 = target.getY(index) + finite(this.targetOffset.y, 0);
    const z1 = target.getZ(index) + finite(this.targetOffset.z, 0);

    if (t === 0) {
      return out.set(x0, y0, z0);
    }

    if (t === 1) {
      return out.set(x1, y1, z1);
    }

    return out.set(
      x0 * (1 - smooth) + x1 * smooth + (spatialMorphUnitHash(randomSeed) * 2 - 1) * arc,
      y0 * (1 - smooth) + y1 * smooth + (spatialMorphUnitHash(randomSeed ^ 0x9e3779b9) * 2 - 1) * arc,
      z0 * (1 - smooth) + z1 * smooth + (spatialMorphUnitHash(randomSeed ^ 0x85ebca6b) * 2 - 1) * arc,
    );
  }

  public sampleColor(seed: number, progress: number): number {
    const { count, source, target } = this.correspondence;

    if (count === 0) {
      return 0;
    }

    const index = (seed >>> 0) % count;
    const from = source.getColor(index);

    if (!this.blendColors) {
      return from;
    }

    const t = clamp(progress);

    return interpolateSpatialPackedColor(from, target.getColor(index), t * t * (3 - 2 * t));
  }

  /** Validates the complete destination before writing, preserving unrelated interleaved attributes. */
  public writePositions(out: Float32Array, options: MorphWriteOptions3D = {}): number {
    const count = options.count ?? this.correspondence.count;
    const offset = options.offset ?? 0;
    const stride = options.stride ?? 3;
    const start = options.startIndex ?? 0;
    validateWriteRange(out.length, count, offset, stride, start);
    validateWriteSeeds(options.seeds, count);

    const progress = options.progress === undefined ? this.progress : options.progress;
    const elapsed = options.elapsed ?? 0;

    for (let index = 0; index < count; index++) {
      const seed = options.seeds?.[index] ?? start + index;
      this.sample(seed, this.progressAt(seed, elapsed, progress), this._point);
      this._point.toArray(out, offset + index * stride);
    }

    return count;
  }

  /** Allocates independent tables once for a caller-owned upload or checkpoint. */
  public copyLookup(): MorphLookup3D {
    return {
      count: this.correspondence.count,
      sourcePositions: this.correspondence.source.copyPositions(),
      targetPositions: this.correspondence.target.copyPositions(),
      sourceColors: this.correspondence.source.copyColors(),
      targetColors: this.correspondence.target.copyColors(),
    };
  }
}
