import type { Frustum } from '@codexo/exojs/math';

import type { SpatialOcclusion } from '#rendering/SpatialOcclusion';

const clusterSize = 64;
const axes = ['x', 'y', 'z'] as const;

/** Write normal and constant per plane and report whether any of them changed. */
export const packPlanes = (out: Float64Array, { planes }: Frustum): boolean => {
  let changed = false;

  for (let index = 0; index < 24; index++) {
    const { normal, constant } = planes[index >> 2]!;
    const value = index % 4 === 3 ? constant : normal[axes[index % 4]!];
    changed ||= out[index] !== value;
    out[index] = value;
  }

  return changed;
};

/**
 * Sphere test against packed planes, equivalent to Frustum.intersectsSphere without per-instance object traffic.
 * Every set bit of the mask selects a plane.
 */
export const insidePlanes = (planes: Float64Array, spheres: Float64Array, offset: number, mask = 63): boolean => {
  for (let plane = 0; mask > 0; plane += 4, mask >>= 1) {
    if (
      (mask & 1) !== 0 &&
      !(
        planes[plane]! * spheres[offset]! +
          planes[plane + 1]! * spheres[offset + 1]! +
          planes[plane + 2]! * spheres[offset + 2]! +
          planes[plane + 3]! >=
        -spheres[offset + 3]!
      )
    ) {
      return false;
    }
  }

  return true;
};

/** Contiguous slot clusters with incremental conservative bounds; one index per large population. */
export class InstanceBoundsTree {
  public testedInstances = 0;
  #leafCount = 0;
  #bounds = new Float64Array(0);
  #dirty = new Uint8Array(0);
  #queue = new Uint32Array(0);
  #dirtyCount = 0;
  readonly #stack = new Uint32Array(64);

  public get dirtyCount(): number {
    return this.#dirtyCount;
  }

  public reserve(capacity: number): void {
    let leaves = 1;

    while (leaves * clusterSize < capacity) {
      leaves *= 2;
    }

    if (leaves <= this.#leafCount) {
      return;
    }

    this.#leafCount = leaves;
    this.#bounds = new Float64Array(leaves * 12);
    this.#dirty = new Uint8Array(leaves);
    this.#queue = new Uint32Array(leaves);
    this.#dirtyCount = 0;

    for (let leaf = 0; leaf < leaves; leaf++) {
      this.markSlot(leaf * clusterSize);
    }
  }

  public markSlot(slot: number): void {
    const leaf = Math.floor(slot / clusterSize);

    if (this.#dirty[leaf] === 0) {
      this.#dirty[leaf] = 1;
      this.#queue[this.#dirtyCount++] = leaf;
    }
  }

  public refit(centers: Float64Array, active: Uint8Array, count: number): void {
    const bulk = this.#dirtyCount > this.#leafCount / 4;

    for (let index = 0; index < this.#dirtyCount; index++) {
      const leaf = this.#queue[index]!;
      this.#leaf(leaf, centers, active, count);
      this.#dirty[leaf] = 0;

      if (!bulk) {
        for (let node = (leaf + this.#leafCount) >>> 1; node > 0; node >>>= 1) {
          this.#join(node);
        }
      }
    }

    if (bulk) {
      for (let node = this.#leafCount - 1; node > 0; node--) {
        this.#join(node);
      }
    }

    this.#dirtyCount = 0;
  }

  public query(
    planes: Float64Array,
    centers: Float64Array,
    active: Uint8Array,
    data: Float32Array,
    count: number,
    shadow: boolean,
    output: Uint32Array,
    occlusion: SpatialOcclusion | null = null,
  ): number {
    let pending = 1;
    let visible = 0;
    let tested = 0;
    this.#stack[0] = 64 + 63;

    while (pending > 0) {
      const entry = this.#stack[--pending]!;
      const node = entry >>> 6;
      const mask = this.#classify(node, planes, entry & 63);

      if (mask < 0) {
        continue;
      }

      const coverage = occlusion === null ? -1 : occlusion._classify(this.#bounds, node * 6);

      if (coverage === 1) {
        continue;
      }

      if ((mask > 0 || coverage === 0) && node < this.#leafCount) {
        this.#stack[pending++] = node * 128 + 64 + mask;
        this.#stack[pending++] = node * 128 + mask;

        continue;
      }

      let first = node;
      let size = clusterSize;

      while (first < this.#leafCount) {
        first *= 2;
        size *= 2;
      }

      const start = (first - this.#leafCount) * clusterSize;
      const end = Math.min(start + size, count);

      for (let slot = start; slot < end; slot++) {
        if (active[slot] !== 1 || (shadow && (data[slot * 24 + 21]! & 32) === 0)) {
          continue;
        }

        if (mask === 0 && coverage < 0) {
          output[visible++] = slot;

          continue;
        }

        tested++;

        if ((mask === 0 || insidePlanes(planes, centers, slot * 4, mask)) && (coverage < 0 || !occlusion!._hidden(centers, slot * 4))) {
          output[visible++] = slot;
        }
      }
    }

    this.testedInstances = tested;

    return visible;
  }

  #leaf(leaf: number, centers: Float64Array, active: Uint8Array, count: number): void {
    const offset = (this.#leafCount + leaf) * 6;
    const bounds = this.#bounds;
    bounds.fill(Infinity, offset, offset + 3);
    bounds.fill(-Infinity, offset + 3, offset + 6);
    const end = Math.min((leaf + 1) * clusterSize, count);

    for (let slot = leaf * clusterSize; slot < end; slot++) {
      if (active[slot] !== 1) {
        continue;
      }

      const center = slot * 4;
      const radius = centers[center + 3]!;

      for (let axis = 0; axis < 3; axis++) {
        bounds[offset + axis] = Math.min(bounds[offset + axis]!, centers[center + axis]! - radius);
        bounds[offset + axis + 3] = Math.max(bounds[offset + axis + 3]!, centers[center + axis]! + radius);
      }
    }
  }

  #join(node: number): void {
    const bounds = this.#bounds;
    const offset = node * 6;
    const left = node * 12;
    const right = left + 6;

    for (let axis = 0; axis < 3; axis++) {
      bounds[offset + axis] = Math.min(bounds[left + axis]!, bounds[right + axis]!);
      bounds[offset + axis + 3] = Math.max(bounds[left + axis + 3]!, bounds[right + axis + 3]!);
    }
  }

  /** Planes among the given ones that cross the bounds, or a negative value when the bounds lie outside one. */
  #classify(node: number, planes: Float64Array, mask: number): number {
    const bounds = this.#bounds;
    const offset = node * 6;

    if (bounds[offset]! > bounds[offset + 3]!) {
      return -1;
    }

    for (let plane = 0; plane < 6; plane++) {
      if ((mask & (1 << plane)) === 0) {
        continue;
      }

      let near = planes[plane * 4 + 3]!;
      let far = near;

      for (let axis = 0; axis < 3; axis++) {
        const low = planes[plane * 4 + axis]! * bounds[offset + axis]!;
        const high = planes[plane * 4 + axis]! * bounds[offset + axis + 3]!;
        near += Math.min(low, high);
        far += Math.max(low, high);
      }

      if (far < 0) {
        return -1;
      }

      // Bounds that are not finite keep the individual tests.
      if (near >= 0) {
        mask ^= 1 << plane;
      }
    }

    return mask;
  }
}
