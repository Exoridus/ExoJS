import { Random } from '@codexo/exojs/math';

import { ParticleShape } from './ParticleShape';

/** Pairing controls for {@link ShapeCorrespondence}. */
export interface ShapeCorrespondenceOptions {
  /** Defaults to the larger shape. Unequal sizes are resampled with balanced repetition. */
  readonly count?: number;
  /** Spatial Morton order (default), original index order, or seeded shuffled target order. */
  readonly strategy?: 'spatial' | 'index' | 'shuffle';
  readonly seed?: number;
}

const interleaveBits = (value: number): number => {
  let bits = value & 0xffff;

  bits = (bits | (bits << 8)) & 0x00ff00ff;
  bits = (bits | (bits << 4)) & 0x0f0f0f0f;
  bits = (bits | (bits << 2)) & 0x33333333;
  bits = (bits | (bits << 1)) & 0x55555555;

  return bits;
};

const orderedIndices = (shape: ParticleShape, spatial: boolean): Uint32Array => {
  const indices = Uint32Array.from({ length: shape.count }, (_, index) => index);

  if (!spatial || shape.count < 2) {
    return indices;
  }

  const codes = new Uint32Array(shape.count);
  const width = Math.max(shape.maxX - shape.minX, Number.MIN_VALUE);
  const height = Math.max(shape.maxY - shape.minY, Number.MIN_VALUE);

  for (let i = 0; i < shape.count; i++) {
    const x = Math.round(((shape.getX(i) - shape.minX) / width) * 65535);
    const y = Math.round(((shape.getY(i) - shape.minY) / height) * 65535);

    codes[i] = (interleaveBits(x) | (interleaveBits(y) << 1)) >>> 0;
  }

  indices.sort((a, b) => (codes[a] ?? 0) - (codes[b] ?? 0) || a - b);

  return indices;
};

const resampleShape = (shape: ParticleShape, order: Uint32Array, count: number): ParticleShape => {
  const positions = new Float32Array(count * 2);
  const colors = new Uint32Array(count);

  for (let i = 0; i < count; i++) {
    const index = order[Math.floor(((i + 0.5) * shape.count) / count)] ?? 0;

    positions[i * 2] = shape.getX(index);
    positions[i * 2 + 1] = shape.getY(index);
    colors[i] = shape.getColor(index);
  }

  return new ParticleShape(positions, colors);
};

/**
 * A deterministic fixed-count pairing between two sampled shapes.
 *
 * Spatial ordering normalizes each shape's bounds and sorts 16-bit Morton keys
 * in O(n log n), preserving nearby neighborhoods without a quadratic assignment
 * matrix. It is a visual correspondence, not a globally minimal-distance match.
 * Equal Morton keys retain source index order. Empty input produces an empty pairing.
 * The resulting shapes own their data and can be shared by multiple systems.
 */
export class ShapeCorrespondence {
  public readonly source: ParticleShape;
  public readonly target: ParticleShape;
  public readonly count: number;
  public readonly strategy: 'spatial' | 'index' | 'shuffle';

  public constructor(source: ParticleShape, target: ParticleShape, options: ShapeCorrespondenceOptions = {}) {
    const count = options.count ?? Math.max(source.count, target.count);

    if (!Number.isSafeInteger(count) || count < 0 || count > 0x3fffffff) {
      throw new RangeError('ShapeCorrespondence: count must be a nonnegative integer within typed-array limits.');
    }

    this.strategy = options.strategy ?? 'spatial';
    this.count = source.count === 0 || target.count === 0 ? 0 : count;
    const sourceOrder = orderedIndices(source, this.strategy === 'spatial');
    const targetOrder = orderedIndices(target, this.strategy === 'spatial');

    if (this.strategy === 'shuffle') {
      const random = new Random(options.seed ?? 0);

      for (let i = targetOrder.length - 1; i > 0; i--) {
        const j = Math.floor(random.next(0, i + 1));
        const value = targetOrder[i] ?? 0;

        targetOrder[i] = targetOrder[j] ?? 0;
        targetOrder[j] = value;
      }
    }

    this.source = resampleShape(source, sourceOrder, this.count);
    this.target = resampleShape(target, targetOrder, this.count);
  }
}
