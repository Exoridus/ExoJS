import { colorShaderSourcesGlsl, colorShaderSourcesWgsl, spliceGlslPrologue } from '#rendering/colorShaderSources';
import { Geometry } from '#rendering/geometry/Geometry';
import type { AnyMaterial } from '#rendering/material/Material';
import { type AnyMeshMaterial, MeshMaterial } from '#rendering/material/MeshMaterial';
import { INSTANCE_TRANSFORM_GLSL, INSTANCE_TRANSFORM_WGSL } from '#rendering/shader/instanceContract';
import { Shader } from '#rendering/shader/Shader';
import { UniformType } from '#rendering/uniforms/UniformType';

import { type GraphicsGeometryBounds, graphicsPixelScale } from './adaptiveGraphicsGeometry';
import type { GraphicsStrokeTransform } from './analyticGraphicsStroke';
import { createGpuStrokeTopology, gpuStrokeSimilarityTolerance, type GpuStrokeTopology } from './gpuStrokeTopology';
import type { GraphicsStrokeOptions } from './GraphicsStrokeOptions';
import type { GraphicsStrokeSource } from './ProjectedGraphicsStroke';
import analyticFragment from './shaders/analytic-stroke.frag';
import analyticCoverage from './shaders/analytic-stroke-coverage.wgsl';
import vertex from './shaders/gpu-stroke.vert';
import wgsl from './shaders/gpu-stroke.wgsl';
import batchVertex from './shaders/gpu-stroke-batch.vert';
import batchWgsl from './shaders/gpu-stroke-batch.wgsl';
import expansion from './shaders/gpu-stroke-expansion.vert';
import expansionWgsl from './shaders/gpu-stroke-expansion.wgsl';
import pathFragment from './shaders/gpu-stroke-path.frag';
import pathExpansion from './shaders/gpu-stroke-path.vert';
import pathExpansionWgsl from './shaders/gpu-stroke-path.wgsl';
import pathCoverage from './shaders/gpu-stroke-path-coverage.wgsl';

/** Private native Mesh encoding; public arrays always retain authored geometry. @internal */
export interface GpuGraphicsStroke {
  readonly vertices: Float32Array;
  readonly uvs: Float32Array;
  readonly colors: Uint32Array;
  readonly indices: Uint16Array;
  readonly geometry: Geometry;
  readonly material: AnyMeshMaterial;
  readonly bounds: GraphicsGeometryBounds;
  /** Bounds can change while the immutable geometry version stays constant. */
  readonly boundsVersion: number;
  update(physical: GraphicsStrokeTransform, logical: GraphicsStrokeTransform, resolution: number): boolean;
  destroy(): void;
}

interface SharedMaterial {
  readonly key: string;
  readonly family: number;
  readonly parameters: readonly [number, number, number, number];
  readonly material: AnyMeshMaterial;
  batchMaterial: AnyMeshMaterial | null;
  references: number;
}

const uniformFields = { uStroke: UniformType.Vec4 } as const;
const shaders: Array<Shader<typeof uniformFields> | undefined> = [];
const batchShaders: Array<Shader<typeof uniformFields> | undefined> = [];
const sharedMaterials = new Map<string, SharedMaterial>();
const nativeMaterials = new WeakMap<AnyMaterial, SharedMaterial>();
// Renderer leases can outlive every authored owner, so bound resident styles.
const maximumSharedMaterials = 128;
const floatSpacing = 2 ** -23;
const fieldPrecision = 1 / 1024;
// Squaring either a local or projected half-segment must stay normal in f32.
const minimumShaderLength = 2 ** -60;

const sameProjection = (physical: number, logical: number, resolution: number): boolean => {
  const expected = physical / resolution;

  return expected === logical || Math.abs(expected - logical) <= Number.EPSILON * 64 * Math.max(Math.abs(expected), Math.abs(logical));
};

const createShader = (family: number, batch: boolean): Shader<typeof uniformFields> => {
  const path = family >= 3;
  let cap = family;

  if (path) {
    cap = family === 4 ? 2 : 0;
  }

  const mainVertex = batch ? spliceGlslPrologue(batchVertex, INSTANCE_TRANSFORM_GLSL) : vertex;
  const glslVertex = spliceGlslPrologue(
    mainVertex.replace('void main()', `${path ? pathExpansion : expansion}\nvoid main()`),
    `#define EXO_GPU_CAP ${cap}\n`,
  );

  return new Shader({
    uniforms: uniformFields,
    glsl: {
      vertex: glslVertex,
      fragment: spliceGlslPrologue(
        path ? pathFragment : analyticFragment,
        `${colorShaderSourcesGlsl}\n#define EXO_STROKE_ROUND ${Number(cap === 1)}\n`,
      ),
    },
    wgsl: `${colorShaderSourcesWgsl}\nconst gpuStrokeCap: u32 = ${cap}u;\nconst analyticStrokeRound: bool = ${cap === 1 ? 'true' : 'false'};\n${batch ? INSTANCE_TRANSFORM_WGSL : ''}\n${batch ? batchWgsl : wgsl}\n${path ? pathExpansionWgsl : expansionWgsl}\n${path ? pathCoverage : analyticCoverage}`,
  });
};

const materialKey = (family: number, options: Readonly<Required<GraphicsStrokeOptions>>, resolution: number): string => {
  const minimum = options.minScreenWidth;
  const limit = family >= 3 ? options.miterLimit : 0;
  const bevel = family >= 3 && options.join === 'bevel' ? 1 : 0;

  return `${family}:${minimum}:${limit}:${bevel}:${resolution}`;
};

const acquireMaterial = (family: number, options: Readonly<Required<GraphicsStrokeOptions>>, resolution: number): SharedMaterial | null => {
  // Width is in the immutable vertex word, so arbitrary widths still batch.
  const key = materialKey(family, options, resolution);
  let shared = sharedMaterials.get(key);

  if (shared === undefined) {
    if (sharedMaterials.size >= maximumSharedMaterials) {
      return null;
    }

    const minimum = options.minScreenWidth;
    const limit = family >= 3 ? options.miterLimit : 0;
    const bevel = family >= 3 && options.join === 'bevel' ? 1 : 0;
    const parameters = [resolution, minimum, limit, bevel] as const;
    const shader = (shaders[family] ??= createShader(family, false));
    shared = {
      key,
      family,
      parameters,
      material: new MeshMaterial({ shader, uniforms: { uStroke: parameters } }),
      batchMaterial: null,
      references: 0,
    };
    sharedMaterials.set(key, shared);
    nativeMaterials.set(shared.material, shared);
  }

  shared.references++;

  return shared;
};

const releaseMaterial = (shared: SharedMaterial): void => {
  if (shared.references <= 0) {
    return;
  }

  if (--shared.references !== 0) {
    return;
  }

  if (sharedMaterials.get(shared.key) === shared) {
    sharedMaterials.delete(shared.key);
  }

  nativeMaterials.delete(shared.material);

  if (shared.batchMaterial !== null) {
    nativeMaterials.delete(shared.batchMaterial);
  }

  try {
    shared.material.destroy();
  } finally {
    shared.batchMaterial?.destroy();
  }
};

/** Resolve the existing native transform-slot representation. @internal */
export const gpuGraphicsStrokeBatchMaterial = (material: AnyMaterial): AnyMeshMaterial | null => {
  const shared = nativeMaterials.get(material);

  if (shared === undefined) {
    return null;
  }

  if (shared.batchMaterial === null) {
    const shader = (batchShaders[shared.family] ??= createShader(shared.family, true));
    shared.batchMaterial = new MeshMaterial({ shader, uniforms: { uStroke: shared.parameters } });
    nativeMaterials.set(shared.batchMaterial, shared);
  }

  return shared.batchMaterial;
};

/** Backend resources retain materials until their pending work retires. @internal */
export const retainGpuGraphicsStrokeMaterial = (material: AnyMaterial): (() => void) | null => {
  const shared = nativeMaterials.get(material);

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

class GpuStroke implements GpuGraphicsStroke {
  public readonly vertices: Float32Array;
  public readonly uvs: Float32Array;
  public readonly colors: Uint32Array;
  public readonly indices: Uint16Array;
  public readonly geometry: Geometry;
  public readonly bounds = { x: 0, y: 0, width: 0, height: 0 };
  public boundsVersion = 0;

  private readonly _sourceBounds: GraphicsGeometryBounds;
  private readonly _family: number;
  private readonly _magnitude: number;
  private readonly _length: number;
  private _resolution = 1;
  private _a = Number.NaN;
  private _b = Number.NaN;
  private _c = Number.NaN;
  private _d = Number.NaN;
  private _rejectedA = Number.NaN;
  private _rejectedB = Number.NaN;
  private _rejectedC = Number.NaN;
  private _rejectedD = Number.NaN;
  private _rejectedResolution = Number.NaN;
  private _destroyed = false;

  public constructor(
    private readonly _source: GraphicsStrokeSource,
    private readonly _topology: GpuStrokeTopology | null,
    private _shared: SharedMaterial,
  ) {
    const options = _source.options;
    const points = _source.points;
    this._family = _shared.family;

    if (_topology === null) {
      const dx = (points[2]! - points[0]!) / 2;
      const dy = (points[3]! - points[1]!) / 2;
      const x = points[0]! + dx;
      const y = points[1]! + dy;
      this.vertices = new Float32Array([x, y, x, y, x, y, x, y]);
      this.uvs = new Float32Array([dx, dy, dx, dy, dx, dy, dx, dy]);
      this.indices = new Uint16Array([0, 1, 2, 1, 3, 2]);
      this._sourceBounds = {
        x: Math.min(points[0]!, points[2]!),
        y: Math.min(points[1]!, points[3]!),
        width: Math.abs(dx * 2),
        height: Math.abs(dy * 2),
      };
      this._length = Math.hypot(dx, dy) * 2;
    } else {
      this.vertices = _topology.vertices;
      this.uvs = _topology.uvs;
      this.indices = _topology.indices;
      this._sourceBounds = _topology.bounds;
      this._length = Math.hypot(_topology.bounds.width, _topology.bounds.height);
    }

    const bounds = this._sourceBounds;
    this._magnitude = Math.max(
      Math.abs(bounds.x),
      Math.abs(bounds.y),
      Math.abs(bounds.x + bounds.width),
      Math.abs(bounds.y + bounds.height),
    );
    const width = new Float32Array([options.widthSpace === 'screen' ? -_source.width : _source.width]);
    this.colors = new Uint32Array(this.vertices.length / 2).fill(new Uint32Array(width.buffer, width.byteOffset, width.length)[0]!);
    const data = new ArrayBuffer(this.colors.length * 20);
    const floats = new Float32Array(data);
    const words = new Uint32Array(data);

    for (let index = 0; index < this.colors.length; index++) {
      floats[index * 5] = this.vertices[index * 2]!;
      floats[index * 5 + 1] = this.vertices[index * 2 + 1]!;
      floats[index * 5 + 2] = this.uvs[index * 2]!;
      floats[index * 5 + 3] = this.uvs[index * 2 + 1]!;
      words[index * 5 + 4] = this.colors[index]!;
    }

    this.geometry = new Geometry({
      vertexData: data,
      indices: this.indices,
      stride: 20,
      attributes: [
        { name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 },
        { name: 'a_texcoord', size: 2, type: 'f32', normalized: false, offset: 8 },
        { name: 'a_color', size: 4, type: 'u8', normalized: true, offset: 16 },
      ],
    });
  }

  public get material(): AnyMeshMaterial {
    return this._shared.material;
  }

  public update(physical: GraphicsStrokeTransform, logical: GraphicsStrokeTransform, resolution: number): boolean {
    // Screen-space extrusion squares this ratio when inverting its basis.
    if (this._destroyed || !(resolution >= minimumShaderLength && resolution <= 1 / minimumShaderLength)) {
      return false;
    }

    // Captures with an inherited logical projection must use the CPU fallback.
    if (
      !sameProjection(physical.a, logical.a, resolution) ||
      !sameProjection(physical.b, logical.b, resolution) ||
      !sameProjection(physical.c, logical.c, resolution) ||
      !sameProjection(physical.d, logical.d, resolution)
    ) {
      return false;
    }

    if (
      this._a === physical.a &&
      this._b === physical.b &&
      this._c === physical.c &&
      this._d === physical.d &&
      resolution === this._resolution
    ) {
      return true;
    }

    // Bounds preparation and rendering can visit the same ineligible metric.
    if (
      this._rejectedA === physical.a &&
      this._rejectedB === physical.b &&
      this._rejectedC === physical.c &&
      this._rejectedD === physical.d &&
      resolution === this._rejectedResolution
    ) {
      return false;
    }

    const scale = Math.max(Math.abs(physical.a), Math.abs(physical.b), Math.abs(physical.c), Math.abs(physical.d));

    // Keep squared lengths and inverses well inside the shader's f32 range.
    if (!(scale >= 1e-10 && scale <= 1e10)) {
      return this._rejectProjection(physical, resolution);
    }

    const a = physical.a / scale;
    const b = physical.b / scale;
    const c = physical.c / scale;
    const d = physical.d / scale;
    const topology = this._topology;
    const options = this._source.options;
    let columnX = 0;
    let columnY = 0;
    let cross = 0;

    if (topology !== null) {
      columnX = a * a + c * c;
      columnY = b * b + d * d;
      cross = a * b + c * d;
      const tolerance = gpuStrokeSimilarityTolerance * (columnX + columnY);
      const limit = (topology.maximumHalfWidth * scale) / resolution;
      const minimumHalfWidth =
        (options.widthSpace === 'screen' ? Math.max(this._source.width, options.minScreenWidth) : options.minScreenWidth) / 2;

      // The largest squared singular value cannot exceed the trace, and the
      // smallest cannot exceed either squared column length. Clearly unsafe
      // connected paths can decline without hypot; borderline cases continue.
      if (
        Math.abs(columnX - columnY) > tolerance ||
        Math.abs(cross) > tolerance ||
        minimumHalfWidth * minimumHalfWidth > limit * limit * Math.min(columnX, columnY) * (1 + gpuStrokeSimilarityTolerance)
      ) {
        return this._rejectProjection(physical, resolution);
      }
    }

    const determinant = Math.abs(a * d - b * c);
    const maximum = graphicsPixelScale(a, b, c, d);
    const minimum = determinant / maximum;

    if (!(minimum > 0) || maximum / minimum > 1024) {
      return this._rejectProjection(physical, resolution);
    }

    const physicalMaximum = maximum * scale;
    const physicalMinimum = minimum * scale;
    const logicalMinimum = physicalMinimum / resolution;
    const halfWidth =
      options.widthSpace === 'screen'
        ? Math.max(this._source.width, options.minScreenWidth) / (2 * logicalMinimum)
        : Math.max(this._source.width / 2, options.minScreenWidth / (2 * logicalMinimum));

    if (
      topology !== null &&
      (Math.abs(columnX - columnY) > gpuStrokeSimilarityTolerance * maximum * maximum ||
        Math.abs(cross) > gpuStrokeSimilarityTolerance * maximum * maximum ||
        !(halfWidth < topology.maximumHalfWidth))
    ) {
      return this._rejectProjection(physical, resolution);
    }

    const offset = halfWidth * (topology?.maximumOffset ?? Math.SQRT2);
    const span = (this._length + offset * 2) * physicalMaximum + 4;

    // Account for f32 field arithmetic and source/offset encoding.
    // Failure retains the existing conditioned analytic/tessellated path.
    if (
      !Number.isFinite(span) ||
      (this._length > 0 && this._length * physicalMinimum * 0.5 < minimumShaderLength) ||
      halfWidth * physicalMinimum < 1e-8 ||
      span * floatSpacing * 8 > fieldPrecision ||
      (this._magnitude + offset) * physicalMaximum * floatSpacing * 16 > 0.125
    ) {
      return this._rejectProjection(physical, resolution);
    }

    if (topology !== null) {
      // The CPU outline intersects offsets added to point coordinates. Keep
      // cancellation there from changing its discrete miter-limit decision.
      const coordinate = options.widthSpace === 'screen' ? this._length : this._magnitude;
      const precision = Number.EPSILON * 64 * (1 + topology.maximumOffset + (2 * coordinate) / halfWidth);

      if (precision >= topology.minimumJoinPrecision) {
        return this._rejectProjection(physical, resolution);
      }
    }

    const padding = offset + 4 / physicalMinimum;
    const sourceBounds = this._sourceBounds;
    const x = sourceBounds.x - padding;
    const y = sourceBounds.y - padding;
    const width = sourceBounds.width + padding * 2;
    const height = sourceBounds.height + padding * 2;

    if (resolution !== this._resolution) {
      const shared = acquireMaterial(this._family, options, resolution);

      if (shared === null) {
        // Capacity can recover without a projection change when leases retire.
        return false;
      }

      const previous = this._shared;
      this._shared = shared;
      this._resolution = resolution;
      releaseMaterial(previous);
    }

    if (this.bounds.x !== x || this.bounds.y !== y || this.bounds.width !== width || this.bounds.height !== height) {
      this.bounds.x = x;
      this.bounds.y = y;
      this.bounds.width = width;
      this.bounds.height = height;
      this.boundsVersion++;
    }

    this._a = physical.a;
    this._b = physical.b;
    this._c = physical.c;
    this._d = physical.d;

    return true;
  }

  public destroy(): void {
    if (!this._destroyed) {
      this._destroyed = true;
      this.geometry.destroy();
      releaseMaterial(this._shared);
    }
  }

  private _rejectProjection(physical: GraphicsStrokeTransform, resolution: number): false {
    this._rejectedA = physical.a;
    this._rejectedB = physical.b;
    this._rejectedC = physical.c;
    this._rejectedD = physical.d;
    this._rejectedResolution = resolution;

    return false;
  }
}

/** Automatic private strategy; ineligible projections retain CPU rendering. @internal */
export const createGpuGraphicsStroke = (source: GraphicsStrokeSource): GpuGraphicsStroke | null => {
  const { points, width, options } = source;

  if (
    source.flatten !== undefined ||
    !(width > 0) ||
    !Number.isFinite(Math.fround(width)) ||
    // Denormal flushing must not erase the width-space sign encoded here.
    Math.fround(width) < 2 ** -126 ||
    !Number.isFinite(Math.fround(options.minScreenWidth)) ||
    options.minScreenWidth < 0 ||
    options.dash.length > 0 ||
    options.alignment !== 'center' ||
    !points.every(value => Number.isFinite(Math.fround(value)))
  ) {
    return null;
  }

  const line = points.length === 4 && !source.closed;

  if (line) {
    const length = Math.hypot(points[2]! - points[0]!, points[3]! - points[1]!);

    if (!Number.isFinite(length) || (length === 0 && options.cap === 'butt') || (length > 0 && length * 0.5 < minimumShaderLength)) {
      return null;
    }
  }

  let family = options.cap === 'square' ? 2 : 0;

  if (!line) {
    family = options.cap === 'square' ? 4 : 3;
  } else if (options.cap === 'round') {
    family = 1;
  }

  // Decline before topology or immutable buffers are allocated at capacity.
  if (sharedMaterials.size >= maximumSharedMaterials && !sharedMaterials.has(materialKey(family, options, 1))) {
    return null;
  }

  const topology = line ? null : createGpuStrokeTopology(source);

  if (!line && topology === null) {
    return null;
  }

  const shared = acquireMaterial(family, options, 1);

  if (shared === null) {
    return null;
  }

  try {
    return new GpuStroke(source, topology, shared);
  } catch (error) {
    releaseMaterial(shared);

    throw error;
  }
};
