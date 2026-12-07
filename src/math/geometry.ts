import { assert, invariant } from '#core/dev';

import { triangulate } from './triangulate';
import { TAU } from './utils';
import { Vector } from './Vector';

// WebGL2 reserves index 65535 for primitive restart, leaving vertex indices 0..65534.
const maxMeshVertices = 65535;

/**
 * Raw mesh data produced by geometry builders. `vertices` is a flat `Float32Array`
 * of `(x, y)` pairs, `indices` is a triangle list for indexed rendering, and
 * `points` is the original outline/perimeter path as a flat number array.
 */
export interface MeshGeometryData {
  readonly vertices: Float32Array;
  readonly indices: Uint16Array;
  readonly points: number[];
}

/**
 * Build a single straight line segment as a triangle-list mesh with the given
 * pixel `width`. Returns {@link MeshGeometryData} with 4 vertices and 2
 * triangles.
 */
export const buildLine = (startX: number, startY: number, endX: number, endY: number, width: number): MeshGeometryData => {
  const points = [startX, startY, endX, endY];
  const distance = width / 2;
  const perpA = new Vector(startX - endX, startY - endY).perp().normalize().multiply(distance);
  const perpB = new Vector(endX - startX, endY - startY).perp().normalize().multiply(distance);

  const vertices = new Float32Array([
    startX - perpA.x,
    startY - perpA.y, // 0: start-left
    startX + perpA.x,
    startY + perpA.y, // 1: start-right
    endX - perpB.x,
    endY - perpB.y, // 2: end-left
    endX + perpB.x,
    endY + perpB.y, // 3: end-right
  ]);

  perpA.destroy();
  perpB.destroy();

  const indices = new Uint16Array([0, 1, 2, 0, 2, 3]);

  return { vertices, indices, points };
};

/**
 * Build a multi-point polyline as a triangle-list mesh. `points` must contain
 * at least two `(x, y)` pairs (minimum 4 values). When the first and last
 * points coincide the path is treated as closed and an interpolated midpoint
 * is inserted to avoid degenerate geometry.
 *
 * Uses miter joints at each interior vertex; joints exceeding 14× lineWidth
 * are bevelled to avoid extremely long spikes.
 * Consecutive duplicate points are ignored; a single distinct point produces
 * an empty mesh. The returned outline remains the original input.
 * Throws when the generated strip exceeds 65535 vertices.
 */
export const buildPath = (points: number[], width: number): MeshGeometryData => {
  if (points.length < 4) {
    throw new Error('At least two X/Y pairs are required to build a line.');
  }

  // A trailing unpaired coordinate is read as the second half of a point that
  // does not exist, which turns the last segment into NaN vertices - geometry
  // that neither throws nor draws.
  assert(points.length % 2 === 0, 'buildPath: points must hold (x, y) pairs, so its length must be even.');

  const outlinePoints = points;
  let distinct: number[] | undefined;

  for (let i = 2; i < points.length; i += 2) {
    if (points[i] === points[i - 2] && points[i + 1] === points[i - 1]) {
      distinct ??= points.slice(0, i);
    } else {
      distinct?.push(points[i]!, points[i + 1]!);
    }
  }

  points = distinct ?? points;

  if (points.length < 4) {
    return { vertices: new Float32Array(), indices: new Uint16Array(), points: outlinePoints };
  }

  const lineWidth = width / 2;
  const firstPoint = new Vector(points[0], points[1]);
  const lastPoint = new Vector(points[points.length - 2], points[points.length - 1]);

  if (firstPoint.x === lastPoint.x && firstPoint.y === lastPoint.y) {
    points = [...points];

    points.pop();
    points.pop();

    // After two pops the length is still >= 2 (entry guaranteed length >= 4).
    const [lastX = 0, lastY = 0] = [points[points.length - 2], points[points.length - 1]];

    lastPoint.set(lastX, lastY);

    const midPointX = lastPoint.x + (firstPoint.x - lastPoint.x) * 0.5;
    const midPointY = lastPoint.y + (firstPoint.y - lastPoint.y) * 0.5;

    points.unshift(midPointX, midPointY);
    points.push(midPointX, midPointY);
  }

  firstPoint.destroy();
  lastPoint.destroy();

  const length = points.length / 2;
  const stripVertices: number[] = [];

  // Path has at least two (x, y) pairs here (closed paths get a midpoint inserted),
  // so indices 0..3 are always populated.
  let p1x = points[0]!;
  let p1y = points[1]!;
  let p2x = points[2]!;
  let p2y = points[3]!;
  let p3x: number;
  let p3y: number;

  let perpx = -(p1y - p2y);
  let perpy = p1x - p2x;
  let perp2x: number;
  let perp2y: number;
  let perp3x: number;
  let perp3y: number;

  let dist = Math.sqrt(perpx * perpx + perpy * perpy);

  perpx /= dist;
  perpy /= dist;
  perpx *= lineWidth;
  perpy *= lineWidth;

  stripVertices.push(p1x - perpx, p1y - perpy);
  stripVertices.push(p1x + perpx, p1y + perpy);

  for (let i = 1; i < length - 1; i++) {
    // i in [1, length-2] => all three index triples (i-1, i, i+1) are in-bounds.
    p1x = points[(i - 1) * 2]!;
    p1y = points[(i - 1) * 2 + 1]!;

    p2x = points[i * 2]!;
    p2y = points[i * 2 + 1]!;

    p3x = points[(i + 1) * 2]!;
    p3y = points[(i + 1) * 2 + 1]!;

    perpx = -(p1y - p2y);
    perpy = p1x - p2x;

    dist = Math.sqrt(perpx * perpx + perpy * perpy);

    perpx /= dist;
    perpy /= dist;
    perpx *= lineWidth;
    perpy *= lineWidth;

    perp2x = -(p2y - p3y);
    perp2y = p2x - p3x;

    dist = Math.sqrt(perp2x * perp2x + perp2y * perp2y);

    perp2x /= dist;
    perp2y /= dist;
    perp2x *= lineWidth;
    perp2y *= lineWidth;

    const a1 = -perpy + p1y - (-perpy + p2y);
    const b1 = -perpx + p2x - (-perpx + p1x);
    const c1 = (-perpx + p1x) * (-perpy + p2y) - (-perpx + p2x) * (-perpy + p1y);
    const a2 = -perp2y + p3y - (-perp2y + p2y);
    const b2 = -perp2x + p2x - (-perp2x + p3x);
    const c2 = (-perp2x + p3x) * (-perp2y + p2y) - (-perp2x + p2x) * (-perp2y + p3y);

    const denom = a1 * b2 - a2 * b1;

    if (Math.abs(denom) < 0.1) {
      stripVertices.push(p2x - perpx, p2y - perpy);
      stripVertices.push(p2x + perpx, p2y + perpy);

      continue;
    }

    const px = (b1 * c2 - b2 * c1) / denom;
    const py = (a2 * c1 - a1 * c2) / denom;
    const pdist = (px - p2x) * (px - p2x) + (py - p2y) * (py - p2y);

    if (pdist > 196 * lineWidth * lineWidth) {
      perp3x = perpx - perp2x;
      perp3y = perpy - perp2y;

      dist = Math.sqrt(perp3x * perp3x + perp3y * perp3y);

      perp3x /= dist;
      perp3y /= dist;
      perp3x *= lineWidth;
      perp3y *= lineWidth;

      stripVertices.push(p2x - perp3x, p2y - perp3y);
      stripVertices.push(p2x + perp3x, p2y + perp3y);
      stripVertices.push(p2x - perp3x, p2y - perp3y);
    } else {
      stripVertices.push(px, py);
      stripVertices.push(p2x - (px - p2x), p2y - (py - p2y));
    }
  }

  // length >= 2 (see entry guard), so the last two vertices are populated.
  p1x = points[(length - 2) * 2]!;
  p1y = points[(length - 2) * 2 + 1]!;

  p2x = points[(length - 1) * 2]!;
  p2y = points[(length - 1) * 2 + 1]!;

  perpx = -(p1y - p2y);
  perpy = p1x - p2x;

  dist = Math.sqrt(perpx * perpx + perpy * perpy);

  perpx /= dist;
  perpy /= dist;
  perpx *= lineWidth;
  perpy *= lineWidth;

  stripVertices.push(p2x - perpx, p2y - perpy);
  stripVertices.push(p2x + perpx, p2y + perpy);

  // Convert strip-style vertex sequence to triangle-list indices.
  // For N strip vertices (N = stripVertices.length / 2), each i in [0, N-3]
  // produces a triangle. Even i: (i, i+1, i+2). Odd i: (i+1, i, i+2).
  // This preserves the same winding the original triangle-strip pipeline saw.
  const stripVertexCount = stripVertices.length / 2;
  invariant(stripVertexCount <= maxMeshVertices, 'buildPath: at most 65535 vertices fit in the 16-bit index buffer.');
  const vertices = new Float32Array(stripVertices);
  const triangleCount = stripVertexCount >= 3 ? stripVertexCount - 2 : 0;
  const indices = new Uint16Array(triangleCount * 3);

  for (let i = 0; i < triangleCount; i++) {
    const base = i * 3;

    if ((i & 1) === 0) {
      indices[base] = i;
      indices[base + 1] = i + 1;
      indices[base + 2] = i + 2;
    } else {
      indices[base] = i + 1;
      indices[base + 1] = i;
      indices[base + 2] = i + 2;
    }
  }

  return { vertices, indices, points: outlinePoints };
};

interface CircleFillTemplate {
  readonly directions: Float64Array;
  readonly indices: Uint16Array;
}

const maxCachedCircleSegments = 128;
const circleFillTemplates: CircleFillTemplate[] = [];

const buildCircleIndices = (length: number): Uint16Array => {
  const indices = new Uint16Array(length * 3);

  for (let i = 0; i < length; i++) {
    const base = i * 3;

    indices[base + 1] = i + 1;
    indices[base + 2] = i + 2 > length ? 1 : i + 2;
  }

  return indices;
};

const buildCircleFillTemplate = (length: number): CircleFillTemplate => {
  const directions = new Float64Array(length * 2);
  const segment = (Math.PI * 2) / length;

  for (let i = 0; i < length; i++) {
    directions[i * 2] = Math.sin(segment * i);
    directions[i * 2 + 1] = Math.cos(segment * i);
  }

  return { directions, indices: buildCircleIndices(length) };
};

const buildCircleGeometry = (centerX: number, centerY: number, radius: number, includeOutline: boolean): MeshGeometryData => {
  const estimate = Math.floor(15 * Math.sqrt(radius + radius));
  const length = radius > 0 ? Math.max(3, estimate) : estimate;
  const points: number[] = [];

  // 1 center vertex + N perimeter vertices.
  const vertices = new Float32Array((length + 1) * 2);

  vertices[0] = centerX;
  vertices[1] = centerY;

  if (!includeOutline && length >= 3 && length <= maxCachedCircleSegments) {
    const { directions, indices } = (circleFillTemplates[length] ??= buildCircleFillTemplate(length));

    for (let offset = 0; offset < directions.length; offset += 2) {
      vertices[offset + 2] = centerX + directions[offset]! * radius;
      vertices[offset + 3] = centerY + directions[offset + 1]! * radius;
    }

    return { vertices, indices: new Uint16Array(indices), points };
  }

  const segment = (Math.PI * 2) / length;

  for (let i = 0; i < length; i++) {
    const segmentX = centerX + Math.sin(segment * i) * radius;
    const segmentY = centerY + Math.cos(segment * i) * radius;

    if (includeOutline) {
      points.push(segmentX, segmentY);
    }

    const offset = (i + 1) * 2;

    vertices[offset] = segmentX;
    vertices[offset + 1] = segmentY;
  }

  return { vertices, indices: buildCircleIndices(length), points };
};

/**
 * Build a filled circle as a triangle-list mesh. Vertex count scales with
 * `radius` (approximately `15√(2r)` segments) so small circles use fewer
 * triangles than large ones.
 */
export const buildCircle = (centerX: number, centerY: number, radius: number): MeshGeometryData =>
  buildCircleGeometry(centerX, centerY, radius, true);

/** @internal */
export const buildCircleFill = (centerX: number, centerY: number, radius: number): MeshGeometryData =>
  buildCircleGeometry(centerX, centerY, radius, false);

/**
 * Build a filled axis-aligned ellipse as a triangle-list mesh. Segment count
 * scales with the sum of the two radii so elongated ellipses remain smooth.
 */
export const buildEllipse = (centerX: number, centerY: number, radiusX: number, radiusY: number): MeshGeometryData => {
  const estimate = Math.floor(15 * Math.sqrt(radiusX + radiusY));
  const length = radiusX > 0 && radiusY > 0 ? Math.max(3, estimate) : estimate;
  const segment = (Math.PI * 2) / length;
  const points: number[] = [];

  const vertices = new Float32Array((length + 1) * 2);

  vertices[0] = centerX;
  vertices[1] = centerY;

  for (let i = 0; i < length; i++) {
    const segmentX = centerX + Math.sin(segment * i) * radiusX;
    const segmentY = centerY + Math.cos(segment * i) * radiusY;

    points.push(segmentX, segmentY);

    const offset = (i + 1) * 2;

    vertices[offset] = segmentX;
    vertices[offset + 1] = segmentY;
  }

  const indices = new Uint16Array(length * 3);

  for (let i = 0; i < length; i++) {
    const base = i * 3;

    indices[base] = 0;
    indices[base + 1] = i + 1;
    indices[base + 2] = i + 2 > length ? 1 : i + 2;
  }

  return { vertices, indices, points };
};

/**
 * Build a filled simple (non-self-intersecting) polygon as a triangle-list
 * mesh via ear-clipping triangulation. `points` must contain at least three
 * `(x, y)` pairs (minimum 6 values) and at most 65535 vertices; throws otherwise.
 */
export const buildPolygon = (points: number[]): MeshGeometryData => {
  if (points.length < 6) {
    throw new Error('At least three X/Y pairs are required to build a polygon.');
  }

  const length = points.length / 2;
  invariant(length <= maxMeshVertices, 'buildPolygon: at most 65535 vertices fit in the 16-bit index buffer.');
  const triangles = triangulate(points);
  const vertices = new Float32Array(points.length);

  for (let i = 0; i < length; i++) {
    // i in [0, length-1] and length = points.length / 2, so both reads are in-bounds.
    vertices[i * 2] = points[i * 2]!;
    vertices[i * 2 + 1] = points[i * 2 + 1]!;
  }

  const indices = new Uint16Array(triangles);

  return { vertices, indices, points };
};

/**
 * Build a filled axis-aligned rectangle as a triangle-list mesh. Produces
 * exactly 4 vertices and 2 triangles regardless of dimensions.
 */
export const buildRectangle = (x: number, y: number, width: number, height: number): MeshGeometryData => {
  // 4 vertices: TL, TR, BL, BR. Triangles [0, 1, 2,  1, 3, 2] (clockwise).
  const vertices = new Float32Array([
    x,
    y, // 0 TL
    x + width,
    y, // 1 TR
    x,
    y + height, // 2 BL
    x + width,
    y + height, // 3 BR
  ]);
  const indices = new Uint16Array([0, 1, 2, 1, 3, 2]);
  // Outline points walk the perimeter (TL -> TR -> BR -> BL).
  const points = [x, y, x + width, y, x + width, y + height, x, y + height];

  return { vertices, indices, points };
};

/**
 * Build a filled axis-aligned rounded rectangle as a triangle-list mesh. The
 * corner `radius` is clamped to half the smaller side; a clamped radius of `0`
 * falls back to {@link buildRectangle}. Each corner is a quarter-circle arc
 * whose segment count scales with the radius (like {@link buildCircle}), and
 * the shape is fan-triangulated from its center. The returned `points` form a
 * closed outline (the first point is repeated) so stroking yields a seamless
 * border.
 */
export const buildRoundedRectangle = (x: number, y: number, width: number, height: number, radius: number): MeshGeometryData => {
  const r = Math.min(Math.abs(radius), width / 2, height / 2);

  if (r <= 0) {
    return buildRectangle(x, y, width, height);
  }

  // Segments per 90° corner, scaled like buildCircle's full-circle count.
  const cornerSegments = Math.max(1, Math.floor((15 * Math.sqrt(r + r)) / 4));
  const step = Math.PI / 2 / cornerSegments;

  // Arc center + start angle per corner, clockwise (y-down): TL, TR, BR, BL.
  const corners = [
    [x + r, y + r, Math.PI], // top-left:     180° -> 270°
    [x + width - r, y + r, Math.PI * 1.5], // top-right:    270° -> 360°
    [x + width - r, y + height - r, 0], // bottom-right:   0° ->  90°
    [x + r, y + height - r, Math.PI * 0.5], // bottom-left:  90° -> 180°
  ];

  const perimeter: number[] = [];

  // Each corner is a fixed [centerX, centerY, startAngle] triple; the defaults
  // never trigger but satisfy the indexed-access checker.
  for (const [centerX = 0, centerY = 0, startAngle = 0] of corners) {
    for (let i = 0; i <= cornerSegments; i++) {
      const angle = startAngle + step * i;
      const px = centerX + Math.cos(angle) * r;
      const py = centerY + Math.sin(angle) * r;
      const last = perimeter.length;

      // Skip a point coincident with the previous one (a side of zero straight
      // length, i.e. radius == half-side, makes adjacent arcs meet).
      if (last >= 2 && Math.abs(perimeter[last - 2]! - px) < 1e-4 && Math.abs(perimeter[last - 1]! - py) < 1e-4) {
        continue;
      }

      perimeter.push(px, py);
    }
  }

  const perimeterCount = perimeter.length / 2;
  const vertices = new Float32Array((perimeterCount + 1) * 2);

  // 1 center vertex + N perimeter vertices.
  vertices[0] = x + width / 2;
  vertices[1] = y + height / 2;

  for (let i = 0; i < perimeterCount; i++) {
    const offset = (i + 1) * 2;

    // i in [0, perimeterCount-1] and perimeterCount = perimeter.length / 2.
    vertices[offset] = perimeter[i * 2]!;
    vertices[offset + 1] = perimeter[i * 2 + 1]!;
  }

  const indices = new Uint16Array(perimeterCount * 3);

  for (let i = 0; i < perimeterCount; i++) {
    const base = i * 3;

    indices[base] = 0;
    indices[base + 1] = i + 1;
    indices[base + 2] = i + 2 > perimeterCount ? 1 : i + 2;
  }

  // Closed outline (repeat the first point) so the stroke pass seals the border.
  // r > 0 here, so the corner arcs always emit at least one (x, y) pair.
  const points = [...perimeter, perimeter[0]!, perimeter[1]!];

  return { vertices, indices, points };
};

/**
 * Build a filled star polygon as a triangle-list mesh. `points` is the number
 * of outer tips (e.g. `5` for a five-pointed star). `innerRadius` defaults to
 * half of `radius`. `rotation` offsets the first tip angle in radians.
 */
export const buildStar = (
  centerX: number,
  centerY: number,
  points: number,
  radius: number,
  innerRadius: number = radius / 2,
  rotation = 0,
): MeshGeometryData => {
  const startAngle = Math.PI / -2 + rotation;
  const length = points * 2;
  const delta = TAU / length;
  const path: number[] = [];

  for (let i = 0; i < length; i++) {
    const angle = startAngle + i * delta;
    const rad = i % 2 ? innerRadius : radius;

    path.push(centerX + rad * Math.cos(angle), centerY + rad * Math.sin(angle));
  }

  return buildPolygon(path);
};

/**
 * CPU mesh-geometry builders, grouped as a namespace so the public API carries
 * no loose `build*` functions. Named `MeshBuilder` (not `Geometry`) to avoid
 * clashing with the rendering `Geometry` class. The underlying functions stay
 * module exports for internal use; only this facade is in the public barrel.
 */
export const MeshBuilder = {
  line: buildLine,
  path: buildPath,
  circle: buildCircle,
  ellipse: buildEllipse,
  polygon: buildPolygon,
  rectangle: buildRectangle,
  roundedRectangle: buildRoundedRectangle,
  star: buildStar,
} as const;
