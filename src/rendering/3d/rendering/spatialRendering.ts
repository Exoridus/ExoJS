import type { SpatialEnvironment } from '#lighting/3d/SpatialEnvironment';
import type { SpatialLightAssignment } from '#lighting/3d/SpatialLightAssignment';
import type { Frustum } from '#math/Frustum';
import type { Camera3D } from '#rendering/3d/Camera3D';
import type { InstancedMesh3D } from '#rendering/3d/InstancedMesh3D';
import type { SpatialIlluminationCapture } from '#rendering/3d/SpatialIllumination';
import type { SpatialRenderNode3D } from '#rendering/3d/SpatialRenderNode3D';
import type { SpatialRenderView, SpatialTextureBindingSet } from '#rendering/3d/spatialTypes';
import type { RenderTarget } from '#rendering/RenderTarget';
import type { RenderTexture } from '#rendering/texture/RenderTexture';
import { Texture } from '#rendering/texture/Texture';
import { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';
import type { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';

import { packPlanes } from './InstanceBoundsTree';
import type { SceneColorPass } from './sceneColor';
import type { SpatialOcclusion } from './SpatialOcclusion';

export const sceneUniformFloats = 132;
export const sceneUniformBytes = sceneUniformFloats * 4;
export const instanceFloats = 24;
export const instanceBytes = instanceFloats * 4;
export const instancesPerRow = 64;
export const instanceTextureWidth = instancesPerRow * 6;

/** Reports draw calls, intermediate scene passes and geometry uploads for a rendered spatial frame. */
export interface SpatialFrameMetrics {
  drawCalls: number;
  clearDrawCalls: number;
  /** Immutable viewport snapshots, including color-only fallback views. */
  sceneColorPasses: number;
  sceneColorWithoutDepth: number;
  geometryUploadedBytes: number;
  weightedExecution: 'disabled' | 'sorted-fallback' | 'mrt' | 'two-pass';
  shadowDrawCalls: number;
  illuminationCaptureDrawCalls: number;
  opaqueDrawCalls: number;
  transparentDrawCalls: number;
  wboitCompositeDraws: number;
  visibleInstances: number;
  culledInstances: number;
  sortedInstances: number;
  instanceUploadedBytes: number;
  orderUploadedBytes: number;
  uniformUploadedBytes: number;
  textureUploadedBytes: number;
  /** Uploads issued by procedural node preparation/drawing; external simulation uploads stay in backend stats. */
  proceduralUploadedBytes: number;
  totalUploadedBytes: number;
  dirtyUploadRanges: number;
  visibilityCacheHits: number;
  shadowCacheHits: number;
  gpuVisibilityDispatches: number;
  gpuVisibilityInstances: number;
  gpuIndirectDrawCalls: number;
  gpuVisibilityUploadedBytes: number;
  /** CPU counts exclude populations whose visible count remains on the GPU. */
  visibilityCounts: 'cpu' | 'gpu-pending';
  gpuMemoryBytes: number;
  /** Live native material shader identities; excludes fixed clear/composition helpers. Not reset per frame. */
  cachedShaders: number;
  /** Live WebGPU material pipeline variants; WebGL2 uses cachedShaders programs. Not reset per frame. */
  cachedPipelines: number;
  transparencyFallback: 'none' | 'mixed-modes' | 'no-sampled-depth' | 'unsupported-float-target' | 'custom-shader';
  /**
   * Cluster-light pairs dropped this frame because a view cluster exceeded 256 point lights. A full cluster keeps its
   * highest intensity * radius^2 lights, ties by lower index; a nonzero value means some surfaces miss light
   * contributions. The renderer also logs a warning when overflow starts.
   */
  lightAssignmentOverflow: number;
  /** View clusters that exceeded the per-cluster light bound this frame, summed over views. */
  lightAssignmentOverflowClusters: number;
  /** Point lights reaching at least one view cluster, summed over views. */
  assignedLights: number;
  /** Stored cluster-light pairs, summed over views. */
  clusterLightPairs: number;
  /** Largest light count stored in one cluster of any view this frame (at most 256). */
  maxLightsPerCluster: number;
  /** View clusters storing at least one light, summed over views (3456 clusters per view). */
  occupiedClusters: number;
  /** CPU milliseconds spent binning and packing point lights this frame, including unchanged-input checks. */
  lightAssignmentCpuMs: number;
  /** Light assignment texture bytes uploaded this frame; also counted in textureUploadedBytes. */
  lightAssignmentUploadedBytes: number;
  /**
   * Views using the full light list this frame, including fixed mode. They store no cluster pairs and never overflow.
   */
  lightAssignmentListViews: number;
}

export type DrawMode = 'opaque' | 'transparent' | 'shadow' | 'wboit' | 'capture';
export const drawModeIndex: Readonly<Record<DrawMode, number>> = { opaque: 0, transparent: 1, wboit: 2, shadow: 3, capture: 0 };

let nextSelectionVersion = 0;

class VisibilitySelection {
  public order = new Uint32Array(0);
  public count = 0;
  public version = ++nextSelectionVersion;
  private readonly _planes = new Float64Array(24);
  private _dataVersion = -1;
  private _occlusionVersion = 0;
  private _cameraVersion = -1;
  private _visible = false;
  private _cull = false;
  private _sorted = false;

  public prepare(
    source: InstancedMesh3D,
    camera: Camera3D,
    shadow: boolean,
    frustum: Frustum | null,
    occlusion: SpatialOcclusion | null,
  ): boolean {
    const records = source.dataVersion;
    const cull = source.frustumCulling && frustum !== null;
    const sorted = source.transparencyMode === 'sorted';
    // Without culling or sorting, transforms cannot change the active slot stream.
    const membershipOnly = !cull && !shadow && !sorted;
    const dataVersion = membershipOnly ? source.membershipVersion : records;
    const cameraVersion = !shadow && !membershipOnly ? camera.version : 0;
    const visible = source.worldVisible && !source.geometry.destroyed && !source.material.destroyed;
    const occlusionVersion = occlusion === null ? 0 : occlusion._version;
    let unchanged =
      this._dataVersion === dataVersion &&
      this._cameraVersion === cameraVersion &&
      this._occlusionVersion === occlusionVersion &&
      this._visible === visible &&
      this._cull === cull &&
      this._sorted === sorted;

    if (cull) {
      unchanged = !packPlanes(this._planes, frustum) && unchanged;
    }

    if (unchanged) {
      return false;
    }

    const count = source._prepareVisibility(camera, shadow, frustum, occlusion);
    this._updateOrder(source.orderIndices, count);
    this._dataVersion = dataVersion;
    this._occlusionVersion = occlusionVersion;
    this._cameraVersion = cameraVersion;
    this._visible = visible;
    this._cull = cull;
    this._sorted = sorted;

    return true;
  }

  private _updateOrder(order: Uint32Array, count: number): void {
    let changed = count !== this.count;

    if (this.order.length < count) {
      this.order = new Uint32Array(Math.max(count, this.order.length * 2, 64));
      changed = true;
    }

    for (let index = 0; index < count; index++) {
      if (this.order[index] !== order[index]) {
        this.order[index] = order[index]!;
        changed = true;
      }
    }

    if (changed) {
      this.version = ++nextSelectionVersion;
    }

    this.count = count;
  }
}

/** Retained CPU selections; world records remain owned by the instance population. */
export class PreparedLayer {
  public retained = false;
  public mainOrder = new Uint32Array(0);
  public shadowOrder = new Uint32Array(0);
  public mainCount = 0;
  public shadowCount = 0;
  public mainVersion = 0;
  public shadowVersion = 0;
  public occluderCount = 0;
  public gpuMain = false;
  public gpuShadow = false;
  public validatedDataVersion = -1;
  public validatedTextureCount = -1;
  /** Handedness runs as flat [first, count, reflected] triples, reused while order and winding are unchanged. */
  public readonly mainRuns: number[] = [];
  public readonly shadowRuns: number[] = [];
  public readonly runVersions = new Float64Array([-1, -1, -1, -1]);
  public textures: SpatialTextureBindingSet;
  public release: (() => void) | null = null;
  private readonly _mainSelections = new WeakMap<Camera3D, VisibilitySelection>();
  private readonly _shadowSelection = new VisibilitySelection();

  public constructor(
    public readonly source: InstancedMesh3D,
    textures: SpatialTextureBindingSet,
  ) {
    this.textures = textures;
  }

  /** Returns false when an unchanged selection is reused without scanning instances. */
  public prepare(camera: Camera3D, shadow: boolean, frustum: Frustum | null, occlusion: SpatialOcclusion | null = null): boolean {
    let selection = shadow ? this._shadowSelection : this._mainSelections.get(camera);

    if (selection === undefined) {
      selection = new VisibilitySelection();
      this._mainSelections.set(camera, selection);
    }

    const changed = selection.prepare(this.source, camera, shadow, frustum, occlusion);

    if (shadow) {
      this.shadowOrder = selection.order;
      this.shadowCount = selection.count;
      this.shadowVersion = selection.version;
    } else {
      this.mainOrder = selection.order;
      this.mainCount = selection.count;
      this.mainVersion = selection.version;
    }

    return changed;
  }
}

export interface SpatialDrawRun {
  layer: PreparedLayer;
  first: number;
  count: number;
  reflected: boolean;
}

export interface SpatialFrame {
  readonly view: SpatialRenderView;
  readonly illumination: SpatialIlluminationCapture | null;
  readonly target: RenderTexture;
  readonly layers: readonly PreparedLayer[];
  readonly procedural: readonly SpatialRenderNode3D[];
  readonly proceduralWeighted: boolean;
  readonly environment: SpatialEnvironment;
  readonly sceneColor: SceneColorPass | null;
  readonly transmission: readonly SpatialDrawRun[];
  readonly opaque: readonly SpatialDrawRun[];
  readonly transparent: readonly SpatialDrawRun[];
  readonly wboit: readonly SpatialDrawRun[];
  readonly shadow: readonly SpatialDrawRun[];
  readonly uniforms: Float32Array;
  readonly clear: Float32Array | null;
  readonly viewport: { x: number; y: number; width: number; height: number };
  readonly shadowMapSize: number;
  readonly occlusion?: SpatialOcclusion | null;
  readonly mainFrustum: Frustum;
  readonly shadowFrustum: Frustum;
  readonly renderShadow: boolean;
  readonly lights: SpatialLightAssignment;
}

/** Match Core's resolved sample association; numeric/opt-out straight textures stay straight. */
export const samplingMasks = (backend: WebGl2Backend | WebGpuBackend, textures: SpatialTextureBindingSet, out: Uint32Array): void => {
  let premultiply = 0;
  let straight = 0;
  let opaque = 0;
  let flipY = 0;

  for (let slot = 0; slot < textures.textures.length; slot++) {
    const texture = textures.textures[slot]!;
    const forceOpaque = backend.shouldForceOpaqueTextureSample(texture);

    // Core WebGPU targets already have top-left storage; authored Texture flips remain explicit.
    if (texture.flipY && (backend instanceof WebGl2Backend || texture instanceof Texture)) {
      flipY |= 1 << slot;
    }

    const associate = !forceOpaque && backend.shouldPremultiplyTextureSample(texture);

    if (forceOpaque) {
      opaque |= 1 << slot;
    }

    if (associate) {
      premultiply |= 1 << slot;
    }

    if (!associate && texture instanceof Texture && texture.alphaMode !== 'premultiplied' && !texture.premultiplyAlpha) {
      straight |= 1 << slot;
    }
  }

  out[0] = premultiply;
  out[1] = straight;
  out[2] = opaque;
  out[3] = flipY;
};

export const defaultTextureBindings: SpatialTextureBindingSet = Object.freeze({ textures: Object.freeze([]) });

export const accountDraw = (metrics: SpatialFrameMetrics, mode: DrawMode): void => {
  metrics.drawCalls++;

  if (mode === 'capture') {
    metrics.illuminationCaptureDrawCalls++;
  } else if (mode === 'shadow') {
    metrics.shadowDrawCalls++;
  } else if (mode === 'opaque') {
    metrics.opaqueDrawCalls++;
  } else {
    metrics.transparentDrawCalls++;
  }
};

/** @internal Procedural draw dispatch shares the native target and weighted accumulation. */
export const drawSpatialNodes = (
  frame: SpatialFrame,
  backend: WebGl2Backend | WebGpuBackend,
  target: RenderTarget,
  weighted: boolean,
  metrics: SpatialFrameMetrics,
): void => {
  for (const node of frame.procedural) {
    if ((node.transparency === 'weighted') !== weighted || node.destroyed || !node.worldVisible) {
      continue;
    }

    const draws = backend.stats.drawCalls;
    const uploads = backend.stats.bufferUploadBytes + backend.stats.textureUploadBytes;
    node.drawSpatial({
      backend,
      camera: frame.view.camera,
      environment: frame.environment,
      target,
      sceneDepth: weighted ? frame.target.depthTexture : null,
      sceneColor: weighted ? frame.target : null,
      weighted,
      viewport: frame.viewport,
    });
    const emitted = backend.stats.drawCalls - draws;
    metrics.drawCalls += emitted;
    metrics.transparentDrawCalls += emitted;
    metrics.proceduralUploadedBytes += backend.stats.bufferUploadBytes + backend.stats.textureUploadBytes - uploads;
  }
};
