import type { AssetPackInput } from './assetPack.js';
import { packKey } from './assetPackFormat.js';

export interface GeometryLodOptions {
  /** Strictly decreasing fractions of the original triangle count. Locked borders can prevent further reduction. */
  readonly ratios?: readonly number[];
  /** Round normalized linear vertex colors to 8 bits on reduced levels. HDR channels remain unchanged. */
  readonly quantizeColors?: boolean;
}

export interface CookedGeometryLod {
  /** Nondecreasing attribute-aware error estimate in object units, not a maximum surface deviation. */
  readonly error: number;
  /** Origin-centered radius of the original mesh, also available before refinement in the pack index. */
  readonly radius: number;
  readonly triangles: number;
  readonly asset: AssetPackInput & { readonly bytes: Uint8Array };
}

interface GeometrySource {
  readonly vertices: Float32Array;
  readonly indices: Uint16Array | Uint32Array;
  readonly stride?: number;
}

const validate = (mesh: GeometrySource, ratios: readonly number[]): void => {
  const { vertices, indices } = mesh;
  const count = vertices.length / 12;

  if (
    !(vertices instanceof Float32Array) ||
    !(indices instanceof Uint16Array || indices instanceof Uint32Array) ||
    (mesh.stride ?? 48) !== 48 ||
    !Number.isInteger(count) ||
    count > 1048576 ||
    indices.length === 0 ||
    indices.length % 3 !== 0 ||
    indices.length > 3145728 ||
    !vertices.every(Number.isFinite) ||
    indices.some(index => index >= count)
  ) {
    throw new RangeError('Expected finite standard Geometry3D vertices and complete in-range triangles within native asset limits.');
  }

  let previous = 1;

  for (const ratio of ratios) {
    if (!(ratio > 0 && ratio < previous && Number.isFinite(ratio))) {
      throw new RangeError('LOD ratios must decrease strictly between one and zero.');
    }

    previous = ratio;
  }
};

// A thin closed shell can collapse completely with very little measured error.
const componentRestorer = (source: Uint32Array, count: number) => {
  const parent = Uint32Array.from({ length: count }, (_, i) => i);

  const root = (vertex: number): number => {
    let current = vertex;

    while (parent[current] !== current) {
      const next = parent[current] ?? current;
      parent[current] = parent[next] ?? next;
      current = next;
    }

    return current;
  };

  for (let i = 0; i < source.length; i += 3) {
    const a = root(source[i] ?? 0);
    parent[root(source[i + 1] ?? 0)] = a;
    parent[root(source[i + 2] ?? 0)] = a;
  }

  const components = new Set<number>();

  for (const index of source) {
    components.add(root(index));
  }

  return (faces: Uint32Array): Uint32Array => {
    if (faces.length === 0) {
      return source;
    }

    if (components.size === 1) {
      return faces;
    }

    const missing = new Set(components);

    for (const index of faces) {
      missing.delete(root(index));
    }

    if (missing.size === 0) {
      return faces;
    }

    // Every source triangle belongs to exactly one index-connected component.
    const retained = source.filter(index => missing.has(root(index)));
    const restored = new Uint32Array(faces.length + retained.length);
    restored.set(faces);
    restored.set(retained, faces.length);

    return restored;
  };
};

/** Cook a static opaque primitive in the native 12-float layout. Each result can be loaded independently. */
export const cookGeometryLods = async (
  key: string,
  mesh: GeometrySource,
  options: GeometryLodOptions = {},
): Promise<CookedGeometryLod[]> => {
  const { MeshoptSimplifier: simplifier } = await import('meshoptimizer/simplifier');
  await simplifier.ready;
  const ratios = options.ratios ?? [0.5, 0.25, 0.125];
  validate(mesh, ratios);
  const { vertices, indices } = mesh;
  const count = vertices.length / 12;
  const source = new Uint32Array(indices);
  const attributes = new Float32Array(count * 9);
  let radius = 0;

  for (let i = 0; i < count; i++) {
    radius = Math.max(radius, Math.hypot(vertices[i * 12] ?? 0, vertices[i * 12 + 1] ?? 0, vertices[i * 12 + 2] ?? 0));
    attributes.set(vertices.subarray(i * 12 + 3, i * 12 + 12), i * 9);
  }

  const levels: CookedGeometryLod[] = [];
  let error = 0;
  let lastCount = source.length;

  const emit = (data: Float32Array, faces: Uint32Array): void => {
    const bytes = new TextEncoder().encode(
      JSON.stringify({ format: 'exojs-geometry3d', version: 1, vertices: [...data], indices: [...faces] }),
    );
    levels.push({
      error,
      radius,
      triangles: faces.length / 3,
      asset: { key: packKey(`${key}.${levels.length}.geometry3d.json`), type: 'spatial-geometry', bytes, options: { error, radius } },
    });
  };

  emit(vertices, source);
  const restoreComponents = componentRestorer(source, count);

  for (const ratio of ratios) {
    const target = Math.max(1, Math.floor((source.length / 3) * ratio)) * 3;

    if (target >= lastCount) {
      continue;
    }

    // Simplify from the original each time so that errors share the same reference.
    const [reduced, estimate] = simplifier.simplifyWithAttributes(
      source,
      vertices,
      12,
      attributes,
      9,
      [1, 1, 1, 1, 1, 1, 1, 1, 1],
      null,
      target,
      3e38,
      ['LockBorder', 'ErrorAbsolute'],
    );

    const faces = restoreComponents(reduced);

    if (faces.length >= lastCount) {
      continue;
    }

    if (!Number.isFinite(estimate)) {
      throw new RangeError('Non-finite mesh simplification error.');
    }

    lastCount = faces.length;
    error = Math.max(error, estimate);
    const [remap, size] = simplifier.compactMesh(faces);
    const data = new Float32Array(size * 12);

    for (let i = 0; i < remap.length; i++) {
      const offset = (remap[i] ?? size) * 12;

      if (offset >= data.length) {
        continue;
      }

      data.set(vertices.subarray(i * 12, i * 12 + 12), offset);

      if (options.quantizeColors === true) {
        for (let j = offset + 8; j < offset + 12; j++) {
          const value = data[j] ?? 0;

          if (value >= 0 && value <= 1) {
            data[j] = Math.round(value * 255) / 255;
          }
        }
      }
    }

    emit(data, faces);
  }

  return levels;
};
