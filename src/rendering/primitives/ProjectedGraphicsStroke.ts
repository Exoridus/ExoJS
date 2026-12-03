import type { MeshGeometryData } from '#math/geometry';
import { Geometry } from '#rendering/geometry/Geometry';

import {
  graphicsBoundsUvs,
  graphicsDetailScale,
  type GraphicsGeometryBounds,
  graphicsGeometryBounds,
  graphicsPixelScale,
} from './adaptiveGraphicsGeometry';
import type { GraphicsStrokeOptions } from './GraphicsStrokeOptions';
import { buildStyledGraphicsStroke } from './strokeGeometry';

/** Snapshot of one authored contour; view geometry never replaces public Mesh arrays. @internal */
export interface GraphicsStrokeSource {
  readonly points: readonly number[];
  readonly closed: boolean;
  readonly width: number;
  readonly options: Readonly<Required<GraphicsStrokeOptions>>;
  readonly flatten?: ((tolerance: number, effectiveLocalWidth: number) => readonly number[] | undefined) | undefined;
}

/** @internal */
export interface StrokeProjection {
  a: number;
  b: number;
  c: number;
  d: number;
}

interface StrokeVariant {
  readonly a: number;
  readonly b: number;
  readonly d: number;
  readonly scale: number;
  readonly data: MeshGeometryData;
  readonly uvs: Float32Array | null;
  readonly geometry: Geometry;
  readonly bounds: GraphicsGeometryBounds;
}

const emptyStroke = (): MeshGeometryData => ({ vertices: new Float32Array(), indices: new Uint16Array(), points: [] });

const sameMetricValue = (first: number, second: number): boolean =>
  first === second || Math.abs(first - second) <= Number.EPSILON * 32 * Math.max(Math.abs(first), Math.abs(second));

const matchesMetric = (variant: StrokeVariant, a: number, b: number, d: number, scale: number): boolean => {
  // Orthogonal multiplication changes the factor only by floating-point
  // roundoff. Keep each diagonal relative to itself so anisotropy cannot hide
  // a material change in the smaller singular direction.
  const magnitude = Math.max(a, Math.abs(b), d, variant.a, Math.abs(variant.b), variant.d);

  return (
    variant.scale === scale &&
    sameMetricValue(variant.a, a) &&
    sameMetricValue(variant.d, d) &&
    Math.abs(variant.b - b) <= Number.EPSILON * 32 * magnitude
  );
};

/** Bounded native tessellations keyed on metric, never camera translation. @internal */
export class ProjectedGraphicsStroke {
  private readonly _variants: StrokeVariant[] = [];
  private _selected: StrokeVariant | null = null;
  private _scale = 0;
  private _physicalScale = 0;
  private readonly _outlines: Array<{ scale: number; width: number; points: readonly number[] }> = [];

  public constructor(
    private readonly _source: GraphicsStrokeSource,
    private readonly _uvBounds: GraphicsGeometryBounds | null,
  ) {}

  public get selected(): StrokeVariant | null {
    return this._selected;
  }

  public update(physical: StrokeProjection, logical: StrokeProjection): boolean {
    const source = this._source;
    const options = source.options;

    if (!(source.width > 0) || !Number.isFinite(source.width)) {
      return this._selectEmpty();
    }

    const viewDependent = options.widthSpace === 'screen' || options.minScreenWidth > 0;
    let a = 1;
    let b = 0;
    let d = 1;

    if (viewDependent) {
      // A and Q*A define congruent screen strokes for any orthogonal Q.
      // The triangular factor of A^T*A removes camera rotation/reflection from
      // the cache key without replacing directional scale with an average.
      a = Math.hypot(logical.a, logical.c);
      b = (logical.a * logical.b + logical.c * logical.d) / a;
      d = Math.abs(logical.a * logical.d - logical.b * logical.c) / a;

      if (!(a > 0) || !(d > 0) || !Number.isFinite(a + b + d)) {
        return this._selectEmpty();
      }
    }

    const pixelScale = graphicsPixelScale(physical.a, physical.b, physical.c, physical.d);

    if (!sameMetricValue(pixelScale, this._physicalScale)) {
      this._physicalScale = pixelScale;
    }

    const scale = graphicsDetailScale(this._physicalScale, this._scale);
    this._scale = scale;
    const current = this._selected;

    if (current !== null && matchesMetric(current, a, b, d, scale)) {
      return false;
    }

    const cached = this._variants.find(variant => matchesMetric(variant, a, b, d, scale));

    if (cached !== undefined) {
      this._selected = cached;

      return current !== cached;
    }

    const tolerance = 0.25 / scale;
    const logicalScale = graphicsPixelScale(a, b, 0, d);
    let outline = source.points;

    if (source.flatten !== undefined) {
      const minimumScale = (a / logicalScale) * d;
      let effectiveWidth = source.width;

      if (options.widthSpace === 'screen') {
        effectiveWidth = Math.max(source.width, options.minScreenWidth) / minimumScale;
      } else if (options.minScreenWidth > 0) {
        effectiveWidth = Math.max(source.width, options.minScreenWidth / minimumScale);
      }

      // Curve helpers bound a centered half-width. A one-sided offset reaches
      // the full width, and upward buckets retain a conservative shared outline.
      if (options.alignment !== 'center') {
        effectiveWidth *= 2;
      }

      const width = Math.min(Number.MAX_VALUE, 2 ** Math.ceil(Math.log2(effectiveWidth)));
      let cachedOutline = this._outlines.find(entry => entry.scale === scale && entry.width === width);

      if (cachedOutline === undefined) {
        cachedOutline = { scale, width, points: source.flatten(tolerance, width) ?? source.points };

        if (this._outlines.length === 3) {
          this._outlines.shift();
        }

        this._outlines.push(cachedOutline);
      }

      outline = cachedOutline.points;
    }

    let data: MeshGeometryData | null;

    if (options.widthSpace === 'screen') {
      const points: number[] = [];
      // Work relative to the first point. Large world coordinates must not
      // consume the significant bits reserved for a subpixel outline.
      const originX = outline[0] ?? 0;
      const originY = outline[1] ?? 0;

      for (let index = 0; index < outline.length; index += 2) {
        const x = outline[index]! - originX;
        const y = outline[index + 1]! - originY;
        points.push(a * x + b * y, d * y);
      }

      const screenTolerance = Math.min(0.25, tolerance * logicalScale);
      data = buildStyledGraphicsStroke(points, Math.max(source.width, options.minScreenWidth), source.closed, options, screenTolerance);

      if (data !== null) {
        for (let index = 0; index < data.vertices.length; index += 2) {
          const y = data.vertices[index + 1]! / d;
          data.vertices[index] = (data.vertices[index]! - b * y) / a + originX;
          data.vertices[index + 1] = y + originY;
        }
      }
    } else {
      let segmentWidths: number[] | undefined;

      if (options.minScreenWidth > 0) {
        segmentWidths = [];
        const count = outline.length / 2;
        const segmentCount = source.closed ? count : count - 1;

        for (let index = 0; index < segmentCount; index++) {
          const next = (index + 1) % count;
          const dx = outline[next * 2]! - outline[index * 2]!;
          const dy = outline[next * 2 + 1]! - outline[index * 2 + 1]!;
          const length = Math.hypot(dx, dy);
          const projectedLength = Math.hypot(a * dx + b * dy, d * dy);
          // A point has no preferred normal: preserve the floor in every
          // direction using the inverse of the smallest singular value.
          const factor = length > 0 ? projectedLength / (a * d * length) : logicalScale / a / d;
          segmentWidths.push(Math.max(source.width, options.minScreenWidth * factor));
        }
      }

      data = buildStyledGraphicsStroke(outline, source.width, source.closed, options, tolerance, segmentWidths);
    }

    this._selected = this._createVariant(data ?? emptyStroke(), a, b, d, scale);

    return true;
  }

  public destroy(): void {
    for (const variant of this._variants) {
      variant.geometry.destroy();
    }

    this._variants.length = 0;
    this._outlines.length = 0;
    this._selected = null;
  }

  private _selectEmpty(): boolean {
    if (this._selected?.scale === -1) {
      return false;
    }

    this._selected = this._variants.find(variant => variant.scale === -1) ?? this._createVariant(emptyStroke(), 0, 0, 0, -1);

    return true;
  }

  private _createVariant(data: MeshGeometryData, a: number, b: number, d: number, scale: number): StrokeVariant {
    const uvs = this._uvBounds === null ? null : graphicsBoundsUvs(data.vertices, this._uvBounds);
    const vertexData = uvs === null ? data.vertices : new Float32Array(data.vertices.length * 2);

    if (uvs !== null) {
      for (let index = 0; index < data.vertices.length; index += 2) {
        vertexData[index * 2] = data.vertices[index]!;
        vertexData[index * 2 + 1] = data.vertices[index + 1]!;
        vertexData[index * 2 + 2] = uvs[index]!;
        vertexData[index * 2 + 3] = uvs[index + 1]!;
      }
    }

    const geometry = new Geometry({
      vertexData,
      indices: data.indices,
      stride: uvs === null ? 8 : 16,
      attributes:
        uvs === null
          ? [{ name: 'a_position', size: 2, type: 'f32', offset: 0, normalized: false }]
          : [
              { name: 'a_position', size: 2, type: 'f32', offset: 0, normalized: false },
              { name: 'a_texcoord', size: 2, type: 'f32', offset: 8, normalized: false },
            ],
    });
    const bounds = data.vertices.length > 0 ? graphicsGeometryBounds(data.vertices) : { x: 0, y: 0, width: 0, height: 0 };
    const variant = { a, b, d, scale, data, uvs, geometry, bounds };

    if (this._variants.length === 3) {
      this._variants.shift()!.geometry.destroy();
    }

    this._variants.push(variant);

    return variant;
  }
}
