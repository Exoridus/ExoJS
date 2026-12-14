import { colorShaderSourcesGlsl, colorShaderSourcesWgsl, spliceGlslPrologue } from '#rendering/colorShaderSources';
import { Geometry } from '#rendering/geometry/Geometry';
import type { AnyMaterial } from '#rendering/material/Material';
import { type AnyMeshMaterial, MeshMaterial } from '#rendering/material/MeshMaterial';
import { INSTANCE_TRANSFORM_GLSL, INSTANCE_TRANSFORM_WGSL } from '#rendering/shader/instanceContract';
import { Shader } from '#rendering/shader/Shader';

import type { GraphicsGeometryBounds } from './adaptiveGraphicsGeometry';
import analyticFragment from './shaders/analytic-graphics.frag';
import analyticVertex from './shaders/analytic-graphics.vert';
import analyticWgsl from './shaders/analytic-graphics.wgsl';
import analyticBatchVertex from './shaders/analytic-graphics-batch.vert';
import analyticBatchWgsl from './shaders/analytic-graphics-batch.wgsl';
import analyticCoverageWgsl from './shaders/analytic-graphics-coverage.wgsl';

/** @internal */
export interface AnalyticGraphicsShape {
  readonly kind: 'ellipse' | 'roundedRectangle';
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly radius?: number;
}

/** Internal coverage geometry; the owning Mesh keeps its logical shape bounds. @internal */
export interface AnalyticGraphicsFill {
  readonly vertices: Float32Array;
  readonly indices: Uint16Array;
  readonly uvs: Float32Array;
  readonly geometry: Geometry;
  readonly material: AnyMeshMaterial;
  /** Contains every eligible padded hull, before a camera/target is available. */
  readonly bounds: GraphicsGeometryBounds;

  /** Full local-to-target-pixel linear transform, in Exo's row-major order. */
  update(a: number, b: number, c: number, d: number): boolean;
  destroy(): void;
}

interface SharedMaterial {
  readonly material: AnyMeshMaterial;
  batchMaterial: AnyMeshMaterial | null;
  references: number;
}

let sharedMaterial: SharedMaterial | null = null;
const analyticMaterials = new WeakMap<AnyMaterial, SharedMaterial>();
let shader: Shader | null = null;
let batchShader: Shader | null = null;

// Cover the shader's half-pixel ramp and every sample of an MSAA edge pixel.
const pixelReserve = 2;
const minimumProjectedRadius = 2;

const acquireMaterial = (): SharedMaterial => {
  let shared = sharedMaterial;

  if (shared === null) {
    shader ??= new Shader({
      glsl: { vertex: analyticVertex, fragment: spliceGlslPrologue(analyticFragment, colorShaderSourcesGlsl) },
      wgsl: `${colorShaderSourcesWgsl}\n${analyticWgsl}\n${analyticCoverageWgsl}`,
    });

    shared = {
      batchMaterial: null,
      references: 0,
      material: new MeshMaterial({ shader }),
    };
    sharedMaterial = shared;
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

  if (sharedMaterial === shared) {
    sharedMaterial = null;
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
export const retainAnalyticGraphicsMaterial = (material: AnyMaterial): (() => void) | null => {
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

/** Native transform-slot variant used only while packing compatible Graphics fills. @internal */
export const analyticGraphicsBatchMaterial = (material: AnyMaterial): AnyMeshMaterial | null => {
  const shared = analyticMaterials.get(material);

  if (shared === undefined) {
    return null;
  }

  if (shared.batchMaterial === null) {
    batchShader ??= new Shader({
      glsl: {
        vertex: `#version 300 es\n${INSTANCE_TRANSFORM_GLSL}\n${analyticBatchVertex}`,
        fragment: spliceGlslPrologue(analyticFragment, colorShaderSourcesGlsl),
      },
      wgsl: `${colorShaderSourcesWgsl}\n${INSTANCE_TRANSFORM_WGSL}\n${analyticBatchWgsl}\n${analyticCoverageWgsl}`,
    });
    shared.batchMaterial = new MeshMaterial({ shader: batchShader });
    analyticMaterials.set(shared.batchMaterial, shared);
  }

  return shared.batchMaterial;
};

/** Largest singular value, scaled first to keep intermediate products finite. */
const maximumScale = (a: number, b: number, c: number, d: number): number => {
  const scale = Math.max(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d));

  if (scale === 0 || !Number.isFinite(scale)) {
    return scale;
  }

  a /= scale;
  b /= scale;
  c /= scale;
  d /= scale;

  const xx = a * a + c * c;
  const yy = b * b + d * d;

  return scale * Math.sqrt((xx + yy + Math.hypot(xx - yy, 2 * (a * b + c * d))) / 2);
};

class AnalyticFill implements AnalyticGraphicsFill {
  public readonly vertices: Float32Array;
  public readonly indices: Uint16Array;
  public readonly uvs: Float32Array;
  public readonly geometry: Geometry;
  public readonly material: AnyMeshMaterial;
  public readonly bounds: GraphicsGeometryBounds;

  private readonly _data: Float32Array;
  private readonly _halfWidth: number;
  private readonly _halfHeight: number;
  private readonly _radius: number;
  private readonly _shared: SharedMaterial;
  private _linearA = Number.NaN;
  private _linearB = 0;
  private _linearC = 0;
  private _linearD = 0;
  private _paddingX = Number.NaN;
  private _paddingY = Number.NaN;
  private _destroyed = false;

  public constructor(private readonly _shape: AnalyticGraphicsShape) {
    this._halfWidth = _shape.width / 2;
    this._halfHeight = _shape.height / 2;
    this._radius = _shape.kind === 'ellipse' ? 0 : Math.min(Math.abs(_shape.radius ?? 0), this._halfWidth, this._halfHeight);
    const vertexCount = _shape.kind === 'ellipse' ? 4 : 16;
    this.vertices = new Float32Array(vertexCount * 2);
    this.uvs = new Float32Array(vertexCount * 2);
    this._data = new Float32Array(vertexCount * 4);
    this.indices = _shape.kind === 'ellipse' ? new Uint16Array([0, 1, 2, 1, 3, 2]) : new Uint16Array(54);

    if (_shape.kind === 'roundedRectangle') {
      for (let row = 0; row < 3; row++) {
        for (let column = 0; column < 3; column++) {
          const vertex = row * 4 + column;
          const index = (row * 3 + column) * 6;
          this.indices[index] = vertex;
          this.indices[index + 1] = vertex + 1;
          this.indices[index + 2] = vertex + 4;
          this.indices[index + 3] = vertex + 1;
          this.indices[index + 4] = vertex + 5;
          this.indices[index + 5] = vertex + 4;
        }
      }
    }

    // Eligibility bounds the inverse pixel transform before any renderer has
    // visited this shape. For B = A * diag(halfWidth, halfHeight), sigmaMin(B)
    // >= minimumProjectedRadius bounds each inverse-A row by the respective
    // half-extent / minimumProjectedRadius. Rounded corners additionally bound
    // both rows by radius / minimumProjectedRadius. Cover the full reserved
    // quad, not just the shader's nonlinear distance ramp, and round outward
    // exactly as its Float32 positions can round.
    const paddingX = (pixelReserve * (this._radius > 0 ? this._radius : this._halfWidth)) / minimumProjectedRadius;
    const paddingY = (pixelReserve * (this._radius > 0 ? this._radius : this._halfHeight)) / minimumProjectedRadius;
    const left = Math.min(_shape.x - paddingX, Math.fround(_shape.x - paddingX));
    const top = Math.min(_shape.y - paddingY, Math.fround(_shape.y - paddingY));
    const right = Math.max(_shape.x + _shape.width + paddingX, Math.fround(_shape.x + _shape.width + paddingX));
    const bottom = Math.max(_shape.y + _shape.height + paddingY, Math.fround(_shape.y + _shape.height + paddingY));
    this.bounds = { x: left, y: top, width: right - left, height: bottom - top };
    this._shared = acquireMaterial();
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

  public update(a: number, b: number, c: number, d: number): boolean {
    if (this._destroyed) {
      return false;
    }

    // Camera translation leaves the linear projection and its coverage unchanged.
    if (a === this._linearA && b === this._linearB && c === this._linearC && d === this._linearD) {
      return true;
    }

    const determinant = a * d - b * c;
    const scale = maximumScale(a, b, c, d);
    const shapeA = a * this._halfWidth;
    const shapeB = b * this._halfHeight;
    const shapeC = c * this._halfWidth;
    const shapeD = d * this._halfHeight;
    const maximumRadius = maximumScale(shapeA, shapeB, shapeC, shapeD);
    const minimumRadius = Math.abs(shapeA * shapeD - shapeB * shapeC) / maximumRadius;

    // The distance ramp is a boundary approximation. Subpixel interiors,
    // highly eccentric tips and ill-conditioned transforms use tessellation.
    if (
      !Number.isFinite(determinant) ||
      !Number.isFinite(maximumRadius) ||
      !Number.isFinite(minimumRadius) ||
      minimumRadius < minimumProjectedRadius ||
      maximumRadius > 1048576 ||
      minimumRadius * 4096 < maximumRadius
    ) {
      return false;
    }

    const minimumScale = Math.abs(determinant) / scale;

    if (this._shape.kind === 'ellipse') {
      if ((minimumRadius * minimumRadius) / maximumRadius < 0.5) {
        return false;
      }
    } else if (
      this._radius > 0 &&
      (this._radius * minimumScale < minimumProjectedRadius || (this._radius * minimumScale * minimumScale) / scale < 0.5)
    ) {
      return false;
    }

    const paddingX = (pixelReserve * Math.hypot(d, b)) / Math.abs(determinant);
    const paddingY = (pixelReserve * Math.hypot(c, a)) / Math.abs(determinant);
    const left = this._shape.x - paddingX;
    const top = this._shape.y - paddingY;
    const right = this._shape.x + this._shape.width + paddingX;
    const bottom = this._shape.y + this._shape.height + paddingY;
    const innerLeft = this._shape.x + this._radius;
    const innerTop = this._shape.y + this._radius;
    const innerRight = this._shape.x + this._shape.width - this._radius;
    const innerBottom = this._shape.y + this._shape.height - this._radius;
    const errorX = Math.max(
      Math.abs(Math.fround(left) - left),
      Math.abs(Math.fround(right) - right),
      Math.abs(Math.fround(innerLeft) - innerLeft),
      Math.abs(Math.fround(innerRight) - innerRight),
    );
    const errorY = Math.max(
      Math.abs(Math.fround(top) - top),
      Math.abs(Math.fround(bottom) - bottom),
      Math.abs(Math.fround(innerTop) - innerTop),
      Math.abs(Math.fround(innerBottom) - innerBottom),
    );

    if (
      !Number.isFinite(paddingX + paddingY) ||
      !Number.isFinite(errorX + errorY) ||
      Math.max(Math.abs(a) * errorX + Math.abs(b) * errorY, Math.abs(c) * errorX + Math.abs(d) * errorY) > 0.125
    ) {
      return false;
    }

    this._linearA = a;
    this._linearB = b;
    this._linearC = c;
    this._linearD = d;

    if (paddingX === this._paddingX && paddingY === this._paddingY) {
      return true;
    }

    this._paddingX = paddingX;
    this._paddingY = paddingY;
    let changed = false;

    if (this._shape.kind === 'ellipse') {
      const centerX = this._shape.x + this._halfWidth;
      const centerY = this._shape.y + this._halfHeight;

      for (let index = 0; index < 4; index++) {
        const x = (index & 1) === 0 ? left : right;
        const y = index < 2 ? top : bottom;

        if (this._writeVertex(index, x, y, (x - centerX) / this._halfWidth, (y - centerY) / this._halfHeight)) {
          changed = true;
        }
      }
    } else {
      // Collapsing the inner coordinate intervals to zero gives four unit-circle
      // corners, four linear edge strips and a filled center with one material.
      // Shared vertices keep the field continuous where those nine cells meet.
      const outerU = 1 + paddingX / this._radius;
      const outerV = 1 + paddingY / this._radius;

      for (let row = 0; row < 4; row++) {
        let y = innerTop;
        let v = 0;

        if (row === 0) {
          y = top;
          v = -outerV;
        } else if (row === 2) {
          y = innerBottom;
        } else if (row === 3) {
          y = bottom;
          v = outerV;
        }

        for (let column = 0; column < 4; column++) {
          let x = innerLeft;
          let u = 0;

          if (column === 0) {
            x = left;
            u = -outerU;
          } else if (column === 2) {
            x = innerRight;
          } else if (column === 3) {
            x = right;
            u = outerU;
          }

          if (this._writeVertex(row * 4 + column, x, y, u, v)) {
            changed = true;
          }
        }
      }
    }

    if (changed) {
      this.geometry.invalidate();
    }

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

  private _writeVertex(index: number, x: number, y: number, u: number, v: number): boolean {
    x = Math.fround(x);
    y = Math.fround(y);
    u = Math.fround(u);
    v = Math.fround(v);

    // Rotation can perturb double-precision padding without changing any GPU
    // value. Compare the encoded data, including signed zero, before dirtying it.
    if (
      Object.is(this._data[index * 4], x) &&
      Object.is(this._data[index * 4 + 1], y) &&
      Object.is(this._data[index * 4 + 2], u) &&
      Object.is(this._data[index * 4 + 3], v)
    ) {
      return false;
    }

    this.vertices[index * 2] = this._data[index * 4] = x;
    this.vertices[index * 2 + 1] = this._data[index * 4 + 1] = y;
    this.uvs[index * 2] = this._data[index * 4 + 2] = u;
    this.uvs[index * 2 + 1] = this._data[index * 4 + 3] = v;

    return true;
  }
}

/** Acquire a solid fill's internal resources; callers must check `update` before drawing. @internal */
export const createAnalyticGraphicsFill = (shape: AnalyticGraphicsShape): AnalyticGraphicsFill | null => {
  if (
    !Number.isFinite(shape.x) ||
    !Number.isFinite(shape.y) ||
    !Number.isFinite(shape.width) ||
    !Number.isFinite(shape.height) ||
    shape.width <= 0 ||
    shape.height <= 0 ||
    (shape.kind === 'roundedRectangle' && (!Number.isFinite(shape.radius ?? 0) || (shape.radius ?? 0) === 0))
  ) {
    return null;
  }

  return new AnalyticFill({ ...shape });
};
