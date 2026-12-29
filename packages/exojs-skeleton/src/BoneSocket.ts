import { Container } from '@codexo/exojs/rendering';

import type { Bone } from './Bone';

/** Options for {@link Skeleton.attach}. */
export interface BoneSocketOptions {
  /** Offset in the bone's space. */
  readonly x?: number;
  readonly y?: number;
  /** Extra rotation in degrees. */
  readonly rotation?: number;
  /** Follow the bone's rotation. Default `true`. */
  readonly inheritRotation?: boolean;
  /** Follow the bone's scale. Default `true`; turn it off for lights, colliders and effects that must keep their size. */
  readonly inheritScale?: boolean;
  /** Draw order among the slots (see {@link Slot.order}); defaults to in front of every slot. */
  readonly zIndex?: number;
}

/**
 * A container that follows a bone's evaluated pose: put sprites, weapons,
 * lights, particle emitters, sensors or any other node inside it. The skeleton
 * moves it during every pose update - after animation, `onPose` handlers and
 * constraints - so its children always sit on the pose that is rendered.
 *
 * Remove the socket from the skeleton or destroy it to detach everything in it;
 * the rest of the skeleton keeps animating.
 */
export class BoneSocket extends Container {
  public offsetX: number;
  public offsetY: number;
  public offsetRotation: number;
  public inheritRotation: boolean;
  public inheritScale: boolean;

  /** @internal */
  public constructor(
    public readonly bone: Bone,
    options: BoneSocketOptions = {},
  ) {
    super();
    this.offsetX = options.x ?? 0;
    this.offsetY = options.y ?? 0;
    this.offsetRotation = options.rotation ?? 0;
    this.inheritRotation = options.inheritRotation ?? true;
    this.inheritScale = options.inheritScale ?? true;
  }
}
