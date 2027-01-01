import { Vector3 } from '#math/Vector3';

import { ParticleShape3D } from './ParticleShape3D';
import { createSpatialRandom, readSpatialNumber, spatialMortonBits, validateSpatialSampleCount } from './spatialSampling';

/** Matches shape samples by spatial proximity, by index or by a shuffled ordering. */
export type ShapeCorrespondenceStrategy3D = 'spatial' | 'index' | 'shuffle';
/** Sets the number of particle pairs and how points on the source shape correspond to points on the destination. */
export interface ShapeCorrespondenceOptions3D {
  /** Defaults to the larger shape. Unequal sizes use balanced repetition. */
  readonly count?: number;
  /** Spatial Morton order (default), original order, or seeded shuffled target order. */
  readonly strategy?: ShapeCorrespondenceStrategy3D;
  readonly seed?: number;
  /** Cached or authored source/target indices. Both arrays must contain count entries. */
  readonly mapping?: {
    readonly source: ArrayLike<number>;
    readonly target: ArrayLike<number>;
  };
}
/** Index-only asset data. Pair it with the unchanged source and target shape snapshots. */
export interface ShapeCorrespondenceData3D {
  readonly version: 1;
  readonly dimension: 3;
  readonly strategy: ShapeCorrespondenceStrategy3D;
  readonly sourceCount: number;
  readonly targetCount: number;
  readonly sourceIndices: readonly number[];
  readonly targetIndices: readonly number[];
}

const orderedIndices = (shape: ParticleShape3D, spatial: boolean): Uint32Array => {
  const indices = Uint32Array.from({ length: shape.count }, (_, index) => index);

  if (!spatial || shape.count < 2) {
    return indices;
  }

  const codes = new Uint32Array(shape.count);
  const width = Math.max(shape.maxX - shape.minX, Number.MIN_VALUE);
  const height = Math.max(shape.maxY - shape.minY, Number.MIN_VALUE);
  const depth = Math.max(shape.maxZ - shape.minZ, Number.MIN_VALUE);

  for (let index = 0; index < shape.count; index++) {
    const x = Math.round(((shape.getX(index) - shape.minX) / width) * 1023);
    const y = Math.round(((shape.getY(index) - shape.minY) / height) * 1023);
    const z = Math.round(((shape.getZ(index) - shape.minZ) / depth) * 1023);
    codes[index] = (spatialMortonBits(x) | (spatialMortonBits(y) << 1) | (spatialMortonBits(z) << 2)) >>> 0;
  }

  indices.sort((a, b) => readSpatialNumber(codes, a) - readSpatialNumber(codes, b) || a - b);

  return indices;
};

const resampleIndices = (order: Uint32Array, count: number): Uint32Array => {
  const result = new Uint32Array(count);

  for (let index = 0; index < count; index++) {
    result[index] = readSpatialNumber(order, Math.floor(((index + 0.5) * order.length) / count));
  }

  return result;
};

const validateIndices = (indices: ArrayLike<number>, shapeCount: number, count: number): Uint32Array => {
  if (indices.length !== count) {
    throw new RangeError('Spatial correspondence mappings must have equal lengths.');
  }

  const result = new Uint32Array(count);

  for (let index = 0; index < count; index++) {
    const value = readSpatialNumber(indices, index);

    if (!Number.isSafeInteger(value) || value < 0 || value >= shapeCount) {
      throw new RangeError('Spatial correspondence mapping index exceeds its source shape.');
    }

    result[index] = value;
  }

  return result;
};

const resampleShape = (shape: ParticleShape3D, indices: Uint32Array): ParticleShape3D => {
  const positions = new Float32Array(indices.length * 3);
  const colors = new Uint32Array(indices.length);
  const normals = shape.hasNormals ? new Float32Array(indices.length * 3) : undefined;
  const normal = new Vector3();

  for (let index = 0; index < indices.length; index++) {
    const sample = readSpatialNumber(indices, index);
    const offset = index * 3;
    positions[offset] = shape.getX(sample);
    positions[offset + 1] = shape.getY(sample);
    positions[offset + 2] = shape.getZ(sample);
    colors[index] = shape.getColor(sample);

    if (normals !== undefined) {
      shape.getNormal(sample, normal);
      normal.toArray(normals, offset);
    }
  }

  return new ParticleShape3D(positions, colors, normals);
};

/**
 * Immutable fixed-count pairing of two spatial point distributions.
 *
 * Spatial pairing normalizes each shape's bounds and sorts ten-bit-per-axis Morton
 * keys in O(n log n), using original indices to break ties. It approximates nearby
 * neighborhoods, not a globally minimal-distance assignment. Preparation is reusable
 * and its index mapping can be serialized independently of a particle population.
 */
export class ShapeCorrespondence3D {
  public readonly source: ParticleShape3D;
  public readonly target: ParticleShape3D;
  public readonly count: number;
  public readonly strategy: ShapeCorrespondenceStrategy3D;
  private readonly _sourceIndices: Uint32Array;
  private readonly _targetIndices: Uint32Array;
  private readonly _sourceCount: number;
  private readonly _targetCount: number;

  public constructor(source: ParticleShape3D, target: ParticleShape3D, options: ShapeCorrespondenceOptions3D = {}) {
    const count = options.count ?? options.mapping?.source.length ?? Math.max(source.count, target.count);
    validateSpatialSampleCount(count);
    this.strategy = options.strategy ?? 'spatial';

    if (!['spatial', 'index', 'shuffle'].includes(this.strategy)) {
      throw new RangeError('Unknown spatial correspondence strategy.');
    }

    this._sourceCount = source.count;
    this._targetCount = target.count;
    this.count = options.mapping === undefined && (source.count === 0 || target.count === 0) ? 0 : count;

    if (options.mapping !== undefined) {
      this._sourceIndices = validateIndices(options.mapping.source, source.count, this.count);
      this._targetIndices = validateIndices(options.mapping.target, target.count, this.count);
    } else {
      const sourceOrder = orderedIndices(source, this.strategy === 'spatial');
      const targetOrder = orderedIndices(target, this.strategy === 'spatial');

      if (this.strategy === 'shuffle') {
        const random = createSpatialRandom(options.seed);

        for (let index = targetOrder.length - 1; index > 0; index--) {
          const other = Math.floor(random.next(0, index + 1));
          const previous = readSpatialNumber(targetOrder, index);
          targetOrder[index] = readSpatialNumber(targetOrder, other);
          targetOrder[other] = previous;
        }
      }

      this._sourceIndices = resampleIndices(sourceOrder, this.count);
      this._targetIndices = resampleIndices(targetOrder, this.count);
    }

    this.source = resampleShape(source, this._sourceIndices);
    this.target = resampleShape(target, this._targetIndices);
  }

  /** Restores cached indices without sorting. Shape identity/content remains the asset owner's responsibility. */
  public static fromJSON(source: ParticleShape3D, target: ParticleShape3D, data: unknown): ShapeCorrespondence3D {
    if (data === null || typeof data !== 'object') {
      throw new TypeError('Spatial correspondence requires a serialized mapping object.');
    }

    const value = data as Partial<ShapeCorrespondenceData3D>;

    if (
      value.version !== 1 ||
      value.dimension !== 3 ||
      value.sourceCount !== source.count ||
      value.targetCount !== target.count ||
      !Array.isArray(value.sourceIndices) ||
      !Array.isArray(value.targetIndices) ||
      (value.strategy !== 'spatial' && value.strategy !== 'index' && value.strategy !== 'shuffle')
    ) {
      throw new TypeError('Unsupported spatial correspondence document or mismatched shape sizes.');
    }

    return new ShapeCorrespondence3D(source, target, {
      strategy: value.strategy,
      mapping: { source: value.sourceIndices, target: value.targetIndices },
    });
  }

  public copySourceIndices(): Uint32Array {
    return new Uint32Array(this._sourceIndices);
  }

  public copyTargetIndices(): Uint32Array {
    return new Uint32Array(this._targetIndices);
  }

  public toJSON(): ShapeCorrespondenceData3D {
    return {
      version: 1,
      dimension: 3,
      strategy: this.strategy,
      sourceCount: this._sourceCount,
      targetCount: this._targetCount,
      sourceIndices: [...this._sourceIndices],
      targetIndices: [...this._targetIndices],
    };
  }
}
