import type { CameraBehavior, CameraBehaviorApply } from './CameraBehavior';
import { requireFinite } from './cameraBehaviorMath';

/** Shift the tracked center by a fixed world-space offset. */
export class CameraOffset implements CameraBehavior {
  public readonly phase = 'framing';
  public readonly create: () => CameraBehaviorApply;

  public constructor(x: number, y: number) {
    requireFinite(x, 'offset x');
    requireFinite(y, 'offset y');

    const apply: CameraBehaviorApply = (pose, { target }) => {
      if (target === null) {
        return;
      }

      pose.x += x;
      pose.y += y;
    };

    this.create = () => apply;
    Object.freeze(this);
  }
}
