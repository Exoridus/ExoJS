import { invariant } from '#core/dev';

import type { PointLike } from './PointLike';
import { Vector } from './Vector';

type SplinePoint = Readonly<PointLike>;

interface PointPathOptions {
  /** Add a segment from the last point back to the first. Defaults to false. */
  readonly closed?: boolean;
}

interface Segment {
  readonly start: SplinePoint;
  readonly end: SplinePoint;
  readonly startSlope: SplinePoint;
  readonly endSlope: SplinePoint;
  readonly quadratic: SplinePoint;
  readonly cubic: SplinePoint;
}

const CURVE_SAMPLES_PER_SEGMENT = 64;

const copyPoint = ({ x, y }: SplinePoint): SplinePoint => {
  invariant(Number.isFinite(x) && Number.isFinite(y), 'Spline2D points must have finite coordinates');

  return { x, y };
};

const difference = (from: SplinePoint, to: SplinePoint, scale = 1): SplinePoint => ({
  x: scale * (to.x - from.x),
  y: scale * (to.y - from.y),
});

const createSegment = (start: SplinePoint, end: SplinePoint, startSlope: SplinePoint, endSlope: SplinePoint): Segment => {
  const offset = difference(start, end);
  const startDeviation = difference(offset, startSlope);
  const endDeviation = difference(offset, endSlope);
  // Express the Hermite polynomial relative to the chord so straight segments have no higher-order terms.
  const cubic = { x: startDeviation.x + endDeviation.x, y: startDeviation.y + endDeviation.y };
  const quadratic = { x: -startDeviation.x - cubic.x, y: -startDeviation.y - cubic.y };

  return { start, end, startSlope, endSlope, quadratic, cubic };
};

const knotInterval = (start: SplinePoint, end: SplinePoint): number => Math.sqrt(Math.hypot(end.x - start.x, end.y - start.y));

const catmullRomSlope = (previous: SplinePoint, point: SplinePoint, next: SplinePoint, interval: number): SplinePoint => {
  const before = knotInterval(previous, point);
  const after = knotInterval(point, next);

  if (before === 0 || after === 0) {
    return { x: 0, y: 0 };
  }

  // Blend the adjacent knot-space slopes, then convert to the current segment's parameter.
  const previousWeight = (after / (before + after)) * (interval / before);
  const nextWeight = (before / (before + after)) * (interval / after);

  return {
    x: (point.x - previous.x) * previousWeight + (next.x - point.x) * nextWeight,
    y: (point.y - previous.y) * previousWeight + (next.y - point.y) * nextWeight,
  };
};

const evaluatePosition = (segment: Segment, t: number, out: Vector): Vector => {
  const { start, end, startSlope, quadratic, cubic } = segment;

  if (t === 0) {
    return out.set(start.x, start.y);
  }

  if (t === 1) {
    return out.set(end.x, end.y);
  }

  return out.set(
    start.x + t * (startSlope.x + t * (quadratic.x + t * cubic.x)),
    start.y + t * (startSlope.y + t * (quadratic.y + t * cubic.y)),
  );
};

const evaluateTangent = (segment: Segment, t: number, out: Vector): Vector => {
  const { startSlope, endSlope, quadratic, cubic } = segment;
  let x = t === 1 ? endSlope.x : startSlope.x + 2 * t * quadratic.x + 3 * t * t * cubic.x;
  let y = t === 1 ? endSlope.y : startSlope.y + 2 * t * quadratic.y + 3 * t * t * cubic.y;
  let length = Math.hypot(x, y);

  if (!Number.isFinite(length)) {
    // Only the direction matters. Scale before multiplying when finite coefficients overflow.
    const scale = Math.max(
      Math.abs(startSlope.x),
      Math.abs(startSlope.y),
      Math.abs(endSlope.x),
      Math.abs(endSlope.y),
      Math.abs(quadratic.x),
      Math.abs(quadratic.y),
      Math.abs(cubic.x),
      Math.abs(cubic.y),
    );

    x = t === 1 ? endSlope.x / scale : startSlope.x / scale + 2 * t * (quadratic.x / scale) + 3 * t * t * (cubic.x / scale);
    y = t === 1 ? endSlope.y / scale : startSlope.y / scale + 2 * t * (quadratic.y / scale) + 3 * t * t * (cubic.y / scale);
    length = Math.hypot(x, y);
  }

  return length === 0 ? out.set(0, 0) : out.set(x / length, y / length);
};

/**
 * Immutable 2D path for sampling by normalized parameter or distance in coordinate units.
 * Constructors snapshot the input coordinates and cache cumulative lengths once. Normalized
 * parameters give each segment equal span. Distance sampling follows the path at approximately
 * constant speed. Supply an output vector to any sampling method to reuse it across calls.
 */
export class Spline2D {
  readonly #segments: readonly Segment[];
  readonly #samplesPerSegment: number;
  readonly #distances: Float64Array;

  private constructor(segments: readonly Segment[], samplesPerSegment: number) {
    this.#segments = segments;
    this.#samplesPerSegment = samplesPerSegment;
    this.#distances = new Float64Array(segments.length * samplesPerSegment + 1);

    const sample = new Vector();
    let distance = 0;
    let index = 1;

    for (const segment of segments) {
      let { x, y } = segment.start;

      for (let step = 1; step <= samplesPerSegment; step++) {
        evaluatePosition(segment, step / samplesPerSegment, sample);
        distance += Math.hypot(sample.x - x, sample.y - y);
        this.#distances[index++] = distance;
        x = sample.x;
        y = sample.y;
      }
    }

    invariant(Number.isFinite(distance), 'Spline2D arc length must be finite');
  }

  /** Create a piecewise linear path from one or more finite points. */
  public static linear(points: readonly SplinePoint[], options: PointPathOptions = {}): Spline2D {
    return Spline2D.#fromPoints(points, options.closed ?? false, false);
  }

  /** Create a quadratic Bezier curve from two endpoints and one control point. */
  public static quadratic(start: SplinePoint, control: SplinePoint, end: SplinePoint): Spline2D {
    const from = copyPoint(start);
    const controlPoint = copyPoint(control);
    const to = copyPoint(end);
    const segment = createSegment(from, to, difference(from, controlPoint, 2), difference(controlPoint, to, 2));

    return new Spline2D([segment], CURVE_SAMPLES_PER_SEGMENT);
  }

  /** Create a cubic Bezier curve from two endpoints and two controls in path order. */
  public static cubic(start: SplinePoint, control1: SplinePoint, control2: SplinePoint, end: SplinePoint): Spline2D {
    const from = copyPoint(start);
    const to = copyPoint(end);
    const segment = createSegment(from, to, difference(from, copyPoint(control1), 3), difference(copyPoint(control2), to, 3));

    return new Spline2D([segment], CURVE_SAMPLES_PER_SEGMENT);
  }

  /**
   * Create a centripetal Catmull-Rom path through one or more finite waypoints.
   * Open endpoints use the adjacent chord direction. Coincident adjacent waypoints form a stationary segment.
   */
  public static catmullRom(points: readonly SplinePoint[], options: PointPathOptions = {}): Spline2D {
    return Spline2D.#fromPoints(points, options.closed ?? false, true);
  }

  /** Total path length. Linear segments are measured between endpoints and curves are approximated by chords. */
  public get length(): number {
    return this.#distances[this.#distances.length - 1]!;
  }

  /** Sample position in the clamped range [0, 1]. NaN samples the start. */
  public positionAt(t: number, out = new Vector()): Vector {
    return this.#sampleAt(this.#parameterAt(t), out, evaluatePosition);
  }

  /**
   * Sample unit tangent in the clamped range [0, 1]. NaN samples the start.
   * At an interior join, use the outgoing segment. At the endpoint, use the final segment.
   * A stationary point returns (0, 0).
   */
  public tangentAt(t: number, out = new Vector()): Vector {
    return this.#sampleAt(this.#parameterAt(t), out, evaluateTangent);
  }

  /** Sample position at a distance clamped to [0, length]. NaN samples the start. */
  public positionAtDistance(distance: number, out = new Vector()): Vector {
    return this.#sampleAt(this.#parameterAtDistance(distance), out, evaluatePosition);
  }

  /**
   * Sample unit tangent at the same location as {@link positionAtDistance}.
   * Positive interior distances skip zero-length spans at joins. A stationary point returns (0, 0).
   */
  public tangentAtDistance(distance: number, out = new Vector()): Vector {
    return this.#sampleAt(this.#parameterAtDistance(distance), out, evaluateTangent);
  }

  static #fromPoints(points: readonly SplinePoint[], closed: boolean, curved: boolean): Spline2D {
    invariant(points.length > 0, 'Spline2D requires at least one point');
    const snapshot = points.map(copyPoint);
    const count = Math.max(1, closed ? snapshot.length : snapshot.length - 1);
    const segments: Segment[] = [];

    for (let index = 0; index < count; index++) {
      const start = snapshot[index]!;
      const end = snapshot[(index + 1) % snapshot.length]!;
      const chord = difference(start, end);

      if (!curved) {
        segments.push(createSegment(start, end, chord, chord));
        continue;
      }

      const previous = index > 0 || closed ? snapshot[(index + snapshot.length - 1) % snapshot.length] : undefined;
      const next = index + 2 < snapshot.length || closed ? snapshot[(index + 2) % snapshot.length] : undefined;
      const interval = knotInterval(start, end);
      const startSlope = previous === undefined ? chord : catmullRomSlope(previous, start, end, interval);
      const endSlope = next === undefined ? chord : catmullRomSlope(start, end, next, interval);
      segments.push(createSegment(start, end, startSlope, endSlope));
    }

    return new Spline2D(segments, curved ? CURVE_SAMPLES_PER_SEGMENT : 1);
  }

  #sampleAt(parameter: number, out: Vector, evaluate: (segment: Segment, t: number, result: Vector) => Vector): Vector {
    const index = Math.min(Math.floor(parameter), this.#segments.length - 1);

    return evaluate(this.#segments[index]!, parameter - index, out);
  }

  #parameterAt(t: number): number {
    const count = this.#segments.length;
    const clamped = t > 0 ? Math.min(t, 1) : 0;
    const parameter = clamped * count;
    const join = Math.round(parameter);

    // Multiplication can round i / count just below i, selecting the incoming tangent at a join.
    return join / count === clamped ? join : parameter;
  }

  #parameterAtDistance(distance: number): number {
    const length = this.length;

    if (distance <= 0 || Number.isNaN(distance) || length === 0) {
      return 0;
    }

    if (distance >= length) {
      return this.#segments.length;
    }

    // Find the last sample at or before the distance, so coincident samples never form the interpolation interval.
    let low = 0;
    let high = this.#distances.length - 1;

    while (high - low > 1) {
      const mid = low + Math.floor((high - low) / 2);

      if (this.#distances[mid]! <= distance) {
        low = mid;
      } else {
        high = mid;
      }
    }

    const start = this.#distances[low]!;
    const end = this.#distances[high]!;

    return (low + (distance - start) / (end - start)) / this.#samplesPerSegment;
  }
}
