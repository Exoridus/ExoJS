const clusterSize = 64;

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
  ): number {
    let pending = 1;
    let visible = 0;
    this.testedInstances = 0;
    this.#stack[0] = 1;

    while (pending > 0) {
      const node = this.#stack[--pending]!;

      if (this.#outside(node, planes)) {
        continue;
      }

      if (node < this.#leafCount) {
        this.#stack[pending++] = node * 2 + 1;
        this.#stack[pending++] = node * 2;

        continue;
      }

      const start = (node - this.#leafCount) * clusterSize;
      const end = Math.min(start + clusterSize, count);

      for (let slot = start; slot < end; slot++) {
        if (active[slot] !== 1 || (shadow && (data[slot * 24 + 21]! & 32) === 0)) {
          continue;
        }

        this.testedInstances++;
        const offset = slot * 4;
        const radius = centers[offset + 3]!;
        let inside = radius >= 0;

        for (let plane = 0; inside && plane < 24; plane += 4) {
          inside =
            planes[plane]! * centers[offset]! +
              planes[plane + 1]! * centers[offset + 1]! +
              planes[plane + 2]! * centers[offset + 2]! +
              planes[plane + 3]! >=
            -radius;
        }

        if (inside) {
          output[visible++] = slot;
        }
      }
    }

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

  #outside(node: number, planes: Float64Array): boolean {
    const bounds = this.#bounds;
    const offset = node * 6;

    if (bounds[offset]! > bounds[offset + 3]!) {
      return true;
    }

    for (let plane = 0; plane < 24; plane += 4) {
      const x = planes[plane]!;
      const y = planes[plane + 1]!;
      const z = planes[plane + 2]!;

      if (
        x * bounds[offset + (x < 0 ? 0 : 3)]! +
          y * bounds[offset + (y < 0 ? 1 : 4)]! +
          z * bounds[offset + (z < 0 ? 2 : 5)]! +
          planes[plane + 3]! <
        0
      ) {
        return true;
      }
    }

    return false;
  }
}
