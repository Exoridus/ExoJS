import { Color } from '#core/Color';
import { MeshMaterial } from '#rendering/material/MeshMaterial';
import type { Mesh } from '#rendering/mesh/Mesh';
import type { RenderPlanBuilder } from '#rendering/plan/RenderPlanBuilder';
import * as adaptiveGraphicsGeometry from '#rendering/primitives/adaptiveGraphicsGeometry';
import * as gpuStrokeModule from '#rendering/primitives/gpuGraphicsStroke';
import {
  createGpuGraphicsStroke,
  type GpuGraphicsStroke,
  gpuGraphicsStrokeBatchMaterial,
  retainGpuGraphicsStrokeMaterial,
} from '#rendering/primitives/gpuGraphicsStroke';
import { Graphics } from '#rendering/primitives/Graphics';
import { GraphicsPath } from '#rendering/primitives/GraphicsPath';
import type { GraphicsStrokeSource } from '#rendering/primitives/ProjectedGraphicsStroke';
import { normalizeGraphicsStrokeOptions } from '#rendering/primitives/strokeGeometry';
import { RenderBackendType } from '#rendering/RenderBackendType';
import { RenderTarget } from '#rendering/RenderTarget';

const identity = { a: 1, b: 0, c: 0, d: 1 };
const options = normalizeGraphicsStrokeOptions({ widthSpace: 'screen' });
const liveStrokes = new Set<GpuGraphicsStroke>();

const source = (overrides: Partial<GraphicsStrokeSource> = {}): GraphicsStrokeSource => ({
  points: [0, 0, 20, 0],
  closed: false,
  width: 4,
  options,
  ...overrides,
});

const stroke = (overrides: Partial<GraphicsStrokeSource> = {}): GpuGraphicsStroke => {
  const result = createGpuGraphicsStroke(source(overrides));
  expect(result).not.toBeNull();
  liveStrokes.add(result!);

  return result!;
};

const geometryBytes = (value: GpuGraphicsStroke): Uint8Array => {
  const data = value.geometry.vertexData;

  return data instanceof Float32Array ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
};

const collector = (backendType: RenderBackendType, resolution = 1, width = 800, height = 600) => {
  const target = new RenderTarget(width, height, true);
  const canvas = { width: Math.round(width * resolution), height: Math.round(height * resolution) };
  const builder = {
    backend: { backendType, rootResolution: resolution, renderTarget: target, context: { canvas } },
    get view() {
      return target.view;
    },
    _targetResolution: resolution,
    _isOffscreenCapture: false,
    emitDraw() {},
  } as unknown as RenderPlanBuilder;

  return {
    target,
    canvas,
    builder,
    collect(mesh: Mesh) {
      mesh._collectForRenderPlan(builder);

      return mesh._renderGeometry;
    },
  };
};

const coversNativePoint = (mesh: Mesh, x: number, y: number): boolean => {
  const vertices = mesh._renderVertices;
  const indices = mesh._renderIndices!;

  for (let index = 0; index < indices.length; index += 3) {
    const first = indices[index]! * 2;
    const second = indices[index + 1]! * 2;
    const third = indices[index + 2]! * 2;
    const ax = vertices[first]!;
    const ay = vertices[first + 1]!;
    const bx = vertices[second]!;
    const by = vertices[second + 1]!;
    const cx = vertices[third]!;
    const cy = vertices[third + 1]!;
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const ab = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
    const bc = (cx - bx) * (y - by) - (cy - by) * (x - bx);
    const ca = (ax - cx) * (y - cy) - (ay - cy) * (x - cx);

    if (Math.abs(area) > 1e-12 && ((ab >= -1e-10 && bc >= -1e-10 && ca >= -1e-10) || (ab <= 1e-10 && bc <= 1e-10 && ca <= 1e-10))) {
      return true;
    }
  }

  return false;
};

afterEach(() => {
  for (const value of liveStrokes) {
    value.destroy();
  }

  liveStrokes.clear();
});

describe('GPU Graphics stroke representation', () => {
  test.each([
    { points: [] },
    { points: [0, 0, 0, 0] },
    { points: [0, 0, Number.NaN, 0] },
    { points: [0, 0, Number.POSITIVE_INFINITY, 0] },
    { points: [0, 0, 1e40, 0] },
    { width: 0 },
    { width: -1 },
    { width: Number.NaN },
    { width: Number.POSITIVE_INFINITY },
    { width: 1e40 },
    { width: 1e-50 },
    { width: 1e-40, options: { ...options, minScreenWidth: 4 } },
    { options: { ...options, dash: [4, 2] } },
    { options: { ...options, alignment: 'inside' as const } },
    { options: { ...options, minScreenWidth: Number.NaN } },
    { options: { ...options, minScreenWidth: 1e40 } },
    { options: { ...options, minScreenWidth: -1 } },
  ])('declines unsupported source %j before exposing a GPU representation', overrides => {
    const result = createGpuGraphicsStroke(source(overrides));

    try {
      expect(result).toBeNull();
    } finally {
      result?.destroy();
    }
  });

  test('does not treat a coarse two-point curved outline as a permanently straight segment', () => {
    const flatten = vi.fn(() => [0, 0, 10, 4, 20, 0]);
    const result = createGpuGraphicsStroke(source({ flatten }));

    try {
      expect(result).toBeNull();
      expect(flatten).not.toHaveBeenCalled();
    } finally {
      result?.destroy();
    }
  });

  test.each(['screen', 'local'] as const)('retains the CPU miter decision when %s width cannot resolve its boundary', widthSpace => {
    const value = stroke({
      points: [10000, 0, 10200, 0, 10200, 200],
      width: 0.001,
      options: { ...options, widthSpace, minScreenWidth: 0.001, miterLimit: Math.SQRT2 + 1e-8 },
    });
    const small = { a: 0.001, b: 0, c: 0, d: 0.001 };
    const data = geometryBytes(value).slice();
    const version = value.geometry.version;

    expect(value.update(small, small, 1)).toBe(true);
    expect(value.update(identity, identity, 1)).toBe(false);
    expect(value.update(identity, identity, 1)).toBe(false);
    expect(value.update(small, small, 1)).toBe(true);
    expect(geometryBytes(value)).toEqual(data);
    expect(value.geometry.version).toBe(version);
  });

  test.each(['butt', 'round', 'square'] as const)('keeps %s stroke buffers immutable through affine projection changes', cap => {
    const value = stroke({ options: { ...options, cap } });
    const vertices = value.vertices;
    const uvs = value.uvs;
    const colors = value.colors;
    const indices = value.indices;
    const vertexData = value.geometry.vertexData;
    const bytes = geometryBytes(value).slice();
    const version = value.geometry.version;
    const invalidate = vi.spyOn(value.geometry, 'invalidate');

    for (const matrix of [
      identity,
      { a: 0.125, b: 0, c: 0, d: 0.125 },
      { a: 4, b: 0, c: 0, d: 4 },
      { a: 0, b: -2, c: 2, d: 0 },
      { a: -2, b: 0.75, c: 0.25, d: 3 },
      { a: 1, b: 4, c: 0, d: 1 },
    ]) {
      expect(value.update(matrix, matrix, 1)).toBe(true);
      expect(value.vertices).toBe(vertices);
      expect(value.uvs).toBe(uvs);
      expect(value.colors).toBe(colors);
      expect(value.indices).toBe(indices);
      expect(value.geometry.vertexData).toBe(vertexData);
      expect(geometryBytes(value)).toEqual(bytes);
      expect(value.geometry.version).toBe(version);
    }

    expect(invalidate).not.toHaveBeenCalled();
  });

  test.each(['local', 'screen'] as const)('preserves %s geometry while DPR changes only the material metric and bounds', widthSpace => {
    const value = stroke({ options: { ...options, widthSpace, minScreenWidth: 3 } });
    const second = stroke({ width: 7, options: { ...options, widthSpace, minScreenWidth: 3 } });
    expect(value.update(identity, identity, 1)).toBe(true);
    const originalMaterial = value.material;
    const bytes = geometryBytes(value).slice();
    const geometry = value.geometry;
    const version = geometry.version;

    for (const resolution of [2, 1.5, 3, 1]) {
      const physical = { a: resolution, b: 0, c: 0, d: resolution };
      expect(value.update(physical, identity, resolution)).toBe(true);
      expect(second.update(physical, identity, resolution)).toBe(true);
      expect(value.geometry).toBe(geometry);
      expect(value.geometry.version).toBe(version);
      expect(geometryBytes(value)).toEqual(bytes);
      expect(value.material).toBe(second.material);

      if (resolution !== 1) {
        expect(value.material).not.toBe(originalMaterial);
      }
    }
  });

  test('updates conservative bounds without changing geometry or dirtying unchanged bounds', () => {
    const value = stroke();
    expect(value.update(identity, identity, 1)).toBe(true);
    const firstBounds = { ...value.bounds };
    const firstVersion = value.boundsVersion;
    const geometryVersion = value.geometry.version;
    expect(value.update(identity, identity, 1)).toBe(true);
    expect(value.boundsVersion).toBe(firstVersion);
    const zoom = { a: 0.25, b: 0, c: 0, d: 0.25 };
    expect(value.update(zoom, zoom, 1)).toBe(true);
    expect(value.bounds.x).toBeLessThan(firstBounds.x);
    expect(value.bounds.width).toBeGreaterThan(firstBounds.width);
    expect(value.boundsVersion).toBeGreaterThan(firstVersion);
    expect(value.geometry.version).toBe(geometryVersion);
  });

  test.each([
    { a: 1, b: 2, c: 0, d: 1 },
    { a: -2, b: 0.5, c: 0.25, d: 3 },
  ])('bounds contain independently constructed screen-width square-cap corners under %j', logical => {
    const points = [0, 0, 20, 10];
    const value = stroke({ points, options: { ...options, cap: 'square', minScreenWidth: 7 } });
    const resolution = 2;
    const physical = { a: logical.a * resolution, b: logical.b * resolution, c: logical.c * resolution, d: logical.d * resolution };
    expect(value.update(physical, logical, resolution)).toBe(true);
    const dx = logical.a * 20 + logical.b * 10;
    const dy = logical.c * 20 + logical.d * 10;
    const length = Math.hypot(dx, dy);
    const tangent = { x: dx / length, y: dy / length };
    const determinant = logical.a * logical.d - logical.b * logical.c;
    const halfWidth = 3.5;

    for (const endpoint of [0, 1]) {
      for (const side of [-1, 1]) {
        const along = endpoint === 0 ? -halfWidth : length + halfWidth;
        const x = tangent.x * along - tangent.y * halfWidth * side;
        const y = tangent.y * along + tangent.x * halfWidth * side;
        const localX = (logical.d * x - logical.b * y) / determinant;
        const localY = (-logical.c * x + logical.a * y) / determinant;
        expect(localX).toBeGreaterThanOrEqual(value.bounds.x);
        expect(localX).toBeLessThanOrEqual(value.bounds.x + value.bounds.width);
        expect(localY).toBeGreaterThanOrEqual(value.bounds.y);
        expect(localY).toBeLessThanOrEqual(value.bounds.y + value.bounds.height);
      }
    }
  });

  test.each(['round', 'square'] as const)('retains a finite immutable representation for zero-length %s caps', cap => {
    const value = stroke({ points: [4.25, 8.5, 4.25, 8.5], width: 0.125, options: { ...options, cap } });
    expect(value.update(identity, identity, 1)).toBe(true);
    const version = value.geometry.version;
    const reflected = { a: -2, b: 0.5, c: 0, d: 3 };
    expect(value.update(reflected, reflected, 1)).toBe(true);
    expect(value.geometry.version).toBe(version);
    expect(value.vertices.every(Number.isFinite)).toBe(true);
    expect(value.uvs.every(Number.isFinite)).toBe(true);
    expect(value.bounds.width).toBeGreaterThan(0);
    expect(value.bounds.height).toBeGreaterThan(0);
  });

  test.each(['butt', 'round', 'square'] as const)('preserves tiny nonzero %s segment tangents through the CPU fallback', cap => {
    for (const length of [1e-24, 1e-46]) {
      expect(createGpuGraphicsStroke({ points: [0, 0, length, length], width: 4, closed: false, options: { ...options, cap } })).toBeNull();
    }
  });

  test('declines projected half-segments whose squared shader length would underflow', () => {
    const value = stroke({ points: [0, 0, 1e-12, 1e-12] });
    expect(value.update(identity, identity, 1)).toBe(true);
    const tinyScale = { a: 1e-10, b: 0, c: 0, d: 1e-10 };
    expect(value.update(tinyScale, tinyScale, 1)).toBe(false);
  });

  test.each([1e-30, 2 ** -61, 2 ** 61, 1e30])('declines extreme screen-basis ratios at %s', resolution => {
    const value = stroke({ width: 1 / resolution });
    const logical = { a: 1 / resolution, b: 0, c: 0, d: 1 / resolution };
    const material = value.material;
    const version = value.geometry.version;
    const bytes = geometryBytes(value).slice();
    expect(value.update(identity, logical, resolution)).toBe(false);
    expect(value.material).toBe(material);
    expect(value.geometry.version).toBe(version);
    expect(geometryBytes(value)).toEqual(bytes);
    expect(value.boundsVersion).toBe(0);
  });

  test.each([2 ** -60, 2 ** 60])('admits a finite screen basis at the guarded ratio boundary %s', resolution => {
    const value = stroke({ width: 1 / resolution });
    const logical = { a: 1 / resolution, b: 0, c: 0, d: 1 / resolution };
    expect(value.update(identity, logical, resolution)).toBe(true);
    expect(value.bounds.width).toBeGreaterThan(20);
    expect(value.bounds.height).toBeGreaterThan(0);
  });

  test.each(['local', 'screen'] as const)('preserves the encoded %s width policy when a minimum dominates', widthSpace => {
    const minimumOptions = { ...options, widthSpace, minScreenWidth: 4 };

    for (const width of [2 ** -127, 2 ** -140]) {
      expect(createGpuGraphicsStroke(source({ width, options: minimumOptions }))).toBeNull();
    }

    const value = stroke({ width: 2 ** -126, options: minimumOptions });
    expect(value.update(identity, identity, 1)).toBe(true);
    expect(new Float32Array(value.colors.buffer)[0]).toBe(widthSpace === 'screen' ? -(2 ** -126) : 2 ** -126);
  });

  test('declines unsafe metrics and capture overrides without corrupting the last accepted representation', () => {
    const value = stroke();
    expect(value.update(identity, identity, 1)).toBe(true);
    const previousBounds = { ...value.bounds };
    const previousBoundsVersion = value.boundsVersion;
    const material = value.material;
    const bytes = geometryBytes(value).slice();
    const version = value.geometry.version;

    for (const physical of [
      { a: 0, b: 0, c: 0, d: 0 },
      { a: 1, b: 1, c: 1, d: 1 },
      { a: Number.NaN, b: 0, c: 0, d: 1 },
      { a: Number.POSITIVE_INFINITY, b: 0, c: 0, d: 1 },
      { a: 1, b: 0, c: 0, d: 0.00001 },
      { a: 1e11, b: 0, c: 0, d: 1e11 },
    ]) {
      expect(value.update(physical, physical, 1)).toBe(false);
    }

    for (const resolution of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(value.update(identity, identity, resolution)).toBe(false);
    }

    for (const resolution of [2 ** -61, 2 ** 61, 1e-40, 1e40]) {
      const logical = { a: 1 / resolution, b: 0, c: 0, d: 1 / resolution };
      expect(value.update(identity, logical, resolution)).toBe(false);
    }

    expect(value.update(identity, { a: 0.5, b: 0, c: 0, d: 0.5 }, 1)).toBe(false);
    expect(value.bounds).toEqual(previousBounds);
    expect(value.boundsVersion).toBe(previousBoundsVersion);
    expect(value.material).toBe(material);
    expect(value.geometry.version).toBe(version);
    expect(geometryBytes(value)).toEqual(bytes);
    expect(value.update(identity, identity, 1)).toBe(true);
  });

  test.each([{ points: [1e8, 0, 1e8 + 64, 0] }, { points: [0, 0, 20000, 0] }, { width: 1e-20 }])(
    'retains a CPU fallback for unrepresentable physical precision %j',
    overrides => {
      const value = stroke(overrides);
      expect(value.update(identity, identity, 1)).toBe(false);
      expect(value.vertices.every(Number.isFinite)).toBe(true);
    },
  );

  test('remembers rejected geometric projections without changing accepted state or preventing recovery', () => {
    const value = stroke({ points: [0, 0, 40, 0, 40, 40], width: 2 });
    expect(value.update(identity, identity, 1)).toBe(true);
    const bounds = { ...value.bounds };
    const boundsVersion = value.boundsVersion;
    const material = value.material;
    const bytes = geometryBytes(value).slice();
    const geometryVersion = value.geometry.version;
    const scale = vi.spyOn(adaptiveGraphicsGeometry, 'graphicsPixelScale');

    try {
      const rejected = { a: 100, b: 0, c: 0, d: 100 };
      expect(value.update(rejected, rejected, 1)).toBe(false);
      expect(scale).toHaveBeenCalledTimes(1);
      expect(value.update(rejected, rejected, 1)).toBe(false);
      expect(scale).toHaveBeenCalledTimes(1);
      expect(value.bounds).toEqual(bounds);
      expect(value.boundsVersion).toBe(boundsVersion);
      expect(value.material).toBe(material);
      expect(value.geometry.version).toBe(geometryVersion);
      expect(geometryBytes(value)).toEqual(bytes);
      expect(value.update(identity, identity, 1)).toBe(true);
      expect(scale).toHaveBeenCalledTimes(1);
      const differentRejection = { a: 200, b: 0, c: 0, d: 200 };
      expect(value.update(differentRejection, differentRejection, 1)).toBe(false);
      expect(scale).toHaveBeenCalledTimes(2);
      const zoom = { a: 2, b: 0, c: 0, d: 2 };
      expect(value.update(zoom, zoom, 1)).toBe(true);
      expect(scale).toHaveBeenCalledTimes(3);
      expect(value.geometry.version).toBe(geometryVersion);
      expect(geometryBytes(value)).toEqual(bytes);
    } finally {
      scale.mockRestore();
    }
  });

  test('includes resolution in rejected projection keys and rechecks logical metric consistency', () => {
    const value = stroke({ points: [0, 0, 40, 0, 40, 40], width: 2 });
    const scale = vi.spyOn(adaptiveGraphicsGeometry, 'graphicsPixelScale');
    const physical = { a: 16, b: 0, c: 0, d: 16 };
    const logical = { a: 1 / 3, b: 0, c: 0, d: 1 / 3 };

    try {
      expect(value.update(physical, logical, 48)).toBe(false);
      expect(scale).toHaveBeenCalledTimes(1);
      expect(value.update(physical, logical, 48)).toBe(false);
      expect(scale).toHaveBeenCalledTimes(1);
      expect(value.update(physical, logical, 1)).toBe(false);
      expect(scale).toHaveBeenCalledTimes(1);
      expect(value.update(physical, physical, 1)).toBe(true);
      expect(scale).toHaveBeenCalledTimes(2);
      expect(value.update(physical, logical, 1)).toBe(false);
      expect(scale).toHaveBeenCalledTimes(2);
    } finally {
      scale.mockRestore();
    }
  });

  test('rejects clearly wide rotating connected strokes before singular-value work and admits a later zoom', () => {
    const value = stroke({ points: [0, 0, 10, 0, 20, 0], width: 2 });
    const scale = vi.spyOn(adaptiveGraphicsGeometry, 'graphicsPixelScale');

    try {
      for (const angle of [0, 0.3, -0.7, Math.PI / 2, Math.PI]) {
        const a = Math.cos(angle) * 0.5;
        const b = Math.sin(angle) * 0.5;
        const matrix = { a, b, c: -b, d: a };
        expect(value.update(matrix, matrix, 1)).toBe(false);
      }

      expect(scale).not.toHaveBeenCalled();
      expect(value.update(identity, identity, 1)).toBe(true);
      expect(scale).toHaveBeenCalledTimes(1);
    } finally {
      scale.mockRestore();
    }
  });

  test('retains the exact clearance decision near its strict width boundary', () => {
    const value = stroke({ points: [0, 0, 10, 0, 20, 0], width: 2 });
    const scale = vi.spyOn(adaptiveGraphicsGeometry, 'graphicsPixelScale');

    try {
      for (const [zoom, accepted] of [
        [0.8 * (1 - 1e-12), false],
        [0.8, false],
        [0.8 * (1 + 1e-12), true],
      ] as const) {
        const matrix = { a: zoom, b: 0, c: 0, d: zoom };
        expect(value.update(matrix, matrix, 1)).toBe(accepted);
      }

      expect(scale).toHaveBeenCalledTimes(3);
    } finally {
      scale.mockRestore();
    }
  });

  test('keeps local width independent of zoom while applying the minimum-width rejection in logical pixels', () => {
    const points = [0, 0, 10, 0, 20, 0];
    const local = stroke({ points, width: 0.25, options: { ...options, widthSpace: 'local' } });
    const minimum = stroke({ points, width: 0.25, options: { ...options, widthSpace: 'local', minScreenWidth: 2 } });
    const half = { a: 0.5, b: 0, c: 0, d: 0.5 };
    const twice = { a: 2, b: 0, c: 0, d: 2 };
    expect(local.update(half, half, 1)).toBe(true);
    const scale = vi.spyOn(adaptiveGraphicsGeometry, 'graphicsPixelScale');

    try {
      expect(minimum.update(identity, half, 2)).toBe(false);
      expect(scale).not.toHaveBeenCalled();
      expect(minimum.update(twice, identity, 2)).toBe(true);
      expect(scale).toHaveBeenCalledTimes(1);
    } finally {
      scale.mockRestore();
    }
  });

  test('rejects obvious connected affine distortion cheaply while preserving near-similarity decisions', () => {
    const value = stroke({ points: [0, 0, 10, 0, 20, 0], width: 0.25 });
    const scale = vi.spyOn(adaptiveGraphicsGeometry, 'graphicsPixelScale');

    try {
      const affine = { a: 1, b: 0, c: 0, d: 2 };
      expect(value.update(affine, affine, 1)).toBe(false);
      expect(scale).not.toHaveBeenCalled();

      for (const [matrix, accepted] of [
        [{ a: 1, b: 0, c: 0, d: 1 + 4e-11 }, true],
        [{ a: 1, b: 0, c: 0, d: 1 + 6e-11 }, false],
        [{ a: 1, b: 0.8e-10, c: 0, d: 1 }, true],
        [{ a: 1, b: 1.2e-10, c: 0, d: 1 }, false],
      ] as const) {
        expect(value.update(matrix, matrix, 1)).toBe(accepted);
      }

      expect(scale).toHaveBeenCalledTimes(4);
    } finally {
      scale.mockRestore();
    }
  });

  test('encodes width policy per vertex while sharing materials across widths and paths', () => {
    const local = stroke({ width: 2.5, options: { ...options, widthSpace: 'local' } });
    const screen = stroke({ points: [-3, 4, 19, 8], width: 7.25 });
    expect(new Float32Array(local.colors.buffer)[0]).toBe(2.5);
    expect(new Float32Array(screen.colors.buffer)[0]).toBe(-7.25);
    expect(local.material).toBe(screen.material);
    expect(gpuGraphicsStrokeBatchMaterial(local.material)).toBe(gpuGraphicsStrokeBatchMaterial(screen.material));
    expect(stroke({ options: { ...options, cap: 'round' } }).material).not.toBe(local.material);
    expect(stroke({ options: { ...options, minScreenWidth: 2 } }).material).not.toBe(local.material);
  });

  test('keeps native and batch material leases alive until queued renderer work retires', () => {
    const first = stroke();
    const second = stroke({ width: 7 });
    const material = first.material;
    const batch = gpuGraphicsStrokeBatchMaterial(material)!;
    const unrelated = new MeshMaterial({ shader: material.shader });
    const release = retainGpuGraphicsStrokeMaterial(batch)!;
    let disposed = 0;
    let batchDisposed = 0;
    material.onDispose(() => disposed++);
    batch.onDispose(() => batchDisposed++);

    try {
      expect(second.material).toBe(material);
      expect(gpuGraphicsStrokeBatchMaterial(unrelated)).toBeNull();
      expect(retainGpuGraphicsStrokeMaterial(unrelated)).toBeNull();
      first.destroy();
      first.destroy();
      second.destroy();
      expect(disposed).toBe(0);
      expect(batchDisposed).toBe(0);
      release();
      release();
      expect(disposed).toBe(1);
      expect(batchDisposed).toBe(1);
      expect(retainGpuGraphicsStrokeMaterial(material)).toBeNull();
      expect(first.update(identity, identity, 1)).toBe(false);
    } finally {
      unrelated.destroy();
      release();
    }
  });

  test.each(['minimum width', 'miter limit'] as const)('bounds resident %s styles retained after repeated reauthoring', parameter => {
    const releases: Array<() => void> = [];
    const materials: Array<GpuGraphicsStroke['material']> = [];
    const batches: Array<GpuGraphicsStroke['material']> = [];
    const disposed = vi.fn();
    const authored = (index: number): GraphicsStrokeSource =>
      parameter === 'minimum width'
        ? source({ width: 1, options: { ...options, minScreenWidth: index / 128 } })
        : source({ width: 1, points: [0, 0, 40, 0, 40, 40], options: { ...options, miterLimit: 2 + index / 128 } });

    try {
      for (let index = 0; index < 128; index++) {
        const value = stroke(authored(index));
        expect(value.update(identity, identity, 1)).toBe(true);
        const material = value.material;
        const batch = gpuGraphicsStrokeBatchMaterial(material)!;
        materials.push(material);
        batches.push(batch);
        releases.push(retainGpuGraphicsStrokeMaterial(material)!, retainGpuGraphicsStrokeMaterial(batch)!);
        material.onDispose(disposed);
        batch.onDispose(disposed);
        value.destroy();
      }

      expect(new Set(materials).size).toBe(128);
      expect(new Set(batches).size).toBe(128);
      expect(disposed).not.toHaveBeenCalled();

      for (let index = 128; index < 256; index++) {
        const rejected = createGpuGraphicsStroke(authored(index));

        try {
          expect(rejected).toBeNull();
        } finally {
          rejected?.destroy();
        }
      }

      const reused = stroke({ ...authored(0), width: 2 });
      expect(reused.material).toBe(materials[0]);
      expect(gpuGraphicsStrokeBatchMaterial(reused.material)).toBe(batches[0]);
      reused.destroy();
      releases[0]!();
      expect(disposed).not.toHaveBeenCalled();
      const stillRetained = createGpuGraphicsStroke(authored(128));

      try {
        expect(stillRetained).toBeNull();
      } finally {
        stillRetained?.destroy();
      }

      releases[1]!();
      expect(disposed).toHaveBeenCalledTimes(2);
      const admitted = stroke(authored(128));
      expect(admitted.material).not.toBe(materials[0]);
      expect(admitted.update(identity, identity, 1)).toBe(true);
      admitted.destroy();
    } finally {
      for (const release of releases) {
        release();
      }
    }

    expect(disposed).toHaveBeenCalledTimes(256);
  });

  test('declines new DPR material keys without changing accepted state when resident styles reach capacity', () => {
    const releases: Array<() => void> = [];
    const value = stroke();
    expect(value.update(identity, identity, 1)).toBe(true);
    const originalMaterial = value.material;
    const originalBounds = { ...value.bounds };
    const originalBoundsVersion = value.boundsVersion;
    const bytes = geometryBytes(value).slice();
    const geometry = value.geometry;
    const version = geometry.version;
    const secondResolution = { a: 2, b: 0, c: 0, d: 2 };
    const thirdLogical = { a: 1 / 3, b: 0, c: 0, d: 1 / 3 };

    try {
      releases.push(retainGpuGraphicsStrokeMaterial(originalMaterial)!);
      const existing = stroke();
      expect(existing.update(secondResolution, identity, 2)).toBe(true);
      const existingMaterial = existing.material;
      releases.push(retainGpuGraphicsStrokeMaterial(existingMaterial)!);
      existing.destroy();

      for (let index = 1; index <= 126; index++) {
        const owner = stroke({ options: { ...options, minScreenWidth: index / 128 } });
        releases.push(retainGpuGraphicsStrokeMaterial(owner.material)!);
        owner.destroy();
      }

      for (let attempt = 0; attempt < 2; attempt++) {
        expect(value.update(identity, thirdLogical, 3)).toBe(false);
        expect(value.material).toBe(originalMaterial);
        expect(value.bounds).toEqual(originalBounds);
        expect(value.boundsVersion).toBe(originalBoundsVersion);
        expect(value.geometry).toBe(geometry);
        expect(value.geometry.version).toBe(version);
        expect(geometryBytes(value)).toEqual(bytes);
      }

      expect(value.update(identity, identity, 1)).toBe(true);
      expect(value.update(secondResolution, identity, 2)).toBe(true);
      expect(value.material).toBe(existingMaterial);
      const acceptedBounds = { ...value.bounds };
      const acceptedBoundsVersion = value.boundsVersion;
      expect(value.update(identity, thirdLogical, 3)).toBe(false);
      expect(value.material).toBe(existingMaterial);
      expect(value.bounds).toEqual(acceptedBounds);
      expect(value.boundsVersion).toBe(acceptedBoundsVersion);
      releases[2]!();
      expect(value.update(identity, thirdLogical, 3)).toBe(true);
      expect(value.material).not.toBe(existingMaterial);
      expect(value.geometry).toBe(geometry);
      expect(value.geometry.version).toBe(version);
      expect(geometryBytes(value)).toEqual(bytes);
    } finally {
      for (const release of releases) {
        release();
      }
    }
  });

  test.each(['miter', 'bevel'] as const)(
    'retains safe closed %s topology across similarities and falls back outside its clearance',
    join => {
      const value = stroke({
        points: [0, 0, 40, 0, 40, 40, 0, 40],
        width: 2,
        closed: true,
        options: { ...options, join },
      });
      const bytes = geometryBytes(value).slice();
      const indices = value.indices.slice();
      const version = value.geometry.version;

      for (const matrix of [identity, { a: -1, b: 0, c: 0, d: 1 }, { a: 0, b: -2, c: 2, d: 0 }, { a: 0.5, b: 0, c: 0, d: 0.5 }]) {
        expect(value.update(matrix, matrix, 1)).toBe(true);
        expect(value.geometry.version).toBe(version);
        expect(geometryBytes(value)).toEqual(bytes);
        expect(value.indices).toEqual(indices);
      }

      for (const matrix of [
        { a: 2, b: 0, c: 0, d: 1 },
        { a: 1, b: 1, c: 0, d: 1 },
        { a: 0.125, b: 0, c: 0, d: 0.125 },
      ]) {
        expect(value.update(matrix, matrix, 1)).toBe(false);
        expect(value.geometry.version).toBe(version);
      }

      expect(value.update(identity, identity, 1)).toBe(true);
    },
  );

  test.each([
    [0, 0, 40, 40, 0, 40, 40, 0],
    [0, 0, 40, 0, 0, 0],
    [0, 0, 40, 0, 40, 40, 0, 0, 0, 40],
    [1e8, 0, 1e8 + 1, 0, 1e8 + 40, 40],
  ])('declines self-intersecting, reversing, touching or collapsed paths %j', (...points) => {
    const value = createGpuGraphicsStroke(source({ points, width: 1 }));

    try {
      expect(value).toBeNull();
    } finally {
      value?.destroy();
    }
  });
});

describe.each([RenderBackendType.WebGl2, RenderBackendType.WebGpu])('GPU stroke native selection on %s', backendType => {
  test('defers GPU preparation until a compatible native view and initializes it only once', () => {
    const factory = vi.spyOn(gpuStrokeModule, 'createGpuGraphicsStroke');
    const graphics = new Graphics();
    const { collect, target, builder } = collector(backendType);
    const state = builder as unknown as { _isOffscreenCapture: boolean };
    graphics.lineWidth = 1;
    graphics.strokeOptions = { widthSpace: 'screen' };
    graphics.drawPath([0, 0, 30, 0, 30, 30]);

    try {
      const mesh = graphics.getChildAt(0);
      expect(factory).not.toHaveBeenCalled();
      state._isOffscreenCapture = true;
      collect(mesh);
      expect(factory).not.toHaveBeenCalled();
      expect(gpuGraphicsStrokeBatchMaterial(mesh._renderMaterial!)).toBeNull();
      state._isOffscreenCapture = false;
      const geometry = collect(mesh);
      expect(factory).toHaveBeenCalledTimes(1);
      expect(gpuGraphicsStrokeBatchMaterial(mesh._renderMaterial!)).not.toBeNull();
      target.view.setZoom(2);
      expect(collect(mesh)).toBe(geometry);
      expect(factory).toHaveBeenCalledTimes(1);
    } finally {
      graphics.destroy();
      target.destroy();
      factory.mockRestore();
    }
  });

  test('does not prepare GPU resources for destroyed or publicly exposed authored meshes', () => {
    const factory = vi.spyOn(gpuStrokeModule, 'createGpuGraphicsStroke');
    const graphics = new Graphics();
    const { collect, target } = collector(backendType);
    graphics.lineWidth = 1;
    graphics.strokeOptions = { widthSpace: 'screen' };
    graphics.drawLine(0, 0, 20, 0);

    try {
      const mesh = graphics.getChildAt(0);
      const vertices = mesh.vertices;
      collect(mesh);
      expect(mesh._renderVertices).toBe(vertices);
      expect(factory).not.toHaveBeenCalled();
      graphics.clear();
      graphics.lineWidth = 1;
      graphics.strokeOptions = { widthSpace: 'screen' };
      graphics.drawLine(0, 0, 20, 0);
      graphics.clear();
      expect(factory).not.toHaveBeenCalled();
    } finally {
      graphics.destroy();
      target.destroy();
      factory.mockRestore();
    }
  });

  test('remembers unsupported source preparation without retrying its factory each collection', () => {
    const factory = vi.spyOn(gpuStrokeModule, 'createGpuGraphicsStroke');
    const graphics = new Graphics();
    const { collect, target } = collector(backendType);
    graphics.lineWidth = 1;
    graphics.strokeOptions = { widthSpace: 'screen', dash: [4, 2] };
    graphics.drawLine(0, 0, 20, 0);

    try {
      const mesh = graphics.getChildAt(0);
      expect(factory).not.toHaveBeenCalled();

      for (const zoom of [1, 2, 0.5]) {
        target.view.setZoom(zoom);
        collect(mesh);
        expect(gpuGraphicsStrokeBatchMaterial(mesh._renderMaterial!)).toBeNull();
      }

      expect(factory).toHaveBeenCalledTimes(1);
    } finally {
      graphics.destroy();
      target.destroy();
      factory.mockRestore();
    }
  });

  test('avoids preparing fractional-alpha connected WebGL2 paths until their tint permits batching', () => {
    const factory = vi.spyOn(gpuStrokeModule, 'createGpuGraphicsStroke');
    const graphics = new Graphics();
    const { collect, target } = collector(backendType);
    graphics.lineWidth = 1;
    graphics.lineColor = new Color(31, 117, 185, 0.5);
    graphics.strokeOptions = { widthSpace: 'screen' };
    graphics.drawPath([0, 0, 30, 0, 30, 30]);

    try {
      const mesh = graphics.getChildAt(0);
      expect(factory).not.toHaveBeenCalled();
      collect(mesh);
      expect(factory).toHaveBeenCalledTimes(backendType === RenderBackendType.WebGl2 ? 0 : 1);
      mesh.setTint(new Color(31, 117, 185, 128 / 255));
      collect(mesh);
      expect(factory).toHaveBeenCalledTimes(1);
      expect(gpuGraphicsStrokeBatchMaterial(mesh._renderMaterial!)).not.toBeNull();
    } finally {
      graphics.destroy();
      target.destroy();
      factory.mockRestore();
    }
  });

  test.each([false, true])('preserves connected batching across tint changes for closed=%s', closed => {
    const graphics = new Graphics();
    const { collect, target } = collector(backendType);
    graphics.lineWidth = 1;
    graphics.strokeOptions = { widthSpace: 'screen' };
    const path = new GraphicsPath().moveTo(0, 0).lineTo(30, 0).lineTo(30, 30);

    if (closed) {
      path.closePath();
    }

    graphics.drawShape(path);

    try {
      const mesh = graphics.getChildAt(0);
      const geometry = collect(mesh)!;
      const version = geometry.version;
      expect(gpuGraphicsStrokeBatchMaterial(mesh._renderMaterial!)).not.toBeNull();

      for (const alpha of [0.5, 128 / 255, 0.5]) {
        mesh.setTint(new Color(31, 117, 185, alpha));
        const selected = collect(mesh);
        const gpu = backendType !== RenderBackendType.WebGl2 || alpha === 128 / 255;
        expect(gpuGraphicsStrokeBatchMaterial(mesh._renderMaterial!) !== null).toBe(gpu);
        expect(selected === geometry).toBe(gpu);
        expect(geometry.version).toBe(version);
      }
    } finally {
      graphics.destroy();
      target.destroy();
    }
  });

  test('retains straight GPU strokes with arbitrary floating-point alpha', () => {
    const graphics = new Graphics();
    const { collect, target } = collector(backendType);
    graphics.lineWidth = 1;
    graphics.lineColor = new Color(31, 117, 185, 0.5);
    graphics.strokeOptions = { widthSpace: 'screen' };
    graphics.drawLine(0, 0, 30, 0);

    try {
      const mesh = graphics.getChildAt(0);
      collect(mesh);
      expect(mesh.tint.a).toBe(0.5);
      expect(gpuGraphicsStrokeBatchMaterial(mesh._renderMaterial!)).not.toBeNull();
    } finally {
      graphics.destroy();
      target.destroy();
    }
  });

  test('selects straight GraphicsPath contours and preserves geometry when the view changes', () => {
    const graphics = new Graphics();
    const { collect, target } = collector(backendType);
    graphics.lineWidth = 1;
    graphics.lineColor = Color.red;
    graphics.strokeOptions = { widthSpace: 'screen' };
    graphics.drawShape(new GraphicsPath().moveTo(0, 0).lineTo(30, 0).lineTo(30, 30));

    try {
      const mesh = graphics.getChildAt(0);
      const geometry = collect(mesh)!;
      const version = geometry.version;
      const vertices = mesh._renderVertices;
      expect(gpuGraphicsStrokeBatchMaterial(mesh._renderMaterial!)).not.toBeNull();

      for (const zoom of [0.5, 1.5, 3]) {
        target.view.setCenter(400 + zoom, 300 - zoom).setZoom(zoom);
        expect(collect(mesh)).toBe(geometry);
        expect(geometry.version).toBe(version);
        expect(mesh._renderVertices).toBe(vertices);
      }
    } finally {
      graphics.destroy();
      target.destroy();
    }
  });

  test('uses the established stroke metric for partial viewports at fractional DPR and resumes GPU expansion for the full target', () => {
    const graphics = new Graphics();
    const { collect, target } = collector(backendType, 1.5);
    graphics.lineWidth = 4;
    graphics.strokeOptions = { widthSpace: 'screen' };
    graphics.drawLine(0, 0, 20, 0);

    try {
      const mesh = graphics.getChildAt(0);
      const geometry = collect(mesh)!;
      const version = geometry.version;
      expect(gpuGraphicsStrokeBatchMaterial(mesh._renderMaterial!)).not.toBeNull();

      for (const [width, height] of [
        [1 / 3, 1],
        [1, 1 / 3],
      ]) {
        target.view.setViewport(0, 0, width!, height!);
        collect(mesh);
        expect(gpuGraphicsStrokeBatchMaterial(mesh._renderMaterial!)).toBeNull();
        target.view.setViewport(0, 0, 1, 1);
        expect(collect(mesh)).toBe(geometry);
        expect(geometry.version).toBe(version);
        expect(gpuGraphicsStrokeBatchMaterial(mesh._renderMaterial!)).not.toBeNull();
      }
    } finally {
      graphics.destroy();
      target.destroy();
    }
  });

  test.each([
    { width: 101, height: 301, resolution: 152 / 101, canvasWidth: 152, canvasHeight: 452, eligible: false },
    { width: 128, height: 128, resolution: 1.5, canvasWidth: 192, canvasHeight: 192, eligible: true },
  ])('checks actual root raster dimensions before selecting GPU expansion at fractional DPR: %j', parameters => {
    const graphics = new Graphics();
    const { collect, target, canvas } = collector(backendType, parameters.resolution, parameters.width, parameters.height);
    canvas.width = parameters.canvasWidth;
    canvas.height = parameters.canvasHeight;
    graphics.lineWidth = 4;
    graphics.strokeOptions = { widthSpace: 'screen' };
    graphics.drawLine(0, 0, 20, 0);

    try {
      const mesh = graphics.getChildAt(0);
      collect(mesh);
      expect(gpuGraphicsStrokeBatchMaterial(mesh._renderMaterial!) !== null).toBe(parameters.eligible);

      if (!parameters.eligible) {
        expect(Math.round(parameters.height * parameters.resolution)).toBe(453);
        canvas.height = 453;
        collect(mesh);
        expect(gpuGraphicsStrokeBatchMaterial(mesh._renderMaterial!)).not.toBeNull();
      }
    } finally {
      graphics.destroy();
      target.destroy();
    }
  });

  test('retains the adaptive curve instead of its initially two-point chord when the view is magnified', () => {
    const path = new GraphicsPath().moveTo(-1, 0).quadraticCurveTo(0, 0.2, 1, 0);
    expect(path.contours()[0]!.points).toHaveLength(4);
    const graphics = new Graphics();
    const { collect, target } = collector(backendType);
    graphics.lineWidth = 2;
    graphics.strokeOptions = { widthSpace: 'screen' };
    graphics.drawShape(path);

    try {
      const mesh = graphics.getChildAt(0);
      collect(mesh);
      expect(gpuGraphicsStrokeBatchMaterial(mesh._renderMaterial!)).toBeNull();
      target.view.setZoom(50);
      collect(mesh);
      // The exact quadratic midpoint is five screen pixels from its chord,
      // safely beyond the one-pixel half-width at this view.
      expect(coversNativePoint(mesh, 0, 0.1)).toBe(true);
      expect(coversNativePoint(mesh, 0, 0)).toBe(false);
      expect(mesh._renderMaterial).toBeNull();
    } finally {
      graphics.destroy();
      target.destroy();
    }
  });

  test('retains a caller-requested fixed two-point curve approximation', () => {
    const path = new GraphicsPath().moveTo(-1, 0).quadraticCurveTo(0, 0.2, 1, 0);
    const graphics = new Graphics();
    const { collect, target } = collector(backendType);
    graphics.lineWidth = 2;
    graphics.strokeOptions = { widthSpace: 'screen' };
    graphics.drawShape(path, 0.25);

    try {
      const mesh = graphics.getChildAt(0);
      target.view.setZoom(50);
      collect(mesh);
      expect(gpuGraphicsStrokeBatchMaterial(mesh._renderMaterial!)).not.toBeNull();
    } finally {
      graphics.destroy();
      target.destroy();
    }
  });

  test('returns to mutable authored arrays when a caller reads and edits public Mesh geometry', () => {
    const graphics = new Graphics();
    const { collect, target } = collector(backendType);
    graphics.lineWidth = 4;
    graphics.strokeOptions = { widthSpace: 'screen' };
    graphics.drawLine(0, 0, 20, 0);

    try {
      const mesh = graphics.getChildAt(0);
      collect(mesh);
      expect(gpuGraphicsStrokeBatchMaterial(mesh._renderMaterial!)).not.toBeNull();
      const encoded = mesh._renderVertices;
      const authored = mesh.vertices;
      expect(authored).not.toBe(encoded);
      authored[0] = -13;
      mesh.recomputeLocalBounds();
      target.view.setZoom(2);
      collect(mesh);
      expect(mesh._renderVertices).toBe(authored);
      expect(mesh._renderVertices[0]).toBe(-13);
      expect(mesh._renderMaterial).toBeNull();
      expect(graphics._viewGeometryNodes).toBe(0);
    } finally {
      graphics.destroy();
      target.destroy();
    }
  });
});
