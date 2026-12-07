import { ShapeRevision } from '#math/ShapeRevision';
import { TAU } from '#math/utils';

import {
  graphicsArcSegments,
  graphicsEllipsePoints,
  type GraphicsGeometryBounds,
  graphicsStrokeTangentFits,
  type GraphicsStrokeTangents,
} from './adaptiveGraphicsGeometry';
import { arcSweep, tangentArc } from './arcGeometry';

/** One flattened subpath produced by {@link GraphicsPath.contours}. */
export interface PathContour {
  /** Vertices as a flat `[x0, y0, x1, y1, ...]` array. The closing vertex of a closed contour is not repeated. */
  readonly points: readonly number[];

  /** Whether the subpath was closed with {@link GraphicsPath.closePath} or by a shape command. */
  readonly closed: boolean;
}

interface IdentifiedPathContour extends PathContour {
  readonly subpathId: number;
  readonly curved: boolean;
}

interface RenderPathContour extends IdentifiedPathContour, GraphicsStrokeTangents {}

enum PathOp {
  Move,
  Line,
  Quadratic,
  Cubic,
  Arc,
  Ellipse,
  Close,
}

const ARITY: Readonly<Record<PathOp, number>> = {
  [PathOp.Move]: 2,
  [PathOp.Line]: 2,
  [PathOp.Quadratic]: 4,
  [PathOp.Cubic]: 6,
  [PathOp.Arc]: 6,
  [PathOp.Ellipse]: 4,
  [PathOp.Close]: 0,
};

const DEFAULT_TOLERANCE = 0.25;

/**
 * Deepest recursion allowed while subdividing one curve. Reached only by a
 * curve whose control points make the flatness test converge slowly, where
 * stopping leaves a visible but bounded error rather than a stack overflow.
 */
const MAX_SUBDIVISION_DEPTH = 16;

/**
 * A reusable 2D path: a sequence of subpaths built from lines, Bézier curves
 * and arcs, kept as commands rather than as vertices.
 *
 * ```ts
 * const arrow = new GraphicsPath().moveTo(0, 0).lineTo(40, 20).lineTo(0, 40).closePath();
 *
 * graphics.fillColor = Color.white;
 * graphics.drawShape(arrow);
 * ```
 *
 * Keeping the commands is what separates this from a list of points: the same
 * path flattens to as many vertices as the size it is drawn at needs, so one
 * path can back an icon and a full-screen backdrop without either being
 * over-tessellated or visibly faceted. Pass the tolerance you need to
 * {@link contours}; the default suits drawing at roughly one path unit per
 * pixel.
 *
 * A path is a value, not a scene node. It holds no GPU resources, needs no
 * disposal, and can be shared between any number of {@link Graphics} instances
 * and drawn any number of times.
 *
 * This is not the same thing as {@link Graphics}'s own `moveTo`/`lineTo`
 * cursor, which draws each segment the moment it is called and gives every
 * segment its own mesh. A path is assembled first and drawn as one shape, so
 * it can be filled, joined across segments, and kept for later.
 */
export class GraphicsPath extends ShapeRevision {
  private readonly _ops: PathOp[] = [];
  private readonly _data: number[] = [];
  private _startX = 0;
  private _startY = 0;
  private _currentX = 0;
  private _currentY = 0;

  /** Whether any command has been recorded. */
  public get isEmpty(): boolean {
    return this._ops.length === 0;
  }

  /** X of the point the next segment starts from. */
  public get currentX(): number {
    return this._currentX;
  }

  /** Y of the point the next segment starts from. */
  public get currentY(): number {
    return this._currentY;
  }

  /** Begin a new subpath at (`x`, `y`). */
  public moveTo(x: number, y: number): this {
    this._push(PathOp.Move, x, y);
    this._startX = x;
    this._startY = y;
    this._currentX = x;
    this._currentY = y;

    return this;
  }

  /** Extend the current subpath with a straight segment to (`x`, `y`). */
  public lineTo(x: number, y: number): this {
    this._ensureSubpath();
    this._push(PathOp.Line, x, y);
    this._currentX = x;
    this._currentY = y;

    return this;
  }

  /** Extend the current subpath with a quadratic Bézier curve through control point (`cpX`, `cpY`). */
  public quadraticCurveTo(cpX: number, cpY: number, x: number, y: number): this {
    this._ensureSubpath();
    this._push(PathOp.Quadratic, cpX, cpY, x, y);
    this._currentX = x;
    this._currentY = y;

    return this;
  }

  /** Extend the current subpath with a cubic Bézier curve through two control points. */
  public bezierCurveTo(cpX1: number, cpY1: number, cpX2: number, cpY2: number, x: number, y: number): this {
    this._ensureSubpath();
    this._push(PathOp.Cubic, cpX1, cpY1, cpX2, cpY2, x, y);
    this._currentX = x;
    this._currentY = y;

    return this;
  }

  /**
   * Extend the current subpath with a circular arc, preceded by a straight
   * segment from the current point to the arc's start where the two differ.
   * Angles are in radians and `anticlockwise` reverses the sweep direction.
   *
   * Starts a new subpath when the path is empty, so an arc can open one.
   */
  public arc(centerX: number, centerY: number, radius: number, startAngle: number, endAngle: number, anticlockwise = false): this {
    const r = Math.abs(radius);
    const startX = centerX + Math.cos(startAngle) * r;
    const startY = centerY + Math.sin(startAngle) * r;

    if (this.isEmpty) {
      this.moveTo(startX, startY);
    } else if (startX !== this._currentX || startY !== this._currentY) {
      this.lineTo(startX, startY);
    }

    const end = startAngle + arcSweep(startAngle, endAngle, anticlockwise);

    this._push(PathOp.Arc, centerX, centerY, r, startAngle, end, anticlockwise ? 1 : 0);
    this._currentX = centerX + Math.cos(end) * r;
    this._currentY = centerY + Math.sin(end) * r;

    return this;
  }

  /**
   * Extend the current subpath with an arc of `radius` tangent to the lines
   * current point → (`x1`, `y1`) and (`x1`, `y1`) → (`x2`, `y2`), the corner
   * rounding used for rounded polygons.
   *
   * Degenerate input - a zero radius, repeated points, or a corner too tight
   * for the radius - falls back to a straight segment to (`x1`, `y1`).
   */
  public arcTo(x1: number, y1: number, x2: number, y2: number, radius: number): this {
    this._ensureSubpath();

    const arc = tangentArc(this._currentX, this._currentY, x1, y1, x2, y2, radius);

    return arc === null
      ? this.lineTo(x1, y1)
      : this.arc(arc.centerX, arc.centerY, arc.radius, arc.startAngle, arc.endAngle, arc.anticlockwise);
  }

  /** Add a closed rectangular subpath. */
  public rect(x: number, y: number, width: number, height: number): this {
    return this.moveTo(x, y)
      .lineTo(x + width, y)
      .lineTo(x + width, y + height)
      .lineTo(x, y + height)
      .closePath();
  }

  /**
   * Add a closed rounded-rectangle subpath. The radius is clamped to half the
   * shorter side; a clamped radius of zero gives a plain {@link rect}.
   */
  public roundedRect(x: number, y: number, width: number, height: number, radius: number): this {
    const r = Math.min(Math.abs(radius), Math.abs(width) / 2, Math.abs(height) / 2);

    if (r === 0) {
      return this.rect(x, y, width, height);
    }

    const right = x + width;
    const bottom = y + height;

    return this.moveTo(x + r, y)
      .lineTo(right - r, y)
      .arc(right - r, y + r, r, -Math.PI / 2, 0)
      .lineTo(right, bottom - r)
      .arc(right - r, bottom - r, r, 0, Math.PI / 2)
      .lineTo(x + r, bottom)
      .arc(x + r, bottom - r, r, Math.PI / 2, Math.PI)
      .lineTo(x, y + r)
      .arc(x + r, y + r, r, Math.PI, (3 * Math.PI) / 2)
      .closePath();
  }

  /** Add a closed circular subpath. */
  public circle(centerX: number, centerY: number, radius: number): this {
    return this.moveTo(centerX + Math.abs(radius), centerY)
      .arc(centerX, centerY, radius, 0, TAU)
      .closePath();
  }

  /**
   * Add a closed axis-aligned elliptical subpath. Native rendering samples the
   * exact ellipse; {@link contours} retains its four-cubic approximation.
   */
  public ellipse(centerX: number, centerY: number, radiusX: number, radiusY: number): this {
    const rx = Math.abs(radiusX);
    const ry = Math.abs(radiusY);
    this.moveTo(centerX + rx, centerY);
    this._push(PathOp.Ellipse, centerX, centerY, rx, ry);

    return this.closePath();
  }

  /** Close the current subpath and return the cursor to where that subpath began. */
  public closePath(): this {
    if (this._ops.length > 0) {
      this._push(PathOp.Close);
      this._currentX = this._startX;
      this._currentY = this._startY;
    }

    return this;
  }

  /** Discard every command, leaving the path as newly constructed. */
  public clear(): this {
    const changed = !this.isEmpty;
    this._ops.length = 0;
    this._data.length = 0;
    this._startX = 0;
    this._startY = 0;
    this._currentX = 0;
    this._currentY = 0;

    if (changed) {
      this._notifyGeometry();
    }

    return this;
  }

  /** An independent copy holding the same commands. */
  public clone(): GraphicsPath {
    const copy = new GraphicsPath();

    copy._ops.push(...this._ops);
    copy._data.push(...this._data);
    copy._startX = this._startX;
    copy._startY = this._startY;
    copy._currentX = this._currentX;
    copy._currentY = this._currentY;

    return copy;
  }

  /**
   * Flatten the path into polylines, one per subpath.
   *
   * `tolerance` is the largest distance, in the path's own units, that a
   * flattened edge may deviate from the true curve. Smaller values produce more
   * vertices. For a known projected scale, divide the desired pixel error by
   * the number of device pixels per path unit. {@link Graphics.drawShape}
   * selects this automatically when no tolerance is supplied.
   *
   * Subpaths of fewer than two points are dropped, and so is the closing vertex
   * of a closed subpath that merely repeats its first.
   */
  public contours(tolerance: number = DEFAULT_TOLERANCE): readonly PathContour[] {
    return this._flatten(tolerance, false, 0);
  }

  /** Authored contours with command-stable identities, without changing public contour objects. @internal */
  public _authoredContours(tolerance: number = DEFAULT_TOLERANCE): readonly IdentifiedPathContour[] {
    return this._flatten(tolerance, false, 0, true) as readonly IdentifiedPathContour[];
  }

  /** Exact native curves with additional subdivision for wide strokes. @internal */
  public _renderContours(tolerance: number, strokeWidth = 0): readonly RenderPathContour[] {
    return this._flatten(tolerance, true, Math.abs(strokeWidth)) as readonly RenderPathContour[];
  }

  /** Exact curve extents plus bounded stroke joins, independent of rendering detail. @internal */
  public _geometryBounds(strokeWidth = 0): GraphicsGeometryBounds {
    return this._measureGeometryBounds(strokeWidth);
  }

  /** Exact bounds for each command subpath, keyed like the native/authored contours. @internal */
  public _subpathBounds(strokeWidth = 0): ReadonlyMap<number, GraphicsGeometryBounds> {
    const subpaths = new Map<number, GraphicsGeometryBounds>();
    this._measureGeometryBounds(strokeWidth, subpaths);

    return subpaths;
  }

  private _measureGeometryBounds(strokeWidth: number, subpaths?: Map<number, GraphicsGeometryBounds>): GraphicsGeometryBounds {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let cursorX = 0;
    let cursorY = 0;
    let startX = 0;
    let startY = 0;
    let previousX = 0;
    let previousY = 0;
    let previousCurve = false;
    let firstX = 0;
    let firstY = 0;
    let firstCurve = false;
    let read = 0;
    let subpathId = 0;
    let subpathMinX = Infinity;
    let subpathMinY = Infinity;
    let subpathMaxX = -Infinity;
    let subpathMaxY = -Infinity;
    const width = Math.abs(strokeWidth);

    const include = (x: number, y: number): void => {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);

      if (subpaths !== undefined) {
        subpathMinX = Math.min(subpathMinX, x);
        subpathMinY = Math.min(subpathMinY, y);
        subpathMaxX = Math.max(subpathMaxX, x);
        subpathMaxY = Math.max(subpathMaxY, y);
      }
    };

    const flush = (): void => {
      if (subpathMinX !== Infinity) {
        subpaths!.set(subpathId, {
          x: subpathMinX - width,
          y: subpathMinY - width,
          width: subpathMaxX - subpathMinX + width * 2,
          height: subpathMaxY - subpathMinY + width * 2,
        });
      }

      subpathId++;
      subpathMinX = subpathMinY = Infinity;
      subpathMaxX = subpathMaxY = -Infinity;
    };

    const join = (x: number, y: number, dx: number, dy: number, curved: boolean): void => {
      const lengths = Math.hypot(previousX, previousY) * Math.hypot(dx, dy);

      if (width === 0 || lengths === 0) {
        return;
      }

      const cosine = Math.max(-1, Math.min(1, (previousX * dx + previousY * dy) / lengths));
      // Each flattened curve tangent stays within 45 degrees of its chord.
      // Explicit corners can reach the same 14-half-width miter limit as the
      // stroke builder; only that corner's envelope needs the extra reach.
      const turn = Math.min(Math.PI, Math.acos(cosine) + (previousCurve ? Math.PI / 4 : 0) + (curved ? Math.PI / 4 : 0));
      const reach = Math.min(width * 7, width / (2 * Math.cos(turn / 2)));

      if (reach > width) {
        include(x - reach + width, y - reach + width);
        include(x + reach - width, y + reach - width);
      }
    };

    const edge = (sx: number, sy: number, ex: number, ey: number, curved: boolean): void => {
      include(cursorX, cursorY);
      join(cursorX, cursorY, sx, sy, curved);

      if (firstX === 0 && firstY === 0) {
        firstX = sx;
        firstY = sy;
        firstCurve = curved;
      }

      previousX = ex;
      previousY = ey;
      previousCurve = curved;
    };

    for (const op of this._ops) {
      const at = read;
      read += ARITY[op];

      switch (op) {
        case PathOp.Move:
          flush();
          cursorX = startX = this._data[at]!;
          cursorY = startY = this._data[at + 1]!;
          previousX = previousY = firstX = firstY = 0;
          include(cursorX, cursorY);
          break;
        case PathOp.Line: {
          const x = this._data[at]!;
          const y = this._data[at + 1]!;
          edge(x - cursorX, y - cursorY, x - cursorX, y - cursorY, false);
          cursorX = x;
          cursorY = y;
          include(x, y);
          break;
        }
        case PathOp.Quadratic:
        case PathOp.Cubic: {
          const xs = [cursorX];
          const ys = [cursorY];

          for (let index = at; index < read; index += 2) {
            xs.push(this._data[index]!);
            ys.push(this._data[index + 1]!);
          }

          let first = 1;
          let last = xs.length - 2;

          while (first < xs.length - 1 && xs[first] === cursorX && ys[first] === cursorY) {
            first++;
          }

          const x = xs[xs.length - 1]!;
          const y = ys[ys.length - 1]!;

          while (last > 0 && xs[last] === x && ys[last] === y) {
            last--;
          }

          edge(xs[first]! - cursorX, ys[first]! - cursorY, x - xs[last]!, y - ys[last]!, true);
          includeBezierExtrema(xs, ys, include, width);
          cursorX = x;
          cursorY = y;
          include(x, y);
          break;
        }
        case PathOp.Arc: {
          const x = this._data[at]!;
          const y = this._data[at + 1]!;
          const radius = this._data[at + 2]!;
          const start = this._data[at + 3]!;
          const end = this._data[at + 4]!;
          const sweep = arcSweep(start, end, this._data[at + 5] === 1);
          const direction = Math.sign(sweep);
          edge(-Math.sin(start) * direction, Math.cos(start) * direction, -Math.sin(end) * direction, Math.cos(end) * direction, true);
          cursorX = x + Math.cos(end) * radius;
          cursorY = y + Math.sin(end) * radius;
          include(cursorX, cursorY);

          for (let quadrant = 0; quadrant < 4; quadrant++) {
            const angle = (quadrant * Math.PI) / 2;
            const distance = ((((angle - start) * direction) % TAU) + TAU) % TAU;

            if (distance <= Math.abs(sweep)) {
              include(x + Math.cos(angle) * radius, y + Math.sin(angle) * radius);
            }
          }

          break;
        }
        case PathOp.Ellipse: {
          const x = this._data[at]!;
          const y = this._data[at + 1]!;
          const rx = this._data[at + 2]!;
          const ry = this._data[at + 3]!;
          edge(0, ry, 0, ry, true);
          include(x - rx, y - ry);
          include(x + rx, y + ry);
          cursorX = x + rx;
          cursorY = y;
          break;
        }
        case PathOp.Close:
          if (cursorX !== startX || cursorY !== startY) {
            edge(startX - cursorX, startY - cursorY, startX - cursorX, startY - cursorY, false);
          }

          join(startX, startY, firstX, firstY, firstCurve);
          flush();
          cursorX = startX;
          cursorY = startY;
          previousX = previousY = firstX = firstY = 0;
          break;
      }
    }

    flush();

    return minX === Infinity
      ? { x: 0, y: 0, width: 0, height: 0 }
      : { x: minX - width, y: minY - width, width: maxX - minX + width * 2, height: maxY - minY + width * 2 };
  }

  private _flatten(tolerance: number, exact: boolean, strokeWidth: number, identify = false): readonly PathContour[] {
    const limit = tolerance > 0 ? tolerance : DEFAULT_TOLERANCE;
    const contours: PathContour[] = [];

    let points: number[] = [];
    let closed = false;
    let curved = false;
    let cursorX = 0;
    let cursorY = 0;
    let startX = 0;
    let startY = 0;
    let read = 0;
    let subpathId = 0;
    let hasTangent = false;
    let startTangentX = 0;
    let startTangentY = 0;
    let endTangentX = 0;
    let endTangentY = 0;

    const tangent = (sx: number, sy: number, ex = sx, ey = sy): void => {
      if (!hasTangent && (sx !== 0 || sy !== 0)) {
        startTangentX = sx;
        startTangentY = sy;
        hasTangent = true;
      }

      if (ex !== 0 || ey !== 0) {
        endTangentX = ex;
        endTangentY = ey;
      }
    };

    const flush = (): void => {
      if (points.length >= 4) {
        if (exact) {
          const contour: RenderPathContour = { points, closed, subpathId, curved, startTangentX, startTangentY, endTangentX, endTangentY };
          contours.push(contour);
        } else if (identify) {
          const contour: IdentifiedPathContour = { points, closed, subpathId, curved };
          contours.push(contour);
        } else {
          contours.push({ points, closed });
        }
      }

      // Advance for every command boundary, including contours omitted at this
      // tolerance, so native and authored flattening cannot shift one another.
      subpathId++;
      points = [];
      closed = false;
      curved = false;
      hasTangent = false;
      startTangentX = startTangentY = endTangentX = endTangentY = 0;
    };

    for (const op of this._ops) {
      const at = read;

      read += ARITY[op];

      if (op === PathOp.Quadratic || op === PathOp.Cubic || op === PathOp.Arc || op === PathOp.Ellipse) {
        curved = true;
      }

      switch (op) {
        case PathOp.Move:
          flush();
          cursorX = startX = this._data[at]!;
          cursorY = startY = this._data[at + 1]!;
          points.push(cursorX, cursorY);
          break;

        case PathOp.Line:
          tangent(this._data[at]! - cursorX, this._data[at + 1]! - cursorY);
          cursorX = this._data[at]!;
          cursorY = this._data[at + 1]!;
          points.push(cursorX, cursorY);
          break;

        case PathOp.Quadratic: {
          const cpX = this._data[at]!;
          const cpY = this._data[at + 1]!;
          const toX = this._data[at + 2]!;
          const toY = this._data[at + 3]!;

          tangent(
            cpX === cursorX && cpY === cursorY ? toX - cursorX : cpX - cursorX,
            cpX === cursorX && cpY === cursorY ? toY - cursorY : cpY - cursorY,
            toX === cpX && toY === cpY ? toX - cursorX : toX - cpX,
            toX === cpX && toY === cpY ? toY - cursorY : toY - cpY,
          );

          flattenQuadratic(points, cursorX, cursorY, cpX, cpY, toX, toY, limit, 0, strokeWidth, exact ? 1 : 0);
          cursorX = toX;
          cursorY = toY;
          break;
        }

        case PathOp.Cubic: {
          const cpX1 = this._data[at]!;
          const cpY1 = this._data[at + 1]!;
          const cpX2 = this._data[at + 2]!;
          const cpY2 = this._data[at + 3]!;
          const toX = this._data[at + 4]!;
          const toY = this._data[at + 5]!;

          let startDx = cpX1 - cursorX;
          let startDy = cpY1 - cursorY;
          let endDx = toX - cpX2;
          let endDy = toY - cpY2;

          if (startDx === 0 && startDy === 0) {
            startDx = cpX2 - cursorX;
            startDy = cpY2 - cursorY;

            if (startDx === 0 && startDy === 0) {
              startDx = toX - cursorX;
              startDy = toY - cursorY;
            }
          }

          if (endDx === 0 && endDy === 0) {
            endDx = toX - cpX1;
            endDy = toY - cpY1;

            if (endDx === 0 && endDy === 0) {
              endDx = toX - cursorX;
              endDy = toY - cursorY;
            }
          }

          tangent(startDx, startDy, endDx, endDy);

          flattenCubic(points, cursorX, cursorY, cpX1, cpY1, cpX2, cpY2, toX, toY, limit, 0, strokeWidth, exact ? 1 : 0);
          cursorX = toX;
          cursorY = toY;
          break;
        }

        case PathOp.Arc: {
          const centerX = this._data[at]!;
          const centerY = this._data[at + 1]!;
          const radius = this._data[at + 2]!;
          const startAngle = this._data[at + 3]!;
          const endAngle = this._data[at + 4]!;
          const anticlockwise = this._data[at + 5] === 1;

          const direction = Math.sign(arcSweep(startAngle, endAngle, anticlockwise));
          tangent(
            -Math.sin(startAngle) * direction,
            Math.cos(startAngle) * direction,
            -Math.sin(endAngle) * direction,
            Math.cos(endAngle) * direction,
          );

          flattenArc(points, centerX, centerY, radius, startAngle, endAngle, anticlockwise, limit, exact, strokeWidth);
          cursorX = centerX + Math.cos(endAngle) * radius;
          cursorY = centerY + Math.sin(endAngle) * radius;
          break;
        }

        case PathOp.Ellipse: {
          const x = this._data[at]!;
          const y = this._data[at + 1]!;
          const rx = this._data[at + 2]!;
          const ry = this._data[at + 3]!;
          tangent(0, ry);

          if (exact) {
            const ellipse = graphicsEllipsePoints(x, y, rx, ry, limit, strokeWidth);

            for (let index = 2; index < ellipse.length; index += 2) {
              points.push(ellipse[index]!, ellipse[index + 1]!);
            }

            points.push(x + rx, y);
          } else {
            const kx = rx * 0.5522847498307936;
            const ky = ry * 0.5522847498307936;
            flattenCubic(points, x + rx, y, x + rx, y + ky, x + kx, y + ry, x, y + ry, limit, 0);
            flattenCubic(points, x, y + ry, x - kx, y + ry, x - rx, y + ky, x - rx, y, limit, 0);
            flattenCubic(points, x - rx, y, x - rx, y - ky, x - kx, y - ry, x, y - ry, limit, 0);
            flattenCubic(points, x, y - ry, x + kx, y - ry, x + rx, y - ky, x + rx, y, limit, 0);
          }

          cursorX = x + rx;
          cursorY = y;
          break;
        }

        case PathOp.Close:
          closed = true;
          dropRepeatedStart(points);
          flush();
          cursorX = startX;
          cursorY = startY;
          points.push(cursorX, cursorY);
          break;
      }
    }

    flush();

    return contours;
  }

  private _ensureSubpath(): void {
    if (this._ops.length === 0) {
      this.moveTo(this._currentX, this._currentY);
    }
  }

  private _push(op: PathOp, ...args: number[]): void {
    this._ops.push(op);
    this._data.push(...args);
    this._notifyGeometry();
  }
}

/**
 * A closed subpath whose final vertex repeats its first would give the
 * tessellator a zero-length edge; the closing edge is implied by the flag.
 */
const dropRepeatedStart = (points: number[]): void => {
  const count = points.length;

  if (count >= 4 && points[count - 2] === points[0] && points[count - 1] === points[1]) {
    points.length = count - 2;
  }
};

// A Bezier stays in its control polygon. Distance to the finite chord bounds
// deviation even when endpoints coincide or a collinear control point overshoots.
const distanceToChordSquared = (x: number, y: number, ax: number, ay: number, bx: number, by: number): number => {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / lengthSquared));
  const offsetX = x - ax - t * dx;
  const offsetY = y - ay - t * dy;

  return offsetX * offsetX + offsetY * offsetY;
};

const flattenQuadratic = (
  out: number[],
  fromX: number,
  fromY: number,
  cpX: number,
  cpY: number,
  toX: number,
  toY: number,
  tolerance: number,
  depth: number,
  strokeWidth = 0,
  minimumDepth = 0,
): void => {
  const distanceSquared = distanceToChordSquared(cpX, cpY, fromX, fromY, toX, toY);
  const flatness = strokeWidth === 0 ? tolerance : tolerance / 2;
  const dx = toX - fromX;
  const dy = toY - fromY;

  if (
    depth >= MAX_SUBDIVISION_DEPTH ||
    (depth >= minimumDepth &&
      distanceSquared <= flatness * flatness &&
      graphicsStrokeTangentFits(dx, dy, cpX - fromX, cpY - fromY, tolerance, strokeWidth) &&
      graphicsStrokeTangentFits(dx, dy, toX - cpX, toY - cpY, tolerance, strokeWidth))
  ) {
    out.push(toX, toY);

    return;
  }

  const midCpX1 = (fromX + cpX) / 2;
  const midCpY1 = (fromY + cpY) / 2;
  const midCpX2 = (cpX + toX) / 2;
  const midCpY2 = (cpY + toY) / 2;
  const midX = (midCpX1 + midCpX2) / 2;
  const midY = (midCpY1 + midCpY2) / 2;

  flattenQuadratic(out, fromX, fromY, midCpX1, midCpY1, midX, midY, tolerance, depth + 1, strokeWidth, minimumDepth);
  flattenQuadratic(out, midX, midY, midCpX2, midCpY2, toX, toY, tolerance, depth + 1, strokeWidth, minimumDepth);
};

const flattenCubic = (
  out: number[],
  fromX: number,
  fromY: number,
  cpX1: number,
  cpY1: number,
  cpX2: number,
  cpY2: number,
  toX: number,
  toY: number,
  tolerance: number,
  depth: number,
  strokeWidth = 0,
  minimumDepth = 0,
): void => {
  const distance1 = distanceToChordSquared(cpX1, cpY1, fromX, fromY, toX, toY);
  const distance2 = distanceToChordSquared(cpX2, cpY2, fromX, fromY, toX, toY);
  const flatness = strokeWidth === 0 ? tolerance : tolerance / 2;
  const dx = toX - fromX;
  const dy = toY - fromY;

  if (
    depth >= MAX_SUBDIVISION_DEPTH ||
    (depth >= minimumDepth &&
      Math.max(distance1, distance2) <= flatness * flatness &&
      graphicsStrokeTangentFits(dx, dy, cpX1 - fromX, cpY1 - fromY, tolerance, strokeWidth) &&
      graphicsStrokeTangentFits(dx, dy, cpX2 - cpX1, cpY2 - cpY1, tolerance, strokeWidth) &&
      graphicsStrokeTangentFits(dx, dy, toX - cpX2, toY - cpY2, tolerance, strokeWidth))
  ) {
    out.push(toX, toY);

    return;
  }

  const ax = (fromX + cpX1) / 2;
  const ay = (fromY + cpY1) / 2;
  const bx = (cpX1 + cpX2) / 2;
  const by = (cpY1 + cpY2) / 2;
  const cx = (cpX2 + toX) / 2;
  const cy = (cpY2 + toY) / 2;
  const dx1 = (ax + bx) / 2;
  const dy1 = (ay + by) / 2;
  const ex = (bx + cx) / 2;
  const ey = (by + cy) / 2;
  const midX = (dx1 + ex) / 2;
  const midY = (dy1 + ey) / 2;

  flattenCubic(out, fromX, fromY, ax, ay, dx1, dy1, midX, midY, tolerance, depth + 1, strokeWidth, minimumDepth);
  flattenCubic(out, midX, midY, ex, ey, cx, cy, toX, toY, tolerance, depth + 1, strokeWidth, minimumDepth);
};

const flattenArc = (
  out: number[],
  centerX: number,
  centerY: number,
  radius: number,
  startAngle: number,
  endAngle: number,
  anticlockwise: boolean,
  tolerance: number,
  exact: boolean,
  strokeWidth: number,
): void => {
  if (radius <= 0) {
    out.push(centerX, centerY);

    return;
  }

  const sweep = arcSweep(startAngle, endAngle, anticlockwise);

  if (sweep === 0) {
    return;
  }

  // Largest turn per segment that keeps the chord's sagitta within tolerance.
  // A tolerance at or above the radius would admit any angle, so cap the step
  // at a quarter turn to keep even a coarse arc recognisable.
  const maxStep = tolerance >= radius ? Math.PI / 2 : Math.min(Math.PI / 2, 2 * Math.acos(1 - tolerance / radius));
  const segments = exact ? graphicsArcSegments(radius, sweep, tolerance, strokeWidth) : Math.max(1, Math.ceil(Math.abs(sweep) / maxStep));

  for (let i = 1; i <= segments; i++) {
    const angle = exact && i === segments && Math.abs(sweep) === TAU ? startAngle : startAngle + (sweep * i) / segments;

    out.push(centerX + Math.cos(angle) * radius, centerY + Math.sin(angle) * radius);
  }
};

const evaluateBezier = (values: readonly number[], t: number): number => {
  const u = 1 - t;

  return values.length === 3
    ? u * u * values[0]! + 2 * u * t * values[1]! + t * t * values[2]!
    : u * u * u * values[0]! + 3 * u * u * t * values[1]! + 3 * u * t * t * values[2]! + t * t * t * values[3]!;
};

const bezierDerivativeRoots = (values: readonly number[]): number[] => {
  const first = values[0]!;
  const second = values[1]!;
  const third = values[2]!;

  if (values.length === 3) {
    const denominator = first - 2 * second + third;

    return denominator === 0 ? [] : [(first - second) / denominator];
  }

  const a = -first + 3 * second - 3 * third + values[3]!;
  const b = 2 * (first - 2 * second + third);
  const c = second - first;

  if (a === 0) {
    return b === 0 ? [] : [-c / b];
  }

  const discriminant = b * b - 4 * a * c;

  return discriminant < 0 ? [] : [(-b - Math.sqrt(discriminant)) / (2 * a), (-b + Math.sqrt(discriminant)) / (2 * a)];
};

const includeBezierExtrema = (
  xs: readonly number[],
  ys: readonly number[],
  include: (x: number, y: number) => void,
  width: number,
): void => {
  for (const t of [...bezierDerivativeRoots(xs), ...bezierDerivativeRoots(ys)]) {
    if (t <= 0 || t >= 1) {
      continue;
    }

    const x = evaluateBezier(xs, t);
    const y = evaluateBezier(ys, t);
    include(x, y);

    if (width > 0) {
      const dx = xs.slice(1).map((value, index) => value - xs[index]!);
      const dy = ys.slice(1).map((value, index) => value - ys[index]!);
      const derivativeX = dx.length === 2 ? dx[0]! * (1 - t) + dx[1]! * t : evaluateBezier(dx, t);
      const derivativeY = dy.length === 2 ? dy[0]! * (1 - t) + dy[1]! * t : evaluateBezier(dy, t);
      const epsilon = Math.max(...dx.map(Math.abs), ...dy.map(Math.abs)) * Number.EPSILON * 32;

      if (Math.hypot(derivativeX, derivativeY) <= epsilon) {
        include(x - width * 6, y - width * 6);
        include(x + width * 6, y + width * 6);
      }
    }
  }
};
