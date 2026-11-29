import type { SceneNode } from '#core/SceneNode';
import type { PointLike } from '#math/PointLike';

/** Write a position in world units and return `true`, or return `false` when unavailable. */
export type CameraTargetProvider = (out: PointLike) => boolean;

/** A node origin, live world position, or custom position provider. */
export type CameraTargetSource = SceneNode | Readonly<PointLike> | CameraTargetProvider;

/** A member of a {@link CameraTargetGroup}. */
export interface CameraTargetEntry {
  readonly target: CameraTargetSource;
  /** Relative influence on the group center. Defaults to `1`. Zero excludes the member. */
  readonly weight?: number;
}

/** A weighted group of world-space camera targets. */
export interface CameraTargetGroup {
  readonly targets: readonly CameraTargetEntry[];
}

/** Source for a {@link CameraRig}'s target position. */
export type CameraTarget = CameraTargetSource | CameraTargetGroup;

/** Helpers for composing camera targets. */
export const CameraTargets = {
  /** Track the weighted center of the currently available members. */
  group(targets: readonly CameraTargetEntry[]): CameraTargetGroup {
    return Object.freeze({ targets: Object.freeze(targets.map(entry => Object.freeze({ ...entry }))) });
  },
} as const;
