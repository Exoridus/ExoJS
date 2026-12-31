import { Quaternion } from '#math/Quaternion';
import type { Texture } from '#rendering/texture/Texture';

import type { Geometry3D } from '#rendering/3d/Geometry3D';
import type { Material3D } from '#rendering/3d/Material3D';
import { Mesh3D } from '#rendering/3d/Mesh3D';
import { Node3D } from '#rendering/3d/Node3D';
import { Sprite3D } from '#rendering/3d/Sprite3D';

import {
  dataArray,
  dataHeader,
  dataName,
  dataNumber,
  dataRecord,
  dataString,
  dataTuple,
  readGeometryData,
  readMaterialData,
  type SpatialGeometryData,
  type SpatialMaterialData,
  type SpatialPrefabData,
  type SpatialPrefabNodeData,
} from './spatialAssetData';
import { SpatialGeometryAssetType } from './SpatialGeometryAssetType';
import { SpatialMaterialAssetType } from './SpatialMaterialAssetType';

const readNodeTransform = (node: Record<string, unknown>, copy: Record<string, unknown>, rotation: Quaternion): void => {
  for (const key of ['position', 'scale'] as const) {
    if (node[key] !== undefined) {
      copy[key] = dataTuple(node[key], `node.${key}`, 3);
    }
  }

  if (node.rotation !== undefined) {
    rotation.set(...dataTuple(node.rotation, 'node.rotation', 4)).normalize();
    copy.rotation = Object.freeze([rotation.x, rotation.y, rotation.z, rotation.w]);
  }

  if (node.visible !== undefined) {
    if (typeof node.visible !== 'boolean') {
      throw new TypeError('node.visible must be boolean.');
    }

    copy.visible = node.visible;
  }
};

const readSpriteOptions = (node: Record<string, unknown>, copy: Record<string, unknown>): void => {
  for (const key of ['width', 'height'] as const) {
    if (node[key] !== undefined) {
      const value = dataNumber(node[key], `node.${key}`);

      if (value < 0 || node.kind !== 'sprite') {
        throw new RangeError('Only sprite dimensions may be declared, and they must be nonnegative.');
      }

      copy[key] = value;
    }
  }

  if (node.billboard !== undefined) {
    if (node.kind !== 'sprite' || !['fixed', 'spherical', 'cylindrical'].includes(node.billboard as string)) {
      throw new TypeError('Invalid prefab billboard mode.');
    }

    copy.billboard = node.billboard;
  }
};

const readNode = (
  source: unknown,
  geometries: Readonly<Record<string, SpatialGeometryData>>,
  materials: Readonly<Record<string, SpatialMaterialData>>,
  rotation: Quaternion,
): SpatialPrefabNodeData => {
  const node = dataRecord(source, 'node', [
    'id',
    'kind',
    'parent',
    'name',
    'geometry',
    'material',
    'position',
    'rotation',
    'scale',
    'visible',
    'width',
    'height',
    'billboard',
  ]);
  const id = dataName(node.id, 'node.id');
  const kind = node.kind;

  if (kind !== 'node' && kind !== 'mesh' && kind !== 'sprite') {
    throw new TypeError('Prefab nodes must have a supported spatial kind.');
  }

  const copy: Record<string, unknown> = { id, kind };

  for (const key of ['parent', 'geometry', 'material'] as const) {
    if (node[key] !== undefined) {
      copy[key] = dataName(node[key], `node.${key}`);
    }
  }

  if (node.name !== undefined) {
    copy.name = dataString(node.name, 'node.name', 256);
  }

  readNodeTransform(node, copy, rotation);
  readSpriteOptions(node, copy);

  if (kind === 'mesh' && (copy.geometry === undefined || !Object.hasOwn(geometries, copy.geometry as string))) {
    throw new TypeError('A mesh references an unknown geometry.');
  }

  if (kind !== 'mesh' && copy.geometry !== undefined) {
    throw new TypeError('Only meshes reference indexed geometry.');
  }

  if (kind !== 'node' && (copy.material === undefined || !Object.hasOwn(materials, copy.material as string))) {
    throw new TypeError('A renderable references an unknown material.');
  }

  if (kind === 'node' && copy.material !== undefined) {
    throw new TypeError('A grouping node cannot own a material.');
  }

  return Object.freeze(copy) as unknown as SpatialPrefabNodeData;
};

const validateHierarchy = (nodes: readonly SpatialPrefabNodeData[], ids: ReadonlyMap<string, SpatialPrefabNodeData>): void => {
  for (const node of nodes) {
    const chain = new Set<string>();
    let parent = node;

    for (;;) {
      if (chain.has(parent.id)) {
        throw new TypeError('Prefab hierarchy contains a cycle.');
      }

      chain.add(parent.id);

      if (chain.size > 256) {
        throw new RangeError('Prefab hierarchy depth exceeds 256 nodes.');
      }

      if (parent.parent === undefined) {
        break;
      }

      const next = ids.get(parent.parent);

      if (next === undefined) {
        throw new TypeError(`Unknown prefab parent ${parent.parent}.`);
      }

      parent = next;
    }
  }
};

/** @internal */
export const readPrefabData = (input: unknown): SpatialPrefabData => {
  const data = dataRecord(input, 'prefab', ['format', 'version', 'geometries', 'materials', 'nodes']);
  dataHeader(data, 'exojs-spatial-prefab');
  const geometryData = dataRecord(data.geometries, 'prefab.geometries');
  const materialData = dataRecord(data.materials, 'prefab.materials');

  if (Object.keys(geometryData).length > 1024 || Object.keys(materialData).length > 4096) {
    throw new RangeError('Prefab resource count exceeds its format limits.');
  }

  const geometries = Object.create(null) as Record<string, SpatialGeometryData>;
  const materials = Object.create(null) as Record<string, SpatialMaterialData>;
  let floats = 0;
  let indices = 0;

  for (const [id, source] of Object.entries(geometryData)) {
    dataName(id, 'geometry id');
    const geometry = readGeometryData(source);
    floats += geometry.vertices.length;
    indices += geometry.indices.length;

    if (floats > 12_582_912 || indices > 3_145_728) {
      throw new RangeError('Aggregate prefab geometry exceeds the bounded format budget.');
    }

    geometries[id] = geometry;
  }

  for (const [id, source] of Object.entries(materialData)) {
    materials[dataName(id, 'material id')] = readMaterialData(source);
  }

  const ids = new Map<string, SpatialPrefabNodeData>();
  const rotation = new Quaternion();
  const nodes = dataArray(data.nodes, 'prefab.nodes', 16_384).map(source => {
    const node = readNode(source, geometries, materials, rotation);

    if (ids.has(node.id)) {
      throw new TypeError(`Duplicate prefab node id ${node.id}.`);
    }

    ids.set(node.id, node);

    return node;
  });
  validateHierarchy(nodes, ids);

  return Object.freeze({
    format: 'exojs-spatial-prefab',
    version: 1,
    geometries: Object.freeze(geometries),
    materials: Object.freeze(materials),
    nodes: Object.freeze(nodes),
  });
};

const required = <T>(resources: ReadonlyMap<string, T>, id: string | undefined): T => {
  const resource = id === undefined ? undefined : resources.get(id);

  if (resource === undefined) {
    throw new Error(`Missing spatial prefab resource ${String(id)}.`);
  }

  return resource;
};

/**
 * Inert spatial prefab with reusable owned geometry/materials and borrowed native
 * textures. Instances borrow these resources: keep the prefab's Loader scope
 * alive until its instances are destroyed. Destroying a prefab releases its GPU
 * resources, including those referenced by detached nodes; it never destroys
 * scene nodes or borrowed textures. There is no embedded code or component factory.
 */
export class SpatialPrefab {
  private readonly _geometries = new Map<string, Geometry3D>();
  private readonly _materials = new Map<string, Material3D>();
  private readonly _data: SpatialPrefabData;
  private _destroyed = false;

  public constructor(source: unknown, textures: ReadonlyMap<string, Texture> = new Map()) {
    this._data = readPrefabData(source);

    try {
      for (const [id, data] of Object.entries(this._data.geometries)) {
        this._geometries.set(id, SpatialGeometryAssetType.fromJSON(data));
      }

      for (const [id, data] of Object.entries(this._data.materials)) {
        this._materials.set(
          id,
          SpatialMaterialAssetType.fromJSON(data, data.texture === undefined ? undefined : textures.get(data.texture)),
        );
      }
    } catch (error) {
      try {
        this.destroy();
      } catch {
        /* Preserve the construction failure after every cleanup step. */
      }

      throw error;
    }
  }

  public get destroyed(): boolean {
    return this._destroyed;
  }

  public get geometries(): ReadonlyMap<string, Geometry3D> {
    return this._geometries;
  }

  public get materials(): ReadonlyMap<string, Material3D> {
    return this._materials;
  }

  /** Independent transforms and hierarchy over shared native geometry/material resources. */
  public instantiate(name: string | null = null): Node3D {
    if (this._destroyed) {
      throw new Error('Cannot instantiate a destroyed spatial prefab.');
    }

    const root = new Node3D(name);
    const nodes = new Map<string, Node3D>();

    try {
      for (const data of this._data.nodes) {
        const node = this._createNode(data);
        nodes.set(data.id, node);
        node.name = data.name ?? data.id;

        if (data.position !== undefined) {
          node.position.set(...data.position);
        }

        if (data.rotation !== undefined) {
          node.rotation.set(...data.rotation);
        }

        if (data.scale !== undefined) {
          node.scale.set(...data.scale);
        }

        if (data.visible !== undefined) {
          node.visible = data.visible;
        }
      }

      for (const data of this._data.nodes) {
        const parent = data.parent === undefined ? root : required(nodes, data.parent);
        parent.addChild(required(nodes, data.id));
      }

      return root;
    } catch (error) {
      for (const node of nodes.values()) {
        try {
          node.destroy();
        } catch {
          /* Continue deterministic cleanup. */
        }
      }

      try {
        root.destroy();
      } catch {
        /* Preserve the construction failure. */
      }

      throw error;
    }
  }

  /** Detached JSON-compatible authored template; live resource edits do not mutate it. */
  public toJSON(): SpatialPrefabData {
    return structuredClone(this._data);
  }

  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;
    const errors: unknown[] = [];

    for (const resource of [...this._materials.values(), ...this._geometries.values()]) {
      try {
        resource.destroy();
      } catch (error) {
        errors.push(error);
      }
    }

    this._materials.clear();
    this._geometries.clear();

    if (errors.length > 0) {
      throw errors[0];
    }
  }

  private _createNode(data: SpatialPrefabNodeData): Node3D {
    if (data.kind === 'node') {
      return new Node3D();
    }

    const material = required(this._materials, data.material);

    if (data.kind === 'mesh') {
      return new Mesh3D(required(this._geometries, data.geometry), material);
    }

    return new Sprite3D(material.sampleTexture, {
      material,
      ...(data.width === undefined ? {} : { width: data.width }),
      ...(data.height === undefined ? {} : { height: data.height }),
      ...(data.billboard === undefined ? {} : { billboard: data.billboard }),
    });
  }
}
