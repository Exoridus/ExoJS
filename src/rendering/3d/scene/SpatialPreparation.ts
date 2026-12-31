import { Box3 } from '#math/Box3';
import { Matrix4 } from '#math/Matrix4';
import type { RenderTexture } from '#rendering/texture/RenderTexture';
import { Texture } from '#rendering/texture/Texture';

import type { Geometry3D } from '#rendering/3d/Geometry3D';
import { InstancedMesh3D } from '#rendering/3d/InstancedMesh3D';
import { Material3D } from '#rendering/3d/Material3D';
import { Mesh3D } from '#rendering/3d/Mesh3D';
import { Node3D } from '#rendering/3d/Node3D';
import { composeAffine, pushAffine } from '#rendering/3d/rendering/populationTransform';
import { SpatialRenderNode3D } from '#rendering/3d/SpatialRenderNode3D';
import { InstanceFlag } from '#rendering/3d/spatialTypes';

interface MeshEntry {
  readonly mesh: Mesh3D;
  meshIndex: number;
  group: MeshGroup;
  geometry: Geometry3D;
  material: Material3D;
  keyVersion: number;
  slot: number;
  worldVersion: number;
  renderVersion: number;
  materialVersion: number;
  texture: Texture | RenderTexture;
  textureSlot: number;
}

/** Meshes below one node with their transforms relative to it, valid while no descendant changes. */
interface RigidBranch {
  readonly version: number;
  readonly structure: number;
  /** Null when a descendant needs its own visit whenever an ancestor moves. */
  readonly meshes: MeshEntry[] | null;
  /** Twelve affine elements per mesh, by column. */
  readonly transforms: Float64Array;
}

interface NodeEntry {
  readonly node: Node3D;
  parent: NodeEntry | null;
  firstChild: NodeEntry | null;
  lastChild: NodeEntry | null;
  previousSibling: NodeEntry | null;
  nextSibling: NodeEntry | null;
  mesh: MeshEntry | null;
  contentVersion: number;
  worldVersion: number;
  visible: boolean;
  visited: number;
  childrenSince: number;
  cachedChildren: boolean;
  reconcileChildren: boolean;
  /** Preparation that last found this node moved above unchanged descendants. */
  movedEpoch: number;
  rigid: RigidBranch | null;
}

/** Work performed by the latest shared preparation call. Retained no-op calls report zero. */
export interface SpatialPreparationMetrics {
  nodesVisited: number;
  worldMatricesUpdated: number;
  meshesReconciled: number;
  membershipChanges: number;
  groupsSynced: number;
}

class MeshGroup {
  public readonly textures: Array<Texture | RenderTexture> = [];
  public readonly layer: InstancedMesh3D;
  public readonly material: Material3D;
  public members = 0;
  public index = -1;
  public dirty = false;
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

const movesRigidly = (node: Node3D): boolean =>
  node instanceof Mesh3D
    ? node.getRenderMatrix === Mesh3D.prototype.getRenderMatrix &&
      node.getWorldMatrix === Node3D.prototype.getWorldMatrix &&
      !node.hasDeformedBounds
    : !(node instanceof InstancedMesh3D || node instanceof SpatialRenderNode3D);

const preparedRoots = new WeakMap<Node3D, SpatialPreparation>();

/** Internal camera-independent scene compilation, shared by views borrowing the same root. */
export class SpatialPreparation {
  public readonly layers: InstancedMesh3D[] = [];
  public readonly meshes: Mesh3D[] = [];
  public readonly populations: InstancedMesh3D[] = [];
  public readonly procedural: SpatialRenderNode3D[] = [];
  public readonly metrics: SpatialPreparationMetrics = {
    nodesVisited: 0,
    worldMatricesUpdated: 0,
    meshesReconciled: 0,
    membershipChanges: 0,
    groupsSynced: 0,
  };
  public prepareCount = 0;

  private readonly _nodes = new Map<Node3D, NodeEntry>();
  private readonly _groups: MeshGroup[] = [];
  private readonly _groupsByKey = new Map<string, Set<MeshGroup>>();
  private readonly _dirtyGroups: MeshGroup[] = [];
  private readonly _layerIndices = new Map<InstancedMesh3D, number>();
  private readonly _populationIndices = new Map<InstancedMesh3D, number>();
  private readonly _proceduralIndices = new Map<SpatialRenderNode3D, number>();
  private readonly _deformedMeshes = new Set<NodeEntry>();
  private readonly _structuralChanges = new Set<Node3D>();
  private readonly _ancestors: Node3D[] = [];
  private readonly _reconciled: NodeEntry[] = [];
  private readonly _matrix = new Matrix4();
  private readonly _bounds = new Box3();
  private readonly _color = new Float32Array(4);
  private readonly _uv = new Float32Array(4);
  private _version = -1;
  private _deformationTreeVersion = -1;
  private _worldVersion = -1;
  private _worldVisible = true;
  private _structureVersion = -1;
  private _stableStructure = false;
  private _epoch = 0;
  private _references = 0;
  private _destroyed = false;
  private readonly _releaseRoot: () => void;
  private readonly _releaseStructure: () => void;
  private readonly _structureChanged = (node: Node3D): void => {
    if (this._nodes.has(node) || node.parent !== null) {
      this._structuralChanges.add(node);
    } else {
      // A new subtree removed before its first preparation owns no retained state.
      this._structuralChanges.delete(node);
    }
  };

  private constructor(public readonly root: Node3D) {
    this._releaseRoot = root.onDestroy.subscribe(() => this.destroy());
    this._releaseStructure = root._observeStructure(this._structureChanged);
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

    const metrics = this.metrics;
    metrics.nodesVisited = metrics.worldMatricesUpdated = metrics.meshesReconciled = metrics.membershipChanges = metrics.groupsSynced = 0;
    metrics.worldMatricesUpdated = this.root._syncWorldPath();
    const version = this.root._subtreeRevision;
    const worldVersion = this.root._worldMatrixRevision;
    const worldVisible = this.root._worldVisibility;

    const subtreeChanged = version !== this._version || worldVersion !== this._worldVersion || worldVisible !== this._worldVisible;
    const deformationTreeChanged =
      this._deformedMeshes.size > 0 && this.root.parent !== null && this.root.contentVersion !== this._deformationTreeVersion;

    if (!subtreeChanged && !deformationTreeChanged) {
      return;
    }

    const structure = this.root._subtreeStructureRevision;
    this._stableStructure = structure === this._structureVersion;
    this._epoch++;
    this.prepareCount++;
    this._reconciled.length = 0;

    try {
      if (subtreeChanged) {
        this._reconcileStructure();
        this._walkPreparedTree(structure);
      }

      // Joints may have changed on a different branch than the skinned mesh.
      for (const record of this._deformedMeshes) {
        if (record.visited !== this._epoch && record.node instanceof Mesh3D) {
          record.visited = this._epoch;
          this._prepareMesh(record.node, record);
        }
      }

      this._flushGroups();
      this._version = version;
      this._deformationTreeVersion = this._deformedMeshes.size > 0 && this.root.parent !== null ? this.root.contentVersion : -1;
      this._worldVersion = worldVersion;
      this._worldVisible = worldVisible;
      this._structureVersion = structure;
    } catch (error) {
      this._version = -1;
      // Children after the failing node may lack records, so the retry must follow the live hierarchy.
      this._structureVersion = -1;

      throw error;
    }
  }

  private _walkPreparedTree(structure: number): void {
    const metrics = this.metrics;
    let record: NodeEntry | null = this._nodes.get(this.root) ?? this._record(this.root);

    while (record !== null) {
      const node: Node3D = record.node;

      if (node !== this.root) {
        metrics.worldMatricesUpdated += node._syncWorld() ? 1 : 0;
      }

      metrics.nodesVisited++;
      this._prepareNode(record);

      if (this.root._subtreeStructureRevision !== structure) {
        throw new Error('Do not change spatial hierarchy structure during preparation.');
      }

      let childRecord: NodeEntry | null = record.firstChild;

      if (!record.cachedChildren) {
        const child: Node3D | null = node._firstChildSince(record.childrenSince);
        childRecord = child === null ? null : (this._nodes.get(child) ?? this._record(child));
      }

      if (childRecord !== null) {
        record = childRecord;

        continue;
      }

      while (record.parent !== null) {
        const parent: NodeEntry = record.parent;
        let siblingRecord: NodeEntry | null = record.nextSibling;

        if (!parent.cachedChildren) {
          const sibling: Node3D | null = record.node._nextSiblingSince(parent.childrenSince);
          siblingRecord = sibling === null ? null : (this._nodes.get(sibling) ?? this._record(sibling));
        }

        if (siblingRecord !== null) {
          record = siblingRecord;

          break;
        }

        record = parent;
      }

      if (record.node === this.root) {
        record = null;
      }
    }

    for (const reconciled of this._reconciled) {
      let child = reconciled.firstChild;

      while (child !== null) {
        const next = child.nextSibling;

        if (child.visited !== this._epoch) {
          this._removeSubtree(child);
        }

        child = next;
      }

      reconciled.reconcileChildren = false;
    }

    this._reconciled.length = 0;
  }

  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;
    this._releaseRoot();
    this._releaseStructure();
    preparedRoots.delete(this.root);
    const errors: unknown[] = [];

    for (const group of this._groups) {
      try {
        group.destroy();
      } catch (error) {
        errors.push(error);
      }
    }

    this._groups.length =
      this._dirtyGroups.length =
      this.layers.length =
      this.meshes.length =
      this.populations.length =
      this.procedural.length =
        0;
    this._nodes.clear();
    this._groupsByKey.clear();
    this._layerIndices.clear();
    this._populationIndices.clear();
    this._proceduralIndices.clear();
    this._deformedMeshes.clear();
    this._structuralChanges.clear();
    this._ancestors.length = 0;
    this._reconciled.length = 0;

    if (errors.length > 0) {
      throw errors[0];
    }
  }

  private _prepareNode(record: NodeEntry): void {
    if (record.visited === this._epoch) {
      record.childrenSince = Infinity;
      record.cachedChildren = false;

      return;
    }

    record.visited = this._epoch;
    const node = record.node;

    if (node !== this.root && record.parent?.node !== node.parent) {
      this._link(record, this._retained(node.parent));
    }

    record.reconcileChildren ||= record.parent?.reconcileChildren === true;
    const worldVersion = node._worldMatrixRevision;
    const contentVersion = node._localContentRevision;
    const worldChanged = record.worldVersion !== worldVersion;
    const contentChanged = record.contentVersion !== contentVersion;
    const visible = node._worldVisibility && !node.destroyed;
    this._setTraversal(record, visible, worldChanged);

    if (!visible) {
      this._removeMembers(record);

      while (record.firstChild !== null) {
        this._removeSubtree(record.firstChild);
      }
    } else if (worldChanged || contentChanged || !record.visible || this._deformedMeshes.has(record)) {
      this._prepareContent(record, worldVersion, contentChanged);
    }

    record.worldVersion = worldVersion;
    record.contentVersion = contentVersion;
    record.visible = visible;
  }

  private _setTraversal(record: NodeEntry, visible: boolean, worldChanged: boolean): void {
    record.childrenSince = Infinity;

    if (visible) {
      record.childrenSince = -1;

      if (record.visible && record.contentVersion >= 0 && !record.reconcileChildren && (!worldChanged || this._moveRigid(record))) {
        record.childrenSince = record.node._childTraversalSince(this._version);
      }
    }

    record.cachedChildren = record.childrenSince < 0 && this._stableStructure && record.visible && !record.reconcileChildren;

    if (record.reconcileChildren) {
      this._reconciled.push(record);
    }
  }

  /**
   * Move every mesh below a node without visiting it. Descendants keep stale world matrices, which synchronize
   * their ancestors on the next read or visit.
   */
  private _moveRigid(record: NodeEntry): boolean {
    const node = record.node;

    if (
      record.firstChild === null ||
      !this._stableStructure ||
      node._firstChildSince(this._version) !== null ||
      node.getWorldMatrix !== Node3D.prototype.getWorldMatrix
    ) {
      return false;
    }

    const repeated = record.movedEpoch === this._epoch - 1;
    record.movedEpoch = this._epoch;
    let rigid = record.rigid;

    if (rigid?.structure !== node._subtreeStructureRevision || node._firstChildSince(rigid.version) !== null) {
      // Collecting a branch pays off only for motion that continues.
      if (!repeated) {
        return false;
      }

      const transforms: number[] = [];
      const meshes = this._collectRigid(record, transforms);
      rigid = this._retainRigid(record, meshes, transforms);
    }

    if (rigid.meshes === null) {
      return false;
    }

    const { elements } = node.getWorldMatrix();
    let offset = 0;

    for (const { group, slot } of rigid.meshes) {
      // The ordinary visit reports the error, or succeeds where only the check overflowed.
      if (!composeAffine(this._matrix.elements, elements, rigid.transforms, offset)) {
        return false;
      }

      group.layer._setPreparedMatrix(slot, this._matrix);
      this._dirty(group);
      offset += 12;
    }

    return true;
  }

  private _retainRigid(record: NodeEntry, meshes: MeshEntry[] | null, transforms: number[]): RigidBranch {
    return (record.rigid = {
      version: this._version,
      structure: record.node._subtreeStructureRevision,
      meshes,
      transforms: new Float64Array(meshes === null ? [] : transforms),
    });
  }

  /** Meshes below a node with their relative transforms appended, or null when one needs its own visit. */
  private _collectRigid(root: NodeEntry, transforms: number[]): MeshEntry[] | null {
    const meshes: MeshEntry[] = [];
    const path = [new Matrix4()];
    let record = root.firstChild;

    while (record !== null) {
      if (record.visible) {
        if (!movesRigidly(record.node)) {
          // Their own visits would only repeat this search.
          for (let ancestor = record.parent; ancestor !== null && ancestor !== root; ancestor = ancestor.parent) {
            this._retainRigid(ancestor, null, transforms);
          }

          return null;
        }

        const relative = new Matrix4().multiplyMatrices(path.at(-1) ?? this._matrix, record.node.transform.getLocalMatrix());

        if (record.mesh !== null) {
          meshes.push(record.mesh);
          pushAffine(transforms, relative.elements);
        }

        if (record.firstChild !== null) {
          path.push(relative);
          record = record.firstChild;

          continue;
        }
      }

      while (record !== null && record !== root && record.nextSibling === null) {
        record = record.parent;
        path.pop();
      }

      record = record === root ? null : (record?.nextSibling ?? null);
    }

    return meshes;
  }

  private _prepareContent(record: NodeEntry, worldVersion: number, contentChanged: boolean): void {
    const node = record.node;

    if (node instanceof SpatialRenderNode3D) {
      if (!this._proceduralIndices.has(node)) {
        this._proceduralIndices.set(node, this.procedural.length);
        this.procedural.push(node);
      }
    } else if (node instanceof InstancedMesh3D) {
      if (node.geometry.destroyed || node.material.destroyed) {
        this._removePopulation(node);
      } else {
        node._syncRecords();

        if (!this._populationIndices.has(node)) {
          this._populationIndices.set(node, this.populations.length);
          this.populations.push(node);
          this._addLayer(node);
          this.metrics.membershipChanges++;
        }
      }
    } else if (node instanceof Mesh3D) {
      this.metrics.meshesReconciled++;

      if (node.geometry.destroyed || node.material.destroyed) {
        this._removeMesh(record);
      } else if (contentChanged || !record.visible || node.hasDeformedBounds) {
        this._prepareMesh(node, record);
      } else if (record.mesh !== null) {
        this._writeMatrix(node, record.mesh, worldVersion);
      }
    }
  }

  private _record(node: Node3D): NodeEntry {
    const record: NodeEntry = {
      node,
      parent: null,
      firstChild: null,
      lastChild: null,
      previousSibling: null,
      nextSibling: null,
      mesh: null,
      contentVersion: -1,
      worldVersion: -1,
      visible: false,
      visited: -1,
      childrenSince: -1,
      cachedChildren: false,
      reconcileChildren: false,
      movedEpoch: -1,
      rigid: null,
    };
    this._nodes.set(node, record);

    if (node !== this.root && node.parent !== null) {
      this._link(record, this._nodes.get(node.parent) ?? null);
    }

    return record;
  }

  private _retained(node: Node3D | null): NodeEntry | null {
    if (node === null) {
      return null;
    }

    const record = this._nodes.get(node);

    if (record === undefined) {
      throw new Error('Spatial preparation requires a retained parent.');
    }

    return record;
  }

  private _link(record: NodeEntry, parent: NodeEntry | null): void {
    if (record.parent === parent) {
      return;
    }

    // Collected branches must neither write to released slots nor retain departed meshes.
    for (let ancestor = record.parent; ancestor !== null; ancestor = ancestor.parent) {
      ancestor.rigid = null;
    }

    if (record.previousSibling !== null) {
      record.previousSibling.nextSibling = record.nextSibling;
    } else if (record.parent !== null) {
      record.parent.firstChild = record.nextSibling;
    }

    if (record.nextSibling !== null) {
      record.nextSibling.previousSibling = record.previousSibling;
    } else if (record.parent !== null) {
      record.parent.lastChild = record.previousSibling;
    }

    record.parent = parent;
    record.previousSibling = parent?.lastChild ?? null;
    record.nextSibling = null;

    if (parent !== null) {
      if (parent.lastChild === null) {
        parent.firstChild = record;
      } else {
        parent.lastChild.nextSibling = record;
      }

      parent.lastChild = record;
    }
  }

  private _contains(node: Node3D): boolean {
    for (let ancestor: Node3D | null = node; ancestor !== null; ancestor = ancestor.parent) {
      if (ancestor === this.root) {
        return true;
      }
    }

    return false;
  }

  private _reconcileStructure(): void {
    // Rescue moved children before pruning their former retained parent. Live child
    // links cannot describe a detached subtree that has since been edited or destroyed.
    for (const node of this._structuralChanges) {
      const record = this._nodes.get(node);

      if (record === undefined || node === this.root || !this._contains(node) || node.destroyed) {
        continue;
      }

      // The branch may have been edited while detached, outside this root's observer.
      record.reconcileChildren = true;

      let ancestor = node.parent;

      while (ancestor !== null && !this._nodes.has(ancestor)) {
        this._ancestors.push(ancestor);
        ancestor = ancestor.parent;
      }

      while (this._ancestors.length > 0) {
        const pending = this._ancestors.pop();

        if (pending !== undefined) {
          this._record(pending);
        }
      }

      this._link(record, this._retained(node.parent));
    }

    for (const node of this._structuralChanges) {
      if (node !== this.root && (node.destroyed || !this._contains(node))) {
        const record = this._nodes.get(node);

        if (record !== undefined) {
          this._removeSubtree(record);
        }
      }
    }

    this._structuralChanges.clear();
  }

  private _removeSubtree(boundary: NodeEntry): void {
    let record: NodeEntry | null = boundary;

    while (record !== null) {
      if (record.firstChild !== null) {
        record = record.firstChild;

        continue;
      }

      const parent: NodeEntry | null = record.parent;
      const sibling: NodeEntry | null = record.nextSibling;
      this._removeMembers(record);
      this._link(record, null);
      this._nodes.delete(record.node);

      if (record === boundary) {
        return;
      }

      record = sibling ?? parent;
    }
  }

  private _removeMembers(record: NodeEntry): void {
    if (record.mesh !== null) {
      this._removeMesh(record);
    } else if (record.node instanceof InstancedMesh3D) {
      this._removePopulation(record.node);
    } else if (record.node instanceof SpatialRenderNode3D) {
      this._removeProcedural(record.node);
    }
  }

  private _removeProcedural(node: SpatialRenderNode3D): void {
    const index = this._proceduralIndices.get(node);

    if (index === undefined) {
      return;
    }

    const last = this.procedural.pop();

    if (last !== undefined && last !== node) {
      this.procedural[index] = last;
      this._proceduralIndices.set(last, index);
    }

    this._proceduralIndices.delete(node);
  }

  private _addLayer(layer: InstancedMesh3D): void {
    this._layerIndices.set(layer, this.layers.length);
    this.layers.push(layer);
  }

  private _removeLayer(layer: InstancedMesh3D): void {
    const index = this._layerIndices.get(layer);

    if (index === undefined) {
      return;
    }

    const last = this.layers.pop();

    if (last !== undefined && last !== layer) {
      this.layers[index] = last;
      this._layerIndices.set(last, index);
    }

    this._layerIndices.delete(layer);
  }

  private _removePopulation(population: InstancedMesh3D): void {
    const index = this._populationIndices.get(population);

    if (index === undefined) {
      return;
    }

    const last = this.populations.pop();

    if (last !== undefined && last !== population) {
      this.populations[index] = last;
      this._populationIndices.set(last, index);
    }

    this._populationIndices.delete(population);
    this._removeLayer(population);
    this.metrics.membershipChanges++;
  }

  private _dirty(group: MeshGroup): void {
    if (!group.dirty) {
      group.dirty = true;
      this._dirtyGroups.push(group);
    }
  }

  private _flushGroups(): void {
    while (this._dirtyGroups.length > 0) {
      const group = this._dirtyGroups.at(-1);

      if (group === undefined) {
        break;
      }

      if (group.members === 0) {
        this._dirtyGroups.pop();
        group.dirty = false;
        const last = this._groups.pop();

        if (last !== undefined && last !== group) {
          this._groups[group.index] = last;
          last.index = group.index;
        }

        const groups = this._groupsByKey.get(group.key);
        groups?.delete(group);

        if (groups?.size === 0) {
          this._groupsByKey.delete(group.key);
        }

        this._removeLayer(group.layer);
        group.destroy();
      } else {
        group.layer.syncWorldData();
        this._dirtyGroups.pop();
        group.dirty = false;
        this.metrics.groupsSynced++;

        if (!this._layerIndices.has(group.layer)) {
          this._addLayer(group.layer);
        }
      }
    }
  }

  private _remove(entry: MeshEntry): void {
    entry.group.layer.remove(entry.slot);
    entry.group.releaseTexture(entry.textureSlot);
    entry.group.members--;
    this._dirty(entry.group);
    this.metrics.membershipChanges++;
  }

  private _removeMesh(record: NodeEntry): void {
    this._deformedMeshes.delete(record);
    const entry = record.mesh;

    if (entry === null) {
      return;
    }

    this._remove(entry);
    record.mesh = null;
    const last = this.meshes.pop();

    if (last !== undefined && last !== entry.mesh) {
      this.meshes[entry.meshIndex] = last;
      const moved = this._retained(last)?.mesh;

      if (moved === undefined || moved === null) {
        throw new Error('Spatial preparation lost a retained mesh.');
      }

      moved.meshIndex = entry.meshIndex;
    }
  }

  private _entry(mesh: Mesh3D, material: Material3D, texture: Texture | RenderTexture, record: NodeEntry): MeshEntry {
    const geometry = mesh.geometry;
    const cached = record.mesh;

    if (
      cached?.texture === texture &&
      cached.geometry === geometry &&
      cached.material === material &&
      cached.keyVersion === material.version
    ) {
      return cached;
    }

    const key = `${geometry.id}/${material.transparency}/${material.cullMode}/${material.shader?.id ?? 0}/${material.textureBindings === null ? 0 : material.id}`;
    let entry = cached;

    if (entry !== null && (entry.group.key !== key || entry.texture !== texture)) {
      this._removeMesh(record);
      entry = null;
    }

    if (entry === null) {
      let group: MeshGroup | undefined;
      let groups = this._groupsByKey.get(key);

      if (groups !== undefined) {
        for (const candidate of groups) {
          if (candidate.canUseTexture(texture)) {
            group = candidate;

            break;
          }
        }
      }

      if (group === undefined) {
        group = new MeshGroup(key, geometry, material);
        group.index = this._groups.length;
        this._groups.push(group);

        if (groups === undefined) {
          groups = new Set();
          this._groupsByKey.set(key, groups);
        }

        groups.add(group);
      }

      const textureSlot = group.acquireTexture(texture);
      let slot: number;

      try {
        slot = group.layer._addPrepared();
      } catch (error) {
        group.releaseTexture(textureSlot);
        this._dirty(group);

        throw error;
      }

      group.members++;
      entry = {
        mesh,
        meshIndex: this.meshes.length,
        group,
        geometry,
        material,
        keyVersion: -1,
        slot,
        textureSlot,
        worldVersion: -1,
        renderVersion: -1,
        materialVersion: -1,
        texture,
      };
      record.mesh = entry;
      this.meshes.push(mesh);
      this._dirty(group);
      this.metrics.membershipChanges++;
    }

    entry.geometry = geometry;
    entry.material = material;
    entry.keyVersion = material.version;

    return entry;
  }

  private _prepareMesh(mesh: Mesh3D, record: NodeEntry): void {
    const material = mesh.renderMaterial;
    const source = mesh._asSprite3D ?? material;
    const texture = source.sampleTexture;

    if (texture.destroyed || source._textureDestroyed) {
      this._removeMesh(record);

      return;
    }

    const entry = this._entry(mesh, material, texture, record);
    const worldVersion = mesh._worldMatrixRevision;
    const layer = entry.group.layer;
    const renderVersion = mesh.renderRevision;
    const materialVersion = material.version;

    // Custom matrix providers may depend on appearance; ordinary meshes use only their graph transform.
    if (
      entry.worldVersion !== worldVersion ||
      (entry.renderVersion !== renderVersion &&
        (mesh.getRenderMatrix !== Mesh3D.prototype.getRenderMatrix || mesh.getWorldMatrix !== Node3D.prototype.getWorldMatrix))
    ) {
      this._writeMatrix(mesh, entry, worldVersion);
    }

    if (entry.renderVersion !== renderVersion || entry.materialVersion !== materialVersion) {
      this._appearance(mesh, material, entry);

      if (material.textureBindings !== null) {
        layer.textureBindings = material.textureBindings;
      }

      entry.renderVersion = renderVersion;
      entry.materialVersion = materialVersion;
      this._dirty(entry.group);
    }

    if (mesh.hasDeformedBounds) {
      layer.setInstanceWorldBounds(entry.slot, mesh.getWorldBounds(this._bounds));
      this._deformedMeshes.add(record);
    } else if (this._deformedMeshes.delete(record)) {
      layer.setInstanceWorldBounds(entry.slot, null);
    }
  }

  private _writeMatrix(mesh: Mesh3D, entry: MeshEntry, worldVersion: number): void {
    const standard = mesh.getRenderMatrix === Mesh3D.prototype.getRenderMatrix;
    entry.group.layer._setPreparedMatrix(entry.slot, standard ? mesh.getWorldMatrix() : mesh.getRenderMatrix(this._matrix));
    entry.worldVersion = worldVersion;
    this._dirty(entry.group);
  }

  private _appearance(mesh: Mesh3D & { readonly _poseRow?: number }, material: Material3D, entry: MeshEntry): void {
    const layer = entry.group.layer;
    material.writeColor(this._color, 0);
    layer.setColor(entry.slot, this._color[0] ?? 1, this._color[1] ?? 1, this._color[2] ?? 1, this._color[3] ?? 1);
    const sprite = mesh._asSprite3D;
    material.writeUvRect(this._uv, 0, (sprite ?? material).region);
    layer.setUvRect(entry.slot, this._uv[0] ?? 0, this._uv[1] ?? 0, this._uv[2] ?? 1, this._uv[3] ?? 1);
    let flags = material.flags;

    if (sprite?.billboard === 'spherical') {
      flags |= InstanceFlag.BillboardSpherical;
    } else if (sprite?.billboard === 'cylindrical') {
      flags |= InstanceFlag.BillboardCylindrical;
    }

    if (material.shader !== null && !material.shader.castShadow) {
      flags &= ~InstanceFlag.CastShadow;
    }

    layer.setMaterialMeta(entry.slot, entry.textureSlot, flags, material.emissive, material.specular);
    layer._setInstancePayload(entry.slot, sprite?.billboardRoll, mesh._poseRow);
  }
}
