import type { CameraBehavior, CameraBehaviorApply } from './CameraBehavior';

/** Keep the selected world coordinates at their incoming values. */
export class CameraAxisLock implements CameraBehavior {
  public readonly phase = 'constraint';
  public readonly create: () => CameraBehaviorApply;

  public constructor(axis: 'x' | 'y' | 'both') {
    const apply: CameraBehaviorApply = (pose, { base }) => {
      if (axis !== 'y') {
        pose.x = base.x;
      }

      if (axis !== 'x') {
        pose.y = base.y;
      }
    };

    this.create = () => apply;
    Object.freeze(this);
  }
}
