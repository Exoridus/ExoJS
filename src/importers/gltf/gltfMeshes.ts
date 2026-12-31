import { Geometry3D } from '#rendering/3d/Geometry3D';

import type { GltfAccessor } from './GltfAccessor';
import {
  array,
  declaredExtensions,
  type DecodeBudget,
  fail,
  GLTF_LIMITS,
  integer,
  name,
  optionalIndex,
  record,
  reference,
  requireGltfValue,
  string,
  tuple,
} from './gltfData';
import type { GltfMeshDefinition, GltfPrimitiveDefinition, GltfTables } from './gltfDocument';
import { checkSceneExtension, readVariantMaterials } from './gltfSceneExtensions';

const isUnsignedNormalized = (accessor: GltfAccessor): boolean =>
  (accessor.layout.componentType === 5121 || accessor.layout.componentType === 5123) && accessor.layout.normalized;
const isFloat = (accessor: GltfAccessor): boolean => accessor.layout.componentType === 5126;
const isSmallInteger = (accessor: GltfAccessor): boolean => [5120, 5121, 5122, 5123].includes(accessor.layout.componentType);
const isSignedNormalized = (accessor: GltfAccessor): boolean =>
  (accessor.layout.componentType === 5120 || accessor.layout.componentType === 5122) && accessor.layout.normalized;

type AttributeShapeCheck = (accessor: GltfAccessor, quantized: boolean, morph: boolean) => boolean;
const attributeShapes = new Map<string, AttributeShapeCheck>([
  [
    'POSITION',
    (accessor, quantized, morph) =>
      accessor.type === 'VEC3' &&
      (isFloat(accessor) || (quantized && (morph ? [5120, 5122].includes(accessor.layout.componentType) : isSmallInteger(accessor)))),
  ],
  ['NORMAL', (accessor, quantized) => accessor.type === 'VEC3' && (isFloat(accessor) || (quantized && isSignedNormalized(accessor)))],
  [
    'TANGENT',
    (accessor, quantized, morph) =>
      accessor.type === (morph ? 'VEC3' : 'VEC4') && (isFloat(accessor) || (quantized && isSignedNormalized(accessor))),
  ],
  [
    'TEXCOORD',
    (accessor, quantized, morph) =>
      !morph &&
      accessor.type === 'VEC2' &&
      (isFloat(accessor) || isUnsignedNormalized(accessor) || (quantized && isSmallInteger(accessor))),
  ],
  [
    'COLOR',
    (accessor, _quantized, morph) =>
      !morph && (accessor.type === 'VEC3' || accessor.type === 'VEC4') && (isFloat(accessor) || isUnsignedNormalized(accessor)),
  ],
  [
    'JOINTS',
    (accessor, _quantized, morph) =>
      !morph && accessor.type === 'VEC4' && !accessor.layout.normalized && [5121, 5123].includes(accessor.layout.componentType),
  ],
  ['WEIGHTS', (accessor, _quantized, morph) => !morph && accessor.type === 'VEC4' && (isFloat(accessor) || isUnsignedNormalized(accessor))],
]);

const checkAttribute = (semantic: string, accessor: GltfAccessor, path: string, quantized: boolean, morph = false): void => {
  const indexed = /^(TEXCOORD|COLOR|JOINTS|WEIGHTS)_(?:0|[1-9][0-9]*)$/u.exec(semantic);
  const shape = attributeShapes.get(indexed === null ? semantic : requireGltfValue(indexed[1]));
  const custom = semantic.startsWith('_');

  if (shape === undefined && !custom) {
    fail(path, `unknown attribute semantic ${semantic}.`, 'unsupported');
  }

  const valid = shape === undefined ? !morph && accessor.layout.componentType !== 5125 : shape(accessor, quantized, morph);

  if (!valid) {
    fail(path, `accessor shape, component type or normalization is invalid for ${semantic}.`);
  }

  if (semantic === 'POSITION' && (accessor.min === undefined || accessor.max === undefined)) {
    fail(path, 'POSITION accessors require min and max bounds.');
  }

  accessor.use('attribute');

  if (!morph && (semantic === 'NORMAL' || semantic === 'TANGENT')) {
    for (let vertex = 0; vertex < accessor.count; vertex++) {
      const length = Math.hypot(accessor.get(vertex, 0), accessor.get(vertex, 1), accessor.get(vertex, 2));
      const tolerance = isFloat(accessor) ? 1e-4 : 0.02;

      if (Math.abs(length - 1) > tolerance || (semantic === 'TANGENT' && Math.abs(accessor.get(vertex, 3)) !== 1)) {
        fail(path, 'normal/tangent vectors must have unit length and tangent handedness must be +1 or -1.');
      }
    }
  }
};

const checkAttributeSets = (attributes: Readonly<Record<string, GltfAccessor>>, path: string, validateWeights: boolean): void => {
  for (const prefix of ['TEXCOORD', 'COLOR', 'JOINTS', 'WEIGHTS']) {
    const sets = Object.keys(attributes)
      .filter(key => key.startsWith(`${prefix}_`))
      .map(key => Number(key.slice(prefix.length + 1)))
      .sort((a, b) => a - b);

    if (sets.some((value, index) => value !== index)) {
      fail(path, `${prefix} attribute set indices must be consecutive, starting at zero.`);
    }

    if ((prefix === 'JOINTS' || prefix === 'WEIGHTS') && sets.length > 2) {
      fail(path, 'native skinning supports at most eight influences (JOINTS_0/1 and WEIGHTS_0/1).', 'unsupported');
    }
  }

  for (let set = 0; set < 2; set++) {
    if ((attributes[`JOINTS_${set}`] === undefined) !== (attributes[`WEIGHTS_${set}`] === undefined)) {
      fail(path, 'each JOINTS set requires its matching WEIGHTS set.');
    }
  }

  if (validateWeights) {
    checkSkinWeights(attributes, path);
  }
};

const checkSkinWeights = (attributes: Readonly<Record<string, GltfAccessor>>, path: string): void => {
  const first = attributes.WEIGHTS_0;

  if (first === undefined) {
    return;
  }

  for (let vertex = 0; vertex < first.count; vertex++) {
    let sum = 0;
    const nonzero = new Set<number>();
    let integerType: number | undefined;
    let integerSum = 0;
    let allInteger = true;

    for (let set = 0; set < 2; set++) {
      const weights = attributes[`WEIGHTS_${set}`];
      const joints = attributes[`JOINTS_${set}`];

      if (weights === undefined || joints === undefined) {
        continue;
      }

      if (weights.layout.componentType === 5126 || (integerType !== undefined && integerType !== weights.layout.componentType)) {
        allInteger = false;
      }

      integerType = weights.layout.componentType;

      for (let component = 0; component < 4; component++) {
        const weight = weights.get(vertex, component);
        const joint = joints.get(vertex, component);

        if (weight < 0 || (weight > 0 && nonzero.has(joint))) {
          fail(path, 'skin weights cannot be negative or repeat a nonzero joint influence.');
        }

        if (weight > 0) {
          nonzero.add(joint);
        }

        sum += weight;
        integerSum += weights.getRaw(vertex, component);
      }
    }

    if (sum <= 0 || (allInteger && integerSum !== (integerType === 5121 ? 255 : 65535))) {
      fail(path, 'skin weights must have a positive sum; quantized weights must sum exactly to their normalized unit.');
    }
  }
};

const unsignedMaximums = new Map<number, number>([
  [5121, 255],
  [5123, 65535],
  [5125, 0xffff_ffff],
]);

const checkIndices = (indices: GltfAccessor, vertexCount: number, path: string, indexMaximums: Map<GltfAccessor, number>): void => {
  indices.use('indices');

  if (indices.type !== 'SCALAR' || indices.layout.normalized || ![5121, 5123, 5125].includes(indices.layout.componentType)) {
    fail(path, 'indices require unsigned, unnormalized SCALAR components.');
  }

  const restart = requireGltfValue(unsignedMaximums.get(indices.layout.componentType));

  let maximum = indexMaximums.get(indices);

  if (maximum === undefined) {
    maximum = 0;

    for (let index = 0; index < indices.count; index++) {
      const value = indices.getRaw(index);

      if (value === restart) {
        fail(path, 'an index uses the forbidden primitive restart value.');
      }

      maximum = Math.max(maximum, value);
    }

    indexMaximums.set(indices, maximum);
  }

  if (maximum >= vertexCount) {
    fail(path, 'an index exceeds vertex count.');
  }
};

const isUnusedAttribute = (semantic: string): boolean =>
  semantic.startsWith('_') ||
  (semantic.startsWith('TEXCOORD_') && Number(semantic.slice(9)) > 1) ||
  (semantic.startsWith('COLOR_') && Number(semantic.slice(6)) > 0);

export const readGltfMeshes = (
  tables: GltfTables,
  accessors: readonly GltfAccessor[],
  variantCount: number,
): readonly GltfMeshDefinition[] => {
  const quantized = tables.extensions.has('KHR_mesh_quantization');
  const attributeViews = new Map<number, Set<GltfAccessor>>();
  const attributeChecks = new Map<GltfAccessor, Set<string>>();
  const influenceChecks = new Set<string>();
  const accessorIndices = new Map(accessors.map((accessor, index) => [accessor, index]));
  const indexMaximums = new Map<GltfAccessor, number>();

  const validateAttribute = (semantic: string, accessor: GltfAccessor, path: string, morph = false): void => {
    const checks = attributeChecks.get(accessor) ?? new Set<string>();
    const key = (morph ? 'morph/' : '') + semantic;

    if (!checks.has(key)) {
      checkAttribute(semantic, accessor, path, quantized, morph);
      checks.add(key);
      attributeChecks.set(accessor, checks);
    }
  };

  let primitiveCount = 0;
  const meshes = tables.meshes.map((source, meshIndex): GltfMeshDefinition => {
    const path = `meshes[${meshIndex}]`;
    const primitiveSources = array(source.primitives, `${path}.primitives`, GLTF_LIMITS.primitives);

    if (primitiveSources.length === 0 || (primitiveCount += primitiveSources.length) > GLTF_LIMITS.primitives) {
      fail(`${path}.primitives`, 'mesh primitives are empty or exceed the aggregate primitive budget.', 'limit');
    }

    const primitives = primitiveSources.map((entry, primitiveIndex): GltfPrimitiveDefinition => {
      const primitivePath = `${path}.primitives[${primitiveIndex}]`;
      const primitive = record(entry, primitivePath);

      if (primitive.extensions !== undefined) {
        for (const key of declaredExtensions(primitive.extensions, `${primitivePath}.extensions`, tables.extensions)) {
          checkSceneExtension(key, 'primitive', `${primitivePath}.extensions`);
        }
      }

      const attributeSources = record(primitive.attributes, `${primitivePath}.attributes`);
      const attributes: Record<string, GltfAccessor> = Object.create(null) as Record<string, GltfAccessor>;

      if (Object.keys(attributeSources).length > 32) {
        fail(`${primitivePath}.attributes`, 'too many vertex attributes.', 'limit');
      }

      for (const [semantic, accessorIndex] of Object.entries(attributeSources)) {
        const accessor = reference(accessorIndex, accessors, `${primitivePath}.attributes.${semantic}`);
        validateAttribute(semantic, accessor, `${primitivePath}.attributes.${semantic}`);
        attributes[semantic] = accessor;

        if (isUnusedAttribute(semantic)) {
          tables.diagnostics.push(
            Object.freeze({
              code: 'unused-attribute',
              path: `${primitivePath}.attributes.${semantic}`,
              message: `The layout of source attribute ${semantic} is retained but its values are not consumed by native PBR.`,
            }),
          );
        }

        const view = accessor.layout.bufferView;

        if (view !== undefined) {
          const users = attributeViews.get(view) ?? new Set<GltfAccessor>();
          users.add(accessor);
          attributeViews.set(view, users);
        }
      }

      const positions = attributes.POSITION;

      if (positions === undefined) {
        return fail(`${primitivePath}.attributes`, 'native renderable primitives require POSITION.', 'unsupported');
      }

      for (const accessor of Object.values(attributes)) {
        if (accessor.count !== positions.count) {
          fail(`${primitivePath}.attributes`, 'all vertex attribute counts must match POSITION.');
        }
      }

      const influences = ['JOINTS_0', 'WEIGHTS_0', 'JOINTS_1', 'WEIGHTS_1']
        .map(semantic => (attributes[semantic] === undefined ? '-' : accessorIndices.get(attributes[semantic])))
        .join('/');
      checkAttributeSets(attributes, `${primitivePath}.attributes`, !influenceChecks.has(influences));
      influenceChecks.add(influences);
      const mode = primitive.mode === undefined ? 4 : integer(primitive.mode, `${primitivePath}.mode`, 0, 6);

      if (mode < 4) {
        fail(
          `${primitivePath}.mode`,
          'native Geometry3D supports triangle lists, strips and fans; point and line modes are unsupported.',
          'unsupported',
        );
      }

      const indices = primitive.indices === undefined ? undefined : reference(primitive.indices, accessors, `${primitivePath}.indices`);
      const drawCount = indices?.count ?? positions.count;

      if ((mode === 4 && drawCount % 3 !== 0) || drawCount < 3) {
        fail(primitivePath, 'index/vertex count is invalid for its triangle topology.');
      }

      if (indices !== undefined) {
        checkIndices(indices, positions.count, `${primitivePath}.indices`, indexMaximums);
      }

      const targets = array(primitive.targets, `${primitivePath}.targets`, GLTF_LIMITS.morphTargets, true).map((target, targetIndex) => {
        const targetPath = `${primitivePath}.targets[${targetIndex}]`;
        const entries = record(target, targetPath);
        const output: Record<string, GltfAccessor> = Object.create(null) as Record<string, GltfAccessor>;

        if (Object.keys(entries).length === 0) {
          fail(targetPath, 'a morph target must contain at least one attribute.');
        }

        for (const [semantic, accessorIndex] of Object.entries(entries)) {
          if (!['POSITION', 'NORMAL', 'TANGENT'].includes(semantic)) {
            fail(targetPath, 'native morphing supports POSITION, NORMAL and TANGENT deltas.', 'unsupported');
          }

          const accessor = reference(accessorIndex, accessors, `${targetPath}.${semantic}`);
          validateAttribute(semantic, accessor, `${targetPath}.${semantic}`, true);

          if (attributes[semantic] === undefined || accessor.count !== positions.count) {
            fail(`${targetPath}.${semantic}`, 'a morph target requires a matching base attribute and vertex count.');
          }

          output[semantic] = accessor;
          const view = accessor.layout.bufferView;

          if (view !== undefined) {
            const users = attributeViews.get(view) ?? new Set<GltfAccessor>();
            users.add(accessor);
            attributeViews.set(view, users);
          }
        }

        return Object.freeze(output);
      });

      return Object.freeze({
        attributes: Object.freeze(attributes),
        indices,
        mode: mode as 4 | 5 | 6,
        variantMaterials: readVariantMaterials(primitive, primitivePath, variantCount, tables.materials.length),
        material: optionalIndex(primitive.material, tables.materials.length, `${primitivePath}.material`),
        targets: Object.freeze(targets),
      });
    });
    const targetCount = requireGltfValue(primitives[0]).targets.length;

    if (primitives.some(primitive => primitive.targets.length !== targetCount)) {
      fail(`${path}.primitives`, 'every primitive in a mesh must have the same number of morph targets.');
    }

    const extras =
      source.extras === null || typeof source.extras !== 'object' || Array.isArray(source.extras)
        ? undefined
        : record(source.extras, `${path}.extras`);
    const targetNames =
      extras?.targetNames === undefined
        ? []
        : array(extras.targetNames, `${path}.extras.targetNames`, targetCount).map((value, index) =>
            string(value, `${path}.extras.targetNames[${index}]`),
          );

    if (targetNames.length > 0 && targetNames.length !== targetCount) {
      fail(`${path}.extras.targetNames`, 'target names must match the morph target count.');
    }

    return Object.freeze({
      name: name(source.name, `${path}.name`),
      primitives: Object.freeze(primitives),
      weights: tuple(source.weights, `${path}.weights`, targetCount, Array<number>(targetCount).fill(0)),
      targetNames: Object.freeze(targetNames),
    });
  });

  for (const [view, users] of attributeViews) {
    if (users.size > 1 && requireGltfValue(tables.bufferViews[view]).byteStride === undefined) {
      fail(`bufferViews[${view}].byteStride`, 'multiple attribute accessors in one buffer view require an explicit byte stride.');
    }
  }

  return Object.freeze(meshes);
};

export interface GltfNativePrimitive {
  readonly geometry: Geometry3D;
  /** Source vertex for each repacked vertex. Undefined means identity, without expansion. */
  readonly remap: Uint32Array | undefined;
}

const fillTriangleIndices = (
  primitive: GltfPrimitiveDefinition,
  indices: Uint16Array | Uint32Array,
  remap: Uint32Array | undefined,
): void => {
  const sourceIndex = (index: number): number => primitive.indices?.getRaw(index) ?? index;

  for (let index = 0; index < indices.length; index++) {
    const triangle = Math.floor(index / 3);
    const corner = index % 3;
    let value: number;

    if (primitive.mode === 4) {
      value = sourceIndex(index);
    } else if (primitive.mode === 5) {
      const stripCorner = corner > 0 && triangle % 2 === 1 ? 3 - corner : corner;
      value = sourceIndex(triangle + stripCorner);
    } else {
      value = sourceIndex(corner === 0 ? 0 : triangle + corner);
    }

    indices[index] = remap === undefined ? value : index;

    if (remap !== undefined) {
      remap[index] = value;
    }
  }
};

const readComponent = (accessor: GltfAccessor | undefined, vertex: number, component: number, fallback = 0): number =>
  accessor === undefined ? fallback : accessor.get(vertex, component);

const fillVertices = (primitive: GltfPrimitiveDefinition, vertices: Float32Array, remap: Uint32Array | undefined): void => {
  const positions = requireGltfValue(primitive.attributes.POSITION);
  const normals = primitive.attributes.NORMAL;
  const uv0 = primitive.attributes.TEXCOORD_0;
  const uv1 = primitive.attributes.TEXCOORD_1;
  const color = primitive.attributes.COLOR_0;
  const tangents = normals === undefined ? undefined : primitive.attributes.TANGENT;

  for (let vertex = 0; vertex < vertices.length / 18; vertex++) {
    const source = remap === undefined ? vertex : requireGltfValue(remap[vertex]);
    const offset = vertex * 18;

    for (let component = 0; component < 3; component++) {
      vertices[offset + component] = positions.get(source, component);
      vertices[offset + 3 + component] = readComponent(normals, source, component);
    }

    vertices[offset + 6] = readComponent(uv0, source, 0);
    vertices[offset + 7] = readComponent(uv0, source, 1);

    for (let component = 0; component < 4; component++) {
      vertices[offset + 8 + component] =
        color !== undefined && component < color.components ? Math.max(0, Math.min(1, color.get(source, component))) : 1;
      // W=0 selects the native PBR derivative-tangent fallback.
      vertices[offset + 12 + component] = readComponent(tangents, source, component, component === 0 ? 1 : 0);
    }

    vertices[offset + 16] = readComponent(uv1, source, 0);
    vertices[offset + 17] = readComponent(uv1, source, 1);
  }
};

const fillFlatNormals = (vertices: Float32Array): void => {
  for (let a = 0; a < vertices.length; a += 54) {
    const b = a + 18;
    const c = b + 18;
    const abx = requireGltfValue(vertices[b]) - requireGltfValue(vertices[a]);
    const aby = requireGltfValue(vertices[b + 1]) - requireGltfValue(vertices[a + 1]);
    const abz = requireGltfValue(vertices[b + 2]) - requireGltfValue(vertices[a + 2]);
    const acx = requireGltfValue(vertices[c]) - requireGltfValue(vertices[a]);
    const acy = requireGltfValue(vertices[c + 1]) - requireGltfValue(vertices[a + 1]);
    const acz = requireGltfValue(vertices[c + 2]) - requireGltfValue(vertices[a + 2]);
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    const length = Math.hypot(nx, ny, nz);

    for (let corner = 0; corner < 3; corner++) {
      const offset = a + corner * 18 + 3;
      vertices[offset] = length === 0 ? 0 : nx / length;
      vertices[offset + 1] = length === 0 ? 0 : ny / length;
      vertices[offset + 2] = length === 0 ? 1 : nz / length;
    }
  }
};

/** Repack to the existing native layout; only compact source metadata survives model construction. */
export const createGltfGeometry = (primitive: GltfPrimitiveDefinition, budget: DecodeBudget, label: string): GltfNativePrimitive => {
  const positions = requireGltfValue(primitive.attributes.POSITION);
  const sourceCount = primitive.indices?.count ?? positions.count;
  const triangleIndices = primitive.mode === 4 ? sourceCount : (sourceCount - 2) * 3;
  const flat = primitive.attributes.NORMAL === undefined;
  const vertexCount = flat ? triangleIndices : positions.count;
  const wide = flat
    ? vertexCount > 65_535
    : primitive.indices?.layout.componentType === 5125 || (primitive.indices === undefined && vertexCount > 65_535);
  budget.add(vertexCount * 72 + triangleIndices * (wide ? 4 : 2) + (flat ? triangleIndices * 4 : 0), label);
  const indices = wide ? new Uint32Array(triangleIndices) : new Uint16Array(triangleIndices);
  const remap = flat ? new Uint32Array(triangleIndices) : undefined;
  fillTriangleIndices(primitive, indices, remap);
  const vertices = new Float32Array(vertexCount * 18);
  fillVertices(primitive, vertices, remap);

  if (flat) {
    fillFlatNormals(vertices);
  }

  return {
    geometry: new Geometry3D(vertices, indices, label, {
      stride: 72,
      attributes: [
        { location: 5, components: 4, offset: 48 },
        { location: 6, components: 2, offset: 64 },
      ],
    }),
    remap,
  };
};
