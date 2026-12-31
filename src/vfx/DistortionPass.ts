import { Color } from '#core/Color';
import { DestroyScope } from '#core/DestroyScope';
import { type ColorTextureFormat, ScaleModes, TextureFormat } from '#rendering/types';
import type { RenderingContext } from '#rendering/RenderingContext';
import type { RenderNode } from '#rendering/RenderNode';
import { RenderPass, type RenderPassOptions } from '#rendering/RenderPass';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { Sprite } from '#rendering/sprite/Sprite';
import { View } from '#rendering/View';

import { isVfxBackendAvailable } from './backendAvailability';
import { DistortionField } from './DistortionField';
import type { GpuField } from './GpuField';
import { RefractionFilter, type RefractionFilterOptions } from './RefractionFilter';

/** One explicit painter-order boundary for shared background refraction. */
export interface DistortionPassOptions extends RenderPassOptions, RefractionFilterOptions {
  /** Capture texels per active-target texel. Default 1; valid range [0.125, 1]. */
  readonly resolution?: number;
  /** Clear color of the captured background. Default transparent black. */
  readonly clear?: Color;
}

interface DistortionTargets {
  readonly resources: DestroyScope;
  readonly capture: RenderTexture;
  readonly output: RenderTexture;
  readonly sprite: Sprite;
  readonly captureOptions: { target: RenderTexture; view: View; clear: Color };
}

/**
 * Capture a borrowed background subtree once, apply all shared distortion once,
 * then composite it into the active target. Render foreground objects afterwards.
 * Existing content outside this subtree is not implicitly captured. Two distinct
 * painter-order boundaries require two passes, even if they borrow the same field.
 *
 * The pass inherits the active target's color format, and each instance owns its
 * reusable capture/output pair. Multiple cameras may borrow one field. Masks and
 * clips within the captured subtree retain their native rendering behavior.
 */
export class DistortionPass extends RenderPass {
  public readonly background: RenderNode;
  public readonly distortion: DistortionField | GpuField;
  public readonly resolution: number;

  private readonly _view: View | undefined;
  private readonly _resources = new DestroyScope();
  private readonly _screenView = this._resources.track(new View(0.5, 0.5, 1, 1));
  private readonly _clear: Color;
  private readonly _filter: RefractionFilter;
  private readonly _renderOptions = { view: this._screenView };
  private _targets: DistortionTargets | null = null;
  private _destroyed = false;
  private _executing = false;

  public constructor(background: RenderNode, distortion: DistortionField | GpuField, options: DistortionPassOptions = {}) {
    super(options);
    const resolution = options.resolution ?? 1;

    if (!Number.isFinite(resolution) || resolution < 0.125 || resolution > 1) {
      throw new RangeError('DistortionPass resolution must be in [0.125, 1].');
    }

    this.background = background;
    this.distortion = distortion;
    this.resolution = resolution;
    this._view = options.view;
    this._clear = options.clear?.clone() ?? Color.transparentBlack.clone();
    this._filter = this._resources.track(
      new RefractionFilter(distortion instanceof DistortionField ? distortion.field : distortion, options),
    );
  }

  /** Borrow the latest refracted camera capture for another explicitly ordered pass. */
  public get texture(): RenderTexture | null {
    return this._targets?.output ?? null;
  }

  /** Allocated capture color bytes; field and optional stencil storage are separate. */
  public get memoryBytes(): number {
    const output = this.texture;

    if (output === null) {
      return 0;
    }

    let bytes = 4;

    if (output.format === TextureFormat.Rgba16F) {
      bytes = 8;
    } else if (output.format === TextureFormat.Rgba32F) {
      bytes = 16;
    }

    return output.width * output.height * bytes * 2;
  }

  public override execute(context: RenderingContext): void {
    if (this._destroyed || this._executing) {
      throw new Error('DistortionPass cannot execute after destruction or reentrantly.');
    }

    if (!isVfxBackendAvailable(context.backend)) {
      return;
    }

    this._executing = true;

    try {
      const backend = context.backend;
      const target = backend.renderTarget;
      const density = target.root ? backend.rootResolution : 1;
      const width = Math.max(1, Math.ceil(target.width * density * this.resolution));
      const height = Math.max(1, Math.ceil(target.height * density * this.resolution));
      const format = target instanceof RenderTexture ? target.format : TextureFormat.Rgba8Srgb;

      if (width > backend.maxTextureSize || height > backend.maxTextureSize) {
        throw new RangeError('DistortionPass capture exceeds this backend texture limit; lower its resolution.');
      }

      const capabilities = backend.getColorFormatCapabilities(format);

      if (!capabilities.renderable || !capabilities.filterable || !capabilities.blendable) {
        throw new Error('DistortionPass requires a renderable, filterable, blendable scene color format.');
      }

      const targets = this._ensureTargets(width, height, format);
      const view = this._view ?? context.view;

      if (this.distortion instanceof DistortionField) {
        this.distortion.render(backend);
      }

      targets.captureOptions.view = view;
      context.renderTo(this.background, targets.captureOptions);
      this._filter.view = view;
      this._filter.apply(backend, targets.capture, targets.output);
      this._screenView.resize(target.width, target.height).setCenter(target.width / 2, target.height / 2);
      targets.sprite.setScale(target.width / width, target.height / height);
      context.render(targets.sprite, this._renderOptions);
    } finally {
      this._executing = false;
    }
  }

  /** Targets resize lazily to the actual active surface on the next execute. */
  public override resize(_width: number, _height: number): void {
    // Domain-space fields do not reset when a camera surface changes.
  }

  public override destroy(): void {
    if (this._destroyed) {
      return;
    }

    if (this._executing) {
      throw new Error('DistortionPass cannot be destroyed during execute.');
    }

    this._destroyed = true;

    try {
      this._resources.destroy();
    } finally {
      this._targets = null;
      super.destroy();
    }
  }

  private _ensureTargets(width: number, height: number, format: ColorTextureFormat): DistortionTargets {
    let targets = this._targets;

    if (targets?.capture.format !== format) {
      this._destroyTargets();
      const resources = this._resources.track(new DestroyScope());
      const capture = resources.track(new RenderTexture(width, height, { format, scaleMode: ScaleModes.Nearest }));
      const output = resources.track(new RenderTexture(width, height, { format, scaleMode: ScaleModes.Linear }));
      targets = {
        resources,
        capture,
        output,
        sprite: resources.track(new Sprite(output)),
        captureOptions: { target: capture, view: this._screenView, clear: this._clear },
      };
      this._targets = targets;
    } else if (targets.output.width !== width || targets.output.height !== height) {
      targets.capture.setSize(width, height);
      targets.output.setSize(width, height);
      targets.sprite.resetTextureFrame();
    }

    return targets;
  }

  private _destroyTargets(): void {
    const targets = this._targets;
    this._targets = null;

    if (targets !== null) {
      this._resources.untrack(targets.resources);
      targets.resources.destroy();
    }
  }
}
