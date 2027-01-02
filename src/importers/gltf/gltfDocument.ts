import { Quaternion } from '#math/Quaternion';

import type { GltfAccessor } from './GltfAccessor';
import {
  array,
  declaredExtensions,
  type DecodeBudget,
  fail,
  GLTF_LIMITS,
  type GltfDiagnostic,
  type GltfRecord,
  integer,
  name,
  number,
  optionalIndex,
  record,
  records,
  requireGltfValue,
  string,
  tuple,
} from './gltfData';
import { readGltfNodeLight } from './gltfLights';
import { checkSceneExtension, type GltfVariantMaterials, readInstanceTransforms } from './gltfSceneExtensions';

/** Places a node in the imported hierarchy and links its transform to optional mesh, skin, light or camera data. */
export interface GltfNodeDefinition {
  readonly name: string;
  readonly children: readonly number[];
  readonly translation: readonly [number, number, number];
  readonly rotation: readonly [number, number, number, number];
  readonly scale: readonly [number, number, number];
  readonly mesh: number | undefined;
  readonly skin: number | undefined;
  readonly light: number | undefined;
  /** Number of local EXT_mesh_gpu_instancing transforms, absent for ordinary nodes. */
  readonly instanceCount: number | undefined;
  readonly camera: number | undefined;
  readonly weights: readonly number[] | undefined;
  /** Matrix-authored transforms are decomposed once; animation targeting them remains invalid. */
  readonly matrixAuthored: boolean;
}

/** Lists the root nodes of one named glTF scene. Descendants are reached through the child indices of each node. */
export interface GltfSceneDefinition {
  readonly name: string;
  readonly nodes: readonly number[];
}

/** Camera projections are retained as metadata. Instances use the application's existing cameras. */
export type GltfCameraDefinition =
  | {
      readonly name: string;
      readonly type: 'perspective';
      readonly yfov: number;
      readonly znear: number;
      readonly zfar: number | undefined;
      readonly aspectRatio: number | undefined;
    }
  | {
      readonly name: string;
      readonly type: 'orthographic';
      readonly xmag: number;
      readonly ymag: number;
      readonly znear: number;
      readonly zfar: number;
    };

/** Maps vertex attributes and indices to accessors and specifies how to assemble and shade a primitive. */
export interface GltfPrimitiveDefinition {
  readonly attributes: Readonly<Record<string, GltfAccessor>>;
  readonly indices: GltfAccessor | undefined;
  readonly variantMaterials: GltfVariantMaterials;
  readonly material: number | undefined;
  readonly mode: 4 | 5 | 6;
  readonly targets: ReadonlyArray<Readonly<Record<string, GltfAccessor>>>;
}

/** Describes the primitive records and initial morph weights stored in a glTF mesh. */
export interface GltfMeshDefinition {
  readonly name: string;
  readonly primitives: readonly GltfPrimitiveDefinition[];
  readonly weights: readonly number[];
  readonly targetNames: readonly string[];
}

export interface GltfTables {
  readonly json: GltfRecord;
  readonly buffers: readonly GltfRecord[];
  readonly bufferViews: readonly GltfRecord[];
  readonly accessors: readonly GltfRecord[];
  readonly nodes: readonly GltfRecord[];
  readonly meshes: readonly GltfRecord[];
  readonly materials: readonly GltfRecord[];
  readonly textures: readonly GltfRecord[];
  readonly images: readonly GltfRecord[];
  readonly samplers: readonly GltfRecord[];
  readonly skins: readonly GltfRecord[];
  readonly animations: readonly GltfRecord[];
  readonly scenes: readonly GltfRecord[];
  readonly cameras: readonly GltfRecord[];
  readonly extensions: ReadonlySet<string>;
  readonly requiredExtensions: ReadonlySet<string>;
  readonly diagnostics: GltfDiagnostic[];
}

const supportedExtensions = new Set([
  'KHR_materials_variants',
  'KHR_lights_punctual',
  'EXT_mesh_gpu_instancing',
  'KHR_materials_unlit',
  'KHR_materials_emissive_strength',
  'KHR_materials_ior',
  'KHR_materials_clearcoat',
  'KHR_materials_transmission',
  'KHR_materials_volume',
  'KHR_materials_specular',
  'KHR_texture_transform',
  'KHR_mesh_quantization',
  'KHR_texture_basisu',
  'EXT_texture_webp',
  'EXT_texture_avif',
  'EXT_meshopt_compression',
  'KHR_meshopt_compression',
]);

const extensionAdvice = (extension: string): string => {
  switch (extension) {
    case 'KHR_animation_pointer':
      return 'Pointer tracks are not played. Bake motion to node TRS or morph weights where possible.';
    case 'KHR_draco_mesh_compression':
      return 'Draco is not decoded. Export uncompressed geometry or use meshopt with a decoder.';
    default:
      return extension.startsWith('KHR_materials_')
        ? 'Bake the appearance into core metallic-roughness textures before export.'
        : 'Export a core glTF representation and verify the result.';
  }
};

const extensionDiagnostics = ({
  extensions,
  requiredExtensions,
  materials,
  nodes,
}: Pick<GltfTables, 'extensions' | 'requiredExtensions' | 'materials' | 'nodes'>): GltfDiagnostic[] => {
  const diagnostics: GltfDiagnostic[] = [];
  const located = new Set<string>();

  const report = (extension: string, path: string, label = ''): void => {
    const advice = extensionAdvice(extension);
    const owner = label === '' ? '' : ` on "${label}"`;

    if (requiredExtensions.has(extension)) {
      fail(path, `required extension ${extension}${owner} is not supported. ${advice}`, 'unsupported');
    }

    located.add(extension);
    diagnostics.push(
      Object.freeze({
        code: 'optional-extension',
        path,
        message: `Optional extension ${extension}${owner} is ignored. ${advice}`,
      }),
    );
  };

  // Inspect authored attachment sites, never arbitrary extras or vendor payloads.
  for (const [collection, entries] of [
    ['materials', materials],
    ['nodes', nodes],
  ] as const) {
    for (const [index, entry] of entries.entries()) {
      if (entry.extensions === undefined) {
        continue;
      }

      const path = `${collection}[${index}]`;

      for (const extension of declaredExtensions(entry.extensions, `${path}.extensions`, extensions)) {
        checkSceneExtension(extension, collection === 'nodes' ? 'node' : 'other', `${path}.extensions`);

        if (!supportedExtensions.has(extension) && !located.has(extension)) {
          report(extension, `${path}.extensions.${extension}`, name(entry.name, `${path}.name`));
        }
      }
    }
  }

  for (const [index, extension] of [...extensions].entries()) {
    if (!supportedExtensions.has(extension) && !located.has(extension)) {
      report(extension, requiredExtensions.has(extension) ? 'extensionsRequired' : `extensionsUsed[${index}]`);
    }
  }

  return diagnostics;
};

export const readGltfCameras = (tables: GltfTables): readonly GltfCameraDefinition[] =>
  Object.freeze(
    tables.cameras.map((source, index) => {
      const path = `cameras[${index}]`;
      const label = name(source.name, `${path}.name`);

      if (source.type === 'perspective' && source.orthographic === undefined) {
        const projection = record(source.perspective, `${path}.perspective`);
        const yfov = number(projection.yfov, `${path}.perspective.yfov`, 0);
        const znear = number(projection.znear, `${path}.perspective.znear`, 0);
        const zfar = projection.zfar === undefined ? undefined : number(projection.zfar, `${path}.perspective.zfar`);
        const aspectRatio =
          projection.aspectRatio === undefined ? undefined : number(projection.aspectRatio, `${path}.perspective.aspectRatio`, 0);

        if (yfov === 0 || znear === 0 || (zfar !== undefined && zfar <= znear) || aspectRatio === 0) {
          return fail(path, 'perspective camera requires positive field of view, near distance, aspect ratio and far greater than near.');
        }

        return Object.freeze({ name: label, type: 'perspective' as const, yfov, znear, zfar, aspectRatio });
      }

      if (source.type === 'orthographic' && source.perspective === undefined) {
        const projection = record(source.orthographic, `${path}.orthographic`);
        const xmag = number(projection.xmag, `${path}.orthographic.xmag`);
        const ymag = number(projection.ymag, `${path}.orthographic.ymag`);
        const znear = number(projection.znear, `${path}.orthographic.znear`, 0);
        const zfar = number(projection.zfar, `${path}.orthographic.zfar`);

        if (xmag === 0 || ymag === 0 || zfar <= znear) {
          return fail(path, 'orthographic camera requires nonzero magnification and far greater than near.');
        }

        return Object.freeze({ name: label, type: 'orthographic' as const, xmag, ymag, znear, zfar });
      }

      return fail(path, 'camera requires one matching perspective or orthographic projection.');
    }),
  );

/** Validate version, required extensions and collection budgets before acquiring any dependencies. */
export const readGltfTables = (json: GltfRecord): GltfTables => {
  const asset = record(json.asset, 'asset');

  if (asset.version !== '2.0' || (asset.minVersion !== undefined && asset.minVersion !== '2.0')) {
    return fail('asset.version', 'only glTF 2.0 is supported.', 'unsupported');
  }

  const used = array(json.extensionsUsed, 'extensionsUsed', 256, true).map((value, index) =>
    string(value, `extensionsUsed[${index}]`, 256),
  );
  const required = array(json.extensionsRequired, 'extensionsRequired', 256, true).map((value, index) =>
    string(value, `extensionsRequired[${index}]`, 256),
  );
  const extensions = new Set(used);
  const requiredExtensions = new Set(required);

  if (extensions.size !== used.length || requiredExtensions.size !== required.length) {
    fail('extensionsUsed', 'extension lists must not contain duplicates.');
  }

  for (const extension of required) {
    if (!extensions.has(extension)) {
      fail('extensionsRequired', 'a required extension must also be listed in extensionsUsed.');
    }
  }

  if (extensions.has('KHR_mesh_quantization') && !requiredExtensions.has('KHR_mesh_quantization')) {
    fail('extensionsRequired', 'KHR_mesh_quantization has no core fallback and must be required.');
  }

  if (json.extensions !== undefined) {
    for (const key of declaredExtensions(json.extensions, 'extensions', extensions)) {
      checkSceneExtension(key, 'root', 'extensions');
    }
  }

  const materials = records(json.materials, 'materials', GLTF_LIMITS.materials);
  const nodes = records(json.nodes, 'nodes', GLTF_LIMITS.nodes);

  const tables: GltfTables = {
    json,
    buffers: records(json.buffers, 'buffers', GLTF_LIMITS.buffers),
    bufferViews: records(json.bufferViews, 'bufferViews', GLTF_LIMITS.bufferViews),
    accessors: records(json.accessors, 'accessors', GLTF_LIMITS.accessors),
    nodes,
    meshes: records(json.meshes, 'meshes', GLTF_LIMITS.meshes),
    materials,
    textures: records(json.textures, 'textures', GLTF_LIMITS.textures),
    images: records(json.images, 'images', GLTF_LIMITS.textures),
    samplers: records(json.samplers, 'samplers', GLTF_LIMITS.textures),
    skins: records(json.skins, 'skins', GLTF_LIMITS.skins),
    animations: records(json.animations, 'animations', GLTF_LIMITS.animations),
    scenes: records(json.scenes, 'scenes', 256),
    cameras: records(json.cameras, 'cameras', GLTF_LIMITS.nodes),
    extensions,
    requiredExtensions,
    diagnostics: extensionDiagnostics({ extensions, requiredExtensions, materials, nodes }),
  };

  checkOtherSites(tables, asset);

  return tables;
};

// Roots, nodes, materials and primitives are checked by their parsers. Inspect the remaining
// glTF properties explicitly so extras and vendor extension payloads remain opaque.
const checkOtherSites = (tables: GltfTables, asset: GltfRecord): void => {
  const check = (entry: GltfRecord, path: string): void => {
    if (entry.extensions !== undefined) {
      for (const key of declaredExtensions(entry.extensions, `${path}.extensions`, tables.extensions)) {
        checkSceneExtension(key, 'other', `${path}.extensions`);
      }
    }
  };

  check(asset, 'asset');

  for (const key of [
    'buffers',
    'bufferViews',
    'accessors',
    'meshes',
    'textures',
    'images',
    'samplers',
    'skins',
    'animations',
    'scenes',
    'cameras',
  ] as const) {
    for (const [index, entry] of tables[key].entries()) {
      if (entry.extensions !== undefined) {
        check(entry, `${key}[${index}]`);
      }
    }
  }

  const children = (value: GltfRecord, path: string, keys: string[]): void => {
    for (const key of keys) {
      if (value[key] !== undefined) {
        check(record(value[key], `${path}.${key}`), `${path}.${key}`);
      }
    }
  };

  for (const [i, v] of tables.cameras.entries()) {
    children(v, `cameras[${i}]`, ['perspective', 'orthographic']);
  }

  for (const [i, v] of tables.accessors.entries()) {
    if (v.sparse !== undefined) {
      const path = `accessors[${i}].sparse`;
      const sparse = record(v.sparse, path);
      check(sparse, path);
      children(sparse, path, ['indices', 'values']);
    }
  }

  for (const [i, v] of tables.materials.entries()) {
    const path = `materials[${i}]`;
    children(v, path, ['normalTexture', 'occlusionTexture', 'emissiveTexture']);

    if (v.pbrMetallicRoughness !== undefined) {
      const pbr = record(v.pbrMetallicRoughness, `${path}.pbrMetallicRoughness`);
      check(pbr, `${path}.pbrMetallicRoughness`);
      children(pbr, `${path}.pbrMetallicRoughness`, ['baseColorTexture', 'metallicRoughnessTexture']);
    }
  }

  for (const [i, animation] of tables.animations.entries()) {
    for (const key of ['channels', 'samplers']) {
      const path = `animations[${i}].${key}`;

      for (const [j, value] of records(animation[key], path, GLTF_LIMITS.animationChannels).entries()) {
        check(value, `${path}[${j}]`);

        if (key === 'channels') {
          children(value, `${path}[${j}]`, ['target']);
        }
      }
    }
  }
};

const matrixTransform = (value: unknown, path: string): Pick<GltfNodeDefinition, 'translation' | 'rotation' | 'scale'> => {
  const m = tuple(value, path, 16);

  if (m[3] !== 0 || m[7] !== 0 || m[11] !== 0 || m[15] !== 1) {
    return fail(path, 'node matrix must be affine.');
  }

  const columns = [
    { x: requireGltfValue(m[0]), y: requireGltfValue(m[1]), z: requireGltfValue(m[2]) },
    { x: requireGltfValue(m[4]), y: requireGltfValue(m[5]), z: requireGltfValue(m[6]) },
    { x: requireGltfValue(m[8]), y: requireGltfValue(m[9]), z: requireGltfValue(m[10]) },
  ];
  const scales = columns.map(column => number(Math.hypot(column.x, column.y, column.z), `${path}.scale`));
  const dot = (a: (typeof columns)[number], b: (typeof columns)[number]): number => a.x * b.x + a.y * b.y + a.z * b.z;
  const cross = (a: (typeof columns)[number], b: (typeof columns)[number]): (typeof columns)[number] => ({
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  });

  for (let first = 0; first < 3; first++) {
    for (let second = first + 1; second < 3; second++) {
      if (
        Math.abs(dot(requireGltfValue(columns[first]), requireGltfValue(columns[second]))) >
        1e-5 * Math.max(requireGltfValue(scales[first]) * requireGltfValue(scales[second]), 1e-12)
      ) {
        return fail(path, 'node matrix contains shear and cannot be decomposed to TRS.');
      }
    }
  }

  if (dot(cross(requireGltfValue(columns[0]), requireGltfValue(columns[1])), requireGltfValue(columns[2])) < 0) {
    scales[0] = -requireGltfValue(scales[0]);
  }

  for (let index = 0; index < 3; index++) {
    const scale = requireGltfValue(scales[index]);

    if (scale !== 0) {
      const column = requireGltfValue(columns[index]);
      column.x /= scale;
      column.y /= scale;
      column.z /= scale;
    }
  }

  // A zero scale loses a rotation axis. Complete the remaining orthogonal basis
  // deterministically; the zero columns remain zero when TRS is recomposed.
  const present = scales.map((scale, index) => (scale === 0 ? -1 : index)).filter(index => index >= 0);

  if (present.length === 0) {
    columns[0] = { x: 1, y: 0, z: 0 };
    columns[1] = { x: 0, y: 1, z: 0 };
    columns[2] = { x: 0, y: 0, z: 1 };
  } else if (present.length === 1) {
    const axis = requireGltfValue(present[0]);
    const known = requireGltfValue(columns[axis]);
    const helper = Math.abs(known.x) < 0.8 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
    const next = cross(known, helper);
    const length = Math.hypot(next.x, next.y, next.z);
    next.x /= length;
    next.y /= length;
    next.z /= length;
    columns[(axis + 1) % 3] = next;
    columns[(axis + 2) % 3] = cross(known, next);
  } else if (present.length === 2) {
    const missing = scales.indexOf(0);
    columns[missing] = cross(requireGltfValue(columns[(missing + 1) % 3]), requireGltfValue(columns[(missing + 2) % 3]));
  }

  const q = new Quaternion().setFromBasis(requireGltfValue(columns[0]), requireGltfValue(columns[1]), requireGltfValue(columns[2]));

  return {
    translation: Object.freeze([requireGltfValue(m[12]), requireGltfValue(m[13]), requireGltfValue(m[14])]),
    rotation: Object.freeze([q.x, q.y, q.z, q.w]),
    scale: Object.freeze(scales) as unknown as readonly [number, number, number],
  };
};

export interface GltfHierarchy {
  readonly nodes: readonly GltfNodeDefinition[];
  readonly scenes: readonly GltfSceneDefinition[];
  readonly transforms: ReadonlyMap<number, Float32Array>;
  readonly parents: Int32Array;
  readonly defaultScene: number | undefined;
}

export const readGltfHierarchy = (
  tables: GltfTables,
  meshes: readonly GltfMeshDefinition[],
  accessors: readonly GltfAccessor[],
  budget: DecodeBudget,
  lightCount: number,
): GltfHierarchy => {
  const transforms = new Map<number, Float32Array>();
  const parents = new Int32Array(tables.nodes.length).fill(-1);
  let instancePrimitives = 0;

  const readPopulation = (source: GltfRecord, path: string, index: number, mesh: number | undefined): number | undefined => {
    const primitiveCount = mesh === undefined ? 0 : requireGltfValue(meshes[mesh]).primitives.length;
    const values = readInstanceTransforms(source, path, accessors, tables, budget, primitiveCount);
    const instanceCount = values === undefined ? undefined : values.length / 10;
    const expanded = values !== undefined && mesh !== undefined && requireGltfValue(meshes[mesh]).weights.length > 0;

    if (values !== undefined) {
      transforms.set(index, values);

      if (expanded) {
        tables.diagnostics.push(
          Object.freeze({
            code: 'instance-fallback',
            path: `${path}.extensions.EXT_mesh_gpu_instancing`,
            message: 'Morph bounds require individual deformed meshes sharing geometry and weights.',
          }),
        );
      }
    }

    if ((instancePrimitives += primitiveCount * (expanded ? requireGltfValue(instanceCount) : 1)) > GLTF_LIMITS.instancePrimitives) {
      fail(`${path}.mesh`, `expanded instance primitive count exceeds ${GLTF_LIMITS.instancePrimitives}.`, 'limit');
    }

    return instanceCount;
  };

  const nodes = tables.nodes.map((source, index): GltfNodeDefinition => {
    const path = `nodes[${index}]`;
    const children = array(source.children, `${path}.children`, tables.nodes.length, true).map((child, childIndex) =>
      integer(child, `${path}.children[${childIndex}]`, 0, tables.nodes.length - 1),
    );

    for (const child of children) {
      if (parents[child] !== -1) {
        fail(`${path}.children`, 'a node cannot have multiple parents or duplicate child references.');
      }

      parents[child] = index;
    }

    const mesh = optionalIndex(source.mesh, meshes.length, `${path}.mesh`);
    const skin = optionalIndex(source.skin, tables.skins.length, `${path}.skin`);

    const instanceCount = readPopulation(source, path, index, mesh);

    if (skin !== undefined && mesh === undefined) {
      fail(`${path}.skin`, 'a skin requires a mesh.');
    }

    if (source.matrix !== undefined && (source.translation !== undefined || source.rotation !== undefined || source.scale !== undefined)) {
      fail(path, 'matrix and TRS transforms are mutually exclusive.');
    }

    const transform =
      source.matrix !== undefined
        ? matrixTransform(source.matrix, `${path}.matrix`)
        : {
            translation: tuple(source.translation, `${path}.translation`, 3, [0, 0, 0]) as readonly [number, number, number],
            rotation: tuple(source.rotation, `${path}.rotation`, 4, [0, 0, 0, 1]) as readonly [number, number, number, number],
            scale: tuple(source.scale, `${path}.scale`, 3, [1, 1, 1]) as readonly [number, number, number],
          };
    const rotationLength = Math.hypot(...transform.rotation);

    if (Math.abs(rotationLength - 1) > 1e-3) {
      fail(`${path}.rotation`, 'rotation must be a unit quaternion.');
    }

    const targetCount = mesh === undefined ? 0 : requireGltfValue(meshes[mesh]).weights.length;

    if (source.camera !== undefined) {
      tables.diagnostics.push(
        Object.freeze({
          code: 'camera-metadata',
          path: `${path}.camera`,
          message: 'Camera projection and node transform are retained as metadata; model instances do not select or instantiate a camera.',
        }),
      );
    }

    if (source.weights !== undefined && targetCount === 0) {
      fail(`${path}.weights`, 'weights require a mesh with morph targets.');
    }

    return Object.freeze({
      name: name(source.name, `${path}.name`),
      children: Object.freeze(children),
      ...transform,
      mesh,
      skin,
      instanceCount,
      light: readGltfNodeLight(source, path, lightCount),
      camera: optionalIndex(source.camera, tables.cameras.length, `${path}.camera`),
      weights: source.weights === undefined ? undefined : tuple(source.weights, `${path}.weights`, targetCount),
      matrixAuthored: source.matrix !== undefined,
    });
  });

  for (let index = 0; index < nodes.length; index++) {
    let node = index;
    let depth = 0;

    while (node !== -1) {
      if (++depth > GLTF_LIMITS.hierarchyDepth) {
        fail(`nodes[${index}]`, 'node hierarchy has a cycle or exceeds the supported depth.', 'limit');
      }

      node = requireGltfValue(parents[node]);
    }
  }

  const scenes = tables.scenes.map((source, index): GltfSceneDefinition => {
    const path = `scenes[${index}]`;
    const roots = array(source.nodes, `${path}.nodes`, nodes.length, true).map((value, rootIndex) =>
      integer(value, `${path}.nodes[${rootIndex}]`, 0, nodes.length - 1),
    );

    if (new Set(roots).size !== roots.length || roots.some(root => parents[root] !== -1)) {
      fail(`${path}.nodes`, 'scene nodes must be unique roots of the node hierarchy.');
    }

    return Object.freeze({ name: name(source.name, `${path}.name`), nodes: Object.freeze(roots) });
  });

  return Object.freeze({
    nodes: Object.freeze(nodes),
    scenes: Object.freeze(scenes),
    parents,
    transforms,
    defaultScene: tables.json.scene === undefined ? undefined : integer(tables.json.scene, 'scene', 0, scenes.length - 1),
  });
};
