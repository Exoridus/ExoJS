import type { RenderTexture, Texture } from '@codexo/exojs';

import { Box3 } from '#math/Box3';
import type { Frustum } from '#math/Frustum';
import { Matrix4 } from '#math/Matrix4';
import type { QuaternionLike } from '#math/Quaternion';
import { Sphere3 } from '#math/Sphere3';
import type { Vector3Like } from '#math/Vector3';
import { insidePlanes, InstanceBoundsTree, packPlanes } from '#rendering/InstanceBoundsTree';
import {
  boundingRadius,
  composeRecord,
  expandBySphere,
  linearDeterminant,
  localizePlanes,
  packLocal,
  packPopulation,
  unpackRecord,
} from '#rendering/populationTransform';
import { sortDepthIndices } from '#rendering/sortDepthIndices';
import type { SpatialOcclusion } from '#rendering/SpatialOcclusion';

import type { Camera3D } from './Camera3D';
import { DirtyRangeTracker } from './DirtyRangeTracker';
import type { Geometry3D } from './Geometry3D';
import {
  assertAffine,
  assertInstanceInit,
  assertInstanceMatrix,
  assertInstanceResources,
  assertStorable,
  composableLengthSquared,
  instanceMaximum,
  isStorable,
} from './instanceValidation';
import { Material3D } from './Material3D';
import { Node3D } from './Node3D';
import {
  InstanceFlag,
  type SpatialCullMode,
  type SpatialInstanceInit,
  type SpatialInstancingOptions,
  type SpatialTextureBindingSet,
  type TransparencyMode,
} from './spatialTypes';

export const INSTANCE_FLOATS = 24;
export const INSTANCE_BYTES = INSTANCE_FLOATS * 4;

const matrix = new Matrix4();
const identity = new Matrix4();
/** Small populations keep complete world records; rewriting them is cheap. */
const localRecordMinimum = 1024;
const sphere = new Sphere3();
const defaultRotation = { x: 0, y: 0, z: 0, w: 1 };
const defaultScale = { x: 1, y: 1, z: 1 };
let nextBatchId = 1;
let nextInstanceId = 1;

/**
 * One spatial node for a population of indexed instances. Slots stay fixed until removal and are reused explicitly.
 * Local instance transforms follow the node hierarchy; GPU records contain camera-independent transforms,
 * in world space or, while a large population moves as a whole, in local space with one shared parent matrix.
 */
export class InstancedMesh3D extends Node3D {
  public readonly id = nextBatchId++;
  public readonly geometry: Geometry3D;
  private _material: Material3D;
  public readonly label: string;
  /** Reusable dirty ranges; native backends drain fragmented changes in bounded batches. */
  public readonly dirtyTracker = new DirtyRangeTracker(1, 256);
  public readonly uploadStrategy = 'persistent-dirty' as const;
  public frustumCulling: boolean;
  private _visibility: 'auto' | 'cpu' | 'gpu' = 'auto';
  private _textureBindings: SpatialTextureBindingSet | null;
  private readonly _defaultTextures: Array<Texture | RenderTexture> = [];
  private readonly _defaultBindings: SpatialTextureBindingSet;
  private _ownsMaterial: boolean;
  private _materialVersion = -1;
  private _inherited = new Uint8Array(0);

  private readonly _maximum: number;
  private _capacity = 0;
  private _count = 0;
  private _activeCount = 0;
  private _dataVersion = 0;
  private _recordVersion = 0;
  private _appearanceVersion = 0;
  private _membershipVersion = 0;
  private _windingVersion = 0;
  private _billboardCount = 0;
  private _casterBillboardCount = 0;
  private _shadowCasterCount = 0;
  private _data = new Float32Array(0);
  private _local = new Float32Array(0);
  /** @internal Center and radius per slot, in the space of _records. Synchronize first. */
  public _centers = new Float64Array(0);
  private _worldBounds: Map<number, Box3> | null = null;
  private _active = new Uint8Array(0);
  private _winding = new Uint8Array(0);
  private _ids = new Float64Array(0);
  private _localDirty = new Uint8Array(0);
  private _dirtySlots = new Uint32Array(0);
  private _dirtyCount = 0;
  private _instanceWorldVersion = -1;
  private _retainedWorld = false;
  /** Records changed since their revisions were last published. */
  private _recordsWritten = false;
  /** World matrix of the last complete synchronization; edits compose with it until the node moves. */
  private readonly _syncedWorld = new Float64Array(16);
  /** Records hold local transforms while renderers apply the population matrix. */
  private _localRecords = false;
  /** A caller reads complete world records, so parent motion must keep refreshing them. */
  private _worldRecordsRequired = false;
  /** The parent scales uniformly, so local bounds also hold for camera-facing quads. */
  private _populationUniform = false;
  private readonly _populationData = new Float32Array(12);
  /** @internal Advances with every packed parent matrix. */
  public _populationRevision = 0;
  private readonly _free: number[] = [];
  private _order = new Uint32Array(0);
  private _previous = new Uint32Array(0);
  private _sortTemp = new Uint32Array(0);
  private _depths = new Float64Array(0);
  private _visibleCount = 0;
  private _previousCount = -1;
  private _orderDirty = true;
  private readonly _planes = new Float64Array(24);
  private _boundsTree: InstanceBoundsTree | null = null;
  private _lastVisibilityDataVersion = -1;
  private readonly _onGeometryChanged = (): void => {
    this._instanceWorldVersion = -1;
    this.markChanged();
  };

  private readonly _onMaterialChanged = (): void => this.markChanged();

  public lastCulledCount = 0;
  public lastSortedCount = 0;
  public lastVisibilityStrategy: 'linear' | 'hierarchical' = 'linear';
  public lastTestedInstances = 0;

  public constructor(geometry: Geometry3D, material?: Material3D, options: SpatialInstancingOptions = {}) {
    super(options.label ?? geometry.label);

    assertInstanceResources(geometry, material);

    this.geometry = geometry;
    this._material = material ?? new Material3D();
    this._ownsMaterial = material === undefined;
    this._defaultBindings = { textures: this._defaultTextures };
    this.label = options.label ?? geometry.label;
    this.frustumCulling = options.frustumCulling ?? true;
    this.visibility = options.visibility ?? 'auto';
    this._textureBindings = options.textures ?? null;
    this._maximum = instanceMaximum(options.maxCapacity);

    this.reserve(options.initialCapacity ?? 0);

    if (!geometry._isImmutable) {
      geometry.onChanged.add(this._onGeometryChanged);
      geometry.onDestroy.add(this._onGeometryChanged);
    }

    this.material.onChanged.add(this._onMaterialChanged);
    this.material.onDestroy.add(this._onMaterialChanged);
  }

  public get material(): Material3D {
    return this._material;
  }

  /** Replace the borrowed material without disturbing slots, transforms or explicit per-slot overrides. */
  public set material(value: Material3D) {
    this._assertPopulationAlive();

    assertInstanceResources(this.geometry, value);

    const previous = this._material;

    if (value === previous) {
      return;
    }

    const owned = this._ownsMaterial;
    previous.onChanged.remove(this._onMaterialChanged);
    previous.onDestroy.remove(this._onMaterialChanged);
    this._material = value;
    this._ownsMaterial = false;
    this._materialVersion = -1;
    value.onChanged.add(this._onMaterialChanged);
    value.onDestroy.add(this._onMaterialChanged);
    this._syncMaterialData();
    this.markChanged();

    if (owned) {
      previous.destroy();
    }
  }

  /** High-water slot count, including holes; activeCount reports live instances. */
  public get count(): number {
    return this._count;
  }

  public get activeCount(): number {
    return this._activeCount;
  }

  public get capacity(): number {
    return this._capacity;
  }

  public get visibility(): 'auto' | 'cpu' | 'gpu' {
    return this._visibility;
  }

  public set visibility(value: 'auto' | 'cpu' | 'gpu') {
    this._assertPopulationAlive();

    if (!['auto', 'cpu', 'gpu'].includes(value)) {
      throw new RangeError('Unknown spatial visibility strategy.');
    }

    if (this._visibility !== value) {
      this._visibility = value;
      this.markChanged();
    }
  }

  public get dataVersion(): number {
    this._syncRecords();

    return this._dataVersion;
  }

  /** @internal GPU record changes; removing membership does not rewrite a record. */
  public get recordVersion(): number {
    this._syncRecords();

    return this._recordVersion;
  }

  /** @internal Records as uploaded: world transforms, or local ones to be composed with _population. */
  public get _records(): Float32Array {
    this._syncRecords();

    return this._data;
  }

  /** @internal Linear columns with the translation in w, or null while records are in world space. Synchronize first. */
  public get _population(): Float32Array | null {
    return this._localRecords ? this._populationData : null;
  }

  /** Changes only when appearance or admission can invalidate sampler validation. */
  public get appearanceVersion(): number {
    this._syncMaterialData();

    return this._appearanceVersion;
  }

  /** @internal Stable population membership revision, independent of transforms. */
  public get membershipVersion(): number {
    return this._membershipVersion;
  }

  /** @internal Explicit bounds require the CPU visibility path. */
  public get _hasWorldBounds(): boolean {
    return (this._worldBounds?.size ?? 0) > 0;
  }

  /** @internal Changes only when a synchronized instance changes handedness. */
  public get _windingRevision(): number {
    this._syncRecords();

    return this._windingVersion;
  }

  /** @internal Read-only cached handedness bytes; synchronize world data before reading. */
  public get _windingData(): Uint8Array {
    return this._winding;
  }

  /** @internal Read-only native membership bytes; padding permits aligned GPU transfers. */
  public get activeData(): Uint8Array {
    return this._active;
  }

  /** @internal Camera-facing geometry prevents cross-camera shadow reuse. */
  public get cameraDependent(): boolean {
    this._syncMaterialData();

    return this._casterBillboardCount > 0 || this.material.shader !== null;
  }

  /** @internal Only rigid opaque populations with ordinary world-space bounds participate. */
  public get _occlusionRecords(): Float32Array | null {
    this._syncRecords();

    return !this._localRecords &&
      !this._hasWorldBounds &&
      this._billboardCount === 0 &&
      this.material.shader === null &&
      this.transparencyMode === 'opaque'
      ? this._data
      : null;
  }

  public get instanceData(): Float32Array {
    this.syncWorldData();
    // Callers may keep the array, so it must not change space under them.
    this._worldRecordsRequired = true;

    return this._data;
  }

  public get orderIndices(): Uint32Array {
    return this._order;
  }

  public get visibleCount(): number {
    return this._visibleCount;
  }

  public get orderDirty(): boolean {
    return this._orderDirty;
  }

  public get transparencyMode(): TransparencyMode {
    return this.material.transparency;
  }

  public get cullMode(): SpatialCullMode {
    return this.material.cullMode;
  }

  public get castShadow(): boolean {
    this._syncMaterialData();

    return this._shadowCasterCount > 0 && this.material.castShadow && (this.material.shader === null || this.material.shader.castShadow);
  }

  /** Whether a caller supplied a table, distinct from the material's ergonomic default. */
  public get hasTextureBindingsOverride(): boolean {
    return this._textureBindings !== null || this.material.textureBindings !== null;
  }

  public get textureBatchMode(): 'multi-texture-table' | 'texture-array' {
    return this.textureBindings.textureArray != null ? 'texture-array' : 'multi-texture-table';
  }

  /** Native material texture by default; override for a table or texture-array population. */
  public get textureBindings(): SpatialTextureBindingSet {
    this._defaultTextures[0] = this.material.sampleTexture;

    return this._textureBindings ?? this.material.textureBindings ?? this._defaultBindings;
  }

  public set textureBindings(value: SpatialTextureBindingSet | null) {
    this._assertPopulationAlive();
    this._textureBindings = value;
    this.markChanged();
  }

  public clearOrderDirty(): void {
    this._orderDirty = false;
  }

  public markOrderDirty(): void {
    this._orderDirty = true;
  }

  public isActive(slot: number): boolean {
    return Number.isInteger(slot) && slot >= 0 && slot < this._count && this._active[slot] === 1;
  }

  /** Preallocate without creating instances. Storage padding always covers complete WebGL2 rows. */
  public reserve(required: number): this {
    this._assertPopulationAlive();

    if (!Number.isSafeInteger(required) || required < 0 || required > this._maximum) {
      throw new RangeError('Spatial instance capacity is outside its configured range.');
    }

    if (required <= this._capacity) {
      return this;
    }

    const capacity = Math.min(this._maximum, Math.max(required, this._capacity * 2, 16));
    const padded = Math.ceil(capacity / 64) * 64;

    const grow = <T extends Float32Array | Float64Array | Uint8Array | Uint32Array>(array: T, next: T): T => {
      next.set(array);

      return next;
    };

    this._data = grow(this._data, new Float32Array(padded * INSTANCE_FLOATS));
    this._local = grow(this._local, new Float32Array(capacity * 12));
    this._centers = grow(this._centers, new Float64Array(capacity * 4));
    this._active = grow(this._active, new Uint8Array(Math.ceil(capacity / 4) * 4));
    this._winding = grow(this._winding, new Uint8Array(capacity));
    this._ids = grow(this._ids, new Float64Array(capacity));
    this._inherited = grow(this._inherited, new Uint8Array(capacity));
    this._localDirty = grow(this._localDirty, new Uint8Array(capacity));
    this._dirtySlots = grow(this._dirtySlots, new Uint32Array(capacity));
    this._order = grow(this._order, new Uint32Array(capacity));
    this._previous = new Uint32Array(capacity);
    this._sortTemp = new Uint32Array(capacity);
    this._depths = new Float64Array(capacity);
    this._capacity = capacity;
    this._boundsTree?.reserve(capacity);
    this._previousCount = -1;
    this.dirtyTracker.ensureCapacity(capacity);
    this.dirtyTracker.markAll(this._count);
    this._dataVersion++;
    this._recordVersion++;

    return this;
  }

  /** Return a stable slot. All positions are local to this population's node. */
  public add(init: SpatialInstanceInit): number {
    if (this.destroyed) {
      throw new Error('Cannot add instances to a destroyed population.');
    }

    matrix.compose(init.position, init.rotation ?? defaultRotation, init.scale ?? defaultScale);
    assertInstanceMatrix(matrix.elements);
    assertInstanceInit(init, this.material);
    const slot = this._allocateSlot(init.userId);
    this.setMatrix(slot, matrix);
    const offset = slot * INSTANCE_FLOATS;
    this.material.writeColor(this._data, offset + 12);
    const color = init.color;

    if (color) {
      for (let channel = 0; channel < 4; channel++) {
        this._data[offset + 12 + channel] = color[channel]!;
      }
    }

    if (init.uvRect !== undefined) {
      this.setUvRect(slot, ...init.uvRect);
    } else {
      this.material.writeUvRect(this._data, offset + 16);
    }

    this.setMaterialMeta(
      slot,
      init.texSlot ?? 0,
      init.flags ?? this.material.flags,
      init.emissive ?? this.material.emissive,
      init.specular ?? this.material.specular,
    );
    this.setBillboardRoll(slot, init.billboardRoll ?? 0);
    this._inherited[slot] =
      (init.color === undefined ? 1 : 0) |
      (init.uvRect === undefined ? 2 : 0) |
      (init.flags === undefined ? 4 : 0) |
      (init.emissive === undefined ? 8 : 0) |
      (init.specular === undefined ? 16 : 0);

    return slot;
  }

  /** @internal Scene compilation fills the complete world record before exposing this slot. */
  public _addPrepared(): number {
    return this._allocateSlot();
  }

  private _allocateSlot(userId?: number): number {
    const slot = this._free.length > 0 ? this._free[this._free.length - 1]! : this._count;
    this.reserve(slot + 1);

    if (this._free.length > 0) {
      this._free.pop();
    }

    this._count = Math.max(this._count, slot + 1);
    this._active[slot] = 1;
    this._activeCount++;
    this._membershipVersion++;
    this._ids[slot] = userId ?? nextInstanceId++;
    this._inherited[slot] = 0;
    this._data[slot * INSTANCE_FLOATS + 21] = 0;
    this._orderDirty = true;

    return slot;
  }

  public remove(slot: number): boolean {
    this._assertPopulationAlive();

    if (!this.isActive(slot)) {
      return false;
    }

    this._active[slot] = 0;
    this._trackFlags(this._data[slot * INSTANCE_FLOATS + 21]!, 0);
    this._boundsTree?.markSlot(slot);
    this._worldBounds?.delete(slot);
    this._activeCount--;
    this._membershipVersion++;
    this._free.push(slot);
    this._orderDirty = true;
    this._dataVersion++;
    this.markChanged();

    return true;
  }

  public clear(): void {
    this._assertPopulationAlive();
    this._active.fill(0);
    this._boundsTree = null;
    this._worldBounds?.clear();
    this._localDirty.fill(0);
    this._free.length = 0;
    this._count = 0;
    this._activeCount = 0;
    this._billboardCount = this._casterBillboardCount = 0;
    this._shadowCasterCount = 0;
    this._membershipVersion++;
    this._visibleCount = 0;
    this._previousCount = -1;
    this._dirtyCount = 0;
    this.dirtyTracker.clear();
    this._orderDirty = true;
    this._dataVersion++;
    this.markChanged();
  }

  public setTransform(
    slot: number,
    position: Vector3Like,
    rotation: QuaternionLike = defaultRotation,
    scale: Vector3Like = defaultScale,
  ): void {
    matrix.compose(position, rotation, scale);
    this.setMatrix(slot, matrix);
  }

  public setMatrix(slot: number, value: Matrix4 | ArrayLike<number>): void {
    this._checkSlot(slot);
    const elements = value instanceof Matrix4 ? value.elements : value;
    assertInstanceMatrix(elements);
    packLocal(this._local, elements, slot * 12);

    if (this._localDirty[slot] !== 0 || !this._retainedWorld || !this._writeWorld(slot, this._syncedWorld)) {
      this._queueTransform(slot, 1);
    }

    this.markChanged();
  }

  /** @internal Compiled scene groups are identity nodes; write their world rows directly. */
  public _setPreparedMatrix(slot: number, value: Matrix4): void {
    this._checkSlot(slot);
    const elements = value.elements;
    assertAffine(elements);
    packLocal(this._local, elements, slot * 12);

    if (this._instanceWorldVersion < 0) {
      this._instanceWorldVersion = this.getWorldVersion();
    }

    // Prepared groups are identity nodes. Composition also rejects values beyond GPU float storage.
    this._syncSlot(slot, identity.elements);
    this.markChanged();
  }

  /**
   * Supplies a conservative world envelope for deformation. The caller refreshes it when the pose or parent changes.
   * Passing null restores the ordinary transformed geometry sphere and refreshes that record. Bounds are never uploaded.
   */
  public setInstanceWorldBounds(slot: number, bounds: Box3 | null): void {
    this._checkSlot(slot);

    if (bounds === null) {
      if (this._worldBounds?.delete(slot) === true) {
        this._queueTransform(slot, 1);
      }

      return;
    }

    const { min, max } = bounds;

    if (
      bounds.empty ||
      !Number.isFinite(min.x) ||
      !Number.isFinite(min.y) ||
      !Number.isFinite(min.z) ||
      !Number.isFinite(max.x) ||
      !Number.isFinite(max.y) ||
      !Number.isFinite(max.z)
    ) {
      throw new RangeError('Instance world bounds require a finite, nonempty envelope.');
    }

    this._worldBounds ??= new Map();
    let stored = this._worldBounds.get(slot);

    if (stored === undefined) {
      stored = new Box3();
      this._worldBounds.set(slot, stored);
    }

    stored.copy(bounds);
    this._applyWorldBounds(slot, stored);
    this._boundsTree?.markSlot(slot);
    this._dataVersion++;
  }

  public setPositionFast(slot: number, x: number, y: number, z: number): void {
    this._checkSlot(slot);

    if (!isStorable(x, y, z)) {
      throw new RangeError('Instance values must fit finite GPU float storage.');
    }

    const local = this._local;
    const offset = slot * 12 + 9;
    local[offset] = x;
    local[offset + 1] = y;
    local[offset + 2] = z;

    if (this._localDirty[slot] !== 0 || !this._retainedWorld || !this._writeTranslation(slot, this._syncedWorld)) {
      this._queueTransform(slot, 2);
    }

    this.markChanged();
  }

  public setColor(slot: number, r: number, g: number, b: number, a = 1): void {
    this._checkSlot(slot);
    assertStorable(r);
    assertStorable(g);
    assertStorable(b);
    assertStorable(a);

    if (r < 0 || g < 0 || b < 0 || a < 0 || a > 1) {
      throw new RangeError('Invalid linear instance color.');
    }

    this._inherited[slot] = this._inherited[slot]! & ~1;
    const offset = slot * INSTANCE_FLOATS + 12;
    this._data[offset] = r;
    this._data[offset + 1] = g;
    this._data[offset + 2] = b;
    this._data[offset + 3] = a;
    this._markData(slot);
  }

  public setUvRect(slot: number, u: number, v: number, width: number, height: number): void {
    this._checkSlot(slot);
    assertStorable(u);
    assertStorable(v);
    assertStorable(width);
    assertStorable(height);
    this._inherited[slot] = this._inherited[slot]! & ~2;
    const offset = slot * INSTANCE_FLOATS + 16;
    this._data[offset] = u;
    this._data[offset + 1] = v;
    this._data[offset + 2] = width;
    this._data[offset + 3] = height;
    this._markData(slot);
  }

  public setMaterialMeta(slot: number, textureSlot: number, flags: number, emissive = 0, specular = 0.2): void {
    this._checkSlot(slot);

    if (!Number.isInteger(textureSlot) || textureSlot < 0 || textureSlot >= 2048 || !Number.isInteger(flags) || flags < 0 || flags > 63) {
      throw new RangeError('Invalid spatial texture slot or instance flags.');
    }

    assertStorable(emissive);
    assertStorable(specular);

    if (emissive < 0 || specular < 0) {
      throw new RangeError('Material strength must be nonnegative.');
    }

    this._inherited[slot] = this._inherited[slot]! & ~28;
    const offset = slot * INSTANCE_FLOATS + 20;
    this._trackFlags(this._data[offset + 1]!, flags);
    this._data[offset] = textureSlot;
    this._data[offset + 1] = (this._data[offset + 1]! & ~63) | flags;
    this._data[offset + 2] = emissive;
    this._data[offset + 3] = specular;
    this._markData(slot);
  }

  /** Encodes a full-turn angle into 16 bits without increasing the 96-byte instance record. */
  public setBillboardRoll(slot: number, radians: number): void {
    this._checkSlot(slot);

    if (!Number.isFinite(radians)) {
      throw new RangeError('Billboard roll must be finite.');
    }

    const turn = Math.PI * 2;
    const quantized = Math.round((((radians % turn) + turn) % turn) * (65536 / turn)) & 65535;
    const offset = slot * INSTANCE_FLOATS + 21;
    const packed = (this._data[offset]! & 63) | (quantized << 6);

    if (this._data[offset] !== packed) {
      this._data[offset] = packed;
      this._markData(slot);
    }
  }

  /** The stored GPU angle in [0, 2π), with maximum circular error below 0.00005 radians. */
  public getBillboardRoll(slot: number): number {
    this._checkSlot(slot);

    return (this._data[slot * INSTANCE_FLOATS + 21]! >>> 6) * ((Math.PI * 2) / 65536);
  }

  public getTexSlot(slot: number): number {
    this._checkSlot(slot);

    return this._data[slot * INSTANCE_FLOATS + 20]!;
  }

  public getUserId(slot: number): number {
    this._checkSlot(slot);

    return this._ids[slot]!;
  }

  public getDepth(slot: number, camera: Camera3D): number {
    this._syncRecords();
    const { x, y, z } = this._readSphere(slot, sphere).center;
    const view = camera.viewMatrix.elements;

    return -(view[2]! * x + view[6]! * y + view[10]! * z + view[14]!);
  }

  public getDeterminant(slot: number): number {
    this._syncRecords();
    const local = linearDeterminant(this._data, slot * INSTANCE_FLOATS);

    return this._localRecords ? local * linearDeterminant(this.getWorldMatrix().elements) : local;
  }

  /** Synchronize world records once per scene mutation, independently of camera motion. */
  public syncWorldData(): void {
    if (this._localRecords) {
      this._worldRecordsRequired = true;
      this._instanceWorldVersion = -1;
    }

    this._syncRecords(true);
  }

  private _acceptsPopulation(world: Float64Array): boolean {
    if (this._instanceWorldVersion < 0 || this._activeCount < localRecordMinimum) {
      return false;
    }

    const determinantRatio = packPopulation(this._populationData, world, this.geometry.boundingRadius);
    this._populationUniform = determinantRatio > 1 - 1e-12;

    // Negated so that the NaN of a fully collapsed parent is rejected as well.
    if (!(determinantRatio > 0) || !this._supportsLocalRecords()) {
      return false;
    }

    this._populationRevision++;
    this._dataVersion++;

    return true;
  }

  private _supportsLocalRecords(): boolean {
    return (
      !this._worldRecordsRequired &&
      !this._hasWorldBounds &&
      this.transparencyMode !== 'sorted' &&
      this.material.shader?._composesPopulation !== false &&
      // Stretched parents change bounding radii per instance and turn facing quads, so only world records match exactly.
      (this._populationUniform || !(this.frustumCulling || this._billboardCount > 0))
    );
  }

  /** @internal Bring uploaded records up to date without forcing them into world space. */
  public _syncRecords(world = false): void {
    this._syncMaterialData();
    // Classify before calling virtual providers: they may replace themselves.
    const retained = this.getWorldMatrix === Node3D.prototype.getWorldMatrix && this.getWorldVersion === Node3D.prototype.getWorldVersion;
    const version = this.getWorldVersion();

    // Edits already written against a standard world need a refresh once a custom provider takes over.
    const stale =
      version !== this._instanceWorldVersion ||
      (this._recordsWritten && this._retainedWorld && !retained) ||
      (this._localRecords && !(retained && this._supportsLocalRecords()));

    if (!stale && this._dirtyCount === 0) {
      this._publishRecords();

      return;
    }

    const elements = this.getWorldMatrix().elements;
    const local = stale ? retained && !world && this._acceptsPopulation(elements) : this._localRecords;
    const parent = local ? identity.elements : elements;

    if (stale && !(local && this._localRecords)) {
      if (!this._rewriteRecords(parent, local)) {
        this._rewriteRecords(elements, false);
      }

      this._retainedWorld = retained;
    } else {
      this._retainedWorld &&= retained;
      this._syncQueued(parent);
    }

    this._instanceWorldVersion = version;
    this._publishRecords();
  }

  /** Returns false when a record is too large for local space. */
  private _rewriteRecords(parent: Float64Array, local: boolean): boolean {
    this._retainedWorld = false;
    this._localRecords = local;
    // A failed rewrite leaves records in mixed spaces; only a complete one may count as synchronized.
    this._instanceWorldVersion = -1;

    for (let slot = 0; slot < this._count; slot++) {
      if (this._active[slot] === 1 && !this._writeWorld(slot, parent)) {
        if (local) {
          return false;
        }

        throw new RangeError('Instance values must fit finite GPU float storage.');
      }
    }

    this._syncedWorld.set(parent);
    this._localDirty.fill(0);
    this._dirtyCount = 0;

    return true;
  }

  private _syncQueued(parent: Float64Array): void {
    let index = 0;

    try {
      for (; index < this._dirtyCount; index++) {
        const slot = this._dirtySlots[index]!;
        const dirty = this._localDirty[slot]!;

        if (this._active[slot] === 1 && dirty !== 0) {
          this._syncSlot(slot, parent, !this._retainedWorld || dirty === 1);
        }

        this._localDirty[slot] = 0;
      }
    } catch (error) {
      // Completed slots may be edited again before retry; keep the queue unique.
      this._dirtySlots.copyWithin(0, index, this._dirtyCount);
      this._dirtyCount -= index;

      throw error;
    }

    this._dirtyCount = 0;
  }

  /** Shadow preparation intentionally includes off-camera casters. */
  public prepareVisibility(camera: Camera3D, shadow = false): number {
    return this._prepareVisibility(camera, shadow, shadow ? null : camera.frustum);
  }

  /** @internal Shadow casters use the light frustum independently of the viewing camera. */
  public _prepareVisibility(camera: Camera3D, shadow: boolean, frustum: Frustum | null, occlusion: SpatialOcclusion | null = null): number {
    this._syncRecords();
    this.lastVisibilityStrategy = 'linear';
    this.lastTestedInstances = 0;
    const visible = this._selectVisibility(frustum, shadow, shadow || !this.frustumCulling || frustum === null ? null : occlusion);

    this._lastVisibilityDataVersion = this._dataVersion;
    this._visibleCount = visible;
    this.lastCulledCount = this._activeCount - visible;
    this.lastSortedCount = 0;

    if (!shadow && this.transparencyMode === 'sorted' && visible > 1) {
      for (let index = 0; index < visible; index++) {
        const slot = this._order[index]!;
        this._depths[slot] = this.getDepth(slot, camera);
      }

      this._sort(visible);
      this.lastSortedCount = visible;
    }

    let changed = visible !== this._previousCount;

    for (let index = 0; index < visible; index++) {
      const slot = this._order[index]!;

      if (this._previous[index] !== slot) {
        this._previous[index] = slot;
        changed = true;
      }
    }

    this._previousCount = visible;
    this._orderDirty ||= changed;

    return visible;
  }

  private _selectVisibility(frustum: Frustum | null, shadow: boolean, occlusion: SpatialOcclusion | null): number {
    if (!this.worldVisible || this.geometry.destroyed || this.material.destroyed) {
      return 0;
    }

    const cull = this._loadFrustum(frustum);
    const tree = cull && this._activeCount >= 4096 ? (this._boundsTree ??= new InstanceBoundsTree()) : null;

    tree?.reserve(this._capacity);

    // Refit amortizes for sparse or unchanged populations. Fully dynamic
    // populations keep a linear pass until a subsequent view can reuse it.
    const hierarchical =
      tree !== null &&
      (this._lastVisibilityDataVersion < 0 ||
        this._lastVisibilityDataVersion === this._dataVersion ||
        tree.dirtyCount * 64 < this._activeCount / 4);

    if (hierarchical) {
      tree.refit(this._centers, this._active, this._count);
      // Reading the flag of every caster would miss the cache once per record.
      const mixed = shadow && this._shadowCasterCount < this._activeCount;
      const visible = tree.query(this._planes, this._centers, this._active, this._data, this._count, mixed, this._order, occlusion);
      this.lastVisibilityStrategy = 'hierarchical';
      this.lastTestedInstances = tree.testedInstances;

      return visible;
    }

    return this._scanVisibility(cull, shadow, occlusion);
  }

  private _scanVisibility(cull: boolean, shadow: boolean, occlusion: SpatialOcclusion | null): number {
    let visible = 0;

    for (let slot = 0; slot < this._count; slot++) {
      if (this._active[slot] !== 1) {
        continue;
      }

      if (shadow && (this._data[slot * INSTANCE_FLOATS + 21]! & InstanceFlag.CastShadow) === 0) {
        continue;
      }

      this.lastTestedInstances++;

      if (cull && !insidePlanes(this._planes, this._centers, slot * 4)) {
        continue;
      }

      if (occlusion?._hidden(this._centers, slot * 4) === true) {
        continue;
      }

      this._order[visible++] = slot;
    }

    return visible;
  }

  /** Flatten the planes once per call: the per-instance test is the hot loop of every frame. */
  private _loadFrustum(frustum: Frustum | null): boolean {
    if (frustum === null || !this.frustumCulling) {
      return false;
    }

    packPlanes(this._planes, frustum);

    if (this._localRecords) {
      localizePlanes(this._planes, this.getWorldMatrix().elements);
    }

    return true;
  }

  public override getWorldBounds(out: Box3): Box3 {
    this._syncRecords();
    out.makeEmpty();

    for (let slot = 0; slot < this._count; slot++) {
      if (this._active[slot] === 1) {
        expandBySphere(out, this._readSphere(slot, sphere));
      }
    }

    return out;
  }

  public override destroy(): void {
    if (this.destroyed) {
      return;
    }

    try {
      super.destroy();
    } finally {
      if (!this.geometry._isImmutable) {
        this.geometry.onChanged.remove(this._onGeometryChanged);
        this.geometry.onDestroy.remove(this._onGeometryChanged);
      }

      this.material.onChanged.remove(this._onMaterialChanged);
      this.material.onDestroy.remove(this._onMaterialChanged);

      if (this._ownsMaterial) {
        this.material.destroy();
      }
    }
  }

  /** Read an instance's current world matrix without allocating. */
  public getInstanceWorldMatrix(slot: number, out: Matrix4): Matrix4 {
    this._checkSlot(slot);
    this._syncRecords();
    const { elements } = out;
    unpackRecord(elements, this._data, slot * INSTANCE_FLOATS);

    if (this._localRecords) {
      out.premultiply(this.getWorldMatrix());

      for (let index = 0; index < 16; index++) {
        elements[index] = Math.fround(elements[index]!);
      }
    }

    return out;
  }

  public getInstanceWorldSphere(slot: number, out: Sphere3): Sphere3 {
    this._checkSlot(slot);
    this._syncRecords();

    return this._readSphere(slot, out);
  }

  /** World sphere of a synchronized slot. */
  private _readSphere(slot: number, out: Sphere3): Sphere3 {
    if (this._localRecords) {
      const lengthSquared = composeRecord(out.center, this.getWorldMatrix().elements, this._data, slot * INSTANCE_FLOATS);
      out.radius = boundingRadius(this.geometry, lengthSquared);

      return out;
    }

    const offset = slot * 4;
    out.center.set(this._centers[offset]!, this._centers[offset + 1]!, this._centers[offset + 2]!);
    out.radius = this._centers[offset + 3]!;

    return out;
  }

  private _assertPopulationAlive(): void {
    if (this.destroyed) {
      throw new Error('Instance population has been destroyed.');
    }
  }

  private _syncMaterialData(): void {
    if (this._materialVersion === this.material.version || this.material.destroyed) {
      return;
    }

    this._materialVersion = this.material.version;

    for (let slot = 0; slot < this._count; slot++) {
      if (this._active[slot] !== 1) {
        continue;
      }

      const flags = this._inherited[slot]!;
      const offset = slot * INSTANCE_FLOATS;

      if ((flags & 1) !== 0) {
        this.material.writeColor(this._data, offset + 12);
      }

      if ((flags & 2) !== 0) {
        this.material.writeUvRect(this._data, offset + 16);
      }

      if ((flags & 4) !== 0) {
        this._trackFlags(this._data[offset + 21]!, this.material.flags);
        this._data[offset + 21] = (this._data[offset + 21]! & ~63) | this.material.flags;
      }

      if ((flags & 8) !== 0) {
        this._data[offset + 22] = this.material.emissive;
      }

      if ((flags & 16) !== 0) {
        this._data[offset + 23] = this.material.specular;
      }

      if (flags !== 0) {
        this.dirtyTracker.markSlot(slot);
        this._dataVersion++;
        this._recordVersion++;
        this._appearanceVersion++;
      }
    }
  }

  private _syncSlot(slot: number, world: Float64Array, linearChanged = true): void {
    if (!(linearChanged ? this._writeWorld(slot, world) : this._writeTranslation(slot, world))) {
      throw new RangeError('Instance values must fit finite GPU float storage.');
    }
  }

  /**
   * Compose one world record and its bounds. Returns false when it exceeds GPU float storage; the slot then needs a
   * retry. Deliberately one flat body: splitting it exhausts the inlining budget of dense edit loops.
   */
  private _writeWorld(slot: number, world: Float64Array): boolean {
    const local = this._local;
    const offset = slot * 12;
    const ax = local[offset]!;
    const ay = local[offset + 1]!;
    const az = local[offset + 2]!;
    const bx = local[offset + 3]!;
    const by = local[offset + 4]!;
    const bz = local[offset + 5]!;
    const cx = local[offset + 6]!;
    const cy = local[offset + 7]!;
    const cz = local[offset + 8]!;
    const x = local[offset + 9]!;
    const y = local[offset + 10]!;
    const z = local[offset + 11]!;
    const m0 = world[0]!;
    const m1 = world[1]!;
    const m2 = world[2]!;
    const m4 = world[4]!;
    const m5 = world[5]!;
    const m6 = world[6]!;
    const m8 = world[8]!;
    const m9 = world[9]!;
    const m10 = world[10]!;
    // Rounding here matches packed storage, so bounds need no reload. Adding +0 keeps signed-zero parity.
    const a0 = Math.fround(m0 * ax + m4 * ay + m8 * az + 0);
    const a1 = Math.fround(m1 * ax + m5 * ay + m9 * az + 0);
    const a2 = Math.fround(m2 * ax + m6 * ay + m10 * az + 0);
    const b0 = Math.fround(m0 * bx + m4 * by + m8 * bz + 0);
    const b1 = Math.fround(m1 * bx + m5 * by + m9 * bz + 0);
    const b2 = Math.fround(m2 * bx + m6 * by + m10 * bz + 0);
    const c0 = Math.fround(m0 * cx + m4 * cy + m8 * cz + 0);
    const c1 = Math.fround(m1 * cx + m5 * cy + m9 * cz + 0);
    const c2 = Math.fround(m2 * cx + m6 * cy + m10 * cz + 0);
    const tx = Math.fround(m0 * x + m4 * y + m8 * z + world[12]!);
    const ty = Math.fround(m1 * x + m5 * y + m9 * z + world[13]!);
    const tz = Math.fround(m2 * x + m6 * y + m10 * z + world[14]!);
    const lengthSquared = a0 * a0 + a1 * a1 + a2 * a2 + b0 * b0 + b1 * b1 + b2 * b2 + c0 * c0 + c1 * c1 + c2 * c2;

    if (
      !(lengthSquared + tx * tx + ty * ty + tz * tz <= composableLengthSquared) &&
      (this._rejectLocal() || !(isStorable(a0, a1, a2) && isStorable(b0, b1, b2) && isStorable(c0, c1, c2) && isStorable(tx, ty, tz)))
    ) {
      return false;
    }

    const d = this._data;
    const output = slot * INSTANCE_FLOATS;
    d[output] = a0;
    d[output + 1] = a1;
    d[output + 2] = a2;
    d[output + 3] = tx;
    d[output + 4] = b0;
    d[output + 5] = b1;
    d[output + 6] = b2;
    d[output + 7] = ty;
    d[output + 8] = c0;
    d[output + 9] = c1;
    d[output + 10] = c2;
    d[output + 11] = tz;
    const reflected = a0 * (b1 * c2 - b2 * c1) - b0 * (a1 * c2 - a2 * c1) + c0 * (a1 * b2 - a2 * b1) < 0 ? 1 : 0;

    if (this._winding[slot] !== reflected) {
      this._winding[slot] = reflected;
      this._windingVersion++;
    }

    this._centers[slot * 4 + 3] = boundingRadius(this.geometry, lengthSquared);
    this._writeCenter(slot);

    return true;
  }

  // Kept apart from the linear rows: engines inline this path into dense position edits.
  private _writeTranslation(slot: number, world: Float64Array): boolean {
    const local = this._local;
    const offset = slot * 12;
    const x = local[offset + 9]!;
    const y = local[offset + 10]!;
    const z = local[offset + 11]!;
    const tx = world[0]! * x + world[4]! * y + world[8]! * z + world[12]!;
    const ty = world[1]! * x + world[5]! * y + world[9]! * z + world[13]!;
    const tz = world[2]! * x + world[6]! * y + world[10]! * z + world[14]!;

    if (!(tx * tx + ty * ty + tz * tz <= composableLengthSquared) && (this._rejectLocal() || !isStorable(tx, ty, tz))) {
      return false;
    }

    const d = this._data;
    const output = slot * INSTANCE_FLOATS;
    d[output + 3] = tx;
    d[output + 7] = ty;
    d[output + 11] = tz;
    this._writeCenter(slot);

    return true;
  }

  /** A local record this large could overflow once the GPU applies the parent; only world records can validate it. */
  private _rejectLocal(): boolean {
    this._worldRecordsRequired ||= this._localRecords;

    return this._localRecords;
  }

  private _writeCenter(slot: number): void {
    const d = this._data;
    const centers = this._centers;
    const output = slot * INSTANCE_FLOATS;
    const center = slot * 4;
    centers[center] = d[output + 3]!;
    centers[center + 1] = d[output + 7]!;
    centers[center + 2] = d[output + 11]!;

    if (this._worldBounds !== null) {
      this._restoreWorldBounds(slot);
    }

    this._boundsTree?.markSlot(slot);
    this._markRecord(slot);
  }

  private _restoreWorldBounds(slot: number): void {
    const bounds = this._worldBounds?.get(slot);

    if (bounds !== undefined) {
      this._applyWorldBounds(slot, bounds);
    }
  }

  private _markRecord(slot: number): void {
    this.dirtyTracker.markSlot(slot);
    this._recordsWritten = true;
  }

  /** Advance the revisions once per read instead of once per edited record. */
  private _publishRecords(): void {
    if (this._recordsWritten) {
      this._recordsWritten = false;
      this._dataVersion++;
      this._recordVersion++;
    }
  }

  private _applyWorldBounds(slot: number, bounds: Box3): void {
    const offset = slot * 4;
    bounds.getCenter(sphere.center).toArray(this._centers, offset);
    this._centers[offset + 3] = bounds.min.distanceTo(bounds.max) * 0.5;
  }

  /**
   * Defer an edit to the next synchronization: 1 requires all affine rows, 2 retains the synchronized linear transform.
   * Edits under a retained world write through instead, so a dense update touches each record once. An unrepresentable
   * record is queued as well, reported by that synchronization and retryable after a correction.
   */
  private _queueTransform(slot: number, dirty: 1 | 2): void {
    if (this._localDirty[slot] === 0) {
      this._localDirty[slot] = dirty;
      this._dirtySlots[this._dirtyCount++] = slot;
    } else if (dirty === 1) {
      this._localDirty[slot] = 1;
    }
  }

  private _trackFlags(previous: number, next: number): void {
    const before = (previous & 32) !== 0;
    const after = (next & 32) !== 0;
    this._shadowCasterCount += (after ? 1 : 0) - (before ? 1 : 0);
    const wasBillboard = (previous & 3) !== 0;
    const isBillboard = (next & 3) !== 0;
    this._billboardCount += Number(isBillboard) - Number(wasBillboard);
    this._casterBillboardCount += Number(after && isBillboard) - Number(before && wasBillboard);
  }

  private _markData(slot: number): void {
    this.dirtyTracker.markSlot(slot);
    this._dataVersion++;
    this._recordVersion++;
    this._appearanceVersion++;
    this.markChanged();
  }

  private _checkSlot(slot: number): void {
    if (this.destroyed || !this.isActive(slot)) {
      throw new RangeError('Instance slot is not active.');
    }
  }

  private _sort(count: number): void {
    const source = sortDepthIndices(this._order, this._sortTemp, this._depths, count);

    if (source !== this._order) {
      for (let index = 0; index < count; index++) {
        this._order[index] = source[index]!;
      }
    }
  }
}
