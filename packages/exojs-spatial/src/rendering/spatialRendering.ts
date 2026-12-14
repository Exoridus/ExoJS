import { type RenderTarget, type RenderTexture, Texture } from '@codexo/exojs';
import { WebGl2Backend, type WebGpuBackend } from '@codexo/exojs/renderer-sdk';

import type { InstancedMesh3D } from '#InstancedMesh3D';
import type { SpatialEnvironment } from '#SpatialEnvironment';
import type { SpatialRenderNode3D } from '#SpatialRenderNode3D';
import type { SpatialRenderView, SpatialTextureBindingSet } from '#spatialTypes';

export const sceneUniformFloats = 132;
export const sceneUniformBytes = sceneUniformFloats * 4;
export const instanceFloats = 24;
export const instanceBytes = instanceFloats * 4;
export const instancesPerRow = 64;
export const instanceTextureWidth = instancesPerRow * 6;

export interface SpatialFrameMetrics {
  drawCalls: number;
  clearDrawCalls: number;
  geometryUploadedBytes: number;
  weightedExecution: 'disabled' | 'sorted-fallback' | 'mrt' | 'two-pass';
  shadowDrawCalls: number;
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
  gpuMemoryBytes: number;
  /** Live native material shader identities; excludes fixed clear/composition helpers. Not reset per frame. */
  cachedShaders: number;
  /** Live WebGPU material pipeline variants; WebGL2 uses cachedShaders programs. Not reset per frame. */
  cachedPipelines: number;
  transparencyFallback: 'none' | 'mixed-modes' | 'no-sampled-depth' | 'unsupported-float-target' | 'custom-shader';
}

export type DrawMode = 'opaque' | 'transparent' | 'shadow' | 'wboit';
export const drawModeIndex: Readonly<Record<DrawMode, number>> = { opaque: 0, transparent: 1, wboit: 2, shadow: 3 };

/** Retained CPU selections; world records remain owned by the instance population. */
export class PreparedLayer {
  public mainOrder = new Uint32Array(0);
  public shadowOrder = new Uint32Array(0);
  public mainCount = 0;
  public shadowCount = 0;
  public mainVersion = 0;
  public shadowVersion = 0;
  public validatedDataVersion = -1;
  public validatedTextureCount = -1;
  /** Handedness runs as flat [first, count, reflected] triples, reused while order and data are unchanged. */
  public readonly mainRuns: number[] = [];
  public readonly shadowRuns: number[] = [];
  public readonly runVersions = new Float64Array([-1, -1, -1, -1]);
  public textures: SpatialTextureBindingSet;
  public release: (() => void) | null = null;

  public constructor(
    public readonly source: InstancedMesh3D,
    textures: SpatialTextureBindingSet,
  ) {
    this.textures = textures;
  }

  public capture(shadow: boolean): void {
    const source = this.source;
    const count = source.visibleCount;
    let target = shadow ? this.shadowOrder : this.mainOrder;
    let changed = count !== (shadow ? this.shadowCount : this.mainCount);

    if (target.length < count) {
      target = new Uint32Array(Math.max(count, target.length * 2, 64));

      if (shadow) {
        this.shadowOrder = target;
      } else {
        this.mainOrder = target;
      }

      changed = true;
    }

    const order = source.orderIndices;

    for (let index = 0; index < count; index++) {
      if (target[index] !== order[index]) {
        changed = true;
        target[index] = order[index]!;
      }
    }

    if (shadow) {
      this.shadowCount = count;

      if (changed) {
        this.shadowVersion++;
      }
    } else {
      this.mainCount = count;

      if (changed) {
        this.mainVersion++;
      }
    }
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
  readonly target: RenderTexture;
  readonly layers: readonly PreparedLayer[];
  readonly procedural: readonly SpatialRenderNode3D[];
  readonly environment: SpatialEnvironment;
  readonly opaque: readonly SpatialDrawRun[];
  readonly transparent: readonly SpatialDrawRun[];
  readonly wboit: readonly SpatialDrawRun[];
  readonly shadow: readonly SpatialDrawRun[];
  readonly uniforms: Float32Array;
  readonly clear: Float32Array | null;
  readonly viewport: { x: number; y: number; width: number; height: number };
  readonly shadowMapSize: number;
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

  if (mode === 'shadow') {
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
