import { Random } from '#math/Random';
import { Vector } from '#math/Vector';

/** CPU-owned, straight-alpha sRGB pixels, including an ordinary ImageData. No texture readback is performed. */
export interface ParticlePixelSource {
  readonly width: number;
  readonly height: number;
  readonly data: ArrayLike<number>;
}

/** Sampling controls for {@link ParticleShape.fromPixels}. */
export interface ParticlePixelOptions {
  /** Pixel-grid spacing. Default 1. */
  readonly step?: number;
  /** Excludes alpha below this value in [0, 1], and always excludes transparent pixels. Default 0. */
  readonly alphaThreshold?: number;
  /** Deterministically keeps evenly spaced accepted samples when the source exceeds this limit. */
  readonly maxPoints?: number;
  /** Normalized source anchor. Defaults to the image center. */
  readonly anchorX?: number;
  readonly anchorY?: number;
  /** Local units per source pixel. Default 1. */
  readonly scale?: number;
}

/** Arc-length sampling controls for {@link ParticleShape.fromPath}. */
export interface ParticlePathOptions {
  readonly count: number;
  readonly closed?: boolean;
  /** Packed straight-alpha sRGB 0xAABBGGRR. Default opaque white. */
  readonly color?: number;
}

/** Area-weighted triangle sampling controls for {@link ParticleShape.fromTriangles}. */
export interface ParticleSurfaceOptions {
  readonly count: number;
  readonly seed?: number;
  /** Triangle vertex indices. Omit for an unindexed triangle list. */
  readonly indices?: ArrayLike<number>;
  readonly color?: number;
}

const readNumber = (values: ArrayLike<number>, index: number): number => values[index] ?? 0;

const checkCount = (count: number): void => {
  if (!Number.isSafeInteger(count) || count < 0 || count > 0x3fffffff) {
    throw new RangeError('ParticleShape: sample count must be a nonnegative integer within typed-array limits.');
  }
};

const checkPixelOptions = (source: ParticlePixelSource, options: Required<ParticlePixelOptions>): void => {
  const { width, height, data } = source;
  const { step, alphaThreshold, maxPoints, anchorX, anchorY, scale } = options;

  checkCount(width);
  checkCount(height);
  checkCount(maxPoints);

  if (
    !Number.isSafeInteger(width * height * 4) ||
    data.length !== width * height * 4 ||
    !Number.isSafeInteger(step) ||
    step <= 0 ||
    !Number.isFinite(alphaThreshold) ||
    alphaThreshold < 0 ||
    alphaThreshold > 1 ||
    !Number.isFinite(anchorX) ||
    !Number.isFinite(anchorY) ||
    !Number.isFinite(scale)
  ) {
    throw new RangeError('ParticleShape: invalid pixel dimensions, sampling options or RGBA byte count.');
  }
};

const checkCoordinates = (positions: ArrayLike<number>): void => {
  if (positions.length % 2 !== 0) {
    throw new RangeError('ParticleShape: positions must contain complete x/y pairs.');
  }

  for (let i = 0; i < positions.length; i++) {
    if (!Number.isFinite(positions[i]) || !Number.isFinite(Math.fround(readNumber(positions, i)))) {
      throw new RangeError('ParticleShape: coordinates must be finite Float32 values.');
    }
  }
};

/**
 * An owned, immutable snapshot of colored sample points in local coordinates.
 *
 * Constructors copy their inputs. Reuse a shape across correspondences and emitters;
 * it has no device resources or destruction requirement. Pixel colors remain authored
 * straight-alpha sRGB and are converted by the ordinary particle renderer exactly once.
 */
export class ParticleShape {
  public readonly count: number;
  public readonly minX: number;
  public readonly minY: number;
  public readonly maxX: number;
  public readonly maxY: number;

  private readonly _positions: Float32Array;
  private readonly _colors: Uint32Array;

  /** Interleaved x/y points and optional packed 0xAABBGGRR colors, one per point. */
  public constructor(positions: ArrayLike<number>, colors?: ArrayLike<number>) {
    checkCoordinates(positions);
    this.count = positions.length / 2;
    checkCount(this.count);

    if (colors !== undefined && colors.length !== this.count) {
      throw new RangeError('ParticleShape: colors must contain one entry per point.');
    }

    this._positions = Float32Array.from(positions);
    this._colors = colors === undefined ? new Uint32Array(this.count).fill(0xffffffff) : Uint32Array.from(colors);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (let i = 0; i < this.count; i++) {
      const x = readNumber(this._positions, i * 2);
      const y = readNumber(this._positions, i * 2 + 1);

      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }

    this.minX = this.count === 0 ? 0 : minX;
    this.minY = this.count === 0 ? 0 : minY;
    this.maxX = this.count === 0 ? 0 : maxX;
    this.maxY = this.count === 0 ? 0 : maxY;
  }

  /** Samples visible pixel centers without unpremultiplying or modifying their colors. */
  public static fromPixels(source: ParticlePixelSource, options: ParticlePixelOptions = {}): ParticleShape {
    const { width, height, data } = source;
    const step = options.step ?? 1;
    const threshold = options.alphaThreshold ?? 0;
    const limit = options.maxPoints ?? 0x3fffffff;
    const anchorX = options.anchorX ?? 0.5;
    const anchorY = options.anchorY ?? 0.5;
    const scale = options.scale ?? 1;

    checkPixelOptions(source, { step, alphaThreshold: threshold, maxPoints: limit, anchorX, anchorY, scale });

    let accepted = 0;

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        const alpha = readNumber(data, (y * width + x) * 4 + 3);

        if (alpha > 0 && alpha / 255 >= threshold) {
          accepted++;
        }
      }
    }

    const count = Math.min(accepted, limit);
    const positions = new Float32Array(count * 2);
    const colors = new Uint32Array(count);
    let ordinal = 0;
    let output = 0;

    for (let y = 0; y < height && output < count; y += step) {
      for (let x = 0; x < width && output < count; x += step) {
        const offset = (y * width + x) * 4;
        const alpha = readNumber(data, offset + 3);

        if (!(alpha > 0 && alpha / 255 >= threshold)) {
          continue;
        }

        // The middle of each equal-sized acceptance bucket avoids favoring its first pixel.
        const selected = Math.floor(((output + 0.5) * accepted) / count);

        if (ordinal++ !== selected) {
          continue;
        }

        positions[output * 2] = (x + 0.5 - width * anchorX) * scale;
        positions[output * 2 + 1] = (y + 0.5 - height * anchorY) * scale;
        colors[output] =
          ((alpha << 24) | (readNumber(data, offset + 2) << 16) | (readNumber(data, offset + 1) << 8) | readNumber(data, offset)) >>> 0;
        output++;
      }
    }

    return new ParticleShape(positions, colors);
  }

  /** Samples a polyline uniformly by arc length. Open paths include both endpoints when count > 1. */
  public static fromPath(points: ArrayLike<number>, options: ParticlePathOptions): ParticleShape {
    checkCoordinates(points);
    checkCount(options.count);
    const vertices = points.length / 2;

    if (vertices === 0 || options.count === 0) {
      return new ParticleShape([]);
    }

    const segments = Math.max(0, vertices - (options.closed === true ? 0 : 1));
    const cumulative = new Float64Array(segments + 1);

    for (let i = 0; i < segments; i++) {
      const next = (i + 1) % vertices;
      const dx = readNumber(points, next * 2) - readNumber(points, i * 2);
      const dy = readNumber(points, next * 2 + 1) - readNumber(points, i * 2 + 1);

      cumulative[i + 1] = readNumber(cumulative, i) + Math.hypot(dx, dy);
    }

    const length = readNumber(cumulative, segments);
    const positions = new Float32Array(options.count * 2);
    let segment = 0;

    for (let i = 0; i < options.count; i++) {
      const distance = (length * i) / Math.max(1, options.count - (options.closed === true ? 0 : 1));

      while (segment < segments - 1 && readNumber(cumulative, segment + 1) < distance) {
        segment++;
      }

      const next = (segment + 1) % vertices;
      const span = readNumber(cumulative, segment + 1) - readNumber(cumulative, segment);
      const t = span > 0 ? (distance - readNumber(cumulative, segment)) / span : 0;

      positions[i * 2] = readNumber(points, segment * 2) + (readNumber(points, next * 2) - readNumber(points, segment * 2)) * t;
      positions[i * 2 + 1] =
        readNumber(points, segment * 2 + 1) + (readNumber(points, next * 2 + 1) - readNumber(points, segment * 2 + 1)) * t;
    }

    return new ParticleShape(positions, new Uint32Array(options.count).fill(options.color ?? 0xffffffff));
  }

  /** Samples triangle area with a seeded stream; zero-area triangles contribute no samples. */
  public static fromTriangles(vertices: ArrayLike<number>, options: ParticleSurfaceOptions): ParticleShape {
    checkCoordinates(vertices);
    checkCount(options.count);
    const indices = options.indices;
    const indexCount = indices?.length ?? vertices.length / 2;

    if (indexCount % 3 !== 0) {
      throw new RangeError('ParticleShape: triangle surfaces require complete index triples.');
    }

    const triangles = indexCount / 3;
    const cumulative = new Float64Array(triangles);
    const vertexIndex = (index: number): number => (indices === undefined ? index : (indices[index] ?? -1));
    let area = 0;

    for (let i = 0; i < indexCount; i++) {
      const index = vertexIndex(i);

      if (!Number.isSafeInteger(index) || index < 0 || index >= vertices.length / 2) {
        throw new RangeError('ParticleShape: triangle index is outside the vertex array.');
      }
    }

    for (let i = 0; i < triangles; i++) {
      const a = vertexIndex(i * 3) * 2;
      const b = vertexIndex(i * 3 + 1) * 2;
      const c = vertexIndex(i * 3 + 2) * 2;

      area += Math.abs(
        (readNumber(vertices, b) - readNumber(vertices, a)) * (readNumber(vertices, c + 1) - readNumber(vertices, a + 1)) -
          (readNumber(vertices, b + 1) - readNumber(vertices, a + 1)) * (readNumber(vertices, c) - readNumber(vertices, a)),
      );
      cumulative[i] = area;
    }

    if (area === 0 || options.count === 0) {
      return new ParticleShape([]);
    }

    const random = new Random(options.seed ?? 0);
    const positions = new Float32Array(options.count * 2);

    for (let i = 0; i < options.count; i++) {
      const sample = random.next(0, area);
      let low = 0;
      let high = triangles - 1;

      while (low < high) {
        const middle = (low + high) >>> 1;

        if (readNumber(cumulative, middle) <= sample) {
          low = middle + 1;
        } else {
          high = middle;
        }
      }

      const a = vertexIndex(low * 3) * 2;
      const b = vertexIndex(low * 3 + 1) * 2;
      const c = vertexIndex(low * 3 + 2) * 2;
      const root = Math.sqrt(random.next());
      const u = 1 - root;
      const v = root * random.next();
      const w = 1 - u - v;

      positions[i * 2] = u * readNumber(vertices, a) + v * readNumber(vertices, b) + w * readNumber(vertices, c);
      positions[i * 2 + 1] = u * readNumber(vertices, a + 1) + v * readNumber(vertices, b + 1) + w * readNumber(vertices, c + 1);
    }

    return new ParticleShape(positions, new Uint32Array(options.count).fill(options.color ?? 0xffffffff));
  }

  /** Writes one sample into a caller-owned vector, avoiding an allocation when supplied. */
  public getPosition(index: number, out: Vector = new Vector()): Vector {
    this._checkIndex(index);

    return out.set(readNumber(this._positions, index * 2), this._positions[index * 2 + 1]);
  }

  public getX(index: number): number {
    this._checkIndex(index);

    return readNumber(this._positions, index * 2);
  }

  public getY(index: number): number {
    this._checkIndex(index);

    return readNumber(this._positions, index * 2 + 1);
  }

  public getColor(index: number): number {
    this._checkIndex(index);

    return readNumber(this._colors, index);
  }

  /** Returns an independent, interleaved x/y copy. */
  public copyPositions(): Float32Array {
    return new Float32Array(this._positions);
  }

  /** Returns independent packed straight-alpha sRGB colors. */
  public copyColors(): Uint32Array {
    return new Uint32Array(this._colors);
  }

  private _checkIndex(index: number): void {
    if (!Number.isInteger(index) || index < 0 || index >= this.count) {
      throw new RangeError('ParticleShape: point index is outside the shape.');
    }
  }
}
