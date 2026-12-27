import type { Camera3D } from '#Camera3D';
import type { PointLight3D } from '#PointLight3D';
import type { PunctualLight3D } from '#PunctualLight3D';

export type SpatialLight = PointLight3D | PunctualLight3D;

/** Most lights one assignment packs. */
export const spatialLightAssignmentCapacity = 4096;
/**
 * How a view assigns point lights: `auto` lets a clustered assignment choose between cluster lists and the full
 * list; `clusters` and `list` force one mode (tests and qualification arms). Unshared and linear disable reuse in auto and forced clusters respectively.
 */
export type SpatialLightAssignmentMode = 'auto' | 'clusters' | 'list' | 'unshared' | 'linear';
const modeCodes: Readonly<Record<SpatialLightAssignmentMode, number>> = { auto: 0, clusters: 1, list: 2, unshared: 3, linear: 4 };
/** RGBA32UI texels per row of the light assignment texture; within the WebGL2 minimum texture size. */
export const spatialLightTextureWidth = 2048;
/** First texel of the light records; the parameter and cluster header texels precede it. */
export const spatialLightRecordTexel = 2 * spatialLightTextureWidth;
/** Camera and mode inputs ahead of the light inputs in the change-detection record. */
export const spatialLightInputHeader = 36;
const inputHeader = spatialLightInputHeader;
export const spatialLightInputStride = 14;

/**
 * Renderer-internal light records for one rendered view, packed into one RGBA32UI texture image shared by both
 * backends. This list-only assignment makes every fragment evaluate every light record (list mode); the optional
 * ClusteredSpatialLightAssignment adds view-cluster lists on top of the same image. Every built-in consumer (forward
 * materials, illumination capture and later volumetric passes) reads the same image; producers publish point or
 * node-bound punctual lights.
 *
 * Layout in texels (row-major, {@link spatialLightTextureWidth} wide):
 * - 0: view-space depth row (f32 x4); depth = -(row.xyz . world + row.w);
 * - 1: slice scale (f32), slice bias (f32), flags (1: logarithmic slicing, 2: list mode), first index texel;
 * - 2 + cluster: index-list offset and light count of a cluster, cluster = (slice * 9 + tileY) * 16 + tileX;
 * - {@link spatialLightRecordTexel} + 2 * light: position and radius, then linear color and intensity (f32 x4 each);
 * - first index texel onwards: light indices, four per texel;
 * - after the indices, two additional texels per punctual light: emission direction and range (0 for unlimited),
 *   then kind, inverse squared-chord width and inner squared-chord threshold. A negative radius in the base
 *   record addresses this pair by its absolute texel index. Plain point lights retain their original two texels.
 *
 * One texture keeps the fragment stage within the 16 sampled textures both backends guarantee.
 */
export class SpatialLightAssignment {
  /** Texture image; only the first {@link rows} rows are meaningful. Reallocated only when it grows. */
  public data = new Uint32Array(spatialLightRecordTexel * 4);

  public get rows(): number {
    return Math.ceil(this.texels / spatialLightTextureWidth);
  }

  public texels = 0;
  /** Only record texels can differ from the immediately preceding clustered version. */
  public recordsOnly = false;
  /** Changes whenever {@link data} content changes. */
  public version = 0;
  /** Cluster-light pairs dropped by the per-cluster bound in the current assignment. */
  public overflow = 0;
  /** Clusters whose candidate lights exceeded the per-cluster bound. */
  public overflowClusters = 0;
  /** Lights reaching at least one cluster of the view; zero without clusters. */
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
  public listMode = true;
  /** Cluster-light pairs before the per-cluster bound; decides list mode in `auto`. Zero without clusters. */
  public candidatePairs = 0;
  protected _floats = new Float32Array(this.data.buffer, this.data.byteOffset, this.data.length);
  protected _inputs = new Float64Array(inputHeader);
  protected _inputCount = -1;
  protected _punctualTexels = 0;

  /** Pack the light records for a synchronized camera; unchanged camera and light inputs keep the previous image. */
  public assign(camera: Camera3D, lights: readonly SpatialLight[], mode: SpatialLightAssignmentMode = 'auto'): void {
    if (this._captureInputs(camera, lights, mode)) {
      this._packList(camera, lights, 0, 0);
    }
  }

  /** Grows per-light scratch for `capacity` lights; subclasses that keep more per light extend it. */
  protected _grow(capacity: number): void {
    this._inputs = new Float64Array(inputHeader + capacity * spatialLightInputStride);
  }

  protected _packList(camera: Camera3D, lights: readonly SpatialLight[], assigned: number, candidates: number): void {
    const indexTexel = spatialLightRecordTexel + lights.length * 2;
    this.recordsOnly = false;
    this.texels = indexTexel + this._punctualTexels;
    this._reserve();
    this._packParameters(camera.viewMatrix.elements, 0, 0, camera.projection === 'perspective', indexTexel);
    this.data[6] = this.data[6]! | 2;
    this._packRecords(lights, indexTexel);
    this.overflow = this.overflowClusters = this.pairs = this.maxPerCluster = this.occupiedClusters = 0;
    this.assignedLights = assigned;
    this.candidatePairs = candidates;
    this.listMode = true;
    this.version++;
  }

  protected _packParameters(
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

  protected _packRecords(lights: readonly SpatialLight[], extraTexel: number): void {
    const floats = this._floats;

    for (let index = 0; index < lights.length; index++) {
      const light = lights[index]!;
      const offset = (spatialLightRecordTexel + index * 2) * 4;
      const position = light.position;
      floats[offset] = position.x;
      floats[offset + 1] = position.y;
      floats[offset + 2] = position.z;

      if ('_capture' in light) {
        floats[offset + 3] = -extraTexel;
        light._pack(floats, extraTexel * 4);
        extraTexel += 2;
      } else {
        floats[offset + 3] = light.radius;
      }

      floats[offset + 4] = light.color[0];
      floats[offset + 5] = light.color[1];
      floats[offset + 6] = light.color[2];
      floats[offset + 7] = light.intensity;
    }
  }

  protected _captureInputs(camera: Camera3D, lights: readonly SpatialLight[], mode: SpatialLightAssignmentMode): boolean {
    const count = lights.length;

    if (this._inputs.length < inputHeader + count * spatialLightInputStride) {
      this._grow(Math.max(count, ((this._inputs.length - inputHeader) / spatialLightInputStride) * 2, 8));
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

    return this._captureLights(lights, changed);
  }

  private _captureLights(lights: readonly SpatialLight[], changed: boolean): boolean {
    const inputs = this._inputs;
    let appearance = false;

    this._punctualTexels = 0;

    for (let index = 0; index < lights.length; index++) {
      const light = lights[index]!;
      const offset = inputHeader + index * spatialLightInputStride;
      const position = light.position;
      changed = swap(inputs, offset, position.x) || changed;
      changed = swap(inputs, offset + 1, position.y) || changed;
      changed = swap(inputs, offset + 2, position.z) || changed;
      changed = swap(inputs, offset + 3, light.radius) || changed;
      appearance = swap(inputs, offset + 4, light.color[0]) || appearance;
      appearance = swap(inputs, offset + 5, light.color[1]) || appearance;
      appearance = swap(inputs, offset + 6, light.color[2]) || appearance;
      appearance = swap(inputs, offset + 7, light.intensity) || appearance;

      if ('_capture' in light) {
        this._punctualTexels += 2;
        changed = light._capture(inputs, offset + 8) || changed;
      } else {
        changed = swap(inputs, offset + 8, 0) || changed;
      }
    }

    // With overflow, intensity changes can reorder *every* cluster.
    if (changed || appearance) {
      this.recordsOnly = !changed && !this.listMode && !this.overflow;
    }

    return changed || appearance;
  }

  protected _reserve(): void {
    if (this.data.length >= this.texels * 4) {
      return;
    }

    this.data = new Uint32Array(Math.max(this.rows * spatialLightTextureWidth * 4, this.data.length * 2));
    this._floats = new Float32Array(this.data.buffer, this.data.byteOffset, this.data.length);
  }
}

export const swap = (values: Float64Array, index: number, value: number): boolean => {
  if (values[index] === value) {
    return false;
  }

  values[index] = value;

  return true;
};
