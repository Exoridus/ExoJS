/**
 * Persistent camera-independent spatial instance store with:
 * - Fixed 96-byte (6 x vec4<f32>) instance payload for apples-to-apples repack vs persistent comparisons
 * - Separate `Uint32Array` visibility/ordering index stream (4 B per visible instance)
 * - Block-coalesced dirty-range uploads (`DirtyRangeTracker`, 64-slot blocks)
 * - Optional frustum culling & back-to-front transparent depth sorting
 * - Selectable `'repack'` baseline mode to benchmark upload/CPU savings A/B
 *
 * Per-instance 96-byte layout (6 x vec4<f32>, 24 floats):
 * - `r0`: `(col0.x, col0.y, col0.z, pos.x)`
 * - `r1`: `(col1.x, col1.y, col1.z, pos.y)`
 * - `r2`: `(col2.x, col2.y, col2.z, pos.z)`
 * - `r3`: `(color.r, color.g, color.b, color.a)`
 * - `r4`: `(uvU0, uvV0, uvScaleU, uvScaleV)` (exact floats for non-square sprite atlases)
 * - `r5`: `(texSlot, flags, emissive, specular)`
 *
 * Upload scaling at 8,192 instances (786,432 B full store):
 * - Static opaque orbit (unchanged visibility): 0 B uploaded
 * - Visibility/sort index update (all 8,192 visible): 32,768 B (24x less than full repack)
 * - 1% sparse transform motion (82 instances, 1-2 blocks): ~6-12 KB (64x-128x less than full repack)
 */

import type { Camera3D } from './Camera3D';
import { DirtyRangeTracker } from './DirtyRangeTracker';
import type { Geometry3D } from './Geometry3D';
import { type Aabb3, type Quat, type Vec3, frustumIntersectsSphere, mat4ComposeTRS, mat4Create } from './math3d';

export const INSTANCE_VEC4_COUNT = 6;
export const INSTANCE_FLOATS = INSTANCE_VEC4_COUNT * 4; // 24 floats
export const INSTANCE_BYTES = INSTANCE_FLOATS * 4; // 96 bytes

/** Bitflags stored in `r5.y` (float exact integer up to 2^24). */
export const InstanceFlag = {
  None: 0,
  /** Y-axis locked cylindrical billboard (HD-2D characters, trees, lanterns). */
  BillboardCylindrical: 1 << 0,
  /** Full camera-facing spherical billboard (glows, sparks, particles). */
  BillboardSpherical: 1 << 1,
  /** Unlit (skip directional/point diffuse lighting, keep fog/tint). */
  Unlit: 1 << 2,
  /** Alpha cutout (`discard` when alpha < 0.45) writing exact depth. */
  AlphaCutout: 1 << 3,
  /** Receive directional shadow map PCF shadow. */
  ReceiveShadow: 1 << 4,
  /** Cast shadows into directional shadow map. */
  CastShadow: 1 << 5,
} as const;

export type TransparencyMode = 'opaque' | 'cutout' | 'sorted' | 'wboit';
export type UploadStrategy = 'persistent-dirty' | 'repack';
export type TextureBatchMode = 'single-per-draw' | 'multi-texture-table' | 'texture-array';

export interface SpatialInstanceInit {
  readonly position: Readonly<Vec3>;
  readonly rotation?: Readonly<Quat>;
  readonly scale?: Readonly<Vec3>;
  readonly color?: readonly [number, number, number, number];
  readonly uvRect?: readonly [number, number, number, number]; // [u0, v0, uScale, vScale]
  readonly texSlot?: number;
  readonly flags?: number;
  readonly emissive?: number;
  readonly specular?: number;
  readonly userId?: number;
}

const scratchMat = mat4Create();
const defaultQuat: Quat = { x: 0, y: 0, z: 0, w: 1 };
const defaultScale: Vec3 = { x: 1, y: 1, z: 1 };

let nextLayerId = 1;

export class InstancedLayer3D {
  public readonly id: number;
  public readonly geometry: Geometry3D;
  public readonly label: string;
  public transparencyMode: TransparencyMode;
  public uploadStrategy: UploadStrategy;
  public textureBatchMode: TextureBatchMode;
  public frustumCulling: boolean;
  public castShadow: boolean;
  public cullMode: 'none' | 'back' | 'front';
  public visible = true;

  public readonly dirtyTracker = new DirtyRangeTracker(64, 4);

  private _capacity = 0;
  private _count = 0;
  private _data = new Float32Array(0);
  private _centers = new Float32Array(0); // [x, y, z, radius] per instance for fast frustum culling & sorting
  private _userIds = new Int32Array(0);

  // Separate compact visibility/ordering index buffer (4B per visible instance)
  private _orderIndices = new Uint32Array(0);
  private _prevOrderIndices = new Uint32Array(0);
  private _visibleCount = 0;
  private _prevVisibleCount = -1;
  private _orderDirty = true;

  // Scratch sort arrays (reused across frames, zero allocation)
  private _sortDepths = new Float32Array(0);
  private _sortTemp = new Uint32Array(0);

  // Repack buffer (used ONLY when `uploadStrategy === 'repack'` for A/B benchmarking)
  private _repackData = new Float32Array(0);

  // Per-frame telemetry
  public lastCulledCount = 0;
  public lastSortedCount = 0;
  public lastOrderUploadedBytes = 0;
  public lastInstanceUploadedBytes = 0;

  public constructor(
    geometry: Geometry3D,
    options: {
      label?: string;
      initialCapacity?: number;
      transparencyMode?: TransparencyMode;
      uploadStrategy?: UploadStrategy;
      textureBatchMode?: TextureBatchMode;
      frustumCulling?: boolean;
      castShadow?: boolean;
      cullMode?: 'none' | 'back' | 'front';
    } = {},
  ) {
    this.id = nextLayerId++;
    this.geometry = geometry;
    this.label = options.label ?? geometry.label;
    this.transparencyMode = options.transparencyMode ?? 'opaque';
    this.uploadStrategy = options.uploadStrategy ?? 'persistent-dirty';
    this.textureBatchMode = options.textureBatchMode ?? 'multi-texture-table';
    this.frustumCulling = options.frustumCulling ?? true;
    this.castShadow = options.castShadow ?? (this.transparencyMode !== 'sorted' && this.transparencyMode !== 'wboit');
    this.cullMode = options.cullMode ?? 'back';

    if ((options.initialCapacity ?? 0) > 0) {
      this._ensureCapacity(options.initialCapacity!);
    }
  }

  public get count(): number {
    return this._count;
  }

  public get capacity(): number {
    return this._capacity;
  }

  public get instanceData(): Float32Array {
    return this._data;
  }

  public get repackData(): Float32Array {
    return this._repackData;
  }

  public get orderIndices(): Uint32Array {
    return this._orderIndices;
  }

  public get visibleCount(): number {
    return this._visibleCount;
  }

  public get orderDirty(): boolean {
    return this._orderDirty;
  }

  public clearOrderDirty(): void {
    this._orderDirty = false;
  }

  public markOrderDirty(): void {
    this._orderDirty = true;
  }

  private _ensureCapacity(required: number): void {
    if (required <= this._capacity) {
      return;
    }

    const nextCap = Math.max(required, this._capacity * 2, 16);
    // WebGL uploads whole 64-instance texture rows, including the final partial row.
    const storageSlots = Math.ceil(nextCap / 64) * 64;
    const nextData = new Float32Array(storageSlots * INSTANCE_FLOATS);
    nextData.set(this._data);
    this._data = nextData;

    const nextCenters = new Float32Array(nextCap * 4);
    nextCenters.set(this._centers);
    this._centers = nextCenters;

    const nextUserIds = new Int32Array(nextCap);
    nextUserIds.set(this._userIds);
    this._userIds = nextUserIds;

    const nextOrder = new Uint32Array(nextCap);
    nextOrder.set(this._orderIndices);
    this._orderIndices = nextOrder;

    this._prevOrderIndices = new Uint32Array(nextCap);
    this._sortDepths = new Float32Array(nextCap);
    this._sortTemp = new Uint32Array(nextCap);
    this._capacity = nextCap;
    this.dirtyTracker.ensureCapacity(nextCap);
    this.dirtyTracker.markAll(this._count);
    this._orderDirty = true;
  }

  public clear(): void {
    this._count = 0;
    this._visibleCount = 0;
    this._prevVisibleCount = -1;
    this.dirtyTracker.clear();
    this._orderDirty = true;
  }

  public add(init: SpatialInstanceInit): number {
    const slot = this._count;
    this._ensureCapacity(slot + 1);
    this._count = slot + 1;
    this._writeSlot(slot, init);
    this._orderIndices[slot] = slot;
    this._orderDirty = true;

    return slot;
  }

  public setTransform(slot: number, pos: Readonly<Vec3>, rot: Readonly<Quat> = defaultQuat, scale: Readonly<Vec3> = defaultScale): void {
    mat4ComposeTRS(scratchMat, pos, rot, scale);
    this.setMatrix(slot, scratchMat, Math.max(Math.abs(scale.x), Math.abs(scale.y), Math.abs(scale.z)));
  }

  public setMatrix(slot: number, mat: Float32Array, maxScale?: number): void {
    const o = slot * INSTANCE_FLOATS;
    const d = this._data;

    // Column 0 + tx
    d[o] = mat[0]!;
    d[o + 1] = mat[1]!;
    d[o + 2] = mat[2]!;
    d[o + 3] = mat[12]!;
    // Column 1 + ty
    d[o + 4] = mat[4]!;
    d[o + 5] = mat[5]!;
    d[o + 6] = mat[6]!;
    d[o + 7] = mat[13]!;
    // Column 2 + tz
    d[o + 8] = mat[8]!;
    d[o + 9] = mat[9]!;
    d[o + 10] = mat[10]!;
    d[o + 11] = mat[14]!;

    const s =
      maxScale ??
      Math.max(Math.hypot(mat[0]!, mat[1]!, mat[2]!), Math.hypot(mat[4]!, mat[5]!, mat[6]!), Math.hypot(mat[8]!, mat[9]!, mat[10]!));
    const co = slot * 4;
    this._centers[co] = mat[12]!;
    this._centers[co + 1] = mat[13]!;
    this._centers[co + 2] = mat[14]!;
    this._centers[co + 3] = this.geometry.boundingRadius * Math.max(s, 0.01);

    this.dirtyTracker.markSlot(slot);
  }

  public setPositionFast(slot: number, x: number, y: number, z: number): void {
    const o = slot * INSTANCE_FLOATS;
    this._data[o + 3] = x;
    this._data[o + 7] = y;
    this._data[o + 11] = z;

    const co = slot * 4;
    this._centers[co] = x;
    this._centers[co + 1] = y;
    this._centers[co + 2] = z;
    this.dirtyTracker.markSlot(slot);
  }

  public setColor(slot: number, r: number, g: number, b: number, a = 1): void {
    const o = slot * INSTANCE_FLOATS + 12;
    this._data[o] = r;
    this._data[o + 1] = g;
    this._data[o + 2] = b;
    this._data[o + 3] = a;
    this.dirtyTracker.markSlot(slot);
  }

  public setUvRect(slot: number, u0: number, v0: number, uScale: number, vScale: number): void {
    const o = slot * INSTANCE_FLOATS + 16;
    this._data[o] = u0;
    this._data[o + 1] = v0;
    this._data[o + 2] = uScale;
    this._data[o + 3] = vScale;
    this.dirtyTracker.markSlot(slot);
  }

  public setMaterialMeta(slot: number, texSlot: number, flags: number, emissive = 0, specular = 0.25): void {
    const o = slot * INSTANCE_FLOATS + 20;
    this._data[o] = texSlot;
    this._data[o + 1] = flags;
    this._data[o + 2] = emissive;
    this._data[o + 3] = specular;
    this.dirtyTracker.markSlot(slot);
  }

  public getTexSlot(slot: number): number {
    return this._data[slot * INSTANCE_FLOATS + 20] ?? 0;
  }

  public getUserId(slot: number): number {
    return this._userIds[slot] ?? -1;
  }

  public getWorldAabb(slot: number, out: Aabb3): Aabb3 {
    const co = slot * 4;
    const cx = this._centers[co]!;
    const cy = this._centers[co + 1]!;
    const cz = this._centers[co + 2]!;
    const r = this._centers[co + 3]!;
    out.minX = cx - r;
    out.minY = cy - r;
    out.minZ = cz - r;
    out.maxX = cx + r;
    out.maxY = cy + r;
    out.maxZ = cz + r;

    return out;
  }

  private _writeSlot(slot: number, init: SpatialInstanceInit): void {
    const rot = init.rotation ?? defaultQuat;
    const scale = init.scale ?? defaultScale;
    this.setTransform(slot, init.position, rot, scale);

    const col = init.color ?? [1, 1, 1, 1];
    this.setColor(slot, col[0], col[1], col[2], col[3]);

    const uv = init.uvRect ?? [0, 0, 1, 1];
    this.setUvRect(slot, uv[0], uv[1], uv[2], uv[3]);

    this.setMaterialMeta(slot, init.texSlot ?? 0, init.flags ?? InstanceFlag.ReceiveShadow, init.emissive ?? 0, init.specular ?? 0.25);
    this._userIds[slot] = init.userId ?? slot;
  }

  /**
   * Determine visible instances and ordering for `camera`.
   *
   * - In `'persistent-dirty'` mode: computes only compact `Uint32Array` indices and checks
   *   if visibility/order actually changed; if unchanged, marks `orderDirty = false` (0 bytes uploaded!).
   * - In `'repack'` mode: physically copies every visible 96-byte instance record into `_repackData`
   *   every frame when culling/sorting runs, serving as a full-repack baseline for A/B comparison.
   */
  public prepareVisibility(camera: Camera3D): number {
    const count = this._count;

    if (!this.visible || count === 0) {
      this._visibleCount = 0;
      this.lastCulledCount = 0;
      this.lastSortedCount = 0;

      return 0;
    }

    const needSort = this.transparencyMode === 'sorted';
    const needCull = this.frustumCulling;
    const order = this._orderIndices;
    const centers = this._centers;
    const frustum = camera.frustum;

    let visible = 0;

    if (needCull) {
      for (let i = 0; i < count; i++) {
        const co = i * 4;

        if (frustumIntersectsSphere(frustum, centers[co]!, centers[co + 1]!, centers[co + 2]!, centers[co + 3]!)) {
          order[visible++] = i;
        }
      }
    } else {
      for (let i = 0; i < count; i++) {
        order[i] = i;
      }

      visible = count;
    }

    this.lastCulledCount = count - visible;
    this._visibleCount = visible;

    if (needSort && visible > 1) {
      const camX = camera.position.x;
      const camY = camera.position.y;
      const camZ = camera.position.z;
      const fx = camera.forward.x;
      const fy = camera.forward.y;
      const fz = camera.forward.z;
      const depths = this._sortDepths;

      for (let i = 0; i < visible; i++) {
        const idx = order[i]!;
        const co = idx * 4;
        // View-forward signed distance (back-to-front: larger depth draws first)
        depths[idx] = (centers[co]! - camX) * fx + (centers[co + 1]! - camY) * fy + (centers[co + 2]! - camZ) * fz;
      }

      this._sortBackToFront(order, depths, visible);
      this.lastSortedCount = visible;
    } else {
      this.lastSortedCount = 0;
    }

    // Check if the order buffer actually changed from last frame.
    let changed = visible !== this._prevVisibleCount;

    if (!changed) {
      const prev = this._prevOrderIndices;

      for (let i = 0; i < visible; i++) {
        if (order[i] !== prev[i]) {
          changed = true;
          break;
        }
      }
    }

    if (changed) {
      this._prevOrderIndices.set(order.subarray(0, visible));
      this._prevVisibleCount = visible;
      this._orderDirty = true;
    }

    // In explicit 'repack' baseline mode, repack all visible 96B records into a contiguous stream.
    if (this.uploadStrategy === 'repack') {
      const floatsNeeded = Math.ceil(visible / 64) * 64 * INSTANCE_FLOATS;

      if (this._repackData.length < floatsNeeded) {
        this._repackData = new Float32Array(Math.ceil(this._capacity / 64) * 64 * INSTANCE_FLOATS);
      }

      const src = this._data;
      const dst = this._repackData;

      for (let i = 0; i < visible; i++) {
        const srcOff = order[i]! * INSTANCE_FLOATS;
        const dstOff = i * INSTANCE_FLOATS;

        for (let k = 0; k < INSTANCE_FLOATS; k++) {
          dst[dstOff + k] = src[srcOff + k]!;
        }
      }
    }

    return visible;
  }

  /** Allocation-free bottom-up merge sort (stable, O(N log N)) back-to-front by `depths[idx]`. */
  private _sortBackToFront(order: Uint32Array, depths: Float32Array, n: number): void {
    const tmp = this._sortTemp;
    let src: Uint32Array = order;
    let dst: Uint32Array = tmp;

    for (let width = 1; width < n; width <<= 1) {
      for (let left = 0; left < n; left += width << 1) {
        const mid = Math.min(left + width, n);
        const right = Math.min(left + (width << 1), n);
        let i = left;
        let j = mid;
        let k = left;

        while (i < mid && j < right) {
          const a = src[i]!;
          const b = src[j]!;

          if (depths[a]! >= depths[b]!) {
            dst[k++] = a;
            i++;
          } else {
            dst[k++] = b;
            j++;
          }
        }

        while (i < mid) {
          dst[k++] = src[i++]!;
        }

        while (j < right) {
          dst[k++] = src[j++]!;
        }
      }

      const swap = src;
      src = dst;
      dst = swap;
    }

    if (src !== order) {
      order.set(src.subarray(0, n));
    }
  }
}
