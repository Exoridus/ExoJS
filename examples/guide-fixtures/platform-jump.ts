import { Application, BehaviorComponent, Color, Scene, SystemOrder } from '@codexo/exojs';
import { ActionMap, AxisAction, ButtonAction, Keyboard } from '@codexo/exojs/input';
import {
  BoxShape,
  CapsuleShape,
  ChainShape,
  CharacterMovementComponent,
  type Collider,
  KinematicMovementComponent,
  PhysicsBody,
  PhysicsBodyComponent,
  PhysicsWorld,
} from '@codexo/exojs/physics/2d';
import { Graphics, Sprite } from '@codexo/exojs/rendering';
import { backgroundForest, jumperLedge, jumperRabbit } from '@codexo/exojs-assets/textures';

class PlatformScene extends Scene {
  override init(): void {
    const world = this.systems.add(new PhysicsWorld(), { order: SystemOrder.Physics });
    const hero = new Sprite(this.loader.get(jumperRabbit)).setAnchor(0.5).setScale(0.25).setPosition(400, 60);
    const forest = new Sprite(this.loader.get(backgroundForest)).setScale(0.8).setPosition(0, -246);
    const floor = new Graphics();
    floor.fillColor = new Color(63, 117, 92);
    floor.drawRectangle(-400, -10, 800, 20);
    world.attach(floor, { type: 'static', position: { x: 400, y: 440 }, shape: new BoxShape(800, 20) });

    for (const x of [-8, 808]) {
      world.add(new PhysicsBody({ type: 'static', position: { x, y: 225 }, colliders: [{ shape: new BoxShape(16, 900) }] }));
    }

    const ledge = new Sprite(this.loader.get(jumperLedge)).setScale(160 / 380).setPosition(320, 300);
    this.root.addChild(forest, floor, ledge);
    this.addChild(hero);
    const actions = new ActionMap({
      walk: new AxisAction({ negative: Keyboard.A, positive: Keyboard.D }),
      jump: new ButtonAction(Keyboard.Space),
      drop: new ButtonAction(Keyboard.S),
    });
    this.inputs.attach(actions);
    const { walk, jump, drop } = actions;

    // #region guide:layers
    // The body: where the character is and what it collides as.
    const physics = hero.addComponent(
      new PhysicsBodyComponent(world, { type: 'kinematic', colliders: [{ shape: new CapsuleShape(0, -12, 0, 12, 8) }] }),
    );

    // The motor: collide-and-slide for a kinematic body. maxSpeed is the walking speed.
    const movement = hero.addComponent(new KinematicMovementComponent(physics, { maxSpeed: 240 }));

    // The character: surfaces, gravity and launches, executed through the motor.
    const character = hero.addComponent(
      new CharacterMovementComponent(movement, {
        gravity: 1600,
        maxSlopeAngle: Math.PI / 4,
        maxStepHeight: 8,
        maxFallSpeed: 900,
      }),
    );
    // #endregion guide:layers

    // Use the outer thirds to walk. The middle queues one jump for the next physics step.
    let direction = 0;
    let tapJump = false;
    let tapDrop = false;
    this.track(
      this.app.input.onPointerDown.subscribe(({ x, y }) => {
        direction = x < this.app.width / 3 ? -1 : x > (this.app.width * 2) / 3 ? 1 : 0;

        if (!direction) {
          if (y > this.app.height * 0.8) {
            tapDrop = true;
          } else {
            tapJump = true;
          }
        }
      }),
    );

    const release = () => {
      direction = 0;
    };

    this.track(this.app.input.onPointerUp.subscribe(release));
    this.track(this.app.input.onPointerCancel.subscribe(release));
    this.track(this.app.input.onPointerLeave.subscribe(release));

    // #region guide:controls
    class PlayerControls extends BehaviorComponent {
      public override fixedUpdate(): void {
        character.move(walk.value || direction);
      }
    }

    hero.addComponent(new PlayerControls());
    // #endregion guide:controls

    // #region guide:double-jump
    /** One extra jump in the air, refilled on landing: the game's rule, not the engine's. */
    class DoubleJump extends BehaviorComponent {
      private airJumps = 1;

      public override fixedUpdate(): void {
        if (character.grounded) {
          this.airJumps = 1;
        }

        if (!jump.tick.pressed && !tapJump) {
          return;
        }

        tapJump = false;

        if (character.grounded) {
          character.launch({ x: 0, y: -520 });
        } else if (this.airJumps > 0) {
          this.airJumps--;
          // launch replaces the airborne velocity, so a falling character rises again.
          character.launch({ x: 0, y: -440 });
        }
      }
    }
    hero.addComponent(new DoubleJump());
    // #endregion guide:double-jump

    // #region guide:one-way
    const ONE_WAY = 0x0002;

    // Drawn left to right, the chain's normal points up: it blocks from above only.
    world.add(
      new PhysicsBody({
        type: 'static',
        position: { x: 400, y: 300 },
        colliders: [
          {
            shape: new ChainShape([
              { x: -80, y: 0 },
              { x: 80, y: 0 },
            ]),
            filter: { category: ONE_WAY },
          },
        ],
      }),
    );

    /** Drops through a one-way platform: stop colliding with it until the character is below. */
    class DropThrough extends BehaviorComponent {
      private platformBottom: number | null = null;

      public constructor(private readonly collider: Collider) {
        super();
      }

      public override update(): void {
        const platform = character.groundCollider;

        const dropping = drop.pressed || tapDrop;
        tapDrop = false;

        if (dropping && platform?.filter.category === ONE_WAY) {
          this.collider.filter.mask &= ~ONE_WAY;
          this.platformBottom = platform.aabb.maxY;
        }
      }

      public override fixedUpdate(): void {
        if (this.platformBottom !== null && this.collider.aabb.minY > this.platformBottom) {
          this.collider.filter.mask |= ONE_WAY;
          this.platformBottom = null;
        }
      }
    }

    hero.addComponent(new DropThrough(physics.body.colliders[0]!));
    // #endregion guide:one-way

    // #region guide:moving-platform
    /** Moves a kinematic platform by velocity, so whatever stands on it is carried. */
    class Shuttle extends BehaviorComponent {
      private direction = 1;

      public constructor(private readonly body: PhysicsBody) {
        super();
      }

      public override fixedUpdate(): void {
        if (this.body.x > 600) {
          this.direction = -1;
        } else if (this.body.x < 200) {
          this.direction = 1;
        }

        this.body.linearVelocityX = this.direction * 100;
      }
    }

    const platform = new Graphics().setPosition(400, 200);
    platform.fillColor = new Color(250, 189, 68);
    platform.drawRectangle(-60, -8, 120, 16);
    const platformPhysics = platform.addComponent(
      new PhysicsBodyComponent(world, { type: 'kinematic', position: { x: 400, y: 200 }, colliders: [{ shape: new BoxShape(120, 16) }] }),
    );

    platform.addComponent(new Shuttle(platformPhysics.body));
    this.addChild(platform);
    // #endregion guide:moving-platform
  }
}
const app = new Application({ scenes: { PlatformScene }, canvas: { width: 800, height: 450, mount: document.body, tabIndex: 0 } });
await app.start(PlatformScene);
