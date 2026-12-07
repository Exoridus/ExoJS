import { buildRectangle, type MeshGeometryData } from '#math/geometry';
import { TAU } from '#math/utils';

/** Renderer-only geometry factories leave the public math builders unchanged. @internal */
export type GraphicsGeometryFactory = (tolerance: number) => MeshGeometryData | null;

/** Fixed logical bounds, independent of the selected rendering detail. @internal */
export interface GraphicsGeometryBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Curve endpoint directions keep butt caps independent of chord length. @internal */
export interface GraphicsStrokeTangents {
  readonly startTangentX: number;
  readonly startTangentY: number;
  readonly endTangentX: number;
  readonly endTangentY: number;
}

// Leaves room for the duplicated endpoint and bevel vertices of a stroke.
const maxOutlinePoints = 16380;

/** Largest singular value of Exo's row-major 2D affine linear part. @internal */
export const graphicsPixelScale = (a: number, b: number, c: number, d: number): number => {
  const magnitude = Math.max(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d));

  if (magnitude === 0 || !Number.isFinite(magnitude)) {
    return magnitude;
  }

  a /= magnitude;
  b /= magnitude;
  c /= magnitude;
  d /= magnitude;

  return (magnitude * (Math.hypot(a + d, c - b) + Math.hypot(a - d, c + b))) / 2;
};

/** Quantize conservatively; release a level only below half its entry scale. @internal */
export const graphicsDetailScale = (scale: number, previous: number): number => {
  if (!(scale > 0) || !Number.isFinite(scale)) {
    return previous > 0 ? previous : 1;
  }

  if (scale <= previous && scale > previous / 4) {
    return previous;
  }

  return 2 ** Math.min(1023, Math.ceil(Math.log2(scale)));
};

/**
 * The secant bound includes miter expansion on the outside of a thick stroke.
 * asin avoids cancellation when a very small local shape is magnified.
 * @internal
 */
export const graphicsArcSegments = (radius: number, sweep: number, tolerance: number, strokeWidth = 0): number => {
  const extent = Math.abs(radius) + Math.abs(strokeWidth) / 2;
  const limit = tolerance > 0 ? tolerance : 0.25;
  const step = extent <= limit ? Math.PI / 2 : 4 * Math.asin(Math.sqrt(limit / (2 * (extent + limit))));

  return Math.min(maxOutlinePoints, Math.max(1, Math.ceil(Math.abs(sweep) / step)));
};

/** @internal */
export const buildGraphicsEllipse = (
  x: number,
  y: number,
  radiusX: number,
  radiusY: number,
  tolerance: number,
  strokeWidth = 0,
): MeshGeometryData => buildGraphicsFan(graphicsEllipsePoints(x, y, radiusX, radiusY, tolerance, strokeWidth), x, y);

/** @internal */
export const graphicsEllipsePoints = (
  x: number,
  y: number,
  radiusX: number,
  radiusY: number,
  tolerance: number,
  strokeWidth = 0,
): number[] => {
  const radius = Math.max(radiusX, radiusY);
  const points: number[] = [];

  if (strokeWidth === 0 || radiusX === radiusY) {
    const count = Math.min(maxOutlinePoints, 4 * Math.ceil(graphicsArcSegments(radius, TAU, tolerance, strokeWidth) / 4));

    for (let index = 0; index < count; index++) {
      const angle = (index * TAU) / count;
      points.push(x + Math.cos(angle) * radiusX, y + Math.sin(angle) * radiusY);
    }

    return points;
  }

  const limit = tolerance > 0 ? tolerance : 0.25;

  const append = (start: number, end: number, depth: number): void => {
    const cosStart = Math.cos(start);
    const sinStart = Math.sin(start);
    const cosEnd = Math.cos(end);
    const sinEnd = Math.sin(end);
    const dx = (cosEnd - cosStart) * radiusX;
    const dy = (sinEnd - sinStart) * radiusY;
    const sagitta = 2 * radius * Math.sin((end - start) / 4) ** 2;

    if (
      depth >= 24 ||
      points.length / 2 >= maxOutlinePoints - 128 ||
      (sagitta <= limit / 2 &&
        graphicsStrokeTangentFits(dx, dy, -sinStart * radiusX, cosStart * radiusY, limit, strokeWidth) &&
        graphicsStrokeTangentFits(dx, dy, -sinEnd * radiusX, cosEnd * radiusY, limit, strokeWidth))
    ) {
      points.push(x + cosEnd * radiusX, y + sinEnd * radiusY);

      return;
    }

    const middle = (start + end) / 2;
    append(start, middle, depth + 1);
    append(middle, end, depth + 1);
  };

  points.push(x + radiusX, y);

  for (let quadrant = 0; quadrant < 4; quadrant++) {
    append((quadrant * Math.PI) / 2, ((quadrant + 1) * Math.PI) / 2, 0);
  }

  points.length -= 2;

  return points;
};

/** A tangent cone also bounds the extra miter reach between adjacent chords. @internal */
export const graphicsStrokeTangentFits = (
  dx: number,
  dy: number,
  edgeX: number,
  edgeY: number,
  tolerance: number,
  strokeWidth: number,
): boolean => {
  if (strokeWidth === 0 || (edgeX === 0 && edgeY === 0)) {
    return true;
  }

  const lengths = Math.hypot(dx, dy) * Math.hypot(edgeX, edgeY);
  const cosine = lengths === 0 ? 0 : (dx * edgeX + dy * edgeY) / lengths;

  return cosine >= Math.max(Math.SQRT1_2, strokeWidth / (strokeWidth + tolerance));
};

/** @internal */
export const buildGraphicsRoundedRectangle = (
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
  tolerance: number,
  strokeWidth = 0,
): MeshGeometryData => {
  const r = Math.min(Math.abs(radius), width / 2, height / 2);

  if (!(r > 0)) {
    return buildRectangle(x, y, width, height);
  }

  const count = Math.min(maxOutlinePoints / 4 - 1, graphicsArcSegments(r, Math.PI / 2, tolerance, strokeWidth));
  const points: number[] = [];
  const epsilon = Math.max(Math.abs(x), Math.abs(y), Math.abs(width), Math.abs(height)) * Number.EPSILON * 8;

  for (let corner = 0; corner < 4; corner++) {
    const centerX = corner === 0 || corner === 3 ? x + r : x + width - r;
    const centerY = corner < 2 ? y + r : y + height - r;
    const start = Math.PI + (corner * Math.PI) / 2;

    for (let index = 0; index <= count; index++) {
      const angle = start + (index * Math.PI) / (count * 2);
      const px = centerX + Math.cos(angle) * r;
      const py = centerY + Math.sin(angle) * r;
      const last = points.length;

      if (last === 0 || Math.abs(points[last - 2]! - px) > epsilon || Math.abs(points[last - 1]! - py) > epsilon) {
        points.push(px, py);
      }
    }
  }

  return buildGraphicsFan(points, x + width / 2, y + height / 2);
};

/** @internal */
export const buildGraphicsStroke = (
  points: readonly number[],
  width: number,
  closed = false,
  tangents?: GraphicsStrokeTangents,
): MeshGeometryData | null => {
  if (points.length < 4) {
    return null;
  }

  const outline: number[] = [];

  for (let index = 0; index < points.length; index += 2) {
    if (outline.length === 0 || points[index] !== outline[outline.length - 2] || points[index + 1] !== outline[outline.length - 1]) {
      outline.push(points[index]!, points[index + 1]!);
    }
  }

  if (outline.length < 4) {
    return null;
  }

  if (outline[0] === outline[outline.length - 2] && outline[1] === outline[outline.length - 1]) {
    outline.length -= 2;
    closed = true;
  }

  const count = outline.length / 2;
  const halfWidth = width / 2;
  const normals: number[] = [];
  const vertices: number[] = [];

  for (let index = 0; index < (closed ? count : count - 1); index++) {
    const next = (index + 1) % count;
    const dx = outline[next * 2]! - outline[index * 2]!;
    const dy = outline[next * 2 + 1]! - outline[index * 2 + 1]!;
    const length = Math.hypot(dx, dy);
    normals.push(-dy / length, dx / length);
  }

  for (let index = 0; index < (closed ? count + 1 : count); index++) {
    const point = index % count;
    const x = outline[point * 2]!;
    const y = outline[point * 2 + 1]!;
    const previous = closed ? (point + count - 1) % count : Math.max(0, point - 1);
    const next = closed ? point : Math.min(count - 2, point);
    let previousX = normals[previous * 2]!;
    let previousY = normals[previous * 2 + 1]!;
    let nextX = normals[next * 2]!;
    let nextY = normals[next * 2 + 1]!;

    if (!closed && tangents !== undefined && (point === 0 || point === count - 1)) {
      const tx = point === 0 ? tangents.startTangentX : tangents.endTangentX;
      const ty = point === 0 ? tangents.startTangentY : tangents.endTangentY;
      const length = Math.hypot(tx, ty);

      if (length > 0) {
        previousX = nextX = -ty / length;
        previousY = nextY = tx / length;
      }
    }

    const denominator = 1 + previousX * nextX + previousY * nextY;
    let offsetX = previousX * halfWidth;
    let offsetY = previousY * halfWidth;
    let bevel = false;

    if (denominator > 1e-12) {
      offsetX = ((previousX + nextX) * halfWidth) / denominator;
      offsetY = ((previousY + nextY) * halfWidth) / denominator;

      if (Math.hypot(offsetX, offsetY) > Math.abs(halfWidth) * 14) {
        const length = Math.hypot(previousX - nextX, previousY - nextY);
        offsetX = ((previousX - nextX) * halfWidth) / length;
        offsetY = ((previousY - nextY) * halfWidth) / length;
        bevel = true;
      }
    }

    vertices.push(x - offsetX, y - offsetY, x + offsetX, y + offsetY);

    if (bevel) {
      vertices.push(x - offsetX, y - offsetY);
    }
  }

  const vertexCount = vertices.length / 2;

  if (vertexCount > 65535) {
    throw new Error('Graphics stroke exceeds the 16-bit vertex limit.');
  }

  const indices = new Uint16Array(Math.max(0, vertexCount - 2) * 3);

  for (let index = 0; index < vertexCount - 2; index++) {
    indices[index * 3] = index + (index & 1);
    indices[index * 3 + 1] = index + 1 - (index & 1);
    indices[index * 3 + 2] = index + 2;
  }

  return indices.length > 0 ? { vertices: new Float32Array(vertices), indices, points: outline } : null;
};

/** @internal */
export const graphicsGeometryBounds = (vertices: Float32Array): GraphicsGeometryBounds => {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (let index = 0; index < vertices.length; index += 2) {
    minX = Math.min(minX, vertices[index]!);
    minY = Math.min(minY, vertices[index + 1]!);
    maxX = Math.max(maxX, vertices[index]!);
    maxY = Math.max(maxY, vertices[index + 1]!);
  }

  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
};

/** @internal */
export const graphicsBoundsUvs = (
  vertices: Float32Array,
  bounds: GraphicsGeometryBounds = graphicsGeometryBounds(vertices),
): Float32Array => {
  const invX = bounds.width > 0 ? 1 / bounds.width : 0;
  const invY = bounds.height > 0 ? 1 / bounds.height : 0;
  const uvs = new Float32Array(vertices.length);

  for (let index = 0; index < vertices.length; index += 2) {
    uvs[index] = (vertices[index]! - bounds.x) * invX;
    uvs[index + 1] = (vertices[index + 1]! - bounds.y) * invY;
  }

  return uvs;
};

const buildGraphicsFan = (points: number[], x: number, y: number): MeshGeometryData => {
  const count = points.length / 2;
  const vertices = new Float32Array((count + 1) * 2);
  const indices = new Uint16Array(count * 3);

  vertices[0] = x;
  vertices[1] = y;
  vertices.set(points, 2);

  for (let index = 0; index < count; index++) {
    indices[index * 3] = 0;
    indices[index * 3 + 1] = index + 1;
    indices[index * 3 + 2] = index + 1 < count ? index + 2 : 1;
  }

  return { vertices, indices, points };
};
