import { CharacterController3D, PhysicsBody3D, PhysicsWorld3D, RevoluteJoint3D } from '@codexo/exojs/physics/3d';

const v = (x = 0, y = 0, z = 0) => ({ x, y, z });
const box = (x: number, y: number, z: number) => ({ type: 'box', halfExtents: v(x, y, z) }) as const;
const axis = v(0, 0, 1);

export class TransferStation {
  public readonly world = new PhysicsWorld3D({ iterations: 12 });
  public readonly base = this.world.add(new PhysicsBody3D({ type: 'static', shape: box(2.1, 0.19, 0.54), position: v(0, 0.19), mask: 0 }));
  public readonly belt = this.world.add(
    new PhysicsBody3D({ shape: box(2.4, 0.11, 0.62), position: v(0, 2), mass: 7, friction: 1, surfaceVelocity: v(0.48) }),
  );
  public readonly cargo = this.world.add(
    new PhysicsBody3D({ shape: box(0.27, 0.27, 0.27), position: v(0.65, 2.38), mass: 1, friction: 1 }),
  );
  public readonly rider = new CharacterController3D(this.world, { position: v(-1.16, 2.51), radius: 0.18, halfHeight: 0.22 });
  public readonly arms: PhysicsBody3D[] = [];
  public speed = 0.48;
  public offset = 0;
  private readonly motor: RevoluteJoint3D;
  private readonly drive = { position: 0, velocity: 0, stiffness: 700, damping: 110, maxForce: 180 };
  private phase = 0;
  private vx = 0;
  private vy = 0;

  public constructor() {
    this.motor = this.link(-1.35);
    this.link(1.35);
  }

  private link(x: number): RevoluteJoint3D {
    const arm = this.world.add(new PhysicsBody3D({ shape: box(0.12, 0.875, 0.3), position: v(x, 1.125), mass: 1.5, mask: 0 }));
    this.arms.push(arm);
    this.world.addJoint(new RevoluteJoint3D({ a: arm, b: this.belt, anchorA: v(0, 0.875), anchorB: v(x), axis }));

    return this.world.addJoint(
      new RevoluteJoint3D({ a: this.base, b: arm, anchorA: v(x, 0.06), anchorB: v(0, -0.875), axis, min: -0.46, max: 0.46 }),
    );
  }

  public reverse(): void {
    this.speed = -this.speed;
    this.belt.setMaterial({ surfaceVelocity: v(this.speed) });
  }

  public jump(): void {
    if (this.rider.grounded) {
      this.vy = 2.45;
    }
  }

  public reload(): void {
    const { x, y } = this.belt.position;
    this.cargo.teleport(v(x + 0.65, y + 0.4), { x: 0, y: 0, z: 0, w: 1 });
    this.cargo.setVelocity(v(), v());
    this.rider.teleport(v(x - 1.16, y + 0.52));
    this.vx = this.vy = 0;
  }

  public step(h: number): void {
    this.phase += h * 1.35;
    this.drive.position = 0.51 * Math.sin(this.phase);
    this.drive.velocity = 0.51 * 1.35 * Math.cos(this.phase);
    this.motor.setDrive(this.drive);

    if (Math.abs(this.offset) >= 0.65 && this.offset * this.speed > 0) {
      this.reverse();
    }

    this.offset += h * this.speed;
    this.world.step(h);
    const riding = this.rider.grounded;
    this.vy -= 9.81 * h;
    this.rider.move(v(this.vx * h, this.vy * h), h);

    if (this.rider.grounded) {
      this.vx = this.vy = 0;
    } else if (riding) {
      // The controller already applied platform travel on the departure tick.
      this.vx = this.rider.supportVelocity.x;
      this.vy += this.rider.supportVelocity.y;
    }

    if (this.rider.position.y < -0.5 || this.cargo.position.y < -0.5) {
      this.reload();
    }
  }
}
