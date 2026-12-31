import { Color } from '#core/Color';
import { RenderNode } from '#rendering/RenderNode';
import type { Texture } from '#rendering/texture/Texture';

import type { Lighting } from '#lighting/2d/Lighting';
import { LightRegistration } from './LightRegistration';

/** Options every light shares. Each field is also mutable afterwards. */
export interface LightOptions {
  /**
   * Light colour. Alpha is ignored. Defaults to opaque white. A `Color` passed
   * here is stored, not copied, so mutating it later changes this light.
   */
  readonly color?: Color;
  /** Linear brightness multiplier. Defaults to `1`. */
  readonly intensity?: number;
  /**
   * How soft the shadows this light casts are, in `0..1`. `0` is the hardest
   * edge the renderer can draw and `1` the widest. Defaults to `0.25`.
   *
   * It means a different quantity in each renderer, and the difference is
   * visible in a scene with depth:
   *
   * - `lightmap` reads it as the angle of the WIDEST PENUMBRA. The light
   *   stays a point, and the shadow term is averaged over a band of its
   *   angular shadow row whose width follows the distance behind the wall:
   *   the edge is sharp where the shadow leaves the wall and widens behind it,
   *   reaching the full angle - at most three percent of a full turn - far
   *   from it. That is the penumbra of a source whose size is that angle seen
   *   from the wall. At `0` the edge is hard, smoothed across a pixel.
   * - `radiance` reads it as SOURCE SIZE. The emitter is given a width, and
   *   the penumbra follows from the geometry: it grows with the distance
   *   between the wall and what the shadow falls on.
   *
   * Neither adds a pass, so it is free of extra draws and can differ per
   * light. Under `lightmap` the filter reads every bin under its widest kernel
   * once - 3 to 23 texture fetches per shadowed fragment, which bounds the
   * kernel at ten bins either side - and only where the kernel meets a
   * shadow's edge reads the bins under its actual width again, with a second
   * texel for each bin a silhouette or a corner falls in: 69 at the very most.
   * See {@link LightingOptions.shadowResolution}.
   */
  readonly softness?: number;
  /**
   * Texture the light is shone through, sampled across its own bounding rectangle
   * - a window cross, leaf shade, a stained-glass pattern. Multiplied into the
   * light, so a transparent part of the cookie casts nothing and an opaque
   * white one changes nothing.
   *
   * The rectangle maps onto the texture's full `0..1`, turns with the light and
   * scales with its radius and segment length, so the pattern stays fixed to the lamp rather than
   * to the world. Wrapping is the texture's own business; a cookie meant to end
   * at its edge wants `ClampToEdge`.
   *
   * Read by the `lightmap` renderer. `forward` shades inside the sprite stage,
   * where a texture per light cannot be reached in one draw, and ignores it.
   *
   * Lights sharing a cookie share a draw, so a scene with three distinct
   * cookies costs three draws rather than one - still one draw per texture,
   * never one per light.
   */
  readonly cookie?: Texture;
  /** Whether the light contributes at all. Defaults to `true`. */
  readonly enabled?: boolean;
}

/**
 * Base class for every light: a scene node that emits rather than draws.
 *
 * Being a node is the point. A light parents to whatever carries it - a torch
 * to the player, a headlight to the car - and follows that thing's transform
 * with no per-frame bookkeeping, and every field is an ordinary property, so
 * the engine's tweens animate a light without any lighting-specific animation
 * concept:
 *
 * ```ts
 * player.addChild(torch);
 * app.tweens.create(torch).to({ intensity: 1.6 }, 0.4).play();
 * ```
 *
 * A light draws nothing itself and has no bounds, so it is never culled,
 * batched or captured; what it costs is one row in the lighting system's data
 * for as long as it is registered.
 *
 * A light in a scene registers itself: while it is in an active scene, it
 * joins that scene's lighting system - the only {@link Lighting} in
 * `scene.systems`, or else the only one in `app.systems` - and leaves it when
 * it leaves the scene. That is done by a component every light carries, so it
 * follows the scene's own rules for membership, retention and teardown. With
 * several lighting systems to choose from it joins none on its own; register
 * it with {@link Lighting.add}, which is never undone by scene membership.
 * Destroying a registered light unregisters it.
 */
export abstract class Light extends RenderNode {
  /** Light colour. Mutated in place or replaced; read once per frame. */
  public color: Color;
  /** Linear brightness multiplier. */
  public intensity: number;
  /** How soft this light's shadows are, in `0..1`. See {@link LightOptions.softness}. */
  public softness: number;
  /** Texture the light is shone through, or `null`. See {@link LightOptions.cookie}. */
  public cookie: Texture | null;
  /** When `false`, the light is skipped entirely rather than published as black. */
  public enabled: boolean;

  /** The system this light is registered with, or `null`. @internal */
  public _lighting: Lighting | null = null;
  /** Whether {@link _lighting} was chosen by scene membership rather than by {@link Lighting.add}. @internal */
  public _autoRegistered = false;

  protected constructor(options: LightOptions = {}) {
    super();

    this.color = options.color ?? Color.white.clone();
    this.intensity = options.intensity ?? 1;
    this.softness = options.softness ?? 0.25;
    this.cookie = options.cookie ?? null;
    this.enabled = options.enabled ?? true;
    (this as Light).addComponent(new LightRegistration());
  }

  /**
   * World-space position, taken from the node's own transform - the reason a
   * light is a node at all.
   *
   * Written into `out` to keep the per-frame publish allocation-free.
   */
  public getWorldPosition(out: { x: number; y: number }): void {
    const transform = this.getWorldTransform();

    out.x = transform.x;
    out.y = transform.y;
  }

  /**
   * The light's own axis in world space, as a unit vector written into `out` -
   * the node's world rotation.
   *
   * It is what a cone points along and what a segment runs along, so aiming a
   * light is the same act as rotating whatever carries it. A shape with no
   * direction of its own still has one, and uses it to orient its cookie.
   */
  public getWorldDirection(out: { x: number; y: number }): void {
    // The forward map is `world = [[a, b], [c, d]] * local + (x, y)`, so the
    // local +x axis lands on (a, c) - the axis, before normalisation.
    const transform = this.getWorldTransform();
    const x = transform.a;
    const y = transform.c;
    const length = Math.hypot(x, y);

    if (length === 0) {
      out.x = 1;
      out.y = 0;

      return;
    }

    out.x = x / length;
    out.y = y / length;
  }

  public override destroy(): void {
    this._lighting?.remove(this);
    super.destroy();
  }
}
