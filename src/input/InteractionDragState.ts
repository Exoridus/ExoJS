import type { RenderNode } from '#rendering/RenderNode';

import type { Pointer } from './Pointer';

/** Per-pointer drag admission and capture state. @internal */
export interface InteractionDragState {
  pointerId: number;
  node: RenderNode;
  /** Grab offset in the node's PARENT-LOCAL space, so dragging survives a transformed parent. */
  offsetX: number;
  offsetY: number;
  /**
   * `false` while the press is only a drag candidate - the pointer has not
   * travelled past the drag threshold yet, so no `dragstart` fired, no pointer
   * capture is held, and a release still counts as a tap.
   */
  active: boolean;
  /** Set for the one frame the drag was promoted, so `dragstart` fires exactly once. */
  started: boolean;
  /**
   * Design-space position of the Down that registered this candidate -
   * THIS press cycle's own origin, in the same coordinate space
   * {@link Pointer.maxDistanceFromPress} is measured in. Excursion is
   * tracked here rather than read off the live pointer: two press/release
   * cycles can share one flush, and by the time this candidate's own Move
   * entries are processed, `pointer.maxDistanceFromPress` may already
   * reflect a LATER cycle's excursion instead of this one's.
   */
  pressX: number;
  pressY: number;
  /** Largest distance from `pressX`/`pressY` reached by a Move entry processed for THIS candidate so far - this cycle's own excursion. */
  maxDistance: number;
}
