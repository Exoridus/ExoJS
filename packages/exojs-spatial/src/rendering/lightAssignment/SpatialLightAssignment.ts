import type { Camera3D } from '#Camera3D';
import type { PointLight3D } from '#PointLight3D';

/** Most point lights one assignment packs; the light records then fill four texture rows. */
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
/** Camera and mode inputs ahead of the eight inputs per light in the change-detection record. */
export const spatialLightInputHeader = 36;
const inputHeader = spatialLightInputHeader;

/**
 * Renderer-internal light records for one rendered view, packed into one RGBA32UI texture image shared by both
 * backends. This list-only assignment makes every fragment evaluate every light record (list mode); the optional
 * ClusteredSpatialLightAssignment adds view-cluster lists on top of the same image. Every built-in consumer (forward
 * materials, illumination capture and later volumetric passes) reads the same image; producers publish plain point
 * lights.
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

  /** Pack the light records for a synchronized camera; unchanged camera and light inputs keep the previous image. */
  public assign(camera: Camera3D, lights: readonly PointLight3D[], mode: SpatialLightAssignmentMode = 'auto'): void {
    if (this._captureInputs(camera, lights, mode)) {
      this._packList(camera, lights, 0, 0);
    }
  }

  /** Grows per-light scratch for `capacity` lights; subclasses that keep more per light extend it. */
  protected _grow(capacity: number): void {
    this._inputs = new Float64Array(inputHeader + capacity * 8);
  }

  protected _packList(camera: Camera3D, lights: readonly PointLight3D[], assigned: number, candidates: number): void {
    const indexTexel = spatialLightRecordTexel + lights.length * 2;
    this.recordsOnly = false;
    this.texels = indexTexel;
    this._reserve();
    this._packParameters(camera.viewMatrix.elements, 0, 0, camera.projection === 'perspective', indexTexel);
    this.data[6] = this.data[6]! | 2;
    this._packRecords(lights);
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

  protected _packRecords(lights: readonly PointLight3D[]): void {
    // Change detection already captured the records in texture order, in double precision.
    for (let word = 0; word < lights.length * 8; word++) {
      this._floats[spatialLightRecordTexel * 4 + word] = this._inputs[inputHeader + word]!;
    }
  }

  protected _captureInputs(camera: Camera3D, lights: readonly PointLight3D[], mode: SpatialLightAssignmentMode): boolean {
    const count = lights.length;

    if (this._inputs.length < inputHeader + count * 8) {
      this._grow(Math.max(count, ((this._inputs.length - inputHeader) / 8) * 2, 8));
      this._inputCount = -1;
    }

    const inputs = this._inputs;
    const view = camera.viewMatrix.elements;
    const projection = camera.projectionMatrix.elements;
    let changed = Number(this._inputCount !== count);
    this._inputCount = count;

    for (let index = 0; index < 16; index++) {
      changed += swap(inputs, index, view[index]!);
      changed += swap(inputs, 16 + index, projection[index]!);
    }

    changed += swap(inputs, 32, camera.projection === 'perspective' ? 1 : 0);
    changed += swap(inputs, 33, camera.near);
    changed += swap(inputs, 34, camera.far);
    changed += swap(inputs, 35, modeCodes[mode]);

    let appearance = 0;

    for (let index = 0; index < count; index++) {
      const light = lights[index]!;
      const offset = inputHeader + index * 8;
      changed += swap(inputs, offset, light.position.x);
      changed += swap(inputs, offset + 1, light.position.y);
      changed += swap(inputs, offset + 2, light.position.z);
      changed += swap(inputs, offset + 3, light.radius);
      appearance += swap(inputs, offset + 4, light.color[0]);
      appearance += swap(inputs, offset + 5, light.color[1]);
      appearance += swap(inputs, offset + 6, light.color[2]);
      appearance += swap(inputs, offset + 7, light.intensity);
    }

    // With overflow, intensity changes can reorder *every* cluster.
    if (changed + appearance > 0) {
      this.recordsOnly = !changed && !this.listMode && !this.overflow;
    }

    return changed + appearance > 0;
  }

  protected _reserve(): void {
    if (this.data.length >= this.texels * 4) {
      return;
    }

    this.data = new Uint32Array(Math.max(this.rows * spatialLightTextureWidth * 4, this.data.length * 2));
    this._floats = new Float32Array(this.data.buffer, this.data.byteOffset, this.data.length);
  }
}

// Sum change indicators so that every field is captured even after the first difference.
const swap = (values: Float64Array, index: number, value: number): number => {
  if (values[index] === value) {
    return 0;
  }

  values[index] = value;

  return 1;
};
