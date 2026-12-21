import type { Camera3D } from '#Camera3D';
import type { PointLight3D } from '#PointLight3D';
import { sortDepthIndices } from '#rendering/sortDepthIndices';
import type { SpatialEnvironment } from '#SpatialEnvironment';

import {
  SpatialLightAssignment,
  spatialLightAssignmentCapacity,
  type SpatialLightAssignmentMode,
  spatialLightInputHeader,
  spatialLightRecordTexel,
  spatialLightTextureWidth,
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
const clusterHeaderTexel = 2;
const sliceMargin = 1e-3;
const ndcMargin = 1e-4;
/**
 * Bound on the shader's float32 error, in units of the largest summed magnitude of a view-space term. It covers
 * f32 rounding of the packed matrix rows, of the interpolated world position (vertex transform and interpolation)
 * and of the four-term dot products; the exact accumulation is below 8 ulp, doubled for headroom.
 */
const shaderErrorScale = 16 * 2 ** -24;

/**
 * Light assignment with view clusters (the `cpu-clusters` profile): binds every light to a 16 x 9 x 24 cluster grid
 * of the view and packs per-cluster index lists, or falls back to list mode where clusters do not pay off.
 * Renderers use it only for environments passed to {@link enableClusteredSpatialLights}, so applications that never
 * call it do not bundle the binning.
 */
export class ClusteredSpatialLightAssignment extends SpatialLightAssignment {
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
  public override assign(camera: Camera3D, lights: readonly PointLight3D[], mode: SpatialLightAssignmentMode = 'auto'): void {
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

    const length = spatialLightInputHeader + this._inputCount * 8;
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

  protected override _grow(capacity: number): void {
    super._grow(capacity);
    this._centers = new Float64Array(capacity * 4);
    this._boxes = new Int32Array(capacity * 6);
    this._order = new Uint32Array(capacity);
    this._orderScratch = new Uint32Array(capacity);
    this._priorities = new Float64Array(capacity);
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
}

/**
 * @internal Lets renderers assign the environment's point lights to view clusters and admits up to `capacity` point
 * lights. Used by tests and qualification fixtures; the public environment keeps its eight-light limit until
 * clustered lights become public API.
 */
export const enableClusteredSpatialLights = (environment: SpatialEnvironment, capacity = spatialLightAssignmentCapacity): void => {
  environment._lightAssignment = ClusteredSpatialLightAssignment;
  environment._pointLightLimit = capacity;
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
