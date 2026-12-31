import type { PointLike } from '#math/PointLike';
import type { ReadonlyRectangle } from '#math/Rectangle';

import type { OccluderPlacement } from './OccluderPlacement';
import type { OccluderSink, OccluderSource, OccluderTransmission } from './OccluderSource';
import { PolylineOccluder } from './PolylineOccluder';

/** Tuning for {@link PolygonOccluder}. */
export interface PolygonOccluderOptions {
  /**
   * Whether the last point joins the first. `false` leaves an open polyline,
   * which is what a wall, a fence or a one-sided ledge is. Defaults to `true`.
   */
  readonly closed?: boolean;
  /**
   * Per-crossing RGB multiplier for a thin sheet. Requires exactly two points and an open outline.
   * Applies to hard point and spot visibility in the lightmap. Other lighting paths ignore this sheet.
   * One lightmap accepts at most 64 sheets; more raise a RangeError. Every lit light quad tests every
   * sheet, so the cost grows with sheets times lit pixels.
   */
  readonly transmission?: OccluderTransmission;
  /**
   * Node whose world transform places the outline, making the points local to
   * it. Without one the points are world space.
   *
   * Local means the node's OWN space, scale included. A drawable sized through
   * `width` / `height` carries that size as a scale, so its local space is its
   * texture's pixels and not the size it appears at - points written in the
   * size you see are then multiplied by it a second time, and the outline comes
   * out many times too large. Where the shape you want IS the drawable's,
   * {@link AlphaOccluder} takes it from the drawable itself and this cannot
   * happen.
   */
  readonly node?: OccluderPlacement;
}

/**
 * Shadows from an outline of your own, in world space or local to a node.
 *
 * ```ts
 * lighting.occludeFrom(new PolygonOccluder(trunk, { node: tree }));
 * ```
 *
 * The escape hatch, and the right answer whenever the shadow silhouette is not
 * the drawn one.
 *
 * The points are read once. The node places them, so moving or rotating it
 * moves the shadow with it.
 */
export class PolygonOccluder implements OccluderSource {
  private readonly _polyline: PolylineOccluder;
  private readonly _transmission: OccluderTransmission | undefined;

  public constructor(points: ReadonlyArray<Readonly<PointLike>>, options: PolygonOccluderOptions = {}) {
    const transmission = options.transmission;

    if (transmission !== undefined) {
      if (points.length !== 2 || options.closed === true) {
        throw new RangeError('A transmissive sheet requires two points and an open outline.');
      }

      this._transmission = [transmission[0], transmission[1], transmission[2]];
    }

    const loop = new Float32Array(points.length * 2);

    for (let index = 0; index < points.length; index++) {
      loop[index * 2] = points[index]!.x;
      loop[index * 2 + 1] = points[index]!.y;
    }

    this._polyline = new PolylineOccluder(
      points.length >= 2 ? [loop] : [],
      transmission === undefined && (options.closed ?? true),
      options.node ?? null,
    );
  }

  public collect(bounds: ReadonlyRectangle, out: OccluderSink): void {
    this._polyline.collect(bounds, out, this._transmission);
  }
}
