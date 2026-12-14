const clusterSize = 64;

/** Contiguous slot clusters with incremental conservative bounds; one index per large population. */
export class InstanceBoundsTree {
  public testedInstances = 0;
  private _leafCount = 0;
  private _bounds = new Float64Array(0);
  private _dirty = new Uint8Array(0);
  private _queue = new Uint32Array(0);
  private _dirtyCount = 0;
  private readonly _stack = new Uint32Array(64);

  public get dirtyCount(): number {
    return this._dirtyCount;
  }

  public reserve(capacity: number): void {
    let leaves = 1;

    while (leaves * clusterSize < capacity) {
      leaves *= 2;
    }

    if (leaves <= this._leafCount) {
      return;
    }

    this._leafCount = leaves;
    this._bounds = new Float64Array(leaves * 12);
    this._dirty = new Uint8Array(leaves);
    this._queue = new Uint32Array(leaves);
    this._dirtyCount = 0;

    for (let leaf = 0; leaf < leaves; leaf++) {
      this.markSlot(leaf * clusterSize);
    }
  }

  public markSlot(slot: number): void {
    const leaf = Math.floor(slot / clusterSize);

    if (this._dirty[leaf] === 0) {
      this._dirty[leaf] = 1;
      this._queue[this._dirtyCount++] = leaf;
    }
  }

  public refit(centers: Float64Array, active: Uint8Array, count: number): void {
    const bulk = this._dirtyCount > this._leafCount / 4;

    for (let index = 0; index < this._dirtyCount; index++) {
      const leaf = this._queue[index]!;
      this._leaf(leaf, centers, active, count);
      this._dirty[leaf] = 0;

      if (!bulk) {
        for (let node = (leaf + this._leafCount) >>> 1; node > 0; node >>>= 1) {
          this._join(node);
        }
      }
    }

    if (bulk) {
      for (let node = this._leafCount - 1; node > 0; node--) {
        this._join(node);
      }
    }

    this._dirtyCount = 0;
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
    this._stack[0] = 1;

    while (pending > 0) {
      const node = this._stack[--pending]!;

      if (this._outside(node, planes)) {
        continue;
      }

      if (node < this._leafCount) {
        this._stack[pending++] = node * 2 + 1;
        this._stack[pending++] = node * 2;

        continue;
      }

      const start = (node - this._leafCount) * clusterSize;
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

  private _leaf(leaf: number, centers: Float64Array, active: Uint8Array, count: number): void {
    const offset = (this._leafCount + leaf) * 6;
    const bounds = this._bounds;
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

  private _join(node: number): void {
    const bounds = this._bounds;
    const offset = node * 6;
    const left = node * 12;
    const right = left + 6;

    for (let axis = 0; axis < 3; axis++) {
      bounds[offset + axis] = Math.min(bounds[left + axis]!, bounds[right + axis]!);
      bounds[offset + axis + 3] = Math.max(bounds[left + axis + 3]!, bounds[right + axis + 3]!);
    }
  }

  private _outside(node: number, planes: Float64Array): boolean {
    const bounds = this._bounds;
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
