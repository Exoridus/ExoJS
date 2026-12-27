import type { WebGl2Backend, WebGpuBackend } from '@codexo/exojs/renderer-sdk';
import type { DepthTexture, RenderTarget, RenderTexture } from '@codexo/exojs/rendering';

import type { Camera3D } from './Camera3D';
import { Node3D } from './Node3D';
import type { SpatialEnvironment } from './SpatialEnvironment';

/** Borrowed resources valid only for the duration of a native spatial draw. */
export interface SpatialDrawContext {
  readonly backend: WebGl2Backend | WebGpuBackend;
  readonly camera: Camera3D;
  readonly environment: SpatialEnvironment;
  readonly target: RenderTarget;
  readonly sceneDepth: DepthTexture | null;
  /** Resolved scene before weighted composition, borrowed only while writing a different target. */
  readonly sceneColor: RenderTexture | null;
  readonly weighted: boolean;
  readonly viewport: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
}

/**
 * Optional procedural spatial node recorded inside the native renderer's passes.
 * The node owns its simulation/draw resources; the renderer owns targets, depth and composition.
 * Weighted nodes share accumulation with native geometry. Additive nodes use the existing depth attachment.
 */
export abstract class SpatialRenderNode3D extends Node3D {
  public abstract readonly transparency: 'additive' | 'weighted';

  /** Submit camera-independent work before any view render pass begins. May be called by multiple views. */
  public abstract prepareSpatial(backend: WebGl2Backend | WebGpuBackend): void;

  /** Record drawing only. Do not clear, submit, replace the target or retain borrowed pass resources. */
  public abstract drawSpatial(context: SpatialDrawContext): void;
}
