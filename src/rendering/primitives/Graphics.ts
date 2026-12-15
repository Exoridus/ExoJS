import { Color } from '#core/Color';
import type { MeshGeometryData } from '#math/geometry';
import {
  buildCircle,
  buildCircleFill,
  buildEllipse,
  buildLine,
  buildPath,
  buildPolygon,
  buildRectangle,
  buildRoundedRectangle,
  buildStar,
} from '#math/geometry';
import { bezierCurveTo, quadraticCurveTo } from '#math/utils';
import { Vector } from '#math/Vector';
import { Container } from '#rendering/Container';
import type { Gradient } from '#rendering/gradient/Gradient';
import { Mesh } from '#rendering/mesh/Mesh';
import { GraphicsPath } from '#rendering/primitives/GraphicsPath';
import { type GraphicsAppearancePatch, GraphicsShape, type GraphicsShapeSource } from '#rendering/primitives/GraphicsShape';
import type { RenderNode } from '#rendering/RenderNode';
import type { DataTexture } from '#rendering/texture/DataTexture';
import { ScaleModes, type TextureFormat } from '#rendering/types';

import {
  buildGraphicsEllipse,
  buildGraphicsRoundedRectangle,
  buildGraphicsStroke,
  graphicsBoundsUvs,
  graphicsEllipsePoints,
  type GraphicsGeometryBounds,
  type GraphicsGeometryFactory,
} from './adaptiveGraphicsGeometry';
import type { AnalyticGraphicsShape } from './analyticGraphicsFill';
import { arcSweep, tangentArc } from './arcGeometry';
import { GraphicsMesh } from './GraphicsMesh';
import type { GraphicsStrokeOptions } from './GraphicsStrokeOptions';
import type { GraphicsStrokeSource } from './ProjectedGraphicsStroke';
import { buildStyledGraphicsStroke, normalizeGraphicsStrokeOptions } from './strokeGeometry';

const defaultStrokeOptions = normalizeGraphicsStrokeOptions({});

interface RoundedRectangleGeometry {
  readonly data: MeshGeometryData;
  readonly bounds: GraphicsGeometryBounds;
  readonly factory: GraphicsGeometryFactory;
  readonly analytic: AnalyticGraphicsShape | undefined;
}

const roundedRectangleGeometry = (x: number, y: number, width: number, height: number, radius: number): RoundedRectangleGeometry => {
  const authored = buildRoundedRectangle(x, y, width, height, radius);
  const data = authored.vertices.length >= 6 ? authored : buildGraphicsRoundedRectangle(x, y, width, height, radius, 0.25);
  const bounds = { x: Math.min(x, x + width), y: Math.min(y, y + height), width: Math.abs(width), height: Math.abs(height) };
  const factory = (tolerance: number): MeshGeometryData => buildGraphicsRoundedRectangle(x, y, width, height, radius, tolerance);
  const analytic: AnalyticGraphicsShape | undefined =
    Math.min(Math.abs(radius), width / 2, height / 2) > 0 ? { kind: 'roundedRectangle', x, y, width, height, radius } : undefined;

  return { data, bounds, factory, analytic };
};

/**
 * Edge length of the square gradient texture rasterized for gradient paints.
 * The full 2D UV field is baked so both linear and radial gradients map across
 * the filled shape's bounding box without per-axis special-casing.
 */
const gradientTextureSize = 256;

/**
 * Immediate-mode 2D shape API backed by {@link Mesh} children.
 *
 * Each draw call (e.g. `drawCircle`, `drawRectangle`, `drawLine`) appends a
 * new {@link Mesh} child painted with the active fill or stroke style. A style
 * is either a solid {@link Color} or a {@link Gradient}, assigned through
 * {@link fillStyle} / {@link strokeStyle}. The {@link fillColor} /
 * {@link lineColor} accessors are color-only conveniences over those styles.
 * The active `lineWidth` controls stroke thickness for path and outline draws.
 * Path commands (`moveTo`, `lineTo`, `quadraticCurveTo`, etc.) track a cursor
 * point and flush a Mesh on each segment.
 *
 * Fill and stroke are both opt-in: a shape is filled only once a fill
 * color/style is set (the fill defaults to transparent), and stroked only while
 * `lineWidth > 0`. The explicit stroke methods (`drawLine`, `drawPath`) use the
 * current line style and do not check the fill. An outline-only shape therefore
 * needs just `lineColor` + `lineWidth`, with no fill bleeding underneath.
 *
 * Gradient styles are rasterized once to a {@link DataTexture} via
 * {@link Gradient.toTexture} and sampled across each shape's local bounding
 * box, so {@link LinearGradient} and {@link RadialGradient} render through the
 * same texture path as a textured Mesh. The textures are owned by the Graphics
 * and released on {@link clear} / {@link destroy}.
 *
 * Call {@link clear} to remove all child meshes and reset pen state. Because
 * each shape is a separate Mesh, its tint and blend mode remain independent.
 * The Graphics group inherits transforms, filters and masks from {@link Container}.
 */
export class Graphics extends Container {
  private readonly _shapes = new Map<GraphicsShapeSource, GraphicsShape>();
  private readonly _createdMeshes = new WeakSet<RenderNode>();
  private _defaultFill: Color | null = null;

  public constructor(options: GraphicsAppearancePatch = {}) {
    super();
    this.setDefaultStyle(options);
  }

  /** Update the live fill inherited by retained drawings without local overrides. */
  public setDefaultStyle(patch: GraphicsAppearancePatch): this {
    if (patch.fill !== undefined) {
      this._defaultFill?.destroy();
      this._defaultFill = patch.fill?.clone() ?? null;

      for (const shape of this._shapes.values()) {
        shape._applyAppearance();
      }
    }

    return this;
  }

  /**
   * Register a live, borrowed source shape. Duplicate source identities throw.
   * Destroying the source removes its drawing from every Graphics using it.
   */
  public addShape(source: GraphicsShapeSource, options: GraphicsAppearancePatch = {}): GraphicsShape {
    if (this.destroyed) {
      throw new Error('Cannot add a shape to destroyed Graphics.');
    }

    if (this._shapes.has(source)) {
      throw new Error('Shape source is already registered in this Graphics.');
    }

    const shape = new GraphicsShape(
      source,
      () => this._defaultFill,
      options,
      () => this._removeShape(source),
    );

    this.addChild(shape._drawable);
    this._shapes.set(source, shape);

    return shape;
  }

  /** Look up a retained drawing by source identity, or return `null` when absent. */
  public getShape(source: GraphicsShapeSource): GraphicsShape | null {
    return this._shapes.get(source) ?? null;
  }

  private _removeShape(source: GraphicsShapeSource): void {
    const shape = this._shapes.get(source);

    if (shape === undefined) {
      return;
    }

    this._shapes.delete(source);
    this.removeChild(shape._drawable);
    shape._dispose();
  }

  private _lineWidth = 0;
  private _strokeOptions = defaultStrokeOptions;
  // Fill defaults to transparent: a shape is filled only when a fill color/style is
  // set, mirroring how the stroke is gated on `lineWidth > 0`. This keeps an
  // outline-only shape (just `lineColor` + `lineWidth`) from silently painting an
  // opaque fill over whatever sits beneath it.
  private readonly _fillColor: Color = new Color(0, 0, 0, 0);
  private readonly _lineColor: Color = new Color();
  private _fillStyle: Color | Gradient = this._fillColor;
  private _strokeStyle: Color | Gradient = this._lineColor;
  private _fillStyleTexture: DataTexture<TextureFormat.Rgba8> | null = null;
  private _strokeStyleTexture: DataTexture<TextureFormat.Rgba8> | null = null;
  private readonly _ownedTextures = new Set<DataTexture>();
  private _currentPoint: Vector = new Vector(0, 0);

  public get lineWidth(): number {
    return this._lineWidth;
  }

  public set lineWidth(lineWidth: number) {
    this._lineWidth = lineWidth;
  }

  /**
   * Stroke geometry for subsequent draws, copied and frozen on assignment.
   * `widthSpace: 'local'` keeps the existing transform-scaled width; `'screen'`
   * uses logical canvas pixels (one texel on an explicit RenderTexture).
   * `minScreenWidth` adds a directional projected-width floor. Caps, joins,
   * dashes and alignment share this snapshot; paint remains in `strokeStyle`.
   * Inside/outside alignment requires a simple closed contour.
   */
  public get strokeOptions(): Readonly<Required<GraphicsStrokeOptions>> {
    return this._strokeOptions;
  }

  public set strokeOptions(options: GraphicsStrokeOptions) {
    this._strokeOptions = normalizeGraphicsStrokeOptions(options);
  }

  /** Solid stroke color slot: the last solid color assigned to the stroke. */
  public get lineColor(): Color {
    return this._lineColor;
  }

  /**
   * Convenience solid-color setter for the stroke. Copies `lineColor` into the
   * color slot and makes it the active {@link strokeStyle}, replacing any
   * gradient stroke style.
   */
  public set lineColor(lineColor: Color) {
    this.strokeStyle = lineColor;
  }

  /**
   * Solid fill color slot: the last solid color assigned to the fill. Defaults to
   * transparent, so shapes are not filled until a fill color/style is set.
   */
  public get fillColor(): Color {
    return this._fillColor;
  }

  /**
   * Convenience solid-color setter for the fill. Copies `fillColor` into the
   * color slot and makes it the active {@link fillStyle}, replacing any
   * gradient fill style.
   */
  public set fillColor(fillColor: Color) {
    this.fillStyle = fillColor;
  }

  /** Active fill style: a solid {@link Color} or a {@link Gradient}. */
  public get fillStyle(): Color | Gradient {
    return this._fillStyle;
  }

  /**
   * Set the fill style. Accepts a solid {@link Color}, a {@link Gradient}
   * (cloned on assignment and rasterized lazily on first fill), or `null` to
   * revert to the solid color held by {@link fillColor}. A {@link Color} value
   * is copied into the {@link fillColor} slot; the most recently assigned style
   * wins.
   */
  public set fillStyle(style: Color | Gradient | null) {
    this._fillStyle = this._resolveStyle(style, this._fillColor);
    this._fillStyleTexture = null;
  }

  /** Active stroke style: a solid {@link Color} or a {@link Gradient}. */
  public get strokeStyle(): Color | Gradient {
    return this._strokeStyle;
  }

  /**
   * Set the stroke style. Accepts a solid {@link Color}, a {@link Gradient}
   * (cloned on assignment and rasterized lazily on first stroke), or `null` to
   * revert to the solid color held by {@link lineColor}. A {@link Color} value
   * is copied into the {@link lineColor} slot; the most recently assigned style
   * wins.
   */
  public set strokeStyle(style: Color | Gradient | null) {
    this._strokeStyle = this._resolveStyle(style, this._lineColor);
    this._strokeStyleTexture = null;
  }

  public get currentPoint(): Vector {
    return this._currentPoint;
  }

  public override getChildAt(index: number): Mesh {
    return super.getChildAt(index) as Mesh;
  }

  public override addChild(...children: RenderNode[]): this {
    for (const child of children) {
      if (!(child instanceof Mesh)) {
        throw new Error('Graphics can only contain Mesh children.');
      }
    }

    return super.addChild(...children);
  }

  public override addChildAt(child: RenderNode, index: number): this {
    if (!(child instanceof Mesh)) {
      throw new Error('Graphics can only contain Mesh children.');
    }

    return super.addChildAt(child, index);
  }

  /** Move the current pen position to (`x`, `y`) without drawing anything. */
  public moveTo(x: number, y: number): this {
    this._currentPoint.set(x, y);

    return this;
  }

  /** Draw a stroked line segment from the current point to (`toX`, `toY`) and advance the pen. */
  public lineTo(toX: number, toY: number): this {
    const { x: fromX, y: fromY } = this._currentPoint;

    this.drawPath([fromX, fromY, toX, toY]);
    this.moveTo(toX, toY);

    return this;
  }

  /** Draw a quadratic Bézier curve from the current point to (`toX`, `toY`) via control point (`cpX`, `cpY`). */
  public quadraticCurveTo(cpX: number, cpY: number, toX: number, toY: number): this {
    const { x: fromX, y: fromY } = this._currentPoint;

    this._drawCurvedStroke(
      new GraphicsPath().moveTo(fromX, fromY).quadraticCurveTo(cpX, cpY, toX, toY),
      quadraticCurveTo(fromX, fromY, cpX, cpY, toX, toY),
    );
    this.moveTo(toX, toY);

    return this;
  }

  /** Draw a cubic Bézier curve from the current point to (`toX`, `toY`) via two control points. */
  public bezierCurveTo(cpX1: number, cpY1: number, cpX2: number, cpY2: number, toX: number, toY: number): this {
    const { x: fromX, y: fromY } = this._currentPoint;

    this._drawCurvedStroke(
      new GraphicsPath().moveTo(fromX, fromY).bezierCurveTo(cpX1, cpY1, cpX2, cpY2, toX, toY),
      bezierCurveTo(fromX, fromY, cpX1, cpY1, cpX2, cpY2, toX, toY),
    );
    this.moveTo(toX, toY);

    return this;
  }

  /**
   * Draw a circular arc tangent to the two lines defined by the current point→(x1,y1)
   * and (x1,y1)→(x2,y2), with the given `radius`. Falls back to `lineTo(x1,y1)`
   * when the geometry is degenerate.
   */
  public arcTo(x1: number, y1: number, x2: number, y2: number, radius: number): this {
    const arc = tangentArc(this._currentPoint.x, this._currentPoint.y, x1, y1, x2, y2, radius);

    if (arc === null) {
      return this.lineTo(x1, y1);
    }

    this.lineTo(arc.startX, arc.startY);

    return this.drawArc(arc.centerX, arc.centerY, arc.radius, arc.startAngle, arc.endAngle, arc.anticlockwise);
  }

  /** Draw a stroked arc centered at (`x`, `y`) with the given `radius` from `startAngle` to `endAngle` (radians). */
  public drawArc(x: number, y: number, radius: number, startAngle: number, endAngle: number, anticlockwise = false): this {
    const r = Math.abs(radius);

    if (r === 0) {
      return this;
    }

    const sweep = arcSweep(startAngle, endAngle, anticlockwise);

    if (sweep === 0) {
      return this;
    }

    const segments = Math.max(2, Math.ceil(Math.abs(sweep) / (Math.PI / 16)));
    const path: number[] = [];

    for (let i = 0; i <= segments; i++) {
      const ratio = i / segments;
      const angle = startAngle + sweep * ratio;

      path.push(x + Math.cos(angle) * r, y + Math.sin(angle) * r);
    }

    this._drawCurvedStroke(new GraphicsPath().arc(x, y, r, startAngle, endAngle, anticlockwise), path);
    // path has (segments + 1) * 2 >= 6 entries, so the last pair is present.
    this.moveTo(path[path.length - 2]!, path[path.length - 1]!);

    return this;
  }

  /** Draw a stroked line between two explicit points, independent of the current pen position. */
  public drawLine(startX: number, startY: number, endX: number, endY: number): this {
    const data = buildLine(startX, startY, endX, endY, this._lineWidth);

    this.addChild(this._createStrokeMesh(data, undefined, undefined, false));

    return this;
  }

  /** Draw a stroked polyline from a flat `[x0,y0, x1,y1, ...]` coordinate array. */
  public drawPath(path: number[]): this {
    const data = buildPath(path, this._lineWidth);

    if (data.indices.length > 0) {
      this.addChild(
        this._createStrokeMesh(data, undefined, undefined, path[0] === path[path.length - 2] && path[1] === path[path.length - 1]),
      );
    }

    return this;
  }

  private _drawCurvedStroke(path: GraphicsPath, points: number[]): void {
    const width = this._lineWidth;
    const data = buildPath(points, width);

    if (data.indices.length > 0) {
      this.addChild(
        this._createStrokeMesh(
          data,
          tolerance => {
            const contour = path._renderContours(tolerance, width)[0];

            return contour === undefined ? null : buildGraphicsStroke(contour.points, width, contour.closed, contour);
          },
          path._geometryBounds(width),
          false,
          (tolerance, effectiveWidth = width) => path._renderContours(tolerance, effectiveWidth)[0]?.points,
        ),
      );
    }
  }

  /** Close open outlines once; repeating a closed endpoint produces zero-length stroke segments. */
  private _strokeClosedOutline(points: number[]): void {
    if (points.length >= 4 && (points[0] !== points[points.length - 2] || points[1] !== points[points.length - 1])) {
      this.drawPath([...points, points[0]!, points[1]!]);
    } else {
      this.drawPath(points);
    }
  }

  /** Fill a closed polygon defined by `[x0,y0, x1,y1, ...]` and optionally stroke its outline. */
  public drawPolygon(path: number[]): this {
    const data = buildPolygon(path);

    this._appendFill(data);

    if (this._lineWidth > 0) {
      this._strokeClosedOutline(data.points);
    }

    return this;
  }

  /**
   * Fill a {@link GraphicsPath} and optionally stroke it if `lineWidth > 0`,
   * the retained counterpart to this class's immediate `moveTo`/`lineTo`
   * cursor. Every subpath becomes one mesh, so segments join instead of
   * overlapping as separate quads.
   *
   * Filling closes each subpath implicitly, the way a canvas fill does, so an
   * unclosed subpath is still filled against the straight line back to its
   * start; stroking follows what the subpath actually declares, and only a
   * subpath closed with `closePath` is stroked all the way round. Subpaths of
   * fewer than three points are stroked but not filled.
   *
   * Without `tolerance`, native rendering adapts a snapshot of the commands to
   * the projected device-pixel scale. An explicit tolerance is a fixed error
   * in local path units, forwarded to {@link GraphicsPath.contours}.
   */
  public drawShape(path: GraphicsPath, tolerance?: number): this {
    const snapshot = tolerance === undefined ? path.clone() : null;
    const contours = path._authoredContours(tolerance);
    const width = this._lineWidth;
    const fillBounds = snapshot?._subpathBounds();
    const strokeBounds = width > 0 ? snapshot?._subpathBounds(width) : undefined;
    let fillTolerance = 0.25;
    let fillContours = new Map(snapshot?._renderContours(fillTolerance).map(contour => [contour.subpathId, contour]));
    let strokeTolerance = 0.25;
    let strokeWidth = width;
    let strokeContours = new Map(snapshot?._renderContours(strokeTolerance, width).map(contour => [contour.subpathId, contour]));

    // Validate every stroked contour before attaching any fill. Projected
    // offsets are validated later, once their actual rendering metric exists.
    if (width > 0 && this._strokeOptions.alignment !== 'center') {
      const projected = this._strokeOptions.widthSpace === 'screen' || this._strokeOptions.minScreenWidth > 0;

      for (const contour of contours) {
        buildStyledGraphicsStroke(contour.points, projected ? 0 : width, contour.closed, this._strokeOptions);
      }
    }

    const selectStrokeContour = (
      subpathId: number,
      limit: number,
      effectiveWidth: number,
    ): ReturnType<GraphicsPath['_renderContours']>[number] | undefined => {
      if (snapshot !== null && (strokeTolerance !== limit || strokeWidth !== effectiveWidth)) {
        strokeTolerance = limit;
        strokeWidth = effectiveWidth;
        strokeContours = new Map(snapshot._renderContours(limit, effectiveWidth).map(candidate => [candidate.subpathId, candidate]));
      }

      return strokeContours.get(subpathId);
    };

    for (const contour of contours) {
      const { subpathId } = contour;
      // Copied rather than handed over: the builders keep the array they are
      // given as the mesh's outline, which would alias the path's own vertices.
      const points = [...contour.points];

      const fillPoints = points.length >= 6 ? points : fillContours.get(subpathId)?.points;

      if (fillPoints !== undefined && fillPoints.length >= 6) {
        const data = buildPolygon([...fillPoints]);

        if (data.indices.length > 0) {
          this._appendFill(
            data,
            snapshot === null
              ? undefined
              : limit => {
                  if (fillTolerance !== limit) {
                    fillTolerance = limit;
                    fillContours = new Map(snapshot._renderContours(limit).map(candidate => [candidate.subpathId, candidate]));
                  }

                  const selected = fillContours.get(subpathId);

                  return selected === undefined || selected.points.length < 6 ? null : buildPolygon([...selected.points]);
                },
            fillBounds?.get(subpathId),
          );
        }
      }

      if (width > 0) {
        let data = buildAuthoredStroke(points, width, contour.closed);

        if (data === null && !contour.closed && this._strokeOptions.cap !== 'butt') {
          // Keep a valid authored mesh while the procedural source renders
          // the round or square cap of an explicit zero-length open contour.
          data = buildLine(points[0]!, points[1]!, points[0]!, points[1]!, width);
        }

        if (data !== null) {
          this.addChild(
            this._createStrokeMesh(
              data,
              snapshot === null
                ? undefined
                : limit => {
                    const selected = selectStrokeContour(subpathId, limit, width);

                    return selected === undefined ? null : buildGraphicsStroke(selected.points, width, selected.closed, selected);
                  },
              strokeBounds?.get(subpathId),
              contour.closed,
              snapshot === null || !contour.curved
                ? undefined
                : (limit, effectiveWidth = width) => selectStrokeContour(subpathId, limit, effectiveWidth)?.points,
            ),
          );
        }
      }
    }

    return this;
  }

  /** Fill a circle and optionally stroke its outline if `lineWidth > 0`. A radius that is not positive draws nothing. */
  public drawCircle(centerX: number, centerY: number, radius: number): this {
    if (!(radius > 0)) {
      return this;
    }

    const data = this._lineWidth > 0 ? buildCircle(centerX, centerY, radius) : buildCircleFill(centerX, centerY, radius);
    const bounds = { x: centerX - radius, y: centerY - radius, width: radius * 2, height: radius * 2 };

    this._appendFill(data, tolerance => buildGraphicsEllipse(centerX, centerY, radius, radius, tolerance), bounds, {
      kind: 'ellipse',
      ...bounds,
    });

    if (this._lineWidth > 0) {
      const width = this._lineWidth;
      // Adding the fill child can enable the stroke reentrantly.
      const points = data.points.length === 0 ? buildCircle(centerX, centerY, radius).points : data.points;
      const stroke = buildAuthoredStroke(points, width, true);

      if (stroke !== null) {
        this.addChild(
          this._createStrokeMesh(
            stroke,
            tolerance => buildGraphicsStroke(buildGraphicsEllipse(centerX, centerY, radius, radius, tolerance, width).points, width, true),
            expandBounds(bounds, width),
            true,
            (tolerance, effectiveWidth = width) => graphicsEllipsePoints(centerX, centerY, radius, radius, tolerance, effectiveWidth),
          ),
        );
      }
    }

    return this;
  }

  /** Fill an ellipse and optionally stroke its outline if `lineWidth > 0`. A radius that is not positive draws nothing. */
  public drawEllipse(centerX: number, centerY: number, radiusX: number, radiusY: number): this {
    if (!(radiusX > 0) || !(radiusY > 0)) {
      return this;
    }

    const data = buildEllipse(centerX, centerY, radiusX, radiusY);
    const bounds = { x: centerX - radiusX, y: centerY - radiusY, width: radiusX * 2, height: radiusY * 2 };

    this._appendFill(data, tolerance => buildGraphicsEllipse(centerX, centerY, radiusX, radiusY, tolerance), bounds, {
      kind: 'ellipse',
      ...bounds,
    });

    if (this._lineWidth > 0) {
      const width = this._lineWidth;
      const stroke = buildAuthoredStroke(data.points, width, true);

      if (stroke !== null) {
        this.addChild(
          this._createStrokeMesh(
            stroke,
            tolerance =>
              buildGraphicsStroke(buildGraphicsEllipse(centerX, centerY, radiusX, radiusY, tolerance, width).points, width, true),
            expandBounds(bounds, width),
            true,
            (tolerance, effectiveWidth = width) => graphicsEllipsePoints(centerX, centerY, radiusX, radiusY, tolerance, effectiveWidth),
          ),
        );
      }
    }

    return this;
  }

  /** Fill a rectangle and optionally stroke its outline if `lineWidth > 0`. */
  public drawRectangle(x: number, y: number, width: number, height: number): this {
    const data = buildRectangle(x, y, width, height);

    this._appendFill(data);

    if (this._lineWidth > 0) {
      this._strokeClosedOutline(data.points);
    }

    return this;
  }

  /**
   * Fill a rounded rectangle and optionally stroke its outline if
   * `lineWidth > 0`. The corner `radius` is clamped to half the smaller side; a
   * radius of `0` is equivalent to {@link drawRectangle}.
   */
  public drawRoundedRectangle(x: number, y: number, width: number, height: number, radius: number): this {
    const { data, bounds, factory, analytic } = roundedRectangleGeometry(x, y, width, height, radius);

    this._appendFill(data, factory, bounds, analytic);

    if (this._lineWidth > 0) {
      const strokeWidth = this._lineWidth;
      const stroke = buildAuthoredStroke(data.points, strokeWidth, true);

      if (stroke !== null) {
        this.addChild(
          this._createStrokeMesh(
            stroke,
            tolerance =>
              buildGraphicsStroke(
                buildGraphicsRoundedRectangle(x, y, width, height, radius, tolerance, strokeWidth).points,
                strokeWidth,
                true,
              ),
            expandBounds(bounds, strokeWidth),
            true,
            (tolerance, effectiveWidth = strokeWidth) =>
              buildGraphicsRoundedRectangle(x, y, width, height, radius, tolerance, effectiveWidth).points,
          ),
        );
      }
    }

    return this;
  }

  /** Resize a single owned, unmodified solid fill without replacing its mesh. @internal */
  public _resizeSolidRoundedRectangle(mesh: RenderNode, width: number, height: number, radius: number): boolean {
    if (
      this._children.length !== 1 ||
      this._children[0] !== mesh ||
      !(mesh instanceof GraphicsMesh) ||
      !this._createdMeshes.has(mesh) ||
      !mesh._autoBatchGeometry
    ) {
      return false;
    }

    mesh._flushRenderData();

    if (mesh.parent !== this || mesh.destroyed) {
      return false;
    }

    if (radius === 0) {
      mesh.updateRectangle(0, 0, width, height);
    } else {
      const { data, bounds, factory, analytic } = roundedRectangleGeometry(0, 0, width, height, radius);
      mesh.setGeometry(data, { bounds, factory, analytic });
    }

    return true;
  }

  /**
   * Fill a regular star polygon and optionally stroke its outline.
   * `innerRadius` defaults to half of `radius`.
   */
  public drawStar(centerX: number, centerY: number, points: number, radius: number, innerRadius: number = radius / 2, rotation = 0): this {
    const data = buildStar(centerX, centerY, points, radius, innerRadius, rotation);

    this._appendFill(data);

    if (this._lineWidth > 0) {
      this._strokeClosedOutline(data.points);
    }

    return this;
  }

  /**
   * Remove all child meshes and reset pen state (position, fill/stroke styles, line width).
   *
   * Meshes created by drawing calls and retained shapes are destroyed. Meshes
   * added with `addChild` are only detached; their owner keeps them.
   */
  public clear(): this {
    for (const child of this.children) {
      if (child instanceof Mesh) {
        child._flushRenderData();
      }
    }

    for (const shape of this._shapes.values()) {
      shape._dispose();
    }

    this._shapes.clear();

    const children = [...this.children];

    this.removeChildren();

    for (const child of children) {
      if (this._createdMeshes.has(child)) {
        child.destroy();
      }
    }

    this._lineWidth = 0;
    this._strokeOptions = defaultStrokeOptions;
    this._fillColor.copy(Color.transparentBlack);
    this._lineColor.copy(Color.black);
    this._fillStyle = this._fillColor;
    this._strokeStyle = this._lineColor;
    this._fillStyleTexture = null;
    this._strokeStyleTexture = null;
    this._destroyOwnedTextures();
    this._currentPoint.set(0, 0);

    return this;
  }

  public override destroy(): void {
    if (this.destroyed) {
      return;
    }

    // A failed flush aborts before anything is released, so pending draws can retry with live geometry.
    for (const child of this.children) {
      if (child instanceof Mesh) {
        child._flushRenderData();
      }
    }

    try {
      super.destroy();
    } finally {
      // Children are already destroyed; only source subscriptions and owned paint remain.
      for (const shape of this._shapes.values()) {
        shape._dispose();
      }

      this._shapes.clear();
      this._fillStyleTexture = null;
      this._strokeStyleTexture = null;
      this._destroyOwnedTextures();
      this._defaultFill?.destroy();
      this._defaultFill = null;
      this._lineColor.destroy();
      this._fillColor.destroy();
      this._currentPoint.destroy();
    }
  }

  /**
   * Resolve an assigned style into the stored paint. A {@link Color} is copied
   * into the solid `colorSlot` (keeping the {@link fillColor} / {@link lineColor}
   * convenience getters in sync) and that slot is returned; `null` reverts to
   * the slot; a {@link Gradient} is cloned so later external mutation cannot
   * change the stored paint.
   */
  private _resolveStyle(style: Color | Gradient | null, colorSlot: Color): Color | Gradient {
    if (style === null) {
      return colorSlot;
    }

    if (style instanceof Color) {
      colorSlot.copy(style);

      return colorSlot;
    }

    return style.clone();
  }

  private _appendFill(
    data: MeshGeometryData,
    factory?: GraphicsGeometryFactory,
    bounds?: GraphicsGeometryBounds,
    analytic?: AnalyticGraphicsShape,
  ): void {
    // A fully transparent solid fill paints nothing - skip the mesh so an unset
    // fill (the default) or an explicit transparent fill costs nothing and never
    // covers what is drawn underneath. Gradients always produce a fill.
    if (this._fillStyle instanceof Color && this._fillStyle.a === 0) {
      return;
    }

    this.addChild(this._createFillMesh(data, factory, bounds, analytic));
  }

  private _createFillMesh(
    data: MeshGeometryData,
    factory?: GraphicsGeometryFactory,
    bounds?: GraphicsGeometryBounds,
    analytic?: AnalyticGraphicsShape,
  ): Mesh {
    if (this._fillStyle instanceof Color) {
      return this._createSolidMesh(data, this._fillStyle, factory, bounds, analytic);
    }

    this._fillStyleTexture ??= this._rasterizeGradient(this._fillStyle);

    return this._createGradientMesh(data, this._fillStyleTexture, factory, bounds);
  }

  private _createStrokeMesh(
    data: MeshGeometryData,
    factory?: GraphicsGeometryFactory,
    bounds?: GraphicsGeometryBounds,
    closed = false,
    flatten?: GraphicsStrokeSource['flatten'],
  ): Mesh {
    const options = this._strokeOptions;
    const styled =
      options.cap !== 'butt' ||
      options.join !== 'miter' ||
      options.miterLimit !== 14 ||
      options.dash.length > 0 ||
      options.alignment !== 'center';
    const projected = options.widthSpace !== 'local' || options.minScreenWidth > 0;

    if (!styled && !projected) {
      if (this._strokeStyle instanceof Color) {
        return this._createSolidMesh(data, this._strokeStyle, factory, bounds);
      }

      this._strokeStyleTexture ??= this._rasterizeGradient(this._strokeStyle);

      return this._createGradientMesh(data, this._strokeStyleTexture, factory, bounds);
    }

    const points = [...data.points];
    const source: GraphicsStrokeSource = { points, closed, width: this._lineWidth, options, flatten };

    if (styled) {
      const styledData = buildStyledGraphicsStroke(points, projected ? 0 : this._lineWidth, closed, options);

      if (!projected && styledData !== null) {
        data = styledData;
      }
    }

    const solid = this._strokeStyle instanceof Color;

    if (!solid) {
      this._strokeStyleTexture ??= this._rasterizeGradient(this._strokeStyle as Gradient);
    }

    const mesh = new GraphicsMesh(data, {
      factory,
      bounds,
      stroke: source,
      ...(solid ? {} : { texture: this._strokeStyleTexture, uvs: graphicsBoundsUvs(data.vertices) }),
    });

    if (solid) {
      mesh.tint = this._strokeStyle as Color;
    }

    this._createdMeshes.add(mesh);

    return mesh;
  }

  private _createSolidMesh(
    data: MeshGeometryData,
    color: Color,
    factory?: GraphicsGeometryFactory,
    bounds?: GraphicsGeometryBounds,
    analytic?: AnalyticGraphicsShape,
  ): Mesh {
    const mesh = new GraphicsMesh(data, { factory, bounds, analytic });

    mesh.tint = color;
    this._createdMeshes.add(mesh);

    return mesh;
  }

  /**
   * Build a textured mesh whose UVs span the shape's local bounding box, so the
   * gradient texture samples across the filled/stroked geometry. The default
   * white tint and vertex color leave the sampled gradient color unmodulated.
   */
  private _createGradientMesh(
    data: MeshGeometryData,
    texture: DataTexture<TextureFormat.Rgba8>,
    factory?: GraphicsGeometryFactory,
    bounds?: GraphicsGeometryBounds,
  ): Mesh {
    const mesh = new GraphicsMesh(data, {
      uvs: graphicsBoundsUvs(data.vertices),
      texture,
      factory,
      bounds,
    });

    this._createdMeshes.add(mesh);

    return mesh;
  }

  private _rasterizeGradient(gradient: Gradient): DataTexture<TextureFormat.Rgba8> {
    const texture = gradient.toTexture(gradientTextureSize, gradientTextureSize, {
      textureOptions: { scaleMode: ScaleModes.Linear },
    });

    this._ownedTextures.add(texture);

    return texture;
  }

  private _destroyOwnedTextures(): void {
    for (const texture of this._ownedTextures) {
      texture.destroy();
    }

    this._ownedTextures.clear();
  }
}

const expandBounds = (bounds: GraphicsGeometryBounds, amount: number): GraphicsGeometryBounds => ({
  x: bounds.x - amount,
  y: bounds.y - amount,
  width: bounds.width + amount * 2,
  height: bounds.height + amount * 2,
});

const buildAuthoredStroke = (points: readonly number[], width: number, closed: boolean): MeshGeometryData | null => {
  const outline = [...points];

  if (closed && (points[0] !== points[points.length - 2] || points[1] !== points[points.length - 1])) {
    outline.push(points[0]!, points[1]!);
  }

  const data = buildPath(outline, width);

  return data.indices.length > 0 ? data : null;
};
