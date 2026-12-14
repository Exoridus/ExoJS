import { type RenderTexture, Texture } from '@codexo/exojs';

import type { Geometry3D } from '#Geometry3D';
import { InstancedMesh3D } from '#InstancedMesh3D';
import { Material3D } from '#Material3D';
import { Box3 } from '#math/Box3';
import { Matrix4 } from '#math/Matrix4';
import { Mesh3D } from '#Mesh3D';
import type { Node3D } from '#Node3D';
import { InstanceFlag } from '#spatialTypes';
import { Sprite3D } from '#Sprite3D';

interface MeshEntry {
  group: MeshGroup;
  geometry: Geometry3D;
  material: Material3D;
  keyVersion: number;
  slot: number;
  epoch: number;
  worldVersion: number;
  renderVersion: number;
  materialVersion: number;
  texture: Texture | RenderTexture;
  textureSlot: number;
}

class MeshGroup {
  public readonly textures: Array<Texture | RenderTexture> = [];
  public readonly layer: InstancedMesh3D;
  public readonly material: Material3D;
  public members = 0;
  private readonly _textureReferences: number[] = [];
  private readonly _ownsMaterial: boolean;

  public constructor(
    public readonly key: string,
    geometry: Geometry3D,
    source: Material3D,
  ) {
    this._ownsMaterial = source.textureBindings === null;
    this.material = this._ownsMaterial
      ? new Material3D({
          transparency: source.transparency,
          cullMode: source.cullMode,
          shader: source.shader,
          castShadow: true,
        })
      : source;
    this.layer = new InstancedMesh3D(geometry, this.material, { textures: source.textureBindings ?? { textures: this.textures } });
  }

  public canUseTexture(texture: Texture | RenderTexture): boolean {
    return !this._ownsMaterial || this.textures.includes(texture) || this.textures.length < 12 || this._textureReferences.includes(0);
  }

  /** Retain one member's sampler slot; vacant slots never move live members. */
  public acquireTexture(texture: Texture | RenderTexture): number {
    if (!this._ownsMaterial) {
      return 0;
    }

    for (let slot = 0; slot < this.textures.length; slot++) {
      const references = this._textureReferences[slot] ?? 0;

      if (references > 0 && this.textures[slot] === texture) {
        this._textureReferences[slot] = references + 1;

        return slot;
      }
    }

    const vacant = this._textureReferences.indexOf(0);
    const slot = vacant === -1 ? this.textures.length : vacant;

    if (slot >= 12) {
      throw new RangeError('A spatial scene group has no free texture slot.');
    }

    this.textures[slot] = texture;
    this._textureReferences[slot] = 1;

    return slot;
  }

  public releaseTexture(slot: number): void {
    if (!this._ownsMaterial) {
      return;
    }

    const references = this._textureReferences[slot] ?? 0;

    if (references <= 0) {
      throw new Error('Spatial scene texture ownership is unbalanced.');
    }

    this._textureReferences[slot] = references - 1;

    if (references === 1) {
      // The table is sampled as a whole by the native renderer. A vacant entry
      // must not retain or validate a texture whose last scene member left.
      this.textures[slot] = Texture.white;

      while (this._textureReferences.at(-1) === 0) {
        this._textureReferences.pop();
        this.textures.pop();
      }
    }
  }

  public destroy(): void {
    try {
      this.layer.destroy();
    } finally {
      if (this._ownsMaterial) {
        this.material.destroy();
      }
    }
  }
}

const origin = { x: 0, y: 0, z: 0 };
const preparedRoots = new WeakMap<Node3D, SpatialPreparation>();

/** Internal camera-independent scene compilation, shared by views borrowing the same root. */
export class SpatialPreparation {
  public readonly layers: InstancedMesh3D[] = [];
  public readonly meshes: Mesh3D[] = [];
  public readonly populations: InstancedMesh3D[] = [];
  public prepareCount = 0;

  private readonly _entries = new Map<Mesh3D, MeshEntry>();
  private readonly _groups: MeshGroup[] = [];
  private readonly _matrix = new Matrix4();
  private readonly _bounds = new Box3();
  private readonly _color = new Float32Array(4);
  private readonly _uv = new Float32Array(4);
  private _version = -1;
  private _epoch = 0;
  private _visited = 0;
  private _references = 0;
  private _destroyed = false;
  private readonly _releaseRoot: () => void;
  private readonly _visit = (node: Node3D): void => {
    if (!node.worldVisible || node.destroyed) {
      return;
    }

    if (node instanceof InstancedMesh3D) {
      if (!node.geometry.destroyed && !node.material.destroyed) {
        node.syncWorldData();
        this.populations.push(node);
        this.layers.push(node);
      }
    } else if (node instanceof Mesh3D && !node.geometry.destroyed && !node.material.destroyed) {
      this.meshes.push(node);
      this._prepareMesh(node);
    }
  };

  private constructor(public readonly root: Node3D) {
    this._releaseRoot = root.onDestroy.subscribe(() => this.destroy());
  }

  public static acquire(root: Node3D): SpatialPreparation {
    if (root.destroyed) {
      throw new Error('Spatial views require a live root.');
    }

    let prepared = preparedRoots.get(root);

    if (prepared === undefined) {
      prepared = new SpatialPreparation(root);
      preparedRoots.set(root, prepared);
    }

    prepared._references++;

    return prepared;
  }

  public release(): void {
    if (this._destroyed) {
      return;
    }

    this._references--;

    if (this._references === 0) {
      this.destroy();
    }
  }

  public prepare(): void {
    if (this._destroyed) {
      throw new Error('The spatial scene has been destroyed.');
    }

    const version = this.root.contentVersion;

    if (version === this._version) {
      return;
    }

    this.root.updateWorldTransforms();
    this._epoch++;
    this.prepareCount++;
    this.layers.length = this.meshes.length = this.populations.length = 0;
    this._visited = 0;
    this.root.traverse(this._visit);

    // Every live entry is refreshed by the traversal; only a shortfall can leave stale ones.
    if (this._visited !== this._entries.size) {
      for (const [mesh, entry] of this._entries) {
        if (entry.epoch !== this._epoch) {
          this._remove(entry);
          this._entries.delete(mesh);
        }
      }
    }

    for (let index = this._groups.length - 1; index >= 0; index--) {
      const group = this._groups[index];

      if (group === undefined) {
        continue;
      }

      if (group.members === 0) {
        this._groups.splice(index, 1);
        group.destroy();
      } else {
        group.layer.syncWorldData();
        this.layers.push(group.layer);
      }
    }

    this._version = version;
  }

  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;
    this._releaseRoot();
    preparedRoots.delete(this.root);
    const errors: unknown[] = [];

    for (const group of this._groups) {
      try {
        group.destroy();
      } catch (error) {
        errors.push(error);
      }
    }

    this._groups.length = this.layers.length = this.meshes.length = this.populations.length = 0;
    this._entries.clear();

    if (errors.length > 0) {
      throw errors[0];
    }
  }

  private _remove(entry: MeshEntry): void {
    entry.group.layer.remove(entry.slot);
    entry.group.releaseTexture(entry.textureSlot);
    entry.group.members--;
  }

  private _entry(mesh: Mesh3D, material: Material3D, texture: Texture | RenderTexture): MeshEntry {
    const geometry = mesh.geometry;
    const cached = this._entries.get(mesh);

    // Grouping depends only on these inputs; skip rebuilding the key for unchanged meshes.
    if (
      cached?.texture === texture &&
      cached.geometry === geometry &&
      cached.material === material &&
      cached.keyVersion === material.version
    ) {
      return cached;
    }

    const key = `${mesh.geometry.id}/${material.transparency}/${material.cullMode}/${material.shader?.id ?? 0}/${material.textureBindings === null ? 0 : material.id}`;
    let entry = cached;

    if (entry !== undefined && (entry.group.key !== key || entry.texture !== texture)) {
      this._remove(entry);
      this._entries.delete(mesh);
      entry = undefined;
    }

    if (entry === undefined) {
      let group = this._groups.find(candidate => candidate.key === key && candidate.canUseTexture(texture));

      if (group === undefined) {
        group = new MeshGroup(key, mesh.geometry, material);
        this._groups.push(group);
      }

      const textureSlot = group.acquireTexture(texture);
      let slot: number;

      try {
        slot = group.layer.add({ position: origin });
      } catch (error) {
        group.releaseTexture(textureSlot);

        throw error;
      }

      group.members++;
      entry = {
        group,
        geometry,
        material,
        keyVersion: -1,
        slot,
        textureSlot,
        epoch: this._epoch,
        worldVersion: -1,
        renderVersion: -1,
        materialVersion: -1,
        texture,
      };
      this._entries.set(mesh, entry);
    }

    entry.geometry = geometry;
    entry.material = material;
    entry.keyVersion = material.version;

    return entry;
  }

  private _prepareMesh(mesh: Mesh3D): void {
    const material = mesh.renderMaterial;
    const texture = mesh instanceof Sprite3D ? mesh.sampleTexture : material.sampleTexture;

    if (texture instanceof Texture && texture.destroyed) {
      return;
    }

    const entry = this._entry(mesh, material, texture);
    entry.epoch = this._epoch;
    this._visited++;
    const worldVersion = mesh.getWorldVersion();
    const renderVersion = mesh.renderRevision;
    const materialVersion = material.version;
    const layer = entry.group.layer;

    if (entry.worldVersion !== worldVersion || entry.renderVersion !== renderVersion) {
      layer.setMatrix(entry.slot, mesh.getRenderMatrix(this._matrix));
      entry.worldVersion = worldVersion;
    }

    if (entry.renderVersion !== renderVersion || entry.materialVersion !== materialVersion) {
      this._appearance(mesh, material, entry);

      if (material.textureBindings !== null) {
        layer.textureBindings = material.textureBindings;
      }

      entry.renderVersion = renderVersion;
      entry.materialVersion = materialVersion;
    }

    if (mesh.hasDeformedBounds) {
      layer.setInstanceWorldBounds(entry.slot, mesh.getWorldBounds(this._bounds));
    }
  }

  private _appearance(mesh: Mesh3D, material: Material3D, entry: MeshEntry): void {
    const layer = entry.group.layer;
    material.writeColor(this._color, 0);
    layer.setColor(entry.slot, this._color[0] ?? 1, this._color[1] ?? 1, this._color[2] ?? 1, this._color[3] ?? 1);
    material.writeUvRect(this._uv, 0, mesh instanceof Sprite3D ? mesh.region : material.region);
    layer.setUvRect(entry.slot, this._uv[0] ?? 0, this._uv[1] ?? 0, this._uv[2] ?? 1, this._uv[3] ?? 1);
    let flags = material.flags;

    if (mesh instanceof Sprite3D) {
      if (mesh.billboard === 'spherical') {
        flags |= InstanceFlag.BillboardSpherical;
      } else if (mesh.billboard === 'cylindrical') {
        flags |= InstanceFlag.BillboardCylindrical;
      }
    }

    if (material.shader !== null && !material.shader.castShadow) {
      flags &= ~InstanceFlag.CastShadow;
    }

    layer.setMaterialMeta(entry.slot, entry.textureSlot, flags, material.emissive, material.specular);
    layer.setBillboardRoll(entry.slot, mesh instanceof Sprite3D ? mesh.billboardRoll : 0);
  }
}
