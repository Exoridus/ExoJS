import type { Camera3D } from '#Camera3D';
import { sortDepthIndices } from '#rendering/sortDepthIndices';

import {
  type SpatialLight,
  SpatialLightAssignment,
  type SpatialLightAssignmentMode,
  spatialLightInputHeader,
  spatialLightInputStride,
  spatialLightRecordTexel,
} from './SpatialLightAssignment';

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
 * List-mode switch of a view whose camera or lights changed on consecutive frames: when its candidate cluster-light
 * pairs exceed this fraction of lights x clusters, every fragment evaluates every light record instead of its cluster
 * list, and no binning, cluster headers or index lists are packed or uploaded.
 *
 * Before list sharing, rebinning every frame cost about 7.5 ns of CPU binning and packing per pair plus the upload, so the list won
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
const clusterHeaderTexel = 2;
const sliceMargin = 1e-3;
const ndcMargin = 1e-4;
/**
 * Bound on the shader's float32 error, in units of the largest summed magnitude of a view-space term. It covers
 * f32 rounding of the packed matrix rows, of the interpolated world position (vertex transform and interpolation)
 * and of the four-term dot products; the exact accumulation is below 8 ulp, doubled for headroom.
 */
const shaderErrorScale = 16 * 2 ** -24;

const settleFrames = 4;
const isAutomatic = (mode: SpatialLightAssignmentMode): boolean => mode === 'auto' || mode === 'unshared';

interface ViewHistory {
  inputs: Float64Array;
  length: number;
  list: boolean;
  still: number;
  revisit: boolean;
  recovery: number;
}

/** One versioned image for both paths. Allocate grid storage only on the first actual bin. */
export class ClusteredSpatialLightAssignment extends SpatialLightAssignment {
  #active?: Uint16Array;
  #covering = 0;
  private _centers?: Float64Array;
  private _boxes!: Int32Array;
  #counts!: Uint32Array;
  #offsets!: Uint32Array;
  #cursors!: Uint32Array;
  private _order?: Uint32Array;
  private _orderScratch!: Uint32Array;
  private _priorities!: Float64Array;
  #perspective = true;
  #sliceScale = 0;
  #sliceBias = 0;
  #rowMagnitude = 0;
  #tracks?: WeakMap<Camera3D, ViewHistory>;
  #translationMagnitude = 0;

  public override assign(camera: Camera3D, lights: readonly SpatialLight[], mode: SpatialLightAssignmentMode = 'auto'): void {
    const count = lights.length;
    const auto = isAutomatic(mode);
    const previous = this.#tracks?.get(camera);

    // Below the measured crossover, skip even the bounds pass and camera history. Keep a warm grid down to 12.
    if (mode === 'list' || (auto && count < (previous?.list === false ? 12 : 16))) {
      this.#tracks?.delete(camera);
      super.assign(camera, lights, 'list');

      return;
    }

    const changed = this._captureInputs(camera, lights, mode);
    const track = auto ? this.#track(camera, previous) : undefined;

    if (!auto) {
      this.#tracks?.delete(camera);
    }

    if (!changed && this.#canReuse(track, previous)) {
      return;
    }

    if (this.recordsOnly && changed) {
      // Only appearance changed. The previous index lists and punctual record offsets still apply.
      this._packRecords(lights, this.texels - this._punctualTexels);
      this.version++;

      return;
    }

    const candidates = this.#project(camera, lights);

    if (track && this.#prefersList(track, candidates, count, previous !== undefined)) {
      if (changed || !this.listMode) {
        this._packList(camera, lights, this.assignedLights, candidates);
      }

      return;
    }

    this.#packClusters(camera, lights, candidates, mode, track);
  }

  #canReuse(track: ViewHistory | undefined, previous: ViewHistory | undefined): boolean {
    // The image can belong to another camera with identical transforms but a different motion history.
    return !track || (previous !== undefined && track.list === this.listMode && !(track.revisit && track.still === settleFrames));
  }

  #prefersList(track: ViewHistory, candidates: number, count: number, warm: boolean): boolean {
    const threshold = track.still >= settleFrames ? spatialLightListThresholdStatic : spatialLightListThresholdMoving;
    // Enter and leave on opposite sides of the measured crossover.
    const margin = track.list ? -0.02 : 0.02;
    const ratio = candidates / (count * spatialLightClusterCount);
    track.list = ratio > threshold + (warm ? margin : 0);
    track.revisit = track.list && ratio <= spatialLightListThresholdStatic - 0.02;

    return track.list;
  }

  #project(camera: Camera3D, lights: readonly SpatialLight[]): number {
    const count = lights.length;

    if (!this._centers || this._centers.length < count * 4) {
      const capacity = Math.max(count, (this._centers?.length ?? 0) / 2);
      this._centers = new Float64Array(capacity * 4);
      this._boxes = new Int32Array(capacity * 6);
    }

    const view = camera.viewMatrix.elements;
    const projection = camera.projectionMatrix.elements;
    const perspective = camera.projection === 'perspective';
    const near = camera.near;
    const scale = viewScale(view);
    const centers = this._centers;
    this.#rowMagnitude = Math.max(
      Math.abs(view[0]!) + Math.abs(view[4]!) + Math.abs(view[8]!),
      Math.abs(view[1]!) + Math.abs(view[5]!) + Math.abs(view[9]!),
      Math.abs(view[2]!) + Math.abs(view[6]!) + Math.abs(view[10]!),
    );
    this.#translationMagnitude = Math.max(Math.abs(view[12]!), Math.abs(view[13]!), Math.abs(view[14]!));
    let extent = -Infinity;

    for (let index = 0; index < count; index++) {
      const light = lights[index]!;
      const { x, y, z } = light.position;
      const offset = index * 4;
      centers[offset] = view[0]! * x + view[4]! * y + view[8]! * z + view[12]!;
      centers[offset + 1] = view[1]! * x + view[5]! * y + view[9]! * z + view[13]!;
      centers[offset + 2] = -(view[2]! * x + view[6]! * y + view[10]! * z + view[14]!);
      // Both fragment shaders clamp the point-light falloff radius before evaluating attenuation.
      centers[offset + 3] = Math.max(light.radius, 0.001) * scale;
      extent = Math.max(extent, centers[offset + 2]! + centers[offset + 3]!);
    }

    // Slicing ends at the furthest lit depth: beyond it no light can reach a fragment.
    const far = Math.max(Math.min(camera.far, extent), near + Math.max(near, 1e-3));
    const sliceScale = perspective ? spatialLightGridDepth / Math.log(far / near) : spatialLightGridDepth / (far - near);
    const sliceBias = perspective ? -Math.log(near) * sliceScale : -near * sliceScale;
    this.#perspective = perspective;
    this.#sliceScale = sliceScale;
    this.#sliceBias = sliceBias;

    return this.#boundLights(lights, projection, near, far);
  }

  #packClusters(
    camera: Camera3D,
    lights: readonly SpatialLight[],
    candidates: number,
    mode: SpatialLightAssignmentMode,
    track: ViewHistory | undefined,
  ): void {
    const count = lights.length;
    const boxes = this._boxes;

    if (!this.#active) {
      this.#active = new Uint16Array(spatialLightClusterCount);
      this.#counts = new Uint32Array(spatialLightClusterCount);
      this.#offsets = new Uint32Array(spatialLightClusterCount);
      this.#cursors = new Uint32Array(spatialLightClusterCount);
    }

    const counts = this.#counts;
    const active = this.#bin(count, candidates, mode);

    // Auto must not change the image when a hotspot exceeds the per-cell bound.
    if (track && this.#holdList(track)) {
      this._packList(camera, lights, this.assignedLights, candidates);

      return;
    }

    const indexTexel = spatialLightRecordTexel + count * 2;
    const extraTexel = this.texels;
    this.texels += this._punctualTexels;
    this._reserve();
    const data = this.data;
    this._packParameters(camera.viewMatrix.elements, this.#sliceScale, this.#sliceBias, this.#perspective, indexTexel);

    for (let cluster = 0; cluster < spatialLightClusterCount; cluster++) {
      const offset = (clusterHeaderTexel + cluster) * 4;
      data[offset] = indexTexel * 4 + this.#offsets[cluster]!;
      data[offset + 1] = counts[cluster]!;
    }

    this._packRecords(lights, extraTexel);

    // Without overflow, ascending index order reproduces the unclustered summation order exactly.
    let order: Uint32Array | undefined;

    if (this.overflow) {
      if (!this._order || this._order.length < count) {
        this._order = new Uint32Array(count);
        this._orderScratch = new Uint32Array(count);
        this._priorities = new Float64Array(count);
      }

      for (let index = 0; index < count; index++) {
        const light = lights[index]!;
        this._order[index] = index;
        this._priorities[index] = light.intensity === 0 ? 0 : light.intensity * light.radius * light.radius;
      }

      order = sortDepthIndices(this._order, this._orderScratch, this._priorities, count);
    }

    for (let rank = 0; rank < count; rank++) {
      const index = order ? order[rank]! : rank;

      if (boxes[index * 6] === -1) {
        // Interleave with local lights in the original global rank order, including overflow ties.
        for (let cell = 0; cell < active; cell++) {
          this.#append(this.#active[cell]!, index, indexTexel * 4);
        }
      } else if (boxes[index * 6]! <= boxes[index * 6 + 1]!) {
        this.#visit(index * 6, index, indexTexel * 4);
      }
    }

    this.listMode = false;
    this.version++;
  }

  /** Leave overflow immediately, but wait for sustained clearance before returning to the grid. */
  #holdList(track: ViewHistory): boolean {
    if (this.overflow) {
      track.recovery = settleFrames;
    } else if (track.recovery > 0) {
      track.recovery = track.still >= settleFrames ? 0 : track.recovery - 1;
    }

    track.list = track.recovery > 0;
    track.revisit = track.list && !this.overflow;

    return track.list;
  }

  /** Count logical pairs, but reserve a single physical range for cells with no local lights. */
  #bin(count: number, candidates: number, mode: SpatialLightAssignmentMode): number {
    const boxes = this._boxes;
    const counts = this.#counts;
    // Only skip whole-grid visits. Sparse and low-coverage scenes keep the linear walk.
    const common =
      mode !== 'linear' && mode !== 'unshared' && this.#covering >= 4 && this.#covering * spatialLightClusterCount * 2 >= candidates
        ? this.#covering
        : 0;
    counts.fill(0);

    for (let index = 0; index < count; index++) {
      const box = index * 6;

      // Restore the left edge of a whole-grid box for the ordinary walk.
      if (boxes[box] === -1) {
        if (common) {
          continue;
        }

        boxes[box] = 0;
      }

      if (boxes[box]! <= boxes[box + 1]!) {
        this.#visit(box, -1, 0);
      }
    }

    let active = 0;
    let sharedOffset = -1;
    let entries = 0;
    let overflow = 0;
    let overflowClusters = 0;
    let occupied = 0;
    let largest = 0;

    for (let cluster = 0; cluster < spatialLightClusterCount; cluster++) {
      const binned = counts[cluster]! + common;
      const kept = Math.min(binned, spatialLightsPerCluster);
      overflow += binned - kept;
      overflowClusters += binned > kept ? 1 : 0;
      occupied += kept > 0 ? 1 : 0;
      largest = Math.max(largest, kept);
      counts[cluster] = kept;

      if (common) {
        if (binned === common) {
          if (sharedOffset >= 0) {
            this.#offsets[cluster] = sharedOffset;
            continue;
          }

          sharedOffset = entries;
        }

        this.#active![active++] = cluster;
      }

      this.#offsets[cluster] = entries;
      this.#cursors[cluster] = entries;
      entries += kept;
    }

    this.overflow = overflow;
    this.overflowClusters = overflowClusters;
    this.pairs = candidates - overflow;
    this.maxPerCluster = largest;
    this.occupiedClusters = occupied;
    this.candidatePairs = candidates;
    this.texels = spatialLightRecordTexel + count * 2 + Math.ceil(entries / 4);

    return active;
  }

  /** Other cameras can overwrite the shared image. Only this camera's own inputs determine reuse. */
  #track(camera: Camera3D, previous: ViewHistory | undefined): ViewHistory {
    const length = spatialLightInputHeader + this._inputCount * spatialLightInputStride;
    const track = previous ?? { inputs: new Float64Array(length), length: 0, still: 0, list: false, revisit: false, recovery: 0 };

    if (!previous) {
      (this.#tracks ??= new WeakMap()).set(camera, track);
    }

    let changed = track.length !== length;

    for (let index = 0; !changed && index < length; index++) {
      changed = track.inputs[index] !== this._inputs[index];
    }

    if (changed) {
      track.length = length;

      if (track.inputs.length < length) {
        track.inputs = new Float64Array(Math.max(length, track.inputs.length * 2));
      }

      for (let index = 0; index < length; index++) {
        track.inputs[index] = this._inputs[index]!;
      }
    }

    track.still = changed ? 0 : track.still + 1;

    return track;
  }

  /** Bounds every light, sets {@link assignedLights} and returns the candidate pairs the count pass will distribute. */
  #boundLights(
    lights: readonly SpatialLight[],
    projection: Float32Array | Float64Array | readonly number[],
    near: number,
    far: number,
  ): number {
    const boxes = this._boxes;
    this.#covering = 0;
    let assigned = 0;
    let candidates = 0;

    for (let index = 0; index < lights.length; index++) {
      if (this.#bound(index, lights[index]!, projection, near, far)) {
        const box = index * 6;
        assigned++;
        const volume =
          (boxes[box + 1]! - boxes[box]! + 1) * (boxes[box + 3]! - boxes[box + 2]! + 1) * (boxes[box + 5]! - boxes[box + 4]! + 1);
        candidates += volume;

        if (volume === spatialLightClusterCount) {
          this.#covering++;
          boxes[box] = -1;
        }
      }
    }

    this.assignedLights = assigned;

    return candidates;
  }

  /**
   * Write a light's cluster box; returns false when its sphere misses the view volume. The box is widened by the
   * float32 error the fragment lookup can make for points of this sphere, which grows with world-coordinate
   * magnitude and, for perspective views, inversely with depth.
   */
  #bound(
    index: number,
    light: SpatialLight,
    projection: Float32Array | Float64Array | readonly number[],
    near: number,
    far: number,
  ): boolean {
    const centers = this._centers!;
    const boxes = this._boxes;
    const offset = index * 4;
    const box = index * 6;
    const cx = centers[offset]!;
    const cy = centers[offset + 1]!;
    const depth = centers[offset + 2]!;
    const radius = centers[offset + 3]!;

    // Directional and unlimited lights reach every cluster, including ones behind the light.
    if (radius === Infinity) {
      boxes[box] = boxes[box + 2] = boxes[box + 4] = 0;
      boxes[box + 1] = spatialLightGridWidth - 1;
      boxes[box + 3] = spatialLightGridHeight - 1;
      boxes[box + 5] = spatialLightGridDepth - 1;

      return true;
    }

    boxes[box] = 1;
    boxes[box + 1] = 0;

    if (depth + radius < near || depth - radius > far) {
      return false;
    }

    let x0 = -1;
    let x1 = 1;
    let y0 = -1;
    let y1 = 1;

    if (!this.#perspective) {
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
    const error = shaderErrorScale * (this.#rowMagnitude * extent + this.#translationMagnitude);
    const nearest = Math.max(depth - radius, near);
    const lateral = Math.max(
      Math.abs(projection[0]!) + Math.abs(projection[8]!) + Math.abs(projection[12]!),
      Math.abs(projection[5]!) + Math.abs(projection[9]!) + Math.abs(projection[13]!),
    );
    // ndc = clip.xy / clip.w; |ndc| <= 2 for every point that can still select a tile.
    const ndcError = this.#perspective ? (error * (lateral + 2)) / nearest : error * lateral;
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
    boxes[box + 4] = this.#slice(nearest, -1, error);
    boxes[box + 5] = this.#slice(Math.min(depth + radius, far), 1, error);

    return true;
  }

  /** Slice of a depth, moved by its float32 lookup error in `direction`; `error` bounds the absolute depth error. */
  #slice(depth: number, direction: -1 | 1, error: number): number {
    const position = this.#perspective ? Math.log(depth) : depth;
    const scaled = position * this.#sliceScale;
    // Depth error maps through d(log z) = dz / z; the f32 log and the scale-and-bias add a few ulp of their terms.
    const positionError = (this.#perspective ? error / depth : error) * Math.abs(this.#sliceScale);
    const roundingError = shaderErrorScale * (Math.abs(scaled) + Math.abs(this.#sliceBias));
    const margin = sliceMargin + positionError + roundingError;

    return clampIndex(Math.floor(scaled + this.#sliceBias + direction * margin), spatialLightGridDepth);
  }

  /** Count (light < 0) or append a light to every cluster of a box until the cluster is full. */
  #visit(box: number, light: number, firstWord: number): void {
    const boxes = this._boxes;
    const counts = this.#counts;

    for (let z = boxes[box + 4]!; z <= boxes[box + 5]!; z++) {
      for (let y = boxes[box + 2]!; y <= boxes[box + 3]!; y++) {
        let cluster = (z * spatialLightGridHeight + y) * spatialLightGridWidth + boxes[box]!;

        for (let x = boxes[box]!; x <= boxes[box + 1]!; x++, cluster++) {
          if (light < 0) {
            counts[cluster]!++;
          } else {
            this.#append(cluster, light, firstWord);
          }
        }
      }
    }
  }

  #append(cluster: number, light: number, firstWord: number): void {
    const cursor = this.#cursors[cluster]!;

    if (cursor - this.#offsets[cluster]! < this.#counts[cluster]!) {
      this.data[firstWord + cursor] = light;
      this.#cursors[cluster] = cursor + 1;
    }
  }
}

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
