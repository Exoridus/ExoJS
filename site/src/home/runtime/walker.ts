import { CharacterController3D } from '@codexo/exojs/physics/3d';

import { type Figure, type Gait, SPEEDS } from './figure';
import { LAYER, type Level } from './level';
import { clamp, ease, V, type Vec3, wrap } from './math';

const RADIUS = 0.3;
const HALF = 0.55;
const FOOT = RADIUS + HALF;
const GRAVITY = 13;
/** High enough for the lower arms of the letters, which stand 1.2 m above the ground. */
const LEAP = 6.1;

export interface Intent {
  /** Direction on the ground, length up to 1. */
  readonly move: readonly [number, number];
  readonly gait: Gait;
}
const STILL: Intent = { move: [0, 0], gait: 'run' };

interface Action {
  readonly seconds: number;
  /** Share of the clip after which moving on ends it. */
  readonly leave: number;
  time: number;
}

/** Turns intent into motion of the figure: capsule, gaits and jumps. */
export class Walker {
  at: Vec3;
  speed = 0;
  private readonly capsule: CharacterController3D;
  private velocity: [number, number] = [0, 0];
  private fall = 0;
  private from: Vec3;
  private visibleY: number;
  private air = 0;
  private leap = 0;
  private jumped = false;
  private action: Action | null = null;
  private intent: Intent = STILL;
  private turnRate = 0;

  constructor(
    readonly figure: Figure,
    private readonly level: Level,
    position: Vec3,
    public heading: number,
  ) {
    this.at = [...position];
    this.from = [...position];
    this.visibleY = position[1];
    this.capsule = new CharacterController3D(level.physics, {
      radius: RADIUS,
      halfHeight: HALF,
      position: { x: position[0], y: position[1] + FOOT + 0.02, z: position[2] },
      maxSlope: 0.87,
      stepHeight: 0.36,
      snapDistance: 0.3,
      pushForce: 260,
      layer: LAYER.figure,
      mask: LAYER.letters | LAYER.blocks | LAYER.guards,
    });
    this.place(0);
  }

  get grounded() {
    return this.capsule.grounded;
  }

  teleport(position: Vec3, heading: number) {
    this.capsule.teleport({ x: position[0], y: position[1] + FOOT + 0.02, z: position[2] });
    this.at = [...position];
    this.from = [...position];
    this.visibleY = position[1];
    this.velocity = [0, 0];
    this.trail = [];
    this.fall = 0;
    this.action = null;
    this.heading = heading;
    this.place(0);
  }

  private act(name: string, leave: number, fade = 0.12) {
    const clip = this.figure.clips.get(name);

    if (!clip) {
      return;
    }

    this.figure.rate(1);
    this.figure.play(name, fade, { restart: true });
    this.action = { seconds: clip.seconds, leave, time: 0 };
  }

  /** In the air, but resting on edges too steep to stand on. */
  private hanging = false;

  jump() {
    if (!this.grounded && !this.hanging) {
      return;
    }

    this.action = null;
    this.fall = LEAP;
    this.air = 0.001;
    this.jumped = true;
    this.leap = 0.22;
    this.figure.rate(1);
    this.figure.play('jump_start', 0.06, { restart: true });
  }

  greet() {
    if (!this.action && this.grounded) {
      this.act('threat', 0.15);
    }
  }

  /** Seconds the visitor has pushed without getting anywhere. */
  held = 0;

  /** Once per frame: decides on clips, places the figure and lets it pose. */
  update(seconds: number, intent: Intent | null, look: Vec3 | null) {
    const f = this.figure;
    this.intent = intent ?? STILL;
    const before = this.heading;
    this.advanceAction(seconds);
    const speed = Math.hypot(...this.velocity);
    this.speed = speed;

    if (!this.action) {
      const [x, z] = this.intent.move;

      if (speed > 0.25 && Math.hypot(x, z) > 0.05) {
        this.turnTo(Math.atan2(x, z), speed > 4.4 ? 5.5 : 9, seconds);
      }

      this.leap -= seconds;

      if (!this.grounded && this.air > 0.12 && this.leap < 0 && (this.jumped || this.air > 0.25)) {
        f.play('jump_loop', 0.18);
      } else if (this.grounded) {
        f.locomote(speed, seconds);
      }
    }

    this.turnRate = ease(this.turnRate, wrap(this.heading - before) / Math.max(seconds, 1e-3), 10, seconds);
    this.place(seconds);
    const pressed = speed > 3 ? 0.55 : 1;
    f.update(seconds, {
      heading: this.heading,
      ground: this.visibleY,
      speed,
      turnRate: this.turnRate,
      planted: this.grounded ? pressed : 0,
      acting: !!this.action,
      look: this.action ? null : look,
      probe: point => this.level.ground(point),
    });
  }

  private turnTo(goal: number, rate: number, seconds: number) {
    const gap = wrap(goal - this.heading);
    this.heading = wrap(this.heading + clamp(gap * (1 - Math.exp(-rate * seconds)), -11 * seconds, 11 * seconds));
  }

  private advanceAction(seconds: number) {
    const a = this.action;

    if (!a) {
      return;
    }

    a.time += seconds;
    const moving = Math.hypot(...this.intent.move) > 0.1;

    if (a.time < a.seconds - 0.02 && !(moving && a.time > a.seconds * a.leave)) {
      return;
    }

    this.action = null;
    this.figure.rate(1);
  }

  /** One fixed step of the capsule. */
  step(seconds: number) {
    const { move, gait } = this.intent;
    const length = Math.min(1, Math.hypot(...move));
    const drive = !this.action && length > 0.05 ? SPEEDS[gait] : 0;
    const grip = drive ? 9 : 7.5;
    const rate = this.grounded ? grip : 1.4;
    this.velocity[0] = ease(this.velocity[0], move[0] * drive, rate, seconds);
    this.velocity[1] = ease(this.velocity[1], move[1] * drive, rate, seconds);
    this.fall = this.grounded && this.fall <= 0 ? -0.5 : Math.max(-24, this.fall - GRAVITY * seconds);
    this.from = [...this.at];
    this.capsule.move({ x: this.velocity[0] * seconds, y: this.fall * seconds, z: this.velocity[1] * seconds }, seconds);
    const [position, real] = [this.capsule.position, this.capsule.velocity];
    this.at = [position.x, position.y - FOOT, position.z];
    this.remember();
    const [kept, had] = [Math.hypot(real.x, real.z), Math.hypot(...this.velocity)];
    this.held = drive && kept < 0.25 ? this.held + seconds : 0;

    if (had > 0.5 && kept < had * 0.6) {
      this.velocity[0] = ease(this.velocity[0], real.x, 12, seconds);
      this.velocity[1] = ease(this.velocity[1], real.z, 12, seconds);
    }

    if (this.capsule.ceiling && this.fall > 0) {
      this.fall = 0;
    }

    // Wedged against edges the fall comes to nothing. Left growing it would outweigh every push away.
    this.hanging = !this.grounded && this.fall < -1 && real.y > -0.1;

    if (this.hanging) {
      this.fall = -1;
    }

    if (this.grounded) {
      if (this.air > 0.25 && had < 1.2) {
        this.act('jump_land', 0.25, 0.06);
      }

      this.air = 0;
      this.jumped = false;
    } else {
      this.air += seconds;
    }
  }

  /** Where the figure stood freely, a hand's breadth or more apart. The last one is the newest. */
  private trail: Vec3[] = [];

  /**
   * The engine reports a capsule that is wedged between two solids and leaves it where it is.
   * Going back along its own trail always works, because it has just been there.
   */
  private remember() {
    if (this.capsule.stuck) {
      const back = this.trail.pop();

      if (!back) {
        return;
      }

      this.capsule.teleport({ x: back[0], y: back[1] + FOOT, z: back[2] });
      this.velocity = [0, 0];
      this.at = back;

      return;
    }

    const last = this.trail.at(-1);

    if (last && Math.hypot(...V.sub(this.at, last)) < 0.12) {
      return;
    }

    this.trail.push([...this.at]);

    if (this.trail.length > 24) {
      this.trail.shift();
    }
  }

  /** Shows the figure between two physics steps and eases it over stairs. */
  private place(seconds: number) {
    const p = V.mix(this.from, this.at, this.level.alpha);
    this.visibleY = this.grounded && seconds > 0 && Math.abs(p[1] - this.visibleY) < 0.45 ? ease(this.visibleY, p[1], 16, seconds) : p[1];
    this.figure.root.setPosition(p[0], this.visibleY, p[2]);
    this.figure.root.setRotationEuler(this.heading);
  }

  /** Eye level position for cameras. */
  get head(): Vec3 {
    const p = this.figure.root.position;

    return [p.x, p.y + 1.35, p.z];
  }
}
