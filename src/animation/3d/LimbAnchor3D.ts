import { Vector3, type Vector3Like } from '#math/Vector3';
import type { Node3D } from '#rendering/3d/Node3D';

import type { PoseModifier3D } from './PoseModifierStack3D';
import { type LimbContact3D, type TwoBoneIk3D } from './TwoBoneIk3D';

/** Clip-local seconds. Contact is fully planted from hold through release. */
export interface ContactWindow3D {
  readonly slot: string;
  readonly begin: number;
  readonly hold: number;
  readonly release: number;
  readonly end: number;
}

/** Stores a contact point relative to a frame so the anchor can follow a moving support. */
export interface ContactAnchor3D extends Omit<LimbContact3D, 'target' | 'weight'> {
  /** Optional borrowed local frame. Pole stays in world space and endRotation stays parent-relative. */
  readonly frame?: Node3D;
  /** Copied on bind. Without a frame this is a fixed world point. */
  readonly point: Vector3Like;
}

const ramp = (t: number): number => t * t * (3 - 2 * t);

/** One reusable contact slot on a two-bone chain. Evaluate with the native clip's wrapped time. */
export class LimbAnchor3D implements PoseModifier3D {
  private readonly windows: ContactWindow3D[];
  private readonly point = new Vector3();
  private readonly target = new Vector3();
  private frame: Node3D | undefined;
  private contact: (LimbContact3D & { weight: number }) | null = null;
  /** Last effective weight and world-space solver error. A null residual means no solve. */
  public influence = 0;
  public residual: number | null = null;

  public constructor(
    public readonly slot: string,
    private readonly solver: TwoBoneIk3D,
    windows: readonly ContactWindow3D[],
  ) {
    this.windows = windows
      .filter(w => w.slot === slot)
      .map(w => ({ ...w }))
      .sort((a, b) => a.begin - b.begin);
    let last = 0;

    if (!slot.trim() || this.windows.length === 0) {
      throw new RangeError('Missing contact slot.');
    }

    for (const { begin, hold, release, end } of this.windows) {
      if (!(last <= begin && begin < hold && hold <= release && release < end && Number.isFinite(end))) {
        throw new RangeError('Invalid or overlapping contact windows.');
      }

      last = end;
    }
  }

  /** Replace the point or unbind immediately with null. Use the pass weight for a scheduled fade. */
  public bind(anchor: ContactAnchor3D | null): void {
    if (anchor) {
      const { frame, point, ...options } = anchor;

      if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || !Number.isFinite(point.z)) {
        throw new RangeError('Invalid contact anchor.');
      }

      this.point.copy(point);
      this.frame = frame;
      this.contact = { ...options, target: this.target, weight: 0 };
    } else {
      this.frame = undefined;
      this.contact = null;
    }

    this.influence = 0;
    this.residual = null;
  }

  public apply(time: number, weight = 1): void {
    if (!Number.isFinite(time) || time < 0 || !(weight >= 0 && weight <= 1)) {
      throw new RangeError('Invalid contact sample.');
    }

    this.influence = 0;
    this.residual = null;

    if (this.frame?.destroyed === true) {
      this.bind(null);
    }

    if (!this.contact || !weight) {
      return;
    }

    for (const { begin, hold, release, end } of this.windows) {
      if (time > begin && time < end) {
        if (this.frame) {
          this.frame.transform.toWorld(this.point, this.target);
        } else {
          this.target.copy(this.point);
        }

        this.influence = weight * ramp(Math.min(1, (time - begin) / (hold - begin), (end - time) / (end - release)));
        this.contact.weight = this.influence;
        this.residual = this.solver.solve(this.contact);

        return;
      }
    }
  }
}
