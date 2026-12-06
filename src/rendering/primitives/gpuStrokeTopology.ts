import type { GraphicsGeometryBounds } from './adaptiveGraphicsGeometry';
import type { GraphicsStrokeSource } from './ProjectedGraphicsStroke';

/** Immutable centerline data for a uniformly expanded, nonoverlapping strip. @internal */
export interface GpuStrokeTopology {
  readonly vertices: Float32Array;
  readonly uvs: Float32Array;
  readonly indices: Uint16Array;
  /** A strict upper bound on the effective local half-width. */
  readonly maximumHalfWidth: number;
  /** Conservative local displacement divided by the effective half-width. */
  readonly maximumOffset: number;
  /** Miter-limit separation, scaled by the turn for CPU intersection precision. */
  readonly minimumJoinPrecision: number;
  readonly bounds: GraphicsGeometryBounds;
  readonly closed: boolean;
}

interface Point {
  readonly x: number;
  readonly y: number;
}

interface Segment {
  readonly from: Point;
  readonly to: Point;
  readonly x: number;
  readonly y: number;
  readonly length: number;
}

/** Relative Gram-matrix tolerance shared by topology and view admission. @internal */
export const gpuStrokeSimilarityTolerance = 1e-10;

// Bound the one-time clearance search, including frequently edited paths.
const maximumPoints = 256;
// Near reversals amplify encoded-offset error before a width can be applied.
const maximumMiterRatio = 32;
// The admitted Gram matrix bounds condition squared by this factor.
const miterMetricFactor = 1 / (1 - Math.sqrt(5) * gpuStrokeSimilarityTolerance);

const samePoint = (first: Point, second: Point): boolean => first.x === second.x && first.y === second.y;

const orientation = (first: Point, second: Point, third: Point): number => {
  const left = (second.x - first.x) * (third.y - first.y);
  const right = (second.y - first.y) * (third.x - first.x);
  const area = left - right;

  return Math.abs(area) <= (Math.abs(left) + Math.abs(right)) * Number.EPSILON * 16 ? 0 : Math.sign(area);
};

const pointDistanceSquared = (point: Point, segment: Segment): number => {
  const dx = point.x - segment.from.x;
  const dy = point.y - segment.from.y;
  const along = Math.max(0, Math.min(segment.length, dx * segment.x + dy * segment.y));
  const x = dx - along * segment.x;
  const y = dy - along * segment.y;

  return x * x + y * y;
};

const segmentDistanceSquared = (first: Segment, second: Segment): number => {
  const boxesOverlap =
    Math.max(first.from.x, first.to.x) >= Math.min(second.from.x, second.to.x) &&
    Math.max(second.from.x, second.to.x) >= Math.min(first.from.x, first.to.x) &&
    Math.max(first.from.y, first.to.y) >= Math.min(second.from.y, second.to.y) &&
    Math.max(second.from.y, second.to.y) >= Math.min(first.from.y, first.to.y);

  if (
    boxesOverlap &&
    orientation(first.from, first.to, second.from) * orientation(first.from, first.to, second.to) <= 0 &&
    orientation(second.from, second.to, first.from) * orientation(second.from, second.to, first.to) <= 0
  ) {
    return 0;
  }

  return Math.min(
    pointDistanceSquared(first.from, second),
    pointDistanceSquared(first.to, second),
    pointDistanceSquared(second.from, first),
    pointDistanceSquared(second.to, first),
  );
};

/**
 * Select only simple, solid strips whose topology stays valid under a similarity.
 * Four vertices at each point encode incoming-left/right, then outgoing-left/right.
 * UVs hold each role's authored offset for a unit half-width. Join decisions
 * precede Float32 encoding; shaders only apply the effective half-width.
 *
 * Every offset stays within half-width * maximumOffset of its centerline.
 * Keeping that distance below one quarter of both the shortest segment and
 * nonadjacent segment clearance prevents reversed segment faces and remote
 * overlaps. Adjacent faces share their miter boundary; bevel join triangles
 * fill only its outer wedge. Thus a supported strip does not accumulate alpha.
 * The caller must enforce the strict width bound and encoded-position precision
 * before rendering. General affine metrics and unsafe widths use tessellation.
 * @internal
 */
export const createGpuStrokeTopology = (source: GraphicsStrokeSource): GpuStrokeTopology | null => {
  const options = source.options;

  if (
    source.flatten !== undefined ||
    options.dash.length > 0 ||
    options.alignment !== 'center' ||
    options.join === 'round' ||
    options.cap === 'round' ||
    !Number.isFinite(source.width) ||
    source.width <= 0 ||
    source.points.length % 2 !== 0 ||
    source.points.length > (maximumPoints + 1) * 2
  ) {
    return null;
  }

  const points: Point[] = [];
  let coordinateError = 0;

  for (let index = 0; index < source.points.length; index += 2) {
    const x = source.points[index]!;
    const y = source.points[index + 1]!;
    const encodedX = Math.fround(x);
    const encodedY = Math.fround(y);

    if (!Number.isFinite(encodedX) || !Number.isFinite(encodedY)) {
      return null;
    }

    coordinateError = Math.max(coordinateError, Math.hypot(encodedX - x, encodedY - y));
    const previous = points[points.length - 1];

    if (previous !== undefined && Math.fround(previous.x) === encodedX && Math.fround(previous.y) === encodedY) {
      // Ignore authored duplicates, but never silently collapse a finite edge.
      if (x !== previous.x || y !== previous.y) {
        return null;
      }

      continue;
    }

    points.push({ x, y });
  }

  if (source.closed && points.length > 1 && samePoint(points[0]!, points[points.length - 1]!)) {
    points.pop();
  }

  if (
    source.closed &&
    points.length > 1 &&
    Math.fround(points[0]!.x) === Math.fround(points[points.length - 1]!.x) &&
    Math.fround(points[0]!.y) === Math.fround(points[points.length - 1]!.y)
  ) {
    return null;
  }

  if (points.length < 3 || points.length > maximumPoints) {
    return null;
  }

  const segments: Segment[] = [];
  const segmentCount = points.length - Number(!source.closed);
  let shortest = Infinity;

  for (let index = 0; index < segmentCount; index++) {
    const from = points[index]!;
    const to = points[(index + 1) % points.length]!;
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const length = Math.hypot(dx, dy);

    if (!(length > 0) || !Number.isFinite(length)) {
      return null;
    }

    segments.push({ from, to, length, x: dx / length, y: dy / length });
    shortest = Math.min(shortest, length);
  }

  let miterRatio = options.cap === 'square' ? Math.SQRT2 : 1;
  let minimumJoinPrecision = Infinity;

  for (let index = source.closed ? 0 : 1; index < points.length - Number(!source.closed); index++) {
    const previous = segments[(index + segments.length - 1) % segments.length]!;
    const next = segments[index]!;
    const ratio = 2 / Math.hypot(previous.x + next.x, previous.y + next.y);
    const turn = Math.abs(previous.x * next.y - previous.y * next.x);

    if (!Number.isFinite(ratio) || ratio > maximumMiterRatio || (turn > 0 && turn <= Number.EPSILON * 16)) {
      return null;
    }

    miterRatio = Math.max(miterRatio, ratio);

    if (options.join === 'miter' && turn > 0) {
      // Similarity tolerance and normalized intersection rounding must not
      // move a fixed join across the authored, double-precision limit.
      const reserve = Number.EPSILON * 64 * ratio ** 3;
      const below = ratio / miterMetricFactor - reserve - options.miterLimit;
      const above = options.miterLimit - ratio * miterMetricFactor - reserve;
      const separation = Math.max(below, above);

      if (!(separation > 0)) {
        return null;
      }

      minimumJoinPrecision = Math.min(minimumJoinPrecision, separation * turn);
    }
  }

  let clearanceSquared = Infinity;

  for (let first = 0; first < segments.length; first++) {
    for (let second = first + 2; second < segments.length; second++) {
      if (source.closed && first === 0 && second === segments.length - 1) {
        continue;
      }

      const distance = segmentDistanceSquared(segments[first]!, segments[second]!);

      if (!(distance > 0)) {
        return null;
      }

      clearanceSquared = Math.min(clearanceSquared, distance);
    }
  }

  // Reserve half the displacement budget for unit-offset rounding. Including
  // center quantization keeps the original and encoded contours in the same tube.
  const maximumOffset = miterRatio * 2;
  const clearance = Math.min(shortest, Math.sqrt(clearanceSquared)) - coordinateError * 4;
  const maximumHalfWidth = clearance / (4 * maximumOffset);

  // A local authored width cannot shrink under any admitted similarity.
  if (
    !(maximumHalfWidth > 0) ||
    !Number.isFinite(maximumHalfWidth) ||
    (options.widthSpace === 'local' && source.width / 2 >= maximumHalfWidth)
  ) {
    return null;
  }

  const vertices = new Float32Array(points.length * 8);
  const uvs = new Float32Array(vertices.length);
  const indices = new Uint16Array((segmentCount + points.length) * 6);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let offset = 0;

  for (let index = 0; index < points.length; index++) {
    const point = points[index]!;
    const first = !source.closed && index === 0;
    const last = !source.closed && index === points.length - 1;
    const incoming = segments[first ? 0 : (index + segments.length - 1) % segments.length]!;
    const outgoing = segments[last ? segments.length - 1 : index]!;
    const dot = incoming.x * outgoing.x + incoming.y * outgoing.y;
    const turn = incoming.x * outgoing.y - incoming.y * outgoing.x;
    const miterX = (-incoming.y - outgoing.y) / (1 + dot);
    const miterY = (incoming.x + outgoing.x) / (1 + dot);
    const miter = options.join === 'miter' && Math.hypot(miterX, miterY) <= options.miterLimit;
    const extension = options.cap === 'square' ? Number(last) - Number(first) : 0;

    for (let role = 0; role < 4; role++) {
      const vertex = index * 8 + role * 2;
      const side = role % 2 === 0 ? 1 : -1;
      const segment = role < 2 ? incoming : outgoing;
      const intersection = !first && !last && turn !== 0 && (side * turn > 0 || miter);
      vertices[vertex] = point.x;
      vertices[vertex + 1] = point.y;
      uvs[vertex] = side * (intersection ? miterX : -segment.y) + extension * segment.x;
      uvs[vertex + 1] = side * (intersection ? miterY : segment.x) + extension * segment.y;
    }

    const base = index * 4;
    indices.set([base, base + 1, base + 3, base, base + 3, base + 2], offset);
    offset += 6;

    if (index < segmentCount) {
      const next = ((index + 1) % points.length) * 4;
      indices.set([base + 2, base + 3, next + 1, base + 2, next + 1, next], offset);
      offset += 6;
    }

    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }

  return {
    vertices,
    uvs,
    indices,
    maximumHalfWidth,
    maximumOffset,
    minimumJoinPrecision,
    bounds: { x: minX, y: minY, width: maxX - minX, height: maxY - minY },
    closed: source.closed,
  };
};
