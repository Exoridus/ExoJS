import { Application, Color, Scene, type Seconds } from '@codexo/exojs';
import { ActionMap, Keyboard, VectorAction } from '@codexo/exojs/input';
import { Vector3 } from '@codexo/exojs/math';
import { CharacterController3D, PhysicsBody3D, PhysicsWorld3D } from '@codexo/exojs/physics/3d';
import type { RenderingContext } from '@codexo/exojs/rendering';
import { Camera3D, createBox3D, LitMaterial3D, Mesh3D, Node3D, SpatialView } from '@codexo/exojs/rendering/3d';
import { Label } from '@codexo/exojs/ui';

const spawn = { x: -5, y: 0.85, z: 0 };

class PierWalk extends Scene {
  private readonly world = this.track(new Node3D('world'));
  private readonly camera = this.track(new Camera3D());
  private readonly view = this.track(new SpatialView(this.world, this.camera, { present: false }));
  private readonly physics = this.track(new PhysicsWorld3D({ substeps: 2 }));
  private readonly controls = new ActionMap({
    move: new VectorAction({ left: Keyboard.A, right: Keyboard.D, up: Keyboard.W, down: Keyboard.S }),
  });
  private readonly displacement = new Vector3();
  private readonly prompt = new Label('', { fontSize: 32, fillColor: Color.white });
  private pilot!: CharacterController3D;
  private player!: Mesh3D;
  private direction = 0;
  private velocity = 0;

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
        this.direction = x < this.app.width / 2 ? -1 : 1;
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

    const pier = this.block(3, 0.48, 3.6, 0x6498c6);
    pier.position.set(-5, -0.24, 0);
    this.physics.add(
      new PhysicsBody3D({
        type: 'static',
        position: pier.position,
        shape: { type: 'box', halfExtents: { x: 1.5, y: 0.24, z: 1.8 } },
      }),
    );
    this.prompt.text = 'Hold either side or use WASD. Walk off the pier.';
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
  }

  override fixedUpdate(dt: Seconds): void {
    this.physics.step(dt);
    // #region guide:walk
    const move = this.controls.move.value;
    this.velocity = this.pilot.grounded ? 0 : this.velocity - 13 * dt;
    this.pilot.move(this.displacement.set((this.direction || move.x) * 4 * dt, this.velocity * dt, move.y * 4 * dt), dt);
    // #endregion guide:walk

    if (this.pilot.position.y < -1.6) {
      this.restart();
    }

    this.player.position.copy(this.pilot.position);
  }

  override draw(context: RenderingContext): void {
    this.view.render(context);
    context.render(this.root);
  }
}
const app = new Application({ scenes: { PierWalk }, canvas: { width: 960, height: 540, mount: document.body, tabIndex: 0 } });
await app.start(PierWalk);
