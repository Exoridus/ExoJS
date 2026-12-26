import type { Model } from './gltfCooking.js';

export const instancing = 'EXT_mesh_gpu_instancing';
export const lightsExtension = 'KHR_lights_punctual';
export const variantsExtension = 'KHR_materials_variants';

const decodedByteLimit = 256 * 1024 * 1024;

type Accessor = NonNullable<Model['accessors']>[number];

export interface InstanceChecks {
  capture(index: number, bytes: Uint8Array): void;
  validate(): void;
}

// The validator checks KHR schemas and references. Also enforce native light and name constraints.
const checkName = (name: string, path: string): void => {
  if (name.length > 4096 || [...name].some(character => character.charCodeAt(0) < 32)) {
    throw new Error(`${path}.name: expected a bounded string without control characters.`);
  }
};

const checkLights = (model: Model, key: string): void => {
  const root = `${key} extensions.KHR_lights_punctual.lights`;
  const lights = model.extensions?.KHR_lights_punctual?.lights;

  if (!lights || lights.length === 0 || lights.length > 16384) {
    throw new Error(`${root}: expected 1 to 16384 lights.`);
  }

  for (const [index, light] of lights.entries()) {
    const path = `${root}[${index}]`;
    const { type, range, spot, intensity = 1 } = light;
    checkName(light.name ?? '', path);

    if (type !== 'point' && type !== 'directional' && type !== 'spot') {
      throw new Error(`${path}.type: expected a point, directional or spot light.`);
    }

    if (range !== undefined && (type === 'directional' || !Number.isFinite(Math.fround(range)) || Math.fround(range) <= 0)) {
      throw new Error(`${path}.range: only point and spot lights may specify a positive finite range.`);
    }

    if (type !== 'spot' && spot !== undefined) {
      throw new Error(`${path}.spot: only a spot light may specify cone angles.`);
    }

    if (!Number.isFinite(Math.fround(intensity))) {
      throw new Error(`${path}.intensity: expected a finite float.`);
    }
  }
};

const checkVariants = (model: Model, key: string): void => {
  const root = `${key} extensions.KHR_materials_variants.variants`;
  const variants = model.extensions?.KHR_materials_variants?.variants;

  if (!variants || variants.length === 0 || variants.length > 4096) {
    throw new Error(`${root}: expected 1 to 4096 variants.`);
  }

  for (const [index, variant] of variants.entries()) {
    checkName(variant.name, `${root}[${index}]`);
  }
};

const collectAttributes = (model: Model, extension: unknown, path: string, transforms: Map<Accessor, string>): number => {
  let count = 0;

  for (const [semantic, id] of instanceAttributes(extension, path)) {
    const field = `${path}.attributes.${semantic}`;
    const accessor = typeof id === 'number' && Number.isInteger(id) ? model.accessors?.[id] : undefined;

    if (!accessor || (count !== 0 && count !== accessor.count)) {
      throw new Error(`${field}: reference a valid accessor with the same count as the other instance attributes.`);
    }

    checkInstanceAttribute(semantic, accessor, field);
    count = accessor.count;

    if (!semantic.startsWith('_')) {
      transforms.set(accessor, field);
    }
  }

  return count;
};

// The pinned Khronos validator cannot inspect EXT_mesh_gpu_instancing.
const checkInstancing = (model: Model, key: string): Map<Accessor, string> => {
  const transforms = new Map<Accessor, string>();
  let instanceBytes = 0;
  let expandedPrimitives = 0;

  for (const [index, node] of (model.nodes ?? []).entries()) {
    const mesh = node.mesh === undefined ? undefined : model.meshes?.[node.mesh];
    const primitives = mesh?.primitives.length ?? 0;
    expandedPrimitives += primitives;

    const extension = node.extensions?.[instancing];

    if (extension === undefined) {
      continue;
    }

    const path = `${key} nodes[${index}].extensions.${instancing}`;

    if (node.mesh === undefined || node.skin !== undefined) {
      throw new Error(`${path}: provide a mesh without skinning.`);
    }

    const count = collectAttributes(model, extension, path, transforms);

    if ((mesh?.primitives[0]?.targets?.length ?? 0) > 0) {
      // The first copy was already charged alongside ordinary meshes and rigid batches.
      expandedPrimitives += primitives * (count - 1);
    }

    // Mirror the runtime's TRS and native slot charges even for implicit-zero or shared accessors.
    instanceBytes += count * (40 + 256 * primitives);

    if (count > 3_145_728 || instanceBytes > decodedByteLimit) {
      throw new Error(`${path}: instance count exceeds the runtime decode budget.`);
    }
  }

  if (expandedPrimitives > 16_384) {
    throw new Error(`${key} nodes: expanded instance primitive count exceeds 16384. Split the model or bake morphs.`);
  }

  return transforms;
};

const instanceAttributes = (extension: unknown, path: string): Array<[string, unknown]> => {
  const attributes = typeof extension === 'object' && extension !== null && 'attributes' in extension ? extension.attributes : undefined;

  if (typeof attributes !== 'object' || attributes === null || Array.isArray(attributes)) {
    throw new Error(`${path}.attributes: expected a dictionary of accessor indices.`);
  }

  const entries = Object.entries(attributes);

  if (entries.length === 0 || entries.length > 32) {
    throw new Error(`${path}.attributes: expected 1 to 32 instance attributes.`);
  }

  return entries;
};

const checkInstanceAttribute = (semantic: string, accessor: Accessor, field: string): void => {
  const { type, componentType, normalized } = accessor;

  if (semantic === 'ROTATION') {
    const signed = componentType === 5120 || componentType === 5122;

    if (type !== 'VEC4' || !(componentType === 5126 || (normalized === true && signed))) {
      throw new Error(`${field}: expected a float or normalized signed byte or short VEC4.`);
    }
  } else if (semantic === 'TRANSLATION' || semantic === 'SCALE') {
    if (type !== 'VEC3' || componentType !== 5126) {
      throw new Error(`${field}: expected a float VEC3.`);
    }
  } else if (!semantic.startsWith('_')) {
    throw new Error(`${field}: custom attribute names must start with an underscore.`);
  }
};

const readIndex = (view: DataView, type: number, start: number, index: number): number => {
  switch (type) {
    case 5121:
      return view.getUint8(start + index);
    case 5123:
      return view.getUint16(start + index * 2, true);
    default:
      return view.getUint32(start + index * 4, true);
  }
};

const readComponent = (view: DataView, offset: number, type: number): number => {
  switch (type) {
    case 5120:
      return Math.max(view.getInt8(offset) / 127, -1);
    case 5122:
      return Math.max(view.getInt16(offset, true) / 32767, -1);
    default:
      return view.getFloat32(offset, true);
  }
};

const checkTransform = (view: DataView | undefined, offset: number, accessor: Accessor, path: string, index: number): void => {
  const { componentType, type } = accessor;
  const bytes = componentSize(componentType);
  const x = view ? readComponent(view, offset, componentType) : 0;
  const y = view ? readComponent(view, offset + bytes, componentType) : 0;
  const z = view ? readComponent(view, offset + bytes * 2, componentType) : 0;

  if (type === 'VEC4') {
    const w = view ? readComponent(view, offset + bytes * 3, componentType) : 0;
    const length = Math.hypot(x, y, z, w);
    const tolerance = componentType === 5120 ? 0.008 : 0.001;

    if (!Number.isFinite(length) || Math.abs(length - 1) > tolerance) {
      throw new Error(`${path}[${index}]: rotation must be a unit quaternion.`);
    }
  } else if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    throw new Error(`${path}[${index}]: expected finite components.`);
  }
};

const componentSize = (type: number): number => {
  if (type === 5126) {
    return 4;
  }

  return type === 5122 ? 2 : 1;
};

// Walk the sparse overrides in index order. An omitted base is implicitly all zeroes.
const checkValues = (model: Model, accessor: Accessor, views: Map<number, DataView>, path: string): void => {
  const { bufferView, sparse } = accessor;
  const base = bufferView === undefined ? undefined : views.get(bufferView);
  const size = componentSize(accessor.componentType) * (accessor.type === 'VEC4' ? 4 : 3);
  const stride = bufferView === undefined ? size : (model.bufferViews?.[bufferView]?.byteStride ?? size);
  const indices = sparse && views.get(sparse.indices.bufferView);
  const values = sparse && views.get(sparse.values.bufferView);
  let i = 0;

  const checkBaseUntil = (end: number): void => {
    for (; i < end; i++) {
      checkTransform(base, (accessor.byteOffset ?? 0) + i * stride, accessor, path, i);
    }
  };

  if (sparse && indices && values) {
    for (let next = 0; next < sparse.count; next++) {
      const replacement = readIndex(indices, sparse.indices.componentType, sparse.indices.byteOffset ?? 0, next);

      if (replacement < i || replacement >= accessor.count) {
        throw new Error(`${path}: invalid sparse instance index.`);
      }

      checkBaseUntil(replacement);
      checkTransform(values, (sparse.values.byteOffset ?? 0) + next * size, accessor, path, i);
      i++;
    }
  }

  checkBaseUntil(accessor.count);
};

export const checkSceneDefinitions = (model: Model, key: string): InstanceChecks => {
  if (model.extensionsUsed?.includes(lightsExtension) === true) {
    checkLights(model, key);
  }

  if (model.extensionsUsed?.includes(variantsExtension) === true) {
    checkVariants(model, key);
  }

  const transforms = checkInstancing(model, key);
  const required = new Set<number>();

  for (const { bufferView, sparse } of transforms.keys()) {
    if (bufferView !== undefined) {
      required.add(bufferView);
    }

    if (sparse) {
      required.add(sparse.indices.bufferView);
      required.add(sparse.values.bufferView);
    }
  }

  // Reuse the cooker's decoded meshopt streams, retaining only views needed to assemble instance transforms.
  const views = new Map<number, DataView>();
  let total = 0;

  return {
    capture(index, bytes) {
      if (!required.has(index)) {
        return;
      }

      total += bytes.byteLength;

      if (total > decodedByteLimit) {
        throw new Error(`${key} ${instancing}: instance buffers exceed 256 MiB.`);
      }

      views.set(index, new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    },
    validate() {
      for (const [accessor, path] of transforms) {
        checkValues(model, accessor, views, path);
      }

      views.clear();
    },
  };
};
