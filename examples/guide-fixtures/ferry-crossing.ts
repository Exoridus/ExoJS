import { Application, Color, Scene, type Seconds } from '@codexo/exojs';
import { ActionMap, Keyboard, VectorAction } from '@codexo/exojs/input';
import { Vector3 } from '@codexo/exojs/math';
import { CharacterController3D, PhysicsBinding3D, PhysicsBody3D, PhysicsWorld3D } from '@codexo/exojs/physics/3d';
import type { RenderingContext } from '@codexo/exojs/rendering';
import { Camera3D, createBox3D, LitMaterial3D, Mesh3D, Node3D, SpatialView } from '@codexo/exojs/rendering/3d';
import { Label } from '@codexo/exojs/ui';

const spawn = { x: -5, y: 0.85, z: 0 };

class Crossing extends Scene {
  private readonly world = this.track(new Node3D('world'));
  private readonly camera = this.track(new Camera3D());
  private readonly view = this.track(new SpatialView(this.world, this.camera, { present: false }));
  private readonly physics = this.track(new PhysicsWorld3D({ substeps: 2 }));
  private readonly controls = new ActionMap({
    move: new VectorAction({ left: Keyboard.A, right: Keyboard.D, up: Keyboard.W, down: Keyboard.S }),
  });
  private readonly target = new Vector3();
  private readonly displacement = new Vector3();
  private readonly prompt = new Label('', { fontSize: 32, fillColor: Color.white });
  private ferry!: PhysicsBinding3D;
  private pilot!: CharacterController3D;
  private player!: Mesh3D;
  private direction = 0;
  private velocity = 0;
  private deckX = -2;
  private sailing = false;
  private won = false;

  private block(width: number, height: number, depth: number, color: number): Mesh3D {
    const mesh = new Mesh3D(this.track(createBox3D(width, height, depth)), this.track(new LitMaterial3D({ color })));
    this.world.addChild(mesh);

    return mesh;
  }

  override init(): void {
    this.attachComponentRoot(this.world);
    this.camera.setOrbit(0, 0.52, 17, 0, 0, 0);
    this.view.environment.sun.direction.set(-0.3, 0.9, 0.44);
    this.view.clear = new Color(12, 38, 64);
    this.root.addChild(this.view.display);
    this.prompt.setPosition(24, 22);
    this.ui.addChild(this.prompt);
    this.inputs.attach(this.controls);
    this.inputs.onStart(Keyboard.R, () => this.restart());
    this.track(
      this.app.input.onPointerDown.subscribe(({ x }) => {
        if (this.won) {
          this.restart();
        } else {
          this.direction = x < this.app.width / 2 ? -1 : 1;
        }
      }),
    );

    const release = () => {
      this.direction = 0;
    };

    this.track(this.app.input.onPointerUp.subscribe(release));
    this.track(this.app.input.onPointerCancel.subscribe(release));
    this.track(this.app.input.onPointerLeave.subscribe(release));
    window.addEventListener('blur', release);
    this.track({ destroy: () => window.removeEventListener('blur', release) });

    // A single size and position describe both the visible slab and its collider.
    for (const x of [-5, 5, -2]) {
      const moving = x === -2;
      const position = { x, y: -0.24, z: 0 };
      const mesh = this.block(3, 0.48, 3.6, moving ? 0xffab45 : x < 0 ? 0x6498c6 : 0x50c88d);
      mesh.position.copy(position);
      const body = this.physics.add(
        new PhysicsBody3D({
          type: moving ? 'kinematic' : 'static',
          position,
          shape: { type: 'box', halfExtents: { x: 1.5, y: 0.24, z: 1.8 } },
        }),
      );

      if (moving) {
        this.ferry = this.track(new PhysicsBinding3D(body, mesh));
      }
    }

    this.player = this.block(0.78, 1.62, 0.78, 0xfff1cb);
    this.pilot = new CharacterController3D(this.physics, {
      position: spawn,
      radius: 0.39,
      halfHeight: 0.42,
      stepHeight: 0.38,
      mask: 1,
      snapDistance: 0.16,
    });
    this.player.position.copy(this.pilot.position);
  }

  private restart(): void {
    this.direction = 0;
    this.pilot.teleport(spawn);
    this.velocity = 0;
    this.sailing = false;
    this.won = false;
    this.deckX = -2;
  }

  override fixedUpdate(dt: Seconds): void {
    if (this.won) {
      return;
    }

    if (this.sailing) {
      this.deckX = Math.min(2, this.deckX + 1.6 * dt);
    }

    this.ferry.body.setTarget(this.target.set(this.deckX, -0.24, 0));
    this.physics.step(dt);
    this.ferry.sync();

    // #region guide:walk
    const move = this.controls.move.value;
    this.velocity = this.pilot.grounded ? 0 : this.velocity - 13 * dt;
    this.pilot.move(this.displacement.set((this.direction || move.x) * 4 * dt, this.velocity * dt, move.y * 4 * dt), dt);
    // #endregion guide:walk

    // #region guide:cross
    const p = this.pilot.position;

    if (p.y < -1.6) {
      this.restart();
    }

    if (this.pilot.grounded && p.x >= -2.5) {
      this.sailing = true;
    }

    this.won = this.pilot.grounded && p.x >= 4.5;
    // #endregion guide:cross
    this.player.position.copy(this.pilot.position);
    this.prompt.text = this.won
      ? 'Delivered!   Tap or R to restart'
      : !this.sailing
        ? 'Hold right or D to board'
        : this.deckX < 2
          ? 'Release and ride'
          : 'Walk onto the green pier';
  }

  override draw(context: RenderingContext): void {
    this.view.render(context);
    context.render(this.root);
  }
}
const app = new Application({ scenes: { Crossing }, canvas: { width: 960, height: 540, mount: document.body, tabIndex: 0 } });
await app.start(Crossing);
