import type { MeshGeometryData } from '#math/geometry';

import type { GraphicsStrokeOptions } from './GraphicsStrokeOptions';

/** @internal */
export type NormalizedGraphicsStrokeOptions = Readonly<Required<GraphicsStrokeOptions>>;

interface Point {
  readonly x: number;
  readonly y: number;
}

interface Segment {
  readonly from: Point;
  readonly to: Point;
  readonly direction: Point;
  readonly length: number;
  readonly width: number;
}

interface StrokeRun {
  readonly points: Point[];
  readonly segments: Segment[];
  readonly closed: boolean;
  readonly dotWidth: number;
  readonly dotDirection: Point;
}

interface Join {
  readonly left: Point[];
  readonly right: Point[];
  readonly valid: boolean;
}

interface MeshBuilder {
  readonly vertices: number[];
  readonly indices: number[];
}

interface Edge {
  readonly from: Point;
  readonly to: Point;
  readonly index: number;
  readonly ring: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

// WebGL2 reserves index 65535 for primitive restart.
const maxVertices = 65535;
const maxDirectRingEdges = 12;
const tau = Math.PI * 2;
const positiveX: Point = { x: 1, y: 0 };

const finiteNonnegative = (value: number, name: string): void => {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`Graphics stroke ${name} must be finite and nonnegative.`);
  }
};

/** Copy authoring input so later caller mutations cannot change cached geometry. @internal */
export const normalizeGraphicsStrokeOptions = (options: GraphicsStrokeOptions = {}): NormalizedGraphicsStrokeOptions => {
  const widthSpace = options.widthSpace ?? 'local';
  const minScreenWidth = options.minScreenWidth ?? 0;
  const cap = options.cap ?? 'butt';
  const join = options.join ?? 'miter';
  const miterLimit = options.miterLimit ?? 14;
  const dashOffset = options.dashOffset ?? 0;
  const alignment = options.alignment ?? 'center';
  let dash = [...(options.dash ?? [])];

  finiteNonnegative(minScreenWidth, 'minScreenWidth');

  if (
    (widthSpace !== 'local' && widthSpace !== 'screen') ||
    (cap !== 'butt' && cap !== 'round' && cap !== 'square') ||
    (join !== 'miter' && join !== 'bevel' && join !== 'round') ||
    (alignment !== 'center' && alignment !== 'inside' && alignment !== 'outside') ||
    !Number.isFinite(miterLimit) ||
    miterLimit < 1 ||
    !Number.isFinite(dashOffset)
  ) {
    throw new RangeError('Graphics stroke options contain an invalid enum, miterLimit, or dashOffset.');
  }

  let total = 0;

  for (const length of dash) {
    finiteNonnegative(length, 'dash length');
    total += length;
  }

  if (!Number.isFinite(total) || dash.length > maxVertices) {
    throw new RangeError('Graphics stroke dash pattern is too large.');
  }

  if (total === 0) {
    dash = [];
  } else if (dash.length % 2 !== 0) {
    if (!Number.isFinite(total * 2)) {
      throw new RangeError('Graphics stroke dash period must be finite.');
    }

    dash = [...dash, ...dash];
  }

  return Object.freeze({ widthSpace, minScreenWidth, cap, join, miterLimit, dash: Object.freeze(dash), dashOffset, alignment });
};

const samePoint = (a: Point, b: Point): boolean => a.x === b.x && a.y === b.y;

const cross = (a: Point, b: Point): number => a.x * b.y - a.y * b.x;

const offset = (point: Point, direction: Point, distance: number): Point => ({
  x: point.x - direction.y * distance,
  y: point.y + direction.x * distance,
});

const makeSegment = (from: Point, to: Point, width: number): Segment => {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy);

  if (!Number.isFinite(length)) {
    throw new RangeError('Graphics stroke segment length must be finite.');
  }

  return { from, to, width, length, direction: length === 0 ? positiveX : { x: dx / length, y: dy / length } };
};

const makeRun = (segments: Segment[], closed: boolean, point: Point, width: number, direction = positiveX): StrokeRun => {
  let points = [point];

  if (segments.length > 0) {
    points = closed ? segments.map(segment => segment.from) : [segments[0]!.from, ...segments.map(segment => segment.to)];
  }

  return { segments, closed, points, dotWidth: width, dotDirection: direction };
};

const cleanPath = (points: readonly number[], width: number, closed: boolean, segmentWidths?: readonly number[]): StrokeRun => {
  finiteNonnegative(width, 'width');

  if (points.length % 2 !== 0 || points.some(value => !Number.isFinite(value))) {
    throw new RangeError('Graphics stroke points must contain finite (x, y) pairs.');
  }

  const count = points.length / 2;
  const segmentCount = Math.max(0, count - (closed ? 0 : 1));

  if (segmentWidths && segmentWidths.length !== segmentCount) {
    throw new RangeError('Graphics stroke segmentWidths must match the original segment count.');
  }

  for (const value of segmentWidths ?? []) {
    finiteNonnegative(value, 'segment width');
  }

  const segments: Segment[] = [];

  for (let index = 0; index < segmentCount; index++) {
    const next = (index + 1) % count;
    const from = { x: points[index * 2]!, y: points[index * 2 + 1]! };
    const to = { x: points[next * 2]!, y: points[next * 2 + 1]! };

    if (!samePoint(from, to)) {
      segments.push(makeSegment(from, to, segmentWidths?.[index] ?? width));

      if (segments.length > maxVertices / 2) {
        throw new RangeError('Graphics stroke exceeds the mesh vertex limit.');
      }
    }
  }

  return makeRun(segments, closed, { x: points[0] ?? 0, y: points[1] ?? 0 }, segmentWidths?.[0] ?? width);
};

const signedArea = (points: readonly Point[]): number => {
  const origin = points[0];

  if (!origin) {
    return 0;
  }

  let area = 0;

  for (let index = 1; index + 1 < points.length; index++) {
    const a = points[index]!;
    const b = points[index + 1]!;
    area += (a.x - origin.x) * (b.y - origin.y) - (a.y - origin.y) * (b.x - origin.x);
  }

  return area / 2;
};

const orientation = (a: Point, b: Point, c: Point): number => {
  const first = (b.x - a.x) * (c.y - a.y);
  const second = (b.y - a.y) * (c.x - a.x);
  const determinant = first - second;

  return Math.abs(determinant) <= (Math.abs(first) + Math.abs(second)) * Number.EPSILON * 16 ? 0 : Math.sign(determinant);
};

const onSegment = (point: Point, from: Point, to: Point): boolean =>
  orientation(from, to, point) === 0 &&
  point.x >= Math.min(from.x, to.x) &&
  point.x <= Math.max(from.x, to.x) &&
  point.y >= Math.min(from.y, to.y) &&
  point.y <= Math.max(from.y, to.y);

const intersects = (a: Point, b: Point, c: Point, d: Point, proper = false): boolean => {
  const abC = orientation(a, b, c);
  const abD = orientation(a, b, d);
  const cdA = orientation(c, d, a);
  const cdB = orientation(c, d, b);

  return (
    (abC * abD < 0 && cdA * cdB < 0) ||
    (!proper &&
      ((abC === 0 && onSegment(c, a, b)) ||
        (abD === 0 && onSegment(d, a, b)) ||
        (cdA === 0 && onSegment(a, c, d)) ||
        (cdB === 0 && onSegment(b, c, d))))
  );
};

const cleanRing = (points: readonly Point[]): Point[] => {
  const ring: Point[] = [];

  for (const point of points) {
    if (ring.length === 0 || !samePoint(point, ring[ring.length - 1]!)) {
      ring.push(point);
    }
  }

  if (ring.length > 1 && samePoint(ring[0]!, ring[ring.length - 1]!)) {
    ring.pop();
  }

  return ring;
};

// The x sweep avoids quadratic checks for ordinary finely tessellated curves.
const ringsIntersect = (rings: ReadonlyArray<readonly Point[]>, self: boolean, proper = false): boolean => {
  const edges: Edge[] = [];

  for (let ring = 0; ring < rings.length; ring++) {
    const points = rings[ring]!;

    for (let index = 0; index < points.length; index++) {
      const from = points[index]!;
      const to = points[(index + 1) % points.length]!;
      edges.push({
        from,
        to,
        index,
        ring,
        minX: Math.min(from.x, to.x),
        maxX: Math.max(from.x, to.x),
        minY: Math.min(from.y, to.y),
        maxY: Math.max(from.y, to.y),
      });
    }
  }

  edges.sort((a, b) => a.minX - b.minX);
  const active: Edge[] = [];

  for (const edge of edges) {
    for (let index = active.length - 1; index >= 0; index--) {
      const previous = active[index]!;

      if (previous.maxX < edge.minX) {
        active[index] = active[active.length - 1]!;
        active.pop();

        continue;
      }

      if (previous.maxY < edge.minY || edge.maxY < previous.minY) {
        continue;
      }

      if (previous.ring === edge.ring) {
        const difference = Math.abs(previous.index - edge.index);

        if (!self || difference === 1 || difference === rings[edge.ring]!.length - 1) {
          continue;
        }
      }

      if (intersects(previous.from, previous.to, edge.from, edge.to, proper)) {
        return true;
      }
    }

    active.push(edge);
  }

  return false;
};

// Small rings can check nonadjacent pairs without allocating and sorting sweep edges.
const smallRingIntersects = (ring: readonly Point[]): boolean => {
  for (let index = 0; index + 2 < ring.length; index++) {
    const from = ring[index]!;
    const to = ring[index + 1]!;
    const minX = Math.min(from.x, to.x);
    const maxX = Math.max(from.x, to.x);
    const minY = Math.min(from.y, to.y);
    const maxY = Math.max(from.y, to.y);
    const end = index === 0 ? ring.length - 1 : ring.length;

    for (let otherIndex = index + 2; otherIndex < end; otherIndex++) {
      const otherFrom = ring[otherIndex]!;
      const otherTo = ring[(otherIndex + 1) % ring.length]!;

      if (
        maxX < Math.min(otherFrom.x, otherTo.x) ||
        Math.max(otherFrom.x, otherTo.x) < minX ||
        maxY < Math.min(otherFrom.y, otherTo.y) ||
        Math.max(otherFrom.y, otherTo.y) < minY
      ) {
        continue;
      }

      if (intersects(from, to, otherFrom, otherTo)) {
        return true;
      }
    }
  }

  return false;
};

const simpleRing = (ring: readonly Point[]): boolean => {
  if (ring.length < 3 || signedArea(ring) === 0) {
    return false;
  }

  for (let index = 0; index < ring.length; index++) {
    const previous = ring[(index + ring.length - 1) % ring.length]!;
    const point = ring[index]!;
    const next = ring[(index + 1) % ring.length]!;

    if (
      orientation(previous, point, next) === 0 &&
      (previous.x - point.x) * (next.x - point.x) + (previous.y - point.y) * (next.y - point.y) > 0
    ) {
      return false;
    }
  }

  return ring.length <= maxDirectRingEdges ? !smallRingIntersects(ring) : !ringsIntersect([ring], true);
};

// -1 is outside, 0 is boundary, 1 is inside.
const pointInRing = (point: Point, ring: readonly Point[]): number => {
  let inside = false;

  for (let index = 0; index < ring.length; index++) {
    const a = ring[index]!;
    const b = ring[(index + 1) % ring.length]!;

    if (onSegment(point, a, b)) {
      return 0;
    }

    if (a.y > point.y !== b.y > point.y && point.x < a.x + ((point.y - a.y) * (b.x - a.x)) / (b.y - a.y)) {
      inside = !inside;
    }
  }

  return inside ? 1 : -1;
};

const arcPoints = (
  center: Point,
  from: Point,
  to: Point,
  sweep: number,
  radiusFrom: number,
  radiusTo: number,
  tolerance: number,
  multiple = 1,
): Point[] => {
  const radius = Math.max(radiusFrom, radiusTo);
  const step = radius <= tolerance ? Math.PI / 2 : 4 * Math.asin(Math.sqrt(tolerance / (2 * radius)));
  const count = Math.max(multiple, Math.ceil(Math.abs(sweep) / step / multiple) * multiple);

  if (!Number.isFinite(count) || count > maxVertices - 2) {
    throw new RangeError('Graphics stroke round detail exceeds the mesh vertex limit.');
  }

  const start = radiusFrom === 0 ? Math.atan2(to.y - center.y, to.x - center.x) - sweep : Math.atan2(from.y - center.y, from.x - center.x);
  const points = [from];

  for (let index = 1; index < count; index++) {
    const fraction = index / count;
    const angle = start + sweep * fraction;
    const distance = radiusFrom + (radiusTo - radiusFrom) * fraction;
    points.push({ x: center.x + Math.cos(angle) * distance, y: center.y + Math.sin(angle) * distance });
  }

  points.push(to);

  return points;
};

const leftFraction = (alignment: GraphicsStrokeOptions['alignment'], winding: number): number => {
  if (alignment === 'center') {
    return 0.5;
  }

  return Number((alignment === 'inside') === winding > 0);
};

const sideJoin = (
  point: Point,
  previous: Segment,
  next: Segment,
  fraction: number,
  options: NormalizedGraphicsStrokeOptions,
  tolerance: number,
): Point[] => {
  const previousDistance = previous.width * fraction;
  const nextDistance = next.width * fraction;
  const from = offset(point, previous.direction, previousDistance);
  const to = offset(point, next.direction, nextDistance);
  const turn = cross(previous.direction, next.direction);
  const dot = previous.direction.x * next.direction.x + previous.direction.y * next.direction.y;

  if (fraction === 0 || samePoint(from, to)) {
    return [from];
  }

  if (Math.abs(turn) <= Number.EPSILON * 16) {
    return [from, to];
  }

  const along = ((to.x - from.x) * next.direction.y - (to.y - from.y) * next.direction.x) / turn;
  const intersection = { x: from.x + previous.direction.x * along, y: from.y + previous.direction.y * along };
  const inner = fraction * turn > 0;
  const ratio =
    Math.hypot(intersection.x - point.x, intersection.y - point.y) / Math.max(Math.abs(previousDistance), Math.abs(nextDistance));

  if (inner || (options.join === 'miter' && ratio <= options.miterLimit)) {
    return [intersection];
  }

  if (options.join === 'round') {
    return arcPoints(point, from, to, Math.atan2(turn, dot), Math.abs(previousDistance), Math.abs(nextDistance), tolerance);
  }

  return [from, to];
};

const makeJoins = (run: StrokeRun, fraction: number, options: NormalizedGraphicsStrokeOptions, tolerance: number): Join[] => {
  let count = 0;

  return run.points.map((point, index) => {
    const previous = run.segments[(index + run.segments.length - 1) % run.segments.length]!;
    const next = run.segments[index % run.segments.length]!;

    if (!run.closed && (index === 0 || index === run.points.length - 1)) {
      const segment = index === 0 ? next : previous;
      const extension = options.cap === 'square' ? segment.width * (index === 0 ? -0.5 : 0.5) : 0;
      const end = { x: point.x + segment.direction.x * extension, y: point.y + segment.direction.y * extension };

      return {
        left: [offset(end, segment.direction, segment.width * fraction)],
        right: [offset(end, segment.direction, segment.width * (fraction - 1))],
        valid: true,
      };
    }

    const turn = cross(previous.direction, next.direction);
    const dot = previous.direction.x * next.direction.x + previous.direction.y * next.direction.y;
    const left = sideJoin(point, previous, next, fraction, options, tolerance);
    const right = sideJoin(point, previous, next, fraction - 1, options, tolerance);
    count += left.length + right.length;

    if (count > maxVertices) {
      throw new RangeError('Graphics stroke joins exceed the mesh vertex limit.');
    }

    return {
      left,
      right,
      valid: Math.abs(turn) > Number.EPSILON * 16 || dot > 0,
    };
  });
};

const safeAlignedRing = (ring: readonly Point[], contour: readonly Point[], options: NormalizedGraphicsStrokeOptions): boolean => {
  const outside = options.alignment === 'outside';

  return (
    !ring.some(point => (outside ? pointInRing(point, contour) > 0 : pointInRing(point, contour) < 0)) &&
    !ringsIntersect([ring, contour], false, true)
  );
};

const roundCap = (
  point: Point,
  segment: Segment,
  fraction: number,
  end: boolean,
  tolerance: number,
): { center: Point; points: Point[] } => {
  const center = offset(point, segment.direction, segment.width * (fraction - 0.5));
  const left = offset(point, segment.direction, segment.width * fraction);
  const right = offset(point, segment.direction, segment.width * (fraction - 1));

  return {
    center,
    points: arcPoints(center, end ? left : right, end ? right : left, -Math.PI, segment.width / 2, segment.width / 2, tolerance, 2),
  };
};

const safeStrip = (
  run: StrokeRun,
  joins: readonly Join[],
  fraction: number,
  options: NormalizedGraphicsStrokeOptions,
  tolerance: number,
  contour: readonly Point[],
): boolean => {
  if (
    joins.some(join => !join.valid || [...join.left, ...join.right].some(point => !Number.isFinite(point.x) || !Number.isFinite(point.y)))
  ) {
    return false;
  }

  for (let index = 0; index < run.segments.length; index++) {
    const start = joins[index]!;
    const end = joins[(index + 1) % joins.length]!;
    const direction = run.segments[index]!.direction;

    for (const side of ['left', 'right'] as const) {
      const from = start[side][start[side].length - 1]!;
      const to = end[side][0]!;

      if ((to.x - from.x) * direction.x + (to.y - from.y) * direction.y < 0) {
        return false;
      }
    }
  }

  const left = cleanRing(joins.flatMap(join => join.left));
  const right = cleanRing(joins.flatMap(join => join.right));

  if (run.closed) {
    const winding = Math.sign(signedArea(run.points));
    const outer = winding > 0 ? right : left;
    const inner = winding > 0 ? left : right;

    return (
      winding !== 0 &&
      signedArea(outer) * winding > 0 &&
      signedArea(inner) * winding > 0 &&
      simpleRing(outer) &&
      simpleRing(inner) &&
      !ringsIntersect([outer, inner], false) &&
      pointInRing(inner[0]!, outer) === 1
    );
  }

  const endCap =
    options.cap === 'round'
      ? roundCap(run.points[run.points.length - 1]!, run.segments[run.segments.length - 1]!, fraction, true, tolerance).points
      : [];
  const startCap = options.cap === 'round' ? roundCap(run.points[0]!, run.segments[0]!, fraction, false, tolerance).points : [];
  const ring = cleanRing([...left, ...endCap, ...right.reverse(), ...startCap]);

  if (!simpleRing(ring)) {
    return false;
  }

  return options.alignment === 'center' || safeAlignedRing(ring, contour, options);
};

const addVertex = (builder: MeshBuilder, point: Point): number => {
  const index = builder.vertices.length / 2;

  if (index >= maxVertices || !Number.isFinite(Math.fround(point.x)) || !Number.isFinite(Math.fround(point.y))) {
    throw new RangeError('Graphics stroke exceeds finite mesh coordinates or the mesh vertex limit.');
  }

  builder.vertices.push(point.x, point.y);

  return index;
};

const addTriangle = (builder: MeshBuilder, a: number, b: number, c: number): void => {
  const ax = builder.vertices[a * 2]!;
  const ay = builder.vertices[a * 2 + 1]!;
  const area =
    (builder.vertices[b * 2]! - ax) * (builder.vertices[c * 2 + 1]! - ay) -
    (builder.vertices[b * 2 + 1]! - ay) * (builder.vertices[c * 2]! - ax);

  if (area !== 0) {
    builder.indices.push(a, area > 0 ? b : c, area > 0 ? c : b);
  }
};

const addFan = (builder: MeshBuilder, center: Point, points: readonly Point[]): void => {
  const origin = addVertex(builder, center);
  let previous = addVertex(builder, points[0]!);

  for (let index = 1; index < points.length; index++) {
    const next = addVertex(builder, points[index]!);
    addTriangle(builder, origin, previous, next);
    previous = next;
  }
};

const emitStrip = (builder: MeshBuilder, run: StrokeRun, joins: readonly Join[]): void => {
  const firstVertex = builder.vertices.length / 2;

  for (const join of joins) {
    for (const point of join.left) {
      addVertex(builder, point);
    }

    for (const point of join.right) {
      addVertex(builder, point);
    }
  }

  let joinOffset = firstVertex;

  for (let index = 0; index < run.segments.length; index++) {
    const start = joins[index]!;
    const nextIndex = (index + 1) % joins.length;
    const next = joins[nextIndex]!;
    const startRight = joinOffset + start.left.length;
    const nextOffset = startRight + start.right.length;
    const endLeft = nextIndex === 0 ? firstVertex : nextOffset;
    const endRight = endLeft + next.left.length;
    addTriangle(builder, startRight - 1, nextOffset - 1, endRight);
    addTriangle(builder, startRight - 1, endRight, endLeft);
    joinOffset = nextOffset;
  }

  joinOffset = firstVertex;

  for (const join of joins) {
    const right = joinOffset + join.left.length;
    const leftFan = join.left.length > 1;
    const start = leftFan ? joinOffset : right;
    const anchor = leftFan ? right : joinOffset;
    const length = leftFan ? join.left.length : join.right.length;

    for (let index = start + 1; index < start + length; index++) {
      addTriangle(builder, anchor, index - 1, index);
    }

    joinOffset = right + join.right.length;
  }
};

const emitDot = (
  builder: MeshBuilder,
  point: Point,
  width: number,
  direction: Point,
  fraction: number,
  options: NormalizedGraphicsStrokeOptions,
  tolerance: number,
  contour: readonly Point[],
): void => {
  if (width === 0 || options.cap === 'butt') {
    return;
  }

  const center = offset(point, direction, width * (fraction - 0.5));
  const radius = width / 2;
  let boundary: Point[];

  if (options.cap === 'round') {
    const start = { x: center.x + radius, y: center.y };
    boundary = arcPoints(center, start, start, tau, radius, radius, tolerance, 4);
  } else {
    boundary = [
      [-1, -1],
      [-1, 1],
      [1, 1],
      [1, -1],
      [-1, -1],
    ].map(([along, side]) => ({
      x: center.x + (direction.x * along! - direction.y * side!) * radius,
      y: center.y + (direction.y * along! + direction.x * side!) * radius,
    }));
  }

  if (options.alignment !== 'center' && !safeAlignedRing(cleanRing(boundary), contour, options)) {
    throw new RangeError('Graphics stroke inside/outside cap crosses the contour; reduce the width or use butt caps.');
  }

  addFan(builder, center, boundary);
};

// Self-intersections and collapsed center offsets use overlapping components.
// Ordinary simple strips tile once, including their joins and caps.
const emitOverlappingCenter = (builder: MeshBuilder, run: StrokeRun, options: NormalizedGraphicsStrokeOptions, tolerance: number): void => {
  for (let index = 0; index < run.segments.length; index++) {
    const segment = run.segments[index]!;
    const capStart = !run.closed && index === 0 && options.cap === 'square' ? -segment.width / 2 : 0;
    const capEnd = !run.closed && index === run.segments.length - 1 && options.cap === 'square' ? segment.width / 2 : 0;
    const from = { x: segment.from.x + segment.direction.x * capStart, y: segment.from.y + segment.direction.y * capStart };
    const to = { x: segment.to.x + segment.direction.x * capEnd, y: segment.to.y + segment.direction.y * capEnd };
    const indices = [
      offset(from, segment.direction, segment.width / 2),
      offset(from, segment.direction, -segment.width / 2),
      offset(to, segment.direction, -segment.width / 2),
      offset(to, segment.direction, segment.width / 2),
    ].map(point => addVertex(builder, point));
    addTriangle(builder, indices[0]!, indices[1]!, indices[2]!);
    addTriangle(builder, indices[0]!, indices[2]!, indices[3]!);
  }

  for (let index = run.closed ? 0 : 1; index < run.points.length - (run.closed ? 0 : 1); index++) {
    const point = run.points[index]!;
    const previous = run.segments[(index + run.segments.length - 1) % run.segments.length]!;
    const next = run.segments[index % run.segments.length]!;
    const turn = cross(previous.direction, next.direction);

    if (Math.abs(turn) <= Number.EPSILON * 16) {
      if (options.join === 'round' && previous.direction.x * next.direction.x + previous.direction.y * next.direction.y < 0) {
        const cap = roundCap(point, previous, 0.5, true, tolerance);
        addFan(builder, cap.center, cap.points);
      }

      continue;
    }

    const side = turn > 0 ? -0.5 : 0.5;
    const boundary = sideJoin(point, previous, next, side, options, tolerance);
    const from = offset(point, previous.direction, previous.width * side);
    const to = offset(point, next.direction, next.width * side);
    addFan(builder, point, cleanRing([from, ...boundary, to]));
  }
};

const dashRuns = (run: StrokeRun, options: NormalizedGraphicsStrokeOptions): StrokeRun[] => {
  const pattern = options.dash;

  if (pattern.every((length, index) => index % 2 === 0 || length === 0)) {
    return [run];
  }

  const ends: number[] = [];
  let length = 0;

  for (const segment of run.segments) {
    length += segment.length;
    ends.push(length);
  }

  if (!Number.isFinite(length)) {
    throw new RangeError('Graphics stroke path length must be finite.');
  }

  const period = pattern.reduce((sum, value) => sum + value, 0);
  const remainder = options.dashOffset % period;
  const intervals: Array<{ start: number; end: number }> = [];
  const firstCycle = remainder < 0 ? -1 : 0;
  const lastCycle = Math.floor((length + remainder) / period);
  const cycles = lastCycle - firstCycle + 1;

  if (!Number.isFinite(cycles) || cycles > maxVertices) {
    throw new RangeError('Graphics stroke dash detail exceeds the mesh vertex limit.');
  }

  let steps = 0;

  for (let cycle = firstCycle; cycle <= lastCycle; cycle++) {
    let position = cycle * period - remainder;

    for (let index = 0; index < pattern.length; index++) {
      const size = pattern[index]!;
      const next = position + size;

      if (++steps > maxVertices * 2) {
        throw new RangeError('Graphics stroke dash detail exceeds the mesh vertex limit.');
      }

      if (index % 2 === 0 && position <= length && (next > 0 || (size === 0 && next === 0))) {
        const start = Math.max(0, position);
        const end = Math.min(length, next);
        const previous = intervals[intervals.length - 1];

        if (previous && start <= previous.end) {
          previous.end = Math.max(previous.end, end);
        } else {
          intervals.push({ start, end });
        }
      }

      position = next;
    }
  }

  const slice = (start: number, end: number): StrokeRun => {
    let low = 0;
    let high = ends.length;

    while (low < high) {
      const middle = (low + high) >>> 1;

      if (ends[middle]! <= start) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }

    const first = Math.min(low, run.segments.length - 1);
    const source = run.segments[first];

    if (!source) {
      return run;
    }

    const pointAt = (segment: Segment, distance: number): Point => {
      if (distance === 0) {
        return segment.from;
      }

      return distance === segment.length
        ? segment.to
        : { x: segment.from.x + segment.direction.x * distance, y: segment.from.y + segment.direction.y * distance };
    };

    const point = start === length ? source.to : pointAt(source, start - (ends[first - 1] ?? 0));
    const segments: Segment[] = [];

    for (let index = first; index < run.segments.length && (ends[index - 1] ?? 0) < end; index++) {
      const segment = run.segments[index]!;
      const base = ends[index - 1] ?? 0;
      const from = start <= base ? segment.from : pointAt(segment, start - base);
      const to = end >= ends[index]! ? segment.to : pointAt(segment, end - base);

      if (!samePoint(from, to)) {
        segments.push(makeSegment(from, to, segment.width));
      }
    }

    return makeRun(segments, false, point, source.width, source.direction);
  };

  if (run.closed && intervals.length === 1 && intervals[0]!.start === 0 && intervals[0]!.end === length) {
    return [run];
  }

  const runs = intervals.map(interval => slice(interval.start, interval.end));

  if (run.closed && intervals.length > 1 && intervals[0]!.start === 0 && intervals[intervals.length - 1]!.end === length) {
    const first = runs.shift()!;
    const last = runs.pop()!;
    runs.unshift(makeRun([...last.segments, ...first.segments], false, first.points[0]!, first.dotWidth, first.dotDirection));
  }

  return runs;
};

/**
 * Tessellate in the caller's selected metric. Widths and dash lengths share that metric;
 * segmentWidths overrides each original segment's width, including the closing edge.
 * Duplicate zero-length edges are ignored. Closure is explicit, never inferred.
 * Noncenter alignment rejects open, nonsimple, collapsed, or intersecting offsets.
 * Center-aligned self-intersections use overlapping components and can accumulate alpha.
 * @internal
 */
export const buildStyledGraphicsStroke = (
  points: readonly number[],
  width: number,
  closed: boolean,
  options: NormalizedGraphicsStrokeOptions,
  tolerance = 0.25,
  segmentWidths?: readonly number[],
): MeshGeometryData | null => {
  if (!Number.isFinite(tolerance) || tolerance <= 0) {
    throw new RangeError('Graphics stroke tolerance must be positive and finite.');
  }

  const path = cleanPath(points, width, closed, segmentWidths);
  const winding = Math.sign(signedArea(path.points));

  if (options.alignment !== 'center' && (!closed || !simpleRing(path.points))) {
    throw new RangeError('Graphics stroke inside/outside alignment requires a closed simple contour.');
  }

  if (points.length === 0 || (path.segments.every(segment => segment.width === 0) && path.dotWidth === 0)) {
    return null;
  }

  const fraction = leftFraction(options.alignment, winding);
  const builder: MeshBuilder = { vertices: [], indices: [] };

  for (const run of dashRuns(path, options)) {
    if (run.segments.length === 0) {
      emitDot(builder, run.points[0]!, run.dotWidth, run.dotDirection, fraction, options, tolerance, path.points);

      continue;
    }

    const joins = makeJoins(run, fraction, options, tolerance);

    if (safeStrip(run, joins, fraction, options, tolerance, path.points)) {
      emitStrip(builder, run, joins);
    } else if (options.alignment === 'center') {
      emitOverlappingCenter(builder, run, options, tolerance);
    } else {
      throw new RangeError('Graphics stroke inside/outside offset intersects or collapses; reduce the width or simplify the contour.');
    }

    if (!run.closed && options.cap === 'round') {
      const start = roundCap(run.points[0]!, run.segments[0]!, fraction, false, tolerance);
      const end = roundCap(run.points[run.points.length - 1]!, run.segments[run.segments.length - 1]!, fraction, true, tolerance);
      addFan(builder, start.center, start.points);
      addFan(builder, end.center, end.points);
    }
  }

  return builder.indices.length === 0
    ? null
    : { vertices: new Float32Array(builder.vertices), indices: new Uint16Array(builder.indices), points: [...points] };
};
