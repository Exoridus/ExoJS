import { colorShaderSourcesGlsl, colorShaderSourcesWgsl, spliceGlslPrologue } from '#rendering/colorShaderSources';
import { Geometry } from '#rendering/geometry/Geometry';
import type { AnyMaterial } from '#rendering/material/Material';
import { type AnyMeshMaterial, MeshMaterial } from '#rendering/material/MeshMaterial';
import { INSTANCE_TRANSFORM_GLSL, INSTANCE_TRANSFORM_WGSL } from '#rendering/shader/instanceContract';
import { Shader } from '#rendering/shader/Shader';

import type { GraphicsGeometryBounds } from './adaptiveGraphicsGeometry';
import type { GraphicsStrokeOptions } from './GraphicsStrokeOptions';
import analyticFragment from './shaders/analytic-stroke.frag';
import analyticVertex from './shaders/analytic-stroke.vert';
import analyticWgsl from './shaders/analytic-stroke.wgsl';
import analyticBatchVertex from './shaders/analytic-stroke-batch.vert';
import analyticBatchWgsl from './shaders/analytic-stroke-batch.wgsl';
import analyticCoverageWgsl from './shaders/analytic-stroke-coverage.wgsl';

/** A linear transform in Exo's row-major order. @internal */
export interface GraphicsStrokeTransform {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
}

/** Internal straight-stroke coverage resources, separate from authored mesh data. @internal */
export interface AnalyticGraphicsStroke {
  readonly vertices: Float32Array;
  readonly indices: Uint16Array;
  readonly uvs: Float32Array;
  readonly geometry: Geometry;
  readonly material: AnyMeshMaterial;
  /** Bounds of the encoded, padded hull after the last successful update. */
  readonly bounds: GraphicsGeometryBounds;

  /** Physical target pixels control AA; enclosing-screen logical pixels control width. */
  update(physical: GraphicsStrokeTransform, logical: GraphicsStrokeTransform): boolean;
  destroy(): void;
}

interface SharedMaterial {
  readonly family: number;
  readonly material: AnyMeshMaterial;
  batchMaterial: AnyMeshMaterial | null;
  references: number;
}

const sharedMaterials: Array<SharedMaterial | null> = [null, null];
const shaders: Array<Shader | null> = [null, null];
const batchShaders: Array<Shader | null> = [null, null];
const analyticMaterials = new WeakMap<AnyMaterial, SharedMaterial>();

// Cover the shader ramp and every sample of an MSAA edge pixel.
const pixelReserve = 2;
const pixelPrecision = 1 / 1024;
const float32RelativeSpacing = 2 ** -23;
// Edge integrals use squared distances and cross products. Leave headroom
// below sqrt(Float32.MAX_VALUE), including differences of opposite corners.
const maximumFieldCoordinate = 2 ** 60;

const createShader = (family: number, batch: boolean): Shader => {
  const fragment = spliceGlslPrologue(analyticFragment, `${colorShaderSourcesGlsl}\n#define EXO_STROKE_ROUND ${family}\n`);
  const coverage = `const analyticStrokeRound: bool = ${family === 1 ? 'true' : 'false'};\n${analyticCoverageWgsl}`;

  return new Shader({
    glsl: {
      vertex: batch ? `#version 300 es\n${INSTANCE_TRANSFORM_GLSL}\n${analyticBatchVertex}` : analyticVertex,
      fragment,
    },
    wgsl: batch
      ? `${colorShaderSourcesWgsl}\n${INSTANCE_TRANSFORM_WGSL}\n${analyticBatchWgsl}\n${coverage}`
      : `${colorShaderSourcesWgsl}\n${analyticWgsl}\n${coverage}`,
  });
};

const acquireMaterial = (round: boolean): SharedMaterial => {
  const family = round ? 1 : 0;
  let shared = sharedMaterials[family];

  if (shared == null) {
    const shader = (shaders[family] ??= createShader(family, false));
    shared = { family, material: new MeshMaterial({ shader }), batchMaterial: null, references: 0 };
    sharedMaterials[family] = shared;
    analyticMaterials.set(shared.material, shared);
  }

  shared.references++;

  return shared;
};

const releaseMaterial = (shared: SharedMaterial): void => {
  if (shared.references <= 0) {
    return;
  }

  shared.references--;

  if (shared.references !== 0) {
    return;
  }

  if (sharedMaterials[shared.family] === shared) {
    sharedMaterials[shared.family] = null;
  }

  analyticMaterials.delete(shared.material);

  if (shared.batchMaterial !== null) {
    analyticMaterials.delete(shared.batchMaterial);
  }

  try {
    shared.material.destroy();
  } finally {
    shared.batchMaterial?.destroy();
  }
};

/** Retain once per renderer material resource; release after backend disconnect. @internal */
export const retainAnalyticGraphicsStrokeMaterial = (material: AnyMaterial): (() => void) | null => {
  const shared = analyticMaterials.get(material);

  if (shared === undefined) {
    return null;
  }

  shared.references++;
  let released = false;

  return () => {
    if (!released) {
      released = true;
      releaseMaterial(shared);
    }
  };
};

/** Native transform-slot variant for compatible straight Graphics strokes. @internal */
export const analyticGraphicsStrokeBatchMaterial = (material: AnyMaterial): AnyMeshMaterial | null => {
  const shared = analyticMaterials.get(material);

  if (shared === undefined) {
    return null;
  }

  if (shared.batchMaterial === null) {
    const shader = (batchShaders[shared.family] ??= createShader(shared.family, true));
    shared.batchMaterial = new MeshMaterial({ shader });
    analyticMaterials.set(shared.batchMaterial, shared);
  }

  return shared.batchMaterial;
};

class AnalyticStroke implements AnalyticGraphicsStroke {
  public readonly vertices: Float32Array;
  public readonly indices: Uint16Array;
  public readonly uvs: Float32Array;
  public readonly geometry: Geometry;
  public readonly material: AnyMeshMaterial;

  private readonly _data: Float32Array;
  private readonly _pending: Float32Array;
  private readonly _bounds = { x: 0, y: 0, width: 0, height: 0 };
  private readonly _shared: SharedMaterial;
  private readonly _centerX: number;
  private readonly _centerY: number;
  private readonly _length: number;
  private readonly _tangentX: number;
  private readonly _tangentY: number;
  private readonly _screenWidth: boolean;
  private readonly _minimumWidth: number;
  private readonly _cap: 'butt' | 'round' | 'square';
  private _physicalA = Number.NaN;
  private _physicalB = Number.NaN;
  private _physicalC = Number.NaN;
  private _physicalD = Number.NaN;
  private _logicalA = Number.NaN;
  private _logicalB = Number.NaN;
  private _logicalC = Number.NaN;
  private _logicalD = Number.NaN;
  private _destroyed = false;

  public constructor(
    points: readonly number[],
    private readonly _width: number,
    options: Readonly<Required<GraphicsStrokeOptions>>,
  ) {
    const dx = points[2]! - points[0]!;
    const dy = points[3]! - points[1]!;
    this._length = Math.hypot(dx, dy);
    this._centerX = points[0]! + dx / 2;
    this._centerY = points[1]! + dy / 2;
    this._tangentX = this._length > 0 ? dx / this._length : 1;
    this._tangentY = this._length > 0 ? dy / this._length : 0;
    this._screenWidth = options.widthSpace === 'screen';
    this._minimumWidth = options.minScreenWidth;
    this._cap = options.cap;

    const vertexCount = 4;
    this.vertices = new Float32Array(vertexCount * 2);
    this.uvs = new Float32Array(vertexCount * 2);
    this._data = new Float32Array(vertexCount * 4);
    this._pending = new Float32Array(vertexCount * 4);
    this.indices = new Uint16Array([0, 1, 2, 1, 3, 2]);

    this._shared = acquireMaterial(this._cap === 'round');
    this.material = this._shared.material;
    this.geometry = new Geometry({
      attributes: [
        { name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 },
        { name: 'a_texcoord', size: 2, type: 'f32', normalized: false, offset: 8 },
      ],
      vertexData: this._data,
      stride: 16,
      indices: this.indices,
      usage: 'dynamic',
    });
  }

  public get bounds(): GraphicsGeometryBounds {
    return this._bounds;
  }

  public update(physical: GraphicsStrokeTransform, logical: GraphicsStrokeTransform): boolean {
    if (this._destroyed) {
      return false;
    }

    if (
      physical.a === this._physicalA &&
      physical.b === this._physicalB &&
      physical.c === this._physicalC &&
      physical.d === this._physicalD &&
      logical.a === this._logicalA &&
      logical.b === this._logicalB &&
      logical.c === this._logicalC &&
      logical.d === this._logicalD
    ) {
      return true;
    }

    // Normalize before taking determinants so finite large/small transforms do
    // not overflow merely while deciding the stroke metric or inverse padding.
    const logicalScale = Math.max(Math.abs(logical.a), Math.abs(logical.b), Math.abs(logical.c), Math.abs(logical.d));

    if (!(logicalScale > 0) || !Number.isFinite(logicalScale)) {
      return false;
    }

    const a = logical.a / logicalScale;
    const b = logical.b / logicalScale;
    const c = logical.c / logicalScale;
    const d = logical.d / logicalScale;
    const determinant = a * d - b * c;

    if (determinant === 0) {
      return false;
    }

    let tangentX = this._tangentX;
    let tangentY = this._tangentY;
    let normalX = -tangentY;
    let normalY = tangentX;
    let halfLength = this._length / 2;
    let halfWidth = this._width / 2;
    const projectedX = a * tangentX + b * tangentY;
    const projectedY = c * tangentX + d * tangentY;
    const projectedLength = Math.hypot(projectedX, projectedY);

    if (this._screenWidth) {
      const alongScale = logicalScale * projectedLength;
      const normalScale = determinant * projectedLength * logicalScale;
      // These basis vectors map a screen-space tangent and perpendicular back
      // to local coordinates. The centerline itself remains authored locally.
      normalX = (-d * projectedY - b * projectedX) / normalScale;
      normalY = (c * projectedY + a * projectedX) / normalScale;
      tangentX /= alongScale;
      tangentY /= alongScale;
      halfLength *= alongScale;
      halfWidth = Math.max(this._width, this._minimumWidth) / 2;
    } else if (this._minimumWidth > 0) {
      // Perpendicular thickness is w*abs(det(A))/length(A*t), not length(A*n).
      let minimumFactor = projectedLength;

      if (this._length === 0) {
        // A cap dot has no preferred normal. Its minimum diameter therefore
        // uses 1/sigmaMin(A) = sigmaMax(A)/abs(det(A)) in every direction.
        const columnX = a * a + c * c;
        const columnY = b * b + d * d;
        minimumFactor = Math.sqrt((columnX + columnY + Math.hypot(columnX - columnY, 2 * (a * b + c * d))) / 2);
      }

      const minimumHalfWidth = (this._minimumWidth * minimumFactor) / (2 * logicalScale * Math.abs(determinant));
      halfWidth = Math.max(halfWidth, minimumHalfWidth);
    }

    const physicalA = physical.a * tangentX + physical.b * tangentY;
    const physicalB = physical.a * normalX + physical.b * normalY;
    const physicalC = physical.c * tangentX + physical.d * tangentY;
    const physicalD = physical.c * normalX + physical.d * normalY;
    const physicalScale = Math.max(Math.abs(physicalA), Math.abs(physicalB), Math.abs(physicalC), Math.abs(physicalD));

    if (
      !(physicalScale > 0) ||
      !Number.isFinite(physicalScale) ||
      !(halfLength >= 0) ||
      (halfLength === 0 && this._cap === 'butt') ||
      !(halfWidth > 0)
    ) {
      return false;
    }

    const pa = physicalA / physicalScale;
    const pb = physicalB / physicalScale;
    const pc = physicalC / physicalScale;
    const pd = physicalD / physicalScale;
    const physicalDeterminant = pa * pd - pb * pc;
    const inverseScale = physicalScale * Math.abs(physicalDeterminant);
    const alongPadding = (pixelReserve * Math.hypot(pd, pb)) / inverseScale;
    const acrossPadding = (pixelReserve * Math.hypot(pc, pa)) / inverseScale;

    if (!Number.isFinite(halfLength + halfWidth + alongPadding + acrossPadding)) {
      return false;
    }

    const round = this._cap === 'round';
    const columns = 2;
    const bodyExtent = halfLength + (this._cap === 'square' ? halfWidth : 0);
    // Equal metric padding lets each vertex carry the entire capsule using
    // standard UVs: abs(u) - abs(v) is its flat half-length in radius units.
    // Both endpoints then share one affine field, including subpixel segments.
    const roundExtent = halfWidth + Math.max(alongPadding, acrossPadding);
    const alongExtent = round ? halfLength + roundExtent : bodyExtent + alongPadding;
    const acrossExtent = round ? roundExtent : halfWidth + acrossPadding;
    const encodedAlong = Math.fround(alongExtent / (round ? halfWidth : bodyExtent));
    const encodedAcross = Math.fround(acrossExtent / halfWidth);
    const alongPhysicalScale = Math.hypot(physicalA, physicalC);
    const acrossPhysicalScale = Math.hypot(physicalB, physicalD);
    const fieldSpacing =
      float32RelativeSpacing *
      Math.max(encodedAlong * (round ? halfWidth : bodyExtent) * alongPhysicalScale, encodedAcross * halfWidth * acrossPhysicalScale);

    // Exact endpoint subtraction does not guarantee a precise field between
    // those endpoints. Bound one Float32 unit in either normalized coordinate
    // in physical pixels, and prevent overflow inside the fragment integrals.
    if (!Number.isFinite(fieldSpacing) || fieldSpacing > pixelPrecision || Math.max(encodedAlong, encodedAcross) > maximumFieldCoordinate) {
      return false;
    }

    if (round) {
      const encodedHalfLength = Math.fround(encodedAlong - encodedAcross);
      const encodedRadius = alongExtent / encodedAlong;
      const endpointError = Math.abs(encodedRadius * encodedHalfLength - halfLength) * alongPhysicalScale;

      // Subtraction at very high aspect ratios can move a cap even while the
      // quad positions remain finite. Bound that physical drift explicitly.
      if (!Number.isFinite(endpointError) || endpointError > pixelPrecision) {
        return false;
      }
    }

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (let row = 0; row < 2; row++) {
      const across = row === 0 ? -acrossExtent : acrossExtent;

      for (let column = 0; column < columns; column++) {
        const along = column === 0 ? -alongExtent : alongExtent;
        const x = this._centerX + tangentX * along + normalX * across;
        const y = this._centerY + tangentY * along + normalY * across;
        const encodedX = Math.fround(x);
        const encodedY = Math.fround(y);
        const encodedU = column === 0 ? -encodedAlong : encodedAlong;
        const encodedV = row === 0 ? -encodedAcross : encodedAcross;
        const errorX = Math.abs(encodedX - x);
        const errorY = Math.abs(encodedY - y);

        if (
          !Number.isFinite(encodedX) ||
          !Number.isFinite(encodedY) ||
          !Number.isFinite(encodedU) ||
          !Number.isFinite(encodedV) ||
          Math.max(
            Math.abs(physical.a) * errorX + Math.abs(physical.b) * errorY,
            Math.abs(physical.c) * errorX + Math.abs(physical.d) * errorY,
          ) > 0.125
        ) {
          return false;
        }

        const offset = (row * columns + column) * 4;
        this._pending[offset] = encodedX;
        this._pending[offset + 1] = encodedY;
        this._pending[offset + 2] = encodedU;
        this._pending[offset + 3] = encodedV;
        minX = Math.min(minX, encodedX);
        minY = Math.min(minY, encodedY);
        maxX = Math.max(maxX, encodedX);
        maxY = Math.max(maxY, encodedY);
      }
    }

    let changed = false;

    for (let offset = 0; offset < this._data.length; offset++) {
      if (!Object.is(this._data[offset], this._pending[offset])) {
        changed = true;
        break;
      }
    }

    if (changed) {
      this._data.set(this._pending);

      for (let vertex = 0; vertex < this.vertices.length / 2; vertex++) {
        this.vertices[vertex * 2] = this._data[vertex * 4]!;
        this.vertices[vertex * 2 + 1] = this._data[vertex * 4 + 1]!;
        this.uvs[vertex * 2] = this._data[vertex * 4 + 2]!;
        this.uvs[vertex * 2 + 1] = this._data[vertex * 4 + 3]!;
      }

      this.geometry.invalidate();
    }

    this._bounds.x = minX;
    this._bounds.y = minY;
    this._bounds.width = maxX - minX;
    this._bounds.height = maxY - minY;
    this._physicalA = physical.a;
    this._physicalB = physical.b;
    this._physicalC = physical.c;
    this._physicalD = physical.d;
    this._logicalA = logical.a;
    this._logicalB = logical.b;
    this._logicalC = logical.c;
    this._logicalD = logical.d;

    return true;
  }

  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;
    this.geometry.destroy();
    releaseMaterial(this._shared);
  }
}

/** The owner verifies the source is open; callers must check `update` before drawing. @internal */
export const createAnalyticGraphicsStroke = (
  points: readonly number[],
  width: number,
  options: Readonly<Required<GraphicsStrokeOptions>>,
): AnalyticGraphicsStroke | null => {
  if (
    points.length !== 4 ||
    !points.every(Number.isFinite) ||
    !Number.isFinite(width) ||
    width <= 0 ||
    !Number.isFinite(options.minScreenWidth) ||
    options.minScreenWidth < 0 ||
    options.dash.length > 0 ||
    options.alignment !== 'center'
  ) {
    return null;
  }

  const length = Math.hypot(points[2]! - points[0]!, points[3]! - points[1]!);

  if (!Number.isFinite(length) || (length === 0 && options.cap === 'butt')) {
    return null;
  }

  return new AnalyticStroke(points, width, options);
};
