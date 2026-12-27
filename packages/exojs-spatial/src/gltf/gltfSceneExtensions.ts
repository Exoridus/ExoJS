import type { GltfAccessor } from './GltfAccessor';
import { array, type DecodeBudget, fail, GLTF_LIMITS, type GltfRecord, integer, record, records, reference, string } from './gltfData';
import type { GltfTables } from './gltfDocument';

const variants = 'KHR_materials_variants';
const instancing = 'EXT_mesh_gpu_instancing';
const lights = 'KHR_lights_punctual';

export const checkSceneExtension = (key: string, site: 'root' | 'node' | 'primitive' | 'other', path: string): void => {
  if (
    (key === variants && site !== 'root' && site !== 'primitive') ||
    (key === instancing && site !== 'node') ||
    (key === lights && site !== 'root' && site !== 'node')
  ) {
    fail(`${path}.${key}`, 'invalid extension attachment site.');
  }
};

const payload = (source: GltfRecord, key: string, path: string): GltfRecord | undefined => {
  const value = source.extensions === undefined ? undefined : record(source.extensions, path)[key];

  return value === undefined ? undefined : record(value, path);
};

export const readVariantNames = (tables: GltfTables): readonly string[] => {
  const path = `extensions.${variants}`;
  const root = payload(tables.json, variants, path);

  if (root === undefined && !tables.extensions.has(variants)) {
    return Object.freeze([]);
  }

  const entries = records(root?.variants, `${path}.variants`, GLTF_LIMITS.materials, false);

  if (entries.length === 0) {
    fail(path, 'expected at least one named variant.');
  }

  return Object.freeze(entries.map((entry, index) => string(entry.name, `${path}.variants[${index}].name`)));
};

/** Sparse variant index to material index. An absent mapping uses the primitive default. */
export type GltfVariantMaterials = Readonly<Partial<Record<number, number>>>;

const unmapped: GltfVariantMaterials = Object.freeze({});

export const readVariantMaterials = (
  source: GltfRecord,
  primitivePath: string,
  variantCount: number,
  materialCount: number,
): GltfVariantMaterials => {
  const path = `${primitivePath}.extensions.${variants}`;
  const extension = payload(source, variants, path);

  if (extension === undefined) {
    return unmapped;
  }

  const mappings = records(extension.mappings, `${path}.mappings`, variantCount, false);
  const materials: Partial<Record<number, number>> = {};

  if (mappings.length === 0) {
    fail(path, 'expected at least one mapping.');
  }

  for (const [index, mapping] of mappings.entries()) {
    const location = `${path}.mappings[${index}]`;
    const material = integer(mapping.material, `${location}.material`, 0, materialCount - 1);
    const indices = array(mapping.variants, `${location}.variants`, variantCount);

    if (indices.length === 0) {
      fail(location, 'expected at least one variant index.');
    }

    for (const value of indices) {
      const variant = integer(value, `${location}.variants`, 0, variantCount - 1);

      if (materials[variant] !== undefined) {
        fail(location, 'variant is mapped more than once for this primitive.');
      }

      materials[variant] = material;
    }
  }

  return Object.freeze(materials);
};

interface InstanceAttributes {
  readonly translation: GltfAccessor | undefined;
  readonly rotation: GltfAccessor | undefined;
  readonly scale: GltfAccessor | undefined;
  readonly count: number;
}

const readAttributes = (
  extension: GltfRecord,
  path: string,
  accessors: readonly GltfAccessor[],
  tables: GltfTables,
): InstanceAttributes => {
  const attributes = Object.entries(record(extension.attributes, `${path}.attributes`));
  let count = 0;
  let translation: GltfAccessor | undefined;
  let rotation: GltfAccessor | undefined;
  let scale: GltfAccessor | undefined;

  if (attributes.length === 0 || attributes.length > 32) {
    fail(path, 'expected 1 to 32 instance attributes.');
  }

  for (const [key, index] of attributes) {
    const location = `${path}.attributes.${key}`;
    const accessor = reference(index, accessors, location);
    const { componentType, normalized } = accessor.layout;

    if (count !== 0 && accessor.count !== count) {
      fail(location, 'all instance attribute counts must match.');
    }

    count = accessor.count;

    if (key === 'ROTATION') {
      if (accessor.type !== 'VEC4' || !(componentType === 5126 || (normalized && (componentType === 5120 || componentType === 5122)))) {
        fail(location, 'expected VEC4 with FLOAT or normalized signed BYTE or SHORT components.');
      }

      rotation = accessor;
    } else if (key === 'TRANSLATION' || key === 'SCALE') {
      if (accessor.type !== 'VEC3' || componentType !== 5126) {
        fail(location, 'expected VEC3 with FLOAT components.');
      }

      if (key === 'TRANSLATION') {
        translation = accessor;
      } else {
        scale = accessor;
      }
    } else if (key.startsWith('_')) {
      tables.diagnostics.push(
        Object.freeze({ code: 'unused-attribute', path: location, message: 'Custom instance data is not bound to native PBR.' }),
      );
    } else {
      fail(location, 'custom instance semantics must start with an underscore.');
    }
  }

  return { translation, rotation, scale, count };
};

const writeRotation = (values: Float32Array, offset: number, rotation: GltfAccessor | undefined, i: number, path: string): void => {
  const tolerance = rotation?.layout.componentType === 5120 ? 0.008 : 0.001;

  const x = rotation?.get(i, 0) ?? 0;
  const y = rotation?.get(i, 1) ?? 0;
  const z = rotation?.get(i, 2) ?? 0;
  const w = rotation?.get(i, 3) ?? 1;
  const length = Math.hypot(x, y, z, w);

  if (Math.abs(length - 1) > tolerance) {
    fail(`${path}.attributes.ROTATION[${i}]`, 'rotation must be a unit quaternion.');
  }

  values[offset + 3] = x / length;
  values[offset + 4] = y / length;
  values[offset + 5] = z / length;
  values[offset + 6] = w / length;
};

/** Detached, tightly packed local TRS. Do not retain source buffers across model loads. */
export const readInstanceTransforms = (
  source: GltfRecord,
  nodePath: string,
  accessors: readonly GltfAccessor[],
  tables: GltfTables,
  budget: DecodeBudget,
  primitiveCount: number,
): Float32Array | undefined => {
  const path = `${nodePath}.extensions.${instancing}`;
  const extension = payload(source, instancing, path);

  if (extension === undefined) {
    return undefined;
  }

  if (primitiveCount === 0) {
    fail(path, 'instancing requires a mesh on this node.');
  }

  if (source.skin !== undefined) {
    fail(path, 'Skinned meshes ignore the node transform. Export separate skeleton nodes instead of instancing a skin.', 'unsupported');
  }

  const { translation, rotation, scale, count } = readAttributes(extension, path, accessors, tables);
  // Account for native slot storage too, including amplification by multi-primitive meshes.
  budget.add(count * (40 + 256 * primitiveCount), path);
  const values = new Float32Array(count * 10);

  for (let i = 0; i < count; i++) {
    const offset = i * 10;

    for (let axis = 0; axis < 3; axis++) {
      values[offset + axis] = translation?.get(i, axis) ?? 0;
      values[offset + 7 + axis] = scale?.get(i, axis) ?? 1;
    }

    writeRotation(values, offset, rotation, i, path);
  }

  return values;
};
