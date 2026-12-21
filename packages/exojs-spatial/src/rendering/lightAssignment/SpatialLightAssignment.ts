import type { Camera3D } from '#Camera3D';
import type { PointLight3D } from '#PointLight3D';
import { sortDepthIndices } from '#rendering/sortDepthIndices';

/** Most point lights one assignment packs; the light records then fill four texture rows. */
export const spatialLightAssignmentCapacity = 4096;

/** Cluster grid columns, rows and depth slices of one rendered view. */
export const spatialLightGridWidth = 16;
export const spatialLightGridHeight = 9;
export const spatialLightGridDepth = 24;
export const spatialLightClusterCount = spatialLightGridWidth * spatialLightGridHeight * spatialLightGridDepth;
/**
 * Lights kept per cluster. A full cluster keeps its highest-priority lights (intensity * radius^2, ties by lower
 * index). The per-cluster bound also bounds the whole index list to clusters * 256 entries.
 */
export const spatialLightsPerCluster = 256;
/**
 * How a view assigns point lights: `auto` bins into clusters unless the view exceeds {@link spatialLightListThresholdMoving} or
 * {@link spatialLightListThresholdStatic};
 * `clusters` and `list` force one mode (tests and qualification arms).
 */
export type SpatialLightAssignmentMode = 'auto' | 'clusters' | 'list';
/**
 * List-mode switch of a view whose camera or lights changed on consecutive frames: when its candidate cluster-light
 * pairs exceed this fraction of lights x clusters, every fragment evaluates every light record instead of its cluster
 * list, and no binning, cluster headers or index lists are packed or uploaded.
 *
 * Rebinning every frame costs about 7.5 ns of CPU binning and packing per pair plus the upload, so the list wins
 * early. Measured on one desktop GPU (RTX 5070 Ti, WebGPU, 1080p, 256 lights, moving camera): at 0.10 the clusters
 * cost 0.37 ms GPU and 1.2 ms CPU per frame against 1.38 ms GPU and 0.5 ms CPU for the list; at 0.15 the list is
 * cheaper (clusters 0.45 ms GPU, 1.6 ms CPU). Not yet qualified on other GPUs.
 */
export const spatialLightListThresholdMoving = 0.125;
/**
 * List-mode switch of a view assigned once and then reused: without per-frame binning only shading cost counts.
 * Measured as above with all inputs fixed per bin, cluster lists and the full list cost the same GPU time (1.39 and
 * 1.38 ms) at 0.75.
 */
export const spatialLightListThresholdStatic = 0.75;
const modeCodes: Readonly<Record<SpatialLightAssignmentMode, number>> = { auto: 0, clusters: 1, list: 2 };
/** RGBA32UI texels per row of the light assignment texture; within the WebGL2 minimum texture size. */
export const spatialLightTextureWidth = 2048;
/** First texel of the light records; the parameter and cluster header texels precede it. */
export const spatialLightRecordTexel = 2 * spatialLightTextureWidth;

const clusterHeaderTexel = 2;
const sliceMargin = 1e-3;
const ndcMargin = 1e-4;
const inputHeader = 36;
/**
 * Bound on the shader's float32 error, in units of the largest summed magnitude of a view-space term. It covers
 * f32 rounding of the packed matrix rows, of the interpolated world position (vertex transform and interpolation)
 * and of the four-term dot products; the exact accumulation is below 8 ulp, doubled for headroom.
 */
const shaderErrorScale = 16 * 2 ** -24;

/**
 * Renderer-internal CPU light assignment for one rendered view (the `cpu-clusters` profile), packed into one RGBA32UI
 * texture image shared by both backends. Every built-in consumer (forward materials, illumination capture and later
 * volumetric passes) reads the same image; producers publish plain point lights.
 *
 * Layout in texels (row-major, {@link spatialLightTextureWidth} wide):
 * - 0: view-space depth row (f32 x4); depth = -(row.xyz . world + row.w);
 * - 1: slice scale (f32), slice bias (f32), flags (1: logarithmic slicing, 2: list mode), first index texel;
 * - 2 + cluster: index-list offset and light count of a cluster, cluster = (slice * 9 + tileY) * 16 + tileX;
 * - {@link spatialLightRecordTexel} + 2 * light: position and radius, then linear color and intensity (f32 x4 each);
 * - first index texel onwards: light indices, four per texel.
 *
 * One texture keeps the fragment stage within the 16 sampled textures both backends guarantee.
 */
export class SpatialLightAssignment {
  /** Texture image; only the first {@link rows} rows are meaningful. Reallocated only when it grows. */
  public data = new Uint32Array(spatialLightRecordTexel * 4);
  public rows = 0;
  /** Changes whenever {@link data} content changes. */
  public version = 0;
  /** Cluster-light pairs dropped by the per-cluster bound in the current assignment. */
  public overflow = 0;
  /** Clusters whose candidate lights exceeded the per-cluster bound. */
  public overflowClusters = 0;
  /** Lights reaching at least one cluster of the view. */
  public assignedLights = 0;
  /** Stored cluster-light pairs. */
  public pairs = 0;
  /** Largest stored light count of one cluster. */
  public maxPerCluster = 0;
  /** Clusters storing at least one light. */
  public occupiedClusters = 0;
  /**
   * True when every fragment evaluates every light record (list mode): only the parameter texels and the light
   * records were packed, without cluster headers or index lists. Only the first two texels of row 0 and the rows
   * from {@link spatialLightRecordTexel} on are meaningful then.
   */
  public listMode = false;
  /** Cluster-light pairs before the per-cluster bound; decides list mode in `auto`. Zero in forced list mode. */
  public candidatePairs = 0;
  private _floats = new Float32Array(this.data.buffer, this.data.byteOffset, this.data.length);
  private _inputs = new Float64Array(inputHeader);
  private _inputCount = -1;
  private _centers = new Float64Array(0);
  private _boxes = new Int32Array(0);
  private readonly _counts = new Uint32Array(spatialLightClusterCount);
  private readonly _offsets = new Uint32Array(spatialLightClusterCount);
  private readonly _cursors = new Uint32Array(spatialLightClusterCount);
  private _order = new Uint32Array(0);
  private _orderScratch = new Uint32Array(0);
  private _priorities = new Float64Array(0);
  private _perspective = true;
  private _sliceScale = 0;
  private _sliceBias = 0;
  private _rowMagnitude = 0;
  private readonly _tracks = new WeakMap<Camera3D, { inputs: Float64Array; changedLast: boolean; listWhileMoving: boolean }>();
  private _current: { listWhileMoving: boolean } | null = null;
  private _moving = false;
  private _translationMagnitude = 0;

  /**
   * Bin lights for a synchronized camera. Unchanged camera and light inputs keep the previous assignment. Dense
   * views beyond the list-mode thresholds use list mode in `auto`; the other modes force one path. A view that
   * switched to list mode only because it was moving is re-decided with the static threshold once it stops.
   */
  public assign(camera: Camera3D, lights: readonly PointLight3D[], mode: SpatialLightAssignmentMode = 'auto'): void {
    if (!this._track(camera, this._captureInputs(camera, lights, mode))) {
      return;
    }

    if (mode === 'list') {
      this._packList(camera, lights, 0, 0);

      return;
    }

    const count = lights.length;
    const view = camera.viewMatrix.elements;
    const projection = camera.projectionMatrix.elements;
    const perspective = camera.projection === 'perspective';
    const near = camera.near;
    const scale = viewScale(view);
    const centers = this._centers;
    this._rowMagnitude = Math.max(
      Math.abs(view[0]!) + Math.abs(view[4]!) + Math.abs(view[8]!),
      Math.abs(view[1]!) + Math.abs(view[5]!) + Math.abs(view[9]!),
      Math.abs(view[2]!) + Math.abs(view[6]!) + Math.abs(view[10]!),
    );
    this._translationMagnitude = Math.max(Math.abs(view[12]!), Math.abs(view[13]!), Math.abs(view[14]!));
    let extent = -Infinity;

    for (let index = 0; index < count; index++) {
      const light = lights[index]!;
      const { x, y, z } = light.position;
      const offset = index * 4;
      centers[offset] = view[0]! * x + view[4]! * y + view[8]! * z + view[12]!;
      centers[offset + 1] = view[1]! * x + view[5]! * y + view[9]! * z + view[13]!;
      centers[offset + 2] = -(view[2]! * x + view[6]! * y + view[10]! * z + view[14]!);
      centers[offset + 3] = light.radius * scale;
      extent = Math.max(extent, centers[offset + 2]! + centers[offset + 3]!);
    }

    // Slicing ends at the furthest lit depth: beyond it no light can reach a fragment.
    const far = Math.max(Math.min(camera.far, extent), near + Math.max(near, 1e-3));
    const sliceScale = perspective ? spatialLightGridDepth / Math.log(far / near) : spatialLightGridDepth / (far - near);
    const sliceBias = perspective ? -Math.log(near) * sliceScale : -near * sliceScale;
    this._perspective = perspective;
    this._sliceScale = sliceScale;
    this._sliceBias = sliceBias;
    const counts = this._counts;
    const boxes = this._boxes;
    const candidates = this._boundLights(lights, projection, near, far);
    const assigned = this.assignedLights;

    if (mode === 'auto' && this._prefersList(candidates, count)) {
      this._packList(camera, lights, assigned, candidates);

      return;
    }

    counts.fill(0);

    for (let index = 0; index < count; index++) {
      if (boxes[index * 6]! <= boxes[index * 6 + 1]!) {
        this._visit(index * 6, -1, 0);
      }
    }

    let entries = 0;
    let overflow = 0;
    let overflowClusters = 0;
    let occupied = 0;
    let largest = 0;

    for (let cluster = 0; cluster < spatialLightClusterCount; cluster++) {
      const binned = counts[cluster]!;
      const kept = Math.min(binned, spatialLightsPerCluster);
      overflow += binned - kept;
      overflowClusters += binned > kept ? 1 : 0;
      occupied += kept > 0 ? 1 : 0;
      largest = Math.max(largest, kept);
      counts[cluster] = kept;
      this._offsets[cluster] = entries;
      this._cursors[cluster] = entries;
      entries += kept;
    }

    const indexTexel = spatialLightRecordTexel + count * 2;
    this.rows = Math.ceil((indexTexel + Math.ceil(entries / 4)) / spatialLightTextureWidth);
    this._reserve(this.rows * spatialLightTextureWidth * 4);
    const data = this.data;
    this._packParameters(view, sliceScale, sliceBias, perspective, indexTexel);

    for (let cluster = 0; cluster < spatialLightClusterCount; cluster++) {
      const offset = (clusterHeaderTexel + cluster) * 4;
      data[offset] = indexTexel * 4 + this._offsets[cluster]!;
      data[offset + 1] = counts[cluster]!;
    }

    for (let index = 0; index < count; index++) {
      const light = lights[index]!;
      this._order[index] = index;
      this._priorities[index] = light.intensity * light.radius * light.radius;
    }

    this._packRecords(lights);

    // Without overflow, ascending index order reproduces the unclustered summation order exactly.
    const order = overflow > 0 ? sortDepthIndices(this._order, this._orderScratch, this._priorities, count) : this._order;

    for (let rank = 0; rank < count; rank++) {
      const index = order[rank]!;

      if (boxes[index * 6]! <= boxes[index * 6 + 1]!) {
        this._visit(index * 6, index, indexTexel * 4);
      }
    }

    this.overflow = overflow;
    this.overflowClusters = overflowClusters;
    this.assignedLights = assigned;
    this.pairs = entries;
    this.maxPerCluster = largest;
    this.occupiedClusters = occupied;
    this.candidatePairs = candidates;
    this.listMode = false;
    this.version++;
  }

  /** Records whether inputs changed on consecutive calls; false when the previous assignment stays valid. */
  /**
   * Records whether this camera's own inputs changed on its consecutive calls; false when the packed assignment is
   * still the one for these inputs. Views sharing one assignment rebuild it on every call, so motion is tracked per
   * camera rather than from the previous call.
   */
  private _track(camera: Camera3D, changed: boolean): boolean {
    let track = this._tracks.get(camera);

    if (track === undefined) {
      track = { inputs: new Float64Array(0), changedLast: false, listWhileMoving: false };
      this._tracks.set(camera, track);
    }

    const length = inputHeader + this._inputCount * 8;
    let own = track.inputs.length !== length;

    for (let index = 0; !own && index < length; index++) {
      own = track.inputs[index] !== this._inputs[index];
    }

    if (own) {
      track.inputs = track.inputs.length === length ? track.inputs : new Float64Array(length);
      track.inputs.set(this._inputs.subarray(0, length));
    }

    this._moving = own && track.changedLast;
    track.changedLast = own;
    const revisit = track.listWhileMoving;
    track.listWhileMoving = false;
    this._current = track;

    return changed || revisit;
  }

  /** Decides list mode for `auto` and remembers when only the moving threshold chose it. */
  private _prefersList(candidates: number, count: number): boolean {
    const total = count * spatialLightClusterCount;
    const staticList = candidates > spatialLightListThresholdStatic * total;

    if (!this._moving || staticList) {
      return staticList;
    }

    this._current!.listWhileMoving = candidates > spatialLightListThresholdMoving * total;

    return this._current!.listWhileMoving;
  }

  /** Bounds every light, sets {@link assignedLights} and returns the candidate pairs the count pass will distribute. */
  private _boundLights(
    lights: readonly PointLight3D[],
    projection: Float32Array | Float64Array | readonly number[],
    near: number,
    far: number,
  ): number {
    const boxes = this._boxes;
    let assigned = 0;
    let candidates = 0;

    for (let index = 0; index < lights.length; index++) {
      if (this._bound(index, lights[index]!, projection, near, far)) {
        const box = index * 6;
        assigned++;
        candidates +=
          (boxes[box + 1]! - boxes[box]! + 1) * (boxes[box + 3]! - boxes[box + 2]! + 1) * (boxes[box + 5]! - boxes[box + 4]! + 1);
      }
    }

    this.assignedLights = assigned;

    return candidates;
  }

  private _packList(camera: Camera3D, lights: readonly PointLight3D[], assigned: number, candidates: number): void {
    const indexTexel = spatialLightRecordTexel + lights.length * 2;
    this.rows = Math.ceil(indexTexel / spatialLightTextureWidth);
    this._reserve(this.rows * spatialLightTextureWidth * 4);
    this._packParameters(camera.viewMatrix.elements, 0, 0, camera.projection === 'perspective', indexTexel);
    this.data[6] = this.data[6]! | 2;
    this._packRecords(lights);
    this.overflow = this.overflowClusters = this.pairs = this.maxPerCluster = this.occupiedClusters = 0;
    this.assignedLights = assigned;
    this.candidatePairs = candidates;
    this.listMode = true;
    this.version++;
  }

  private _packParameters(
    view: Float32Array | Float64Array | readonly number[],
    sliceScale: number,
    sliceBias: number,
    perspective: boolean,
    indexTexel: number,
  ): void {
    const floats = this._floats;
    floats[0] = view[2]!;
    floats[1] = view[6]!;
    floats[2] = view[10]!;
    floats[3] = view[14]!;
    floats[4] = sliceScale;
    floats[5] = sliceBias;
    this.data[6] = perspective ? 1 : 0;
    this.data[7] = indexTexel;
  }

  private _packRecords(lights: readonly PointLight3D[]): void {
    const floats = this._floats;

    for (let index = 0; index < lights.length; index++) {
      const light = lights[index]!;
      const offset = (spatialLightRecordTexel + index * 2) * 4;
      floats[offset] = light.position.x;
      floats[offset + 1] = light.position.y;
      floats[offset + 2] = light.position.z;
      floats[offset + 3] = light.radius;
      floats[offset + 4] = light.color[0];
      floats[offset + 5] = light.color[1];
      floats[offset + 6] = light.color[2];
      floats[offset + 7] = light.intensity;
    }
  }

  /**
   * Write a light's cluster box; returns false when its sphere misses the view volume. The box is widened by the
   * float32 error the fragment lookup can make for points of this sphere, which grows with world-coordinate
   * magnitude and, for perspective views, inversely with depth.
   */
  private _bound(
    index: number,
    light: PointLight3D,
    projection: Float32Array | Float64Array | readonly number[],
    near: number,
    far: number,
  ): boolean {
    const centers = this._centers;
    const boxes = this._boxes;
    const offset = index * 4;
    const box = index * 6;
    const cx = centers[offset]!;
    const cy = centers[offset + 1]!;
    const depth = centers[offset + 2]!;
    const radius = centers[offset + 3]!;
    boxes[box] = 1;
    boxes[box + 1] = 0;

    if (depth + radius < near || depth - radius > far) {
      return false;
    }

    let x0 = -1;
    let x1 = 1;
    let y0 = -1;
    let y1 = 1;

    if (!this._perspective) {
      x0 = projection[0]! * (cx - radius) + projection[12]!;
      x1 = projection[0]! * (cx + radius) + projection[12]!;
      y0 = projection[5]! * (cy - radius) + projection[13]!;
      y1 = projection[5]! * (cy + radius) + projection[13]!;
    } else if (depth - radius > near) {
      // Exact tangent planes through the eye bound the projected sphere per axis.
      const denominator = depth * depth - radius * radius;
      const spreadX = radius * Math.sqrt(cx * cx + denominator);
      const spreadY = radius * Math.sqrt(cy * cy + denominator);
      x0 = (projection[0]! * (cx * depth - spreadX)) / denominator - projection[8]!;
      x1 = (projection[0]! * (cx * depth + spreadX)) / denominator - projection[8]!;
      y0 = (projection[5]! * (cy * depth - spreadY)) / denominator - projection[9]!;
      y1 = (projection[5]! * (cy * depth + spreadY)) / denominator - projection[9]!;
    }

    const { x, y, z } = light.position;
    const extent = Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) + light.radius;
    // Largest absolute float32 error of a view-space depth or clip term for points of this sphere.
    const error = shaderErrorScale * (this._rowMagnitude * extent + this._translationMagnitude);
    const nearest = Math.max(depth - radius, near);
    const lateral = Math.max(
      Math.abs(projection[0]!) + Math.abs(projection[8]!) + Math.abs(projection[12]!),
      Math.abs(projection[5]!) + Math.abs(projection[9]!) + Math.abs(projection[13]!),
    );
    // ndc = clip.xy / clip.w; |ndc| <= 2 for every point that can still select a tile.
    const ndcError = this._perspective ? (error * (lateral + 2)) / nearest : error * lateral;
    const minX = Math.min(x0, x1) - ndcMargin - ndcError;
    const maxX = Math.max(x0, x1) + ndcMargin + ndcError;
    const minY = Math.min(y0, y1) - ndcMargin - ndcError;
    const maxY = Math.max(y0, y1) + ndcMargin + ndcError;

    if (maxX < -1 || minX > 1 || maxY < -1 || minY > 1) {
      return false;
    }

    boxes[box] = tile(minX, spatialLightGridWidth);
    boxes[box + 1] = tile(maxX, spatialLightGridWidth);
    boxes[box + 2] = tile(minY, spatialLightGridHeight);
    boxes[box + 3] = tile(maxY, spatialLightGridHeight);
    boxes[box + 4] = this._slice(nearest, -1, error);
    boxes[box + 5] = this._slice(Math.min(depth + radius, far), 1, error);

    return true;
  }

  /** Slice of a depth, moved by its float32 lookup error in `direction`; `error` bounds the absolute depth error. */
  private _slice(depth: number, direction: -1 | 1, error: number): number {
    const position = this._perspective ? Math.log(depth) : depth;
    const scaled = position * this._sliceScale;
    // Depth error maps through d(log z) = dz / z; the f32 log and the scale-and-bias add a few ulp of their terms.
    const positionError = (this._perspective ? error / depth : error) * Math.abs(this._sliceScale);
    const roundingError = shaderErrorScale * (Math.abs(scaled) + Math.abs(this._sliceBias));
    const margin = sliceMargin + positionError + roundingError;

    return clampIndex(Math.floor(scaled + this._sliceBias + direction * margin), spatialLightGridDepth);
  }

  /** Count (light < 0) or append a light to every cluster of a box until the cluster is full. */
  private _visit(box: number, light: number, firstWord: number): void {
    const boxes = this._boxes;
    const counts = this._counts;
    const offsets = this._offsets;
    const cursors = this._cursors;
    const data = this.data;

    for (let z = boxes[box + 4]!; z <= boxes[box + 5]!; z++) {
      for (let y = boxes[box + 2]!; y <= boxes[box + 3]!; y++) {
        let cluster = (z * spatialLightGridHeight + y) * spatialLightGridWidth + boxes[box]!;

        for (let x = boxes[box]!; x <= boxes[box + 1]!; x++, cluster++) {
          if (light < 0) {
            counts[cluster]!++;
          } else {
            const cursor = cursors[cluster]!;

            if (cursor - offsets[cluster]! < counts[cluster]!) {
              data[firstWord + cursor] = light;
              cursors[cluster] = cursor + 1;
            }
          }
        }
      }
    }
  }

  private _captureInputs(camera: Camera3D, lights: readonly PointLight3D[], mode: SpatialLightAssignmentMode): boolean {
    const count = lights.length;

    if (this._inputs.length < inputHeader + count * 8) {
      const capacity = Math.max(count, ((this._inputs.length - inputHeader) / 8) * 2, 8);
      this._inputs = new Float64Array(inputHeader + capacity * 8);
      this._centers = new Float64Array(capacity * 4);
      this._boxes = new Int32Array(capacity * 6);
      this._order = new Uint32Array(capacity);
      this._orderScratch = new Uint32Array(capacity);
      this._priorities = new Float64Array(capacity);
      this._inputCount = -1;
    }

    const inputs = this._inputs;
    const view = camera.viewMatrix.elements;
    const projection = camera.projectionMatrix.elements;
    let changed = this._inputCount !== count;
    this._inputCount = count;

    for (let index = 0; index < 16; index++) {
      changed = swap(inputs, index, view[index]!) || changed;
      changed = swap(inputs, 16 + index, projection[index]!) || changed;
    }

    changed = swap(inputs, 32, camera.projection === 'perspective' ? 1 : 0) || changed;
    changed = swap(inputs, 33, camera.near) || changed;
    changed = swap(inputs, 34, camera.far) || changed;
    changed = swap(inputs, 35, modeCodes[mode]) || changed;

    for (let index = 0; index < count; index++) {
      const light = lights[index]!;
      const offset = inputHeader + index * 8;
      changed = swap(inputs, offset, light.position.x) || changed;
      changed = swap(inputs, offset + 1, light.position.y) || changed;
      changed = swap(inputs, offset + 2, light.position.z) || changed;
      changed = swap(inputs, offset + 3, light.radius) || changed;
      changed = swap(inputs, offset + 4, light.color[0]) || changed;
      changed = swap(inputs, offset + 5, light.color[1]) || changed;
      changed = swap(inputs, offset + 6, light.color[2]) || changed;
      changed = swap(inputs, offset + 7, light.intensity) || changed;
    }

    return changed;
  }

  private _reserve(words: number): void {
    if (this.data.length >= words) {
      return;
    }

    const rowWords = spatialLightTextureWidth * 4;
    const rows = Math.max(Math.ceil(words / rowWords), (this.data.length / rowWords) * 2);
    this.data = new Uint32Array(rows * rowWords);
    this._floats = new Float32Array(this.data.buffer, this.data.byteOffset, this.data.length);
  }
}

const swap = (values: Float64Array, index: number, value: number): boolean => {
  if (values[index] === value) {
    return false;
  }

  values[index] = value;

  return true;
};

const tile = (ndc: number, tiles: number): number => clampIndex(Math.floor((ndc * 0.5 + 0.5) * tiles), tiles);

const clampIndex = (value: number, size: number): number => Math.min(size - 1, Math.max(0, value));

/** Upper bound of the view matrix's linear scale (Gershgorin bound of its Gram matrix); exact for similarity transforms. */
const viewScale = (m: Float32Array | Float64Array | readonly number[]): number => {
  const c00 = m[0]! * m[0]! + m[1]! * m[1]! + m[2]! * m[2]!;
  const c11 = m[4]! * m[4]! + m[5]! * m[5]! + m[6]! * m[6]!;
  const c22 = m[8]! * m[8]! + m[9]! * m[9]! + m[10]! * m[10]!;
  const c01 = Math.abs(m[0]! * m[4]! + m[1]! * m[5]! + m[2]! * m[6]!);
  const c02 = Math.abs(m[0]! * m[8]! + m[1]! * m[9]! + m[2]! * m[10]!);
  const c12 = Math.abs(m[4]! * m[8]! + m[5]! * m[9]! + m[6]! * m[10]!);

  return Math.sqrt(Math.max(c00 + c01 + c02, c11 + c01 + c12, c22 + c02 + c12));
};
