import type { CameraBehavior, CameraBehaviorApply } from './CameraBehavior';

/** Add a transient world-space offset to the rendered pose. Keep the callback stateless to share its rig safely. */
export class CameraEffect implements CameraBehavior {
  public readonly phase = 'effect';
  public readonly create: () => CameraBehaviorApply;

  public constructor(apply: CameraBehaviorApply) {
    this.create = () => apply;
    Object.freeze(this);
  }
}
