import { Rectangle } from '#math/Rectangle';
import type { Geometry } from '#rendering/geometry/Geometry';
import type { RenderBackend } from '#rendering/RenderBackend';
import type { MaskSource, RenderNode } from '#rendering/RenderNode';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { Texture } from '#rendering/texture/Texture';
import { BlendModes, type ColorTextureFormat, TextureFormat } from '#rendering/types';

import { RenderEntryKind } from './renderCommand';
import { type BarrierScope, ClipKind, type GroupScope } from './RenderScope';
import { swapScreenProjection } from './screenProjection';
import { targetTexels } from './targetResolution';

/**
 * One barrier's in-flight state, held on a depth-indexed stack.
 *
 * The clip / rect-clip / mask chain is continuation-passing - each layer wraps
 * the next and the innermost body does the actual work - and written the
 * obvious way that means a fresh closure per layer per barrier per frame, plus
 * the enclosing function's context. On a hundred filtered nodes that was the
 * single largest steady-state allocation left in the effect path.
 *
 * Staging the state here instead lets every body be a static function allocated
 * once. Barriers nest (a filtered node inside a filtered container), hence a
 * stack rather than a single slot; the frames are reused across frames and
 * across barriers, so the stack only ever grows to the deepest nesting the
 * scene reaches.
 */
interface EffectFrame {
  barrier: BarrierScope | null;
  backend: RenderBackend | null;
  playScope: ((scope: GroupScope) => void) | null;
  /** Capture, filtered output or cached texture to composite into the enclosing target. */
  finalTexture: RenderTexture | null;
  opacityApplied: boolean;
  maskApplied: boolean;
  maskTexture: Texture | RenderTexture | null;
  /**
   * Set while resolving a NODE mask into its own target. Narrower than
   * {@link MaskSource}: the texture-backed sources need no render pass, so only
   * a node ever reaches the body that reads this.
   */
  maskSource: RenderNode | null;
}

const createFrame = (): EffectFrame => ({
  barrier: null,
  backend: null,
  playScope: null,
  finalTexture: null,
  opacityApplied: false,
  maskApplied: false,
  maskTexture: null,
  maskSource: null,
});

/** @internal */
export class RenderEffectExecutor {
  private static readonly _frames: EffectFrame[] = [];
  private static _depth = 0;

  /** The frame the currently executing body belongs to. */
  private static _current(): EffectFrame {
    // In range: bodies only run between a push and its matching pop.
    return RenderEffectExecutor._frames[RenderEffectExecutor._depth - 1]!;
  }

  /** Body: play the barrier's child plan. Used by the effect-less and capture paths. */
  private static readonly _playChildPlan = (): void => {
    const frame = RenderEffectExecutor._current();

    if (frame.barrier!.childPlan !== null) {
      frame.playScope!(frame.barrier!.childPlan);
    }
  };

  /** Body: composite the filter chain's output back into the enclosing target. */
  private static readonly _compositeFinalTexture = (): void => {
    const frame = RenderEffectExecutor._current();
    const { barrier, backend, finalTexture } = frame;
    const { left, top, width, height, effect } = barrier!;

    const opacity = frame.opacityApplied ? 1 : (effect.groupOpacity ?? 1);

    if (effect.needsBackdropBlend) {
      backend!.composeWithBackdropBlend(finalTexture!, left, top, width, height, effect.blendMode);
    } else {
      barrier!.node._renderPlanDrawTexture(backend!, finalTexture!, left, top, width, height, effect.blendMode, opacity);
    }
  };

  private static readonly _drawOpacitySource = (): void => {
    const { barrier, backend, finalTexture } = RenderEffectExecutor._current();
    const { left, top, width, height, effect } = barrier!;
    barrier!.node._renderPlanDrawTexture(backend!, finalTexture!, left, top, width, height, BlendModes.Normal, effect.groupOpacity ?? 1);
  };

  /** Apply coverage before sampling the enclosing target for an advanced blend. */
  private static readonly _drawMaskedSource = (): void => {
    const { barrier, backend, finalTexture, maskTexture } = RenderEffectExecutor._current();
    const { left, top, width, height } = barrier!;

    backend!.composeWithAlphaMask(finalTexture!, maskTexture!, left, top, width, height, BlendModes.Normal);
  };

  /** Body: render a node mask's own subtree into the mask target. */
  private static readonly _renderMaskSource = (): void => {
    const frame = RenderEffectExecutor._current();
    const backend = frame.backend!;
    const previous = swapScreenProjection(backend, frame.barrier!.screenProjection);

    try {
      frame.maskSource!.render(backend);
    } finally {
      swapScreenProjection(backend, previous);
    }
  };

  /**
   * The colour format a scratch or cache surface has to carry to stay in the
   * same working representation as what it will be composited back into -
   * the currently bound target's format when that target is itself a
   * {@link RenderTexture}, `Rgba8` for the canvas. Only for surfaces that
   * hold colour; coverage masks stay raw `Rgba8` regardless.
   */
  private static _workingColorFormat(backend: RenderBackend): ColorTextureFormat {
    const target = backend.renderTarget;

    return target instanceof RenderTexture ? target.format : TextureFormat.Rgba8;
  }

  public static play(barrier: BarrierScope, backend: RenderBackend, playScope: (scope: GroupScope) => void): void {
    const depth = RenderEffectExecutor._depth;
    const frame = (RenderEffectExecutor._frames[depth] ??= createFrame());

    frame.barrier = barrier;
    frame.backend = backend;
    frame.playScope = playScope;
    frame.finalTexture = null;
    frame.opacityApplied = false;
    frame.maskApplied = false;
    frame.maskTexture = null;
    frame.maskSource = null;
    RenderEffectExecutor._depth = depth + 1;

    try {
      this._playFramed(barrier, backend, frame);
    } finally {
      RenderEffectExecutor._depth = depth;
      // Drop the references rather than only the depth: a frame outlives the
      // barrier it served, and holding the scope would pin its drawables until
      // the same nesting depth is reached again.
      frame.barrier = null;
      frame.backend = null;
      frame.playScope = null;
      frame.finalTexture = null;
      frame.maskTexture = null;
      frame.maskSource = null;
    }
  }

  private static _playFramed(barrier: BarrierScope, backend: RenderBackend, frame: EffectFrame): void {
    const { node, effect } = barrier;
    const hasFilters = effect.filters.length > 0;
    const needsTextureCache = effect.cacheAsTexture;
    const { left, top, width, height, resolution } = barrier;
    // The one place the two coordinate systems meet. Every TEXTURE is allocated
    // in texels; every capture view, composite and cache bound stays in the
    // logical units the plan built. Rendering the logical view into a larger
    // texture is what supersamples it; drawing it back at the logical size is
    // what resolves it against the surface.
    const texelWidth = targetTexels(width, resolution);
    const texelHeight = targetTexels(height, resolution);

    if (!hasFilters && !needsTextureCache && !effect.needsBackdropBlend && (effect.groupOpacity ?? 1) === 1) {
      this._withClip(node, backend, barrier, this._playChildPlan);

      return;
    }

    if (needsTextureCache && barrier.childPlan === null) {
      const cachedTexture = node._renderPlanGetCacheTexture();

      if (cachedTexture !== null) {
        const replay = barrier.cacheReplay;
        const entry = replay?.entries[0];

        if (replay && entry?.kind === RenderEntryKind.Draw) {
          const drawable = node._renderPlanTextureDrawable(
            cachedTexture,
            left,
            top,
            width,
            height,
            effect.blendMode,
            effect.groupOpacity ?? 1,
          );

          // A reentrant effect can leave the quad configured for another blend.
          entry.command.material = drawable._getOrComputeMaterialKey(backend);
          frame.playScope!(replay);
          // The cache can be resized or destroyed as soon as its draw returns.
          // Resolve the texture binding now while leaving the GPU pass open.
          backend.rendererRegistry.resolve(drawable).flush();
        } else {
          frame.finalTexture = cachedTexture;
          this._compositeWithClip(node, backend, barrier, frame);
        }
      }

      return;
    }

    const colorFormat = this._workingColorFormat(backend);
    const cacheTexture = needsTextureCache ? node._renderPlanEnsureCacheTexture(texelWidth, texelHeight, colorFormat) : null;
    let pooledTexture: RenderTexture | null = null;

    try {
      const sourceTexture =
        needsTextureCache && !hasFilters ? cacheTexture! : backend.acquireRenderTexture(texelWidth, texelHeight, colorFormat);

      if (sourceTexture !== cacheTexture) {
        pooledTexture = sourceTexture;
      }

      node._renderPlanRenderToTexture(backend, sourceTexture, left, top, width, height, this._playChildPlan);

      let finalTexture = sourceTexture;

      if (hasFilters) {
        for (let index = 0; index < effect.filters.length; index++) {
          const isLast = index === effect.filters.length - 1;
          const output = isLast && needsTextureCache ? cacheTexture! : backend.acquireRenderTexture(texelWidth, texelHeight, colorFormat);

          try {
            // In-bounds: index < effect.filters.length.
            effect.filters[index]!.apply(backend, finalTexture, output, resolution);
          } catch (error) {
            if (output !== cacheTexture) {
              backend.releaseRenderTexture(output);
            }

            throw error;
          }

          if (pooledTexture !== null) {
            backend.releaseRenderTexture(pooledTexture);
            pooledTexture = null;
          }

          finalTexture = output;

          if (output !== cacheTexture) {
            pooledTexture = output;
          }
        }
      }

      if (needsTextureCache) {
        node._renderPlanStoreCacheTexture(cacheTexture!, left, top, width, height, resolution);
      }

      frame.finalTexture = finalTexture;
      this._compositeWithClip(node, backend, barrier, frame);
    } finally {
      if (pooledTexture !== null) {
        backend.releaseRenderTexture(pooledTexture);
      }
    }
  }

  private static _compositeWithClip(node: RenderNode, backend: RenderBackend, barrier: BarrierScope, frame: EffectFrame): void {
    if (!barrier.effect.needsBackdropBlend) {
      this._withClip(node, backend, barrier, this._compositeFinalTexture);

      return;
    }

    if ((barrier.effect.groupOpacity ?? 1) === 1) {
      this._withBackdropMask(node, backend, barrier, frame);

      return;
    }

    // A backdrop compositor samples a premultiplied texture. Modulate before
    // entering the mask capture, which can use this node's capture pass itself.
    const source = frame.finalTexture!;
    const output = backend.acquireRenderTexture(source.width, source.height, this._workingColorFormat(backend));

    try {
      node._renderPlanRenderToTexture(backend, output, barrier.left, barrier.top, barrier.width, barrier.height, this._drawOpacitySource);
      frame.finalTexture = output;
      frame.opacityApplied = true;
      this._withBackdropMask(node, backend, barrier, frame);
    } finally {
      frame.finalTexture = source;
      frame.opacityApplied = false;
      backend.releaseRenderTexture(output);
    }
  }

  private static _withBackdropMask(node: RenderNode, backend: RenderBackend, barrier: BarrierScope, frame: EffectFrame): void {
    const mask = barrier.effect.maskSource;

    if (mask === null || mask instanceof Rectangle) {
      this._withClip(node, backend, barrier, this._compositeFinalTexture);

      return;
    }

    // The alpha-mask compositor implements fixed-function blending. Resolve
    // coverage into the source first, then blend against the real destination.
    // Blending while capturing the mask would sample a transparent scratch
    // target and lose the enclosing scene's backdrop.
    const source = frame.finalTexture!;
    const releasePool: RenderTexture[] = [];

    try {
      frame.maskTexture = this._resolveMaskTexture(node, backend, mask, barrier, releasePool);
      const output = backend.acquireRenderTexture(source.width, source.height, this._workingColorFormat(backend));

      releasePool.push(output);
      node._renderPlanRenderToTexture(backend, output, barrier.left, barrier.top, barrier.width, barrier.height, this._drawMaskedSource);
      frame.finalTexture = output;
      frame.maskApplied = true;
      this._withClip(node, backend, barrier, this._compositeFinalTexture);
    } finally {
      frame.finalTexture = source;
      frame.maskTexture = null;
      frame.maskApplied = false;

      for (const texture of releasePool) {
        backend.releaseRenderTexture(texture);
      }
    }
  }

  // Clip wraps the mask block as the outermost effect boundary, so it acts on
  // the final filtered/masked output. Stencil (Geometry) is outermost; the Rect
  // scissor sits between it and the alpha-mask machinery; both compose with any
  // existing mask scissor since scissors/stencil are all restrictive.
  private static _withClip(node: RenderNode, backend: RenderBackend, barrier: BarrierScope, callback: () => void): void {
    if (barrier.effect.clip === ClipKind.Stencil) {
      backend.pushStencilClip(barrier.effect.clipShape as Geometry, node.getGlobalTransform());

      try {
        this._withRectClip(node, backend, barrier, callback);
      } finally {
        backend.popStencilClip();
      }

      return;
    }

    this._withRectClip(node, backend, barrier, callback);
  }

  private static _withRectClip(node: RenderNode, backend: RenderBackend, barrier: BarrierScope, callback: () => void): void {
    if (barrier.effect.clip === ClipKind.Rect) {
      const rect = (barrier.effect.clipShape as Rectangle | null) ?? node.getBounds();

      if (rect.width <= 0 || rect.height <= 0) {
        return;
      }

      backend.pushScissorRect(rect);

      try {
        this._withMask(node, backend, barrier, callback);
      } finally {
        backend.popScissorRect();
      }

      return;
    }

    this._withMask(node, backend, barrier, callback);
  }

  private static _withMask(node: RenderNode, backend: RenderBackend, barrier: BarrierScope, callback: () => void): void {
    const mask = barrier.effect.maskSource;

    if (mask === null || this._current().maskApplied) {
      callback();

      return;
    }

    if (mask instanceof Rectangle) {
      if (mask.width <= 0 || mask.height <= 0) {
        return;
      }

      backend.pushScissorRect(mask);

      try {
        callback();
      } finally {
        backend.popScissorRect();
      }

      return;
    }

    const contentTexture = backend.acquireRenderTexture(
      targetTexels(barrier.width, barrier.resolution),
      targetTexels(barrier.height, barrier.resolution),
      this._workingColorFormat(backend),
    );
    const releasePool: RenderTexture[] = [contentTexture];

    try {
      node._renderPlanRenderToTexture(backend, contentTexture, barrier.left, barrier.top, barrier.width, barrier.height, callback);

      const maskTexture = this._resolveMaskTexture(node, backend, mask, barrier, releasePool);

      backend.composeWithAlphaMask(
        contentTexture,
        maskTexture,
        barrier.left,
        barrier.top,
        barrier.width,
        barrier.height,
        barrier.effect.blendMode,
      );
    } finally {
      for (let i = 0; i < releasePool.length; i++) {
        // In-bounds: i < length.
        backend.releaseRenderTexture(releasePool[i]!);
      }
    }
  }

  private static _resolveMaskTexture(
    node: RenderNode,
    backend: RenderBackend,
    mask: Exclude<MaskSource, Rectangle | null>,
    barrier: BarrierScope,
    releasePool: RenderTexture[],
  ): Texture | RenderTexture {
    if (!(mask instanceof Texture) && !(mask instanceof RenderTexture)) {
      const maskTexture = backend.acquireRenderTexture(
        targetTexels(barrier.width, barrier.resolution),
        targetTexels(barrier.height, barrier.resolution),
      );
      const frame = RenderEffectExecutor._current();
      const previousMask = frame.maskSource;

      releasePool.push(maskTexture);
      frame.maskSource = mask;

      try {
        node._renderPlanRenderToTexture(
          backend,
          maskTexture,
          barrier.left,
          barrier.top,
          barrier.width,
          barrier.height,
          this._renderMaskSource,
        );
      } finally {
        frame.maskSource = previousMask;
      }

      return maskTexture;
    }

    return mask;
  }
}
