import {
  ActionMap,
  Application,
  Color,
  FixedResolutionCanvasSizing,
  Graphics,
  Keyboard,
  Label,
  type Seconds,
  VectorAction,
} from '@codexo/exojs';
import {
  CharacterController3D,
  cookGeometry3D,
  createHeightfield3D,
  PhysicsBinding3D,
  PhysicsBody3D,
  type PhysicsJoint3D,
  PhysicsWorld3D,
  RevoluteJoint3D,
} from '@codexo/exojs/physics/3d';
import {
  createBox3D,
  createCylinder3D,
  createSphere3D,
  createTerrainGrid3D,
  type Geometry3D,
  LitMaterial3D,
  type Material3D,
  Node3D,
  Vector3,
} from '@codexo/exojs/spatial';
import { startExample } from '@examples/runtime';
import { spatialBackend, SpatialShowcaseScene } from '@examples/spatial-showcase';

const v = (x: number, y: number, z: number) => ({ x, y, z });
const box = (width: number, height: number, depth: number) => ({ type: 'box', halfExtents: v(width / 2, height / 2, depth / 2) }) as const;
const spawn = v(-8.8, 0.9, 0);
const lane = v(0, 0.55, 4.1);
const level = 2;
const prompts = ['01    Climb the pier', '02    Board the ferry', '03    Ride across', '04    Reach the hill'];

class TideRunnerScene extends SpatialShowcaseScene {
  protected override readonly heading = 'Tide Runner';
  protected override readonly subtitle = 'Deliver the yellow courier to the windmill. Catch the ferry or jump for the landing.';
  protected override readonly instructions = 'WASD move  ·  J jump  ·  Right-drag orbit  ·  Scroll zoom';
  private readonly physics = new PhysicsWorld3D({ substeps: 2 });
  private readonly actions = new ActionMap({
    move: new VectorAction([
      {
        up: [Keyboard.W, Keyboard.Up],
        down: [Keyboard.S, Keyboard.Down],
        left: [Keyboard.A, Keyboard.Left],
        right: [Keyboard.D, Keyboard.Right],
      },
    ]),
  });
  private readonly promptLabel = new Label('', { fontSize: 19, fontWeight: '700', fillColor: new Color(0xffe49a) });
  private readonly stats = new Label('', { fontSize: 14, fillColor: new Color(0xe1fffa) });
  private readonly robot = new Node3D();
  private readonly ferryTarget = new Vector3();
  private readonly displacement = new Vector3();
  private ferry!: PhysicsBinding3D;
  private mill!: PhysicsBinding3D;
  private motor!: PhysicsJoint3D;
  private ball!: PhysicsBody3D;
  private readonly trail: Node3D[] = [];
  private pilot!: CharacterController3D;
  private block!: Geometry3D;
  private sphere!: Geometry3D;
  private tube!: Geometry3D;
  private orange!: Material3D;
  private cream!: Material3D;
  private navy!: Material3D;
  private gold!: Material3D;
  private green!: Material3D;
  private light!: Material3D;
  private tick = 0;
  private stage = 0;
  private automatic = true;
  private jumping = false;
  private vertical = 0;
  private speed = 1.45;
  private reflections = 0;
  private escaped = false;

  protected override buildWorld(): void {
    this.track(this.physics);
    this.distance = 21.7;
    this.targetY = 1.65;
    this.pitch = 0.51;
    this.yaw = -0.1;
    this.atmosphere.sun.direction.set(-0.3, 0.9, 0.44);
    this.atmosphere.sun.intensity = 0.9;
    this.atmosphere.sun.color = [1, 0.96, 0.85];
    this.atmosphere.ambientIntensity = 0.72;
    this.atmosphere.shadowExtent = 14;
    this.atmosphere.fogStart = 23;
    this.atmosphere.fogEnd = 46;
    this.atmosphere.fogColor = [0.28, 0.7, 0.79];
    this.view.clear = new Color(0x9ce8e8);
    this.block = this.geometry(createBox3D());
    this.sphere = this.geometry(createSphere3D(1, 18, 12));
    this.tube = this.geometry(createCylinder3D(1, 1, 1, 16));
    const paint = (color: number, emissive = 0) => this.material(new LitMaterial3D({ color, emissive, specular: 0.25 }));
    this.orange = paint(0xf34b32);
    this.cream = paint(0xf6cd8c);
    this.navy = paint(0x17314b);
    this.gold = paint(0xffab16, 0.16);
    this.green = paint(0x6cbc6c);
    this.light = paint(0x6efff3, 0.85);
    this.harbor();
    this.route();
    this.windmill();
    this.rail();
    this.courier();

    const band = new Graphics();
    band.fillColor = new Color(0x102e42, 0.89);
    band.drawRectangle(0, 0, 1280, 118);
    this.root.addChild(band);
    this.promptLabel.setPosition(926, 30);
    this.stats.setPosition(926, 64);
    this.ui.addChild(this.promptLabel, this.stats);
    this.inputs.attach(this.actions);

    const jump = () => {
      if (this.playing && this.pilot.grounded) {
        this.automatic = false;
        this.jumping = true;
      }
    };

    this.inputs.onTrigger(Keyboard.J, jump);
    this.command('Auto run', 518, () => this.restart(true));
    this.command('Jump', 622, jump);
    this.command('Flip motor', 726, () => {
      this.speed = -this.speed;
      this.motor.setMotor(this.speed, 12);
    });
    const toggle = this.command('CCD on', 830, () => {
      this.launch(this.ball.ccd !== 'static');
      toggle.label = this.ball.ccd === 'static' ? 'CCD on' : 'CCD off';
    });
    this.command('Reset', 934, () => this.restart(false));
  }

  private slab(material: Material3D, x: number, y: number, z: number, w: number, h: number, d: number, parent?: Node3D): Node3D {
    return this.mesh(this.block, material, x, y, z, parent).setScale(w, h, d);
  }

  private harbor(): void {
    const water = this.material(new LitMaterial3D({ color: 0x168da4, specular: 0.1, castShadow: false }));
    const foam = this.material(new LitMaterial3D({ color: 0x7fd9cf, specular: 0, castShadow: false }));
    this.slab(water, 0, -1.28, 0, 150, 0.2, 150);

    for (let i = 0; i < 100; i++) {
      const x = ((i * 17.41) % 33) - 16;
      const z = ((i * 13.11) % 23) - 14;
      this.slab(foam, x, -1.171, z, 0.18 + 0.13 * (i % 6), 0.012, 0.07);
    }

    const rock = this.material(new LitMaterial3D({ color: 0x36728b }));

    for (let i = 0; i < 8; i++) {
      const x = i * 4 - 15;
      const z = -10 - (i % 3) * 3;
      this.mesh(this.sphere, rock, x, -1.12, z).setScale(3, 1.8 + (i % 3), 3);
      this.mesh(this.sphere, this.green, x, -0.95, z).setScale(2.85, 1.8 + (i % 3), 2.85);
    }

    for (const x of [-11.6, -5.1, 2.7, 11.7]) {
      this.mesh(this.tube, this.orange, x, -0.52, -5.2).setScale(0.25, 1.35, 0.25);
      this.mesh(this.tube, this.cream, x, -0.25, -5.2).setScale(0.26, 0.28, 0.26);
      this.mesh(this.sphere, this.gold, x, 0.24, -5.2).setScale(0.17, 0.18, 0.17);
    }

    // A striped harbor light marks the start.
    this.physics.add(
      new PhysicsBody3D({ type: 'static', position: v(-9.2, 1.65, -1.32), shape: { type: 'capsule', radius: 0.77, halfHeight: 1.33 } }),
    );
    const light = this.geometry(createCylinder3D(0.81, 0.5, 3.3, 16));
    this.mesh(light, this.cream, -9.2, 1.65, -1.32);

    for (let i = 0; i < 2; i++) {
      const r = 0.76 - i * 0.14;
      this.mesh(this.tube, this.orange, -9.2, 1 + i * 1.4, -1.32).setScale(r, 0.61, r);
    }

    this.mesh(this.tube, this.navy, -9.2, 3.38, -1.32).setScale(0.81, 0.18, 0.81);
    this.mesh(this.tube, this.gold, -9.2, 3.76, -1.32).setScale(0.49, 0.62, 0.49);
    this.mesh(this.geometry(createCylinder3D(0.77, 0.08, 0.64, 16)), this.orange, -9.2, 4.39, -1.32);
  }

  private pier(x: number, y: number, width: number): void {
    const height = y + 1.48;
    this.physics.add(new PhysicsBody3D({ type: 'static', shape: box(width, height, 4), position: v(x, y - height / 2, 0) }));
    this.slab(this.navy, x, y - height / 2 - 0.11, 0, width, height - 0.22, 4);
    this.slab(this.cream, x, y - 0.11, 0, width, 0.22, 4.04);
    this.slab(this.orange, x, y - 0.43, 0, width, 0.12, 4.02);
  }

  private route(): void {
    this.pier(-8.5, 0, 3);
    const slope = this.geometry(createTerrainGrid3D(3, 4, 6, 2, x => 0.5 + x / 3));
    this.physics.add(new PhysicsBody3D({ type: 'static', position: v(-5.5, 0, 0), shape: cookGeometry3D(slope) }));
    this.mesh(slope, this.gold, -5.5, 0, 0);

    for (const z of [-1.76, 1.76]) {
      this.slab(this.orange, -5.5, 0.507, z, Math.sqrt(10), 0.016, 0.15).setRotationEuler(0, 0, Math.atan(1 / 3));
    }

    this.slab(this.navy, -5.5, 0.35, 0, Math.sqrt(10), 0.27, 4).setRotationEuler(0, 0, Math.atan(1 / 3));

    for (let i = 0; i < 4; i++) {
      this.pier(-3.75 + 0.5 * i, 1.25 + 0.25 * i, 0.5);
      this.slab(this.orange, -3.94 + 0.5 * i, 1.253 + 0.25 * i, 0, 0.1, 0.008, 4);
    }

    this.pier(-1, level, 2);

    for (const z of [-1.51, 1.51]) {
      this.slab(this.navy, 3, 1.42, z, 6, 0.15, 0.16);
      this.slab(this.light, 3, 1.51, z, 6, 0.04, 0.1);
    }

    const deck = new Node3D();
    this.spatialRoot.addChild(deck);
    this.slab(this.orange, 0, 0, 0, 3, 0.46, 3.7, deck);
    this.slab(this.navy, 0, -0.23, 0, 2.6, 0.18, 3.3, deck);

    for (let i = -2; i <= 2; i++) {
      this.slab(this.cream, i * 0.57, 0.234, 0, 0.52, 0.018, 3.32, deck);
    }

    for (const z of [-1.32, 1.32]) {
      this.slab(this.orange, 0, 0.25, z, 2.9, 0.02, 0.12, deck);
    }

    this.ferry = this.track(
      new PhysicsBinding3D(
        this.physics.add(new PhysicsBody3D({ type: 'kinematic', shape: box(3, 0.48, 3.7), position: v(4.48, level - 0.24, 0) })),
        deck,
      ),
    );
    this.ferry.sync();

    // Grid samples and render vertices use the same spacing, origin and diagonal.
    const hill = (x: number, z: number) => 0.44 * Math.cos((x * Math.PI) / 4) * Math.cos((z * Math.PI) / 4);
    const heights = Array.from({ length: 81 }, (_, i) => hill((i % 9) * 0.5 - 2, Math.floor(i / 9) * 0.5 - 2));
    this.physics.add(
      new PhysicsBody3D({
        type: 'static',
        position: v(6, level, -2),
        shape: createHeightfield3D({ columns: 9, rows: 9, spacingX: 0.5, spacingZ: 0.5, heights }),
      }),
    );
    this.mesh(this.geometry(createTerrainGrid3D(4, 4, 8, 8, hill)), this.green, 8, level, 0);
    this.physics.add(new PhysicsBody3D({ type: 'static', position: v(8, 0.24, 0), shape: box(4, 3.51, 4) }));
    this.slab(this.navy, 8, 0.24, 0, 4, 3.51, 4);
    this.slab(this.cream, 8, level - 0.15, 0, 4.04, 0.27, 4.04);

    for (let i = -1; i <= 1; i++) {
      this.slab(this.gold, 8 + i, 1.22, 2.035, 0.42, 0.4, 0.05);
    }
  }

  private windmill(): void {
    const position = v(8, 4.35, -1.63);
    this.physics.add(
      new PhysicsBody3D({ type: 'static', position: v(8, 3, -2.24), shape: { type: 'capsule', radius: 0.34, halfHeight: 1.35 } }),
    );
    const a = this.physics.add(new PhysicsBody3D({ type: 'static', position, shape: { type: 'sphere', radius: 0.15 } }));
    const b = this.physics.add(new PhysicsBody3D({ position, shape: box(3.55, 0.32, 0.16), mass: 0.6 }));
    b.addCollider({ shape: box(0.32, 3.55, 0.16), mass: 0.6 });
    this.motor = this.physics.addJoint(new RevoluteJoint3D({ a, b, axis: v(0, 0, 1), motorSpeed: this.speed, maxForce: 12 }));
    this.mesh(this.geometry(createCylinder3D(0.45, 0.26, 3.1, 12)), this.cream, 8, 3.02, -2.24);
    const blades = new Node3D();
    this.spatialRoot.addChild(blades);

    for (let i = 0; i < 4; i++) {
      const arm = new Node3D().setRotationEuler(0, 0, (i * Math.PI) / 2);
      blades.addChild(arm);
      this.slab(this.orange, 0.89, 0, 0, 1.78, 0.32, 0.16, arm);
      this.slab(this.cream, 1.42, 0, 0, 0.24, 0.33, 0.18, arm);
    }

    this.mesh(this.sphere, this.gold, 0, 0, 0.11, blades).setScale(0.31, 0.31, 0.22);
    this.mill = this.track(new PhysicsBinding3D(b, blades));
    this.mill.sync();
  }

  private rail(): void {
    this.slab(this.navy, 0, 0.12, lane.z, 14.2, 0.32, 0.95);
    this.slab(this.light, 0, 0.29, lane.z, 13.75, 0.035, 0.09);

    for (const x of [-6.875, 6.875]) {
      this.physics.add(
        new PhysicsBody3D({ type: 'static', shape: box(0.04, 1, 1), position: v(x, lane.y, lane.z), layer: 2, restitution: 1 }),
      );
      this.slab(this.orange, x, lane.y, lane.z, 0.04, 1, 1);
      this.slab(this.gold, x, 1.07, lane.z, 0.15, 0.14, 1.08);
      this.slab(this.navy, x, -0.49, lane.z, 0.36, 1.6, 0.86);
    }

    for (let i = 0; i < 6; i++) {
      const r = 0.18 - 0.025 * i;
      this.trail.push(this.mesh(this.sphere, i === 0 ? this.gold : this.orange, 0, lane.y, lane.z).setScale(r, r, r));
    }

    this.physics.onEvent(e => {
      if (e.type === 'collisionenter' && (e.a === this.ball || e.b === this.ball)) {
        this.reflections++;
      }
    });
    this.launch(true);
  }

  private launch(continuous: boolean): void {
    this.ball?.destroy();
    this.reflections = 0;
    this.escaped = false;
    // Each substep covers 55 cm. The discrete samples straddle both 4 cm plates.
    this.ball = this.physics.add(
      new PhysicsBody3D({
        shape: { type: 'sphere', radius: 0.18 },
        position: lane,
        layer: 2,
        mask: 2,
        gravityScale: 0,
        linearVelocity: v(66, 0, 0),
        ccd: continuous ? 'static' : 'discrete',
      }),
    );

    for (const node of this.trail) {
      node.position.x = 0;
      node.visible = true;
    }
  }

  private courier(): void {
    this.spatialRoot.addChild(this.robot);
    this.mesh(this.tube, this.gold, 0, 0, 0, this.robot).setScale(0.39, 0.84, 0.39);

    for (const y of [-0.42, 0.42]) {
      this.mesh(this.sphere, this.gold, 0, y, 0, this.robot).setScale(0.39, 0.39, 0.39);
    }

    this.mesh(this.sphere, this.navy, 0, 0.32, 0.25, this.robot).setScale(0.352, 0.24, 0.21);
    this.mesh(this.tube, this.navy, 0, -0.16, 0, this.robot).setScale(0.4, 0.14, 0.4);

    for (const x of [-1, 1]) {
      this.mesh(this.sphere, this.light, 0.14 * x, 0.35, 0.44, this.robot).setScale(0.056, 0.09, 0.05);
      this.mesh(this.sphere, this.orange, 0.41 * x, 0, 0, this.robot).setScale(0.12, 0.21, 0.12);
      this.mesh(this.sphere, this.navy, 0.19 * x, -0.65, 0.06, this.robot).setScale(0.16, 0.16, 0.23);
    }

    this.pilot = new CharacterController3D(this.physics, {
      position: spawn,
      radius: 0.39,
      halfHeight: 0.42,
      // The leading edge meets the first riser while the capsule is still on the slope.
      stepHeight: 0.38,
      mask: 1,
      snapDistance: 0.16,
    });
    this.robot.position.copy(this.pilot.position);
  }

  private restart(automatic: boolean): void {
    this.automatic = automatic;
    this.pilot.teleport(spawn);
    this.stage = 0;
    this.jumping = false;
    this.vertical = 0;
    this.robot.position.copy(this.pilot.position);
  }

  public override fixedUpdate(dt: Seconds): void {
    if (!this.playing) {
      return;
    }

    const phase = (this.tick++ + 240) % 480;
    const progress = Math.max(0, Math.min(1, (phase < 240 ? phase - 100 : 480 - phase) / 140));
    this.ferry.body.setTarget(this.ferryTarget.set(1.52 + 2.96 * progress, level - 0.24, 0));
    this.physics.step(dt);
    const move = this.actions.move.value;
    let dx = move.x;
    const x = this.pilot.position.x;

    if (dx !== 0 || move.y !== 0) {
      this.automatic = false;
    }

    if (this.automatic) {
      if (this.stage === 0 && x >= -0.75 && phase < 50) {
        this.stage = 1;
      }

      if (this.stage === 1 && x >= 1.38) {
        this.stage = 2;
      }

      if (this.stage === 2 && phase >= 240 && phase < 340) {
        this.stage = 3;
      }

      if (this.stage === 3 && x >= 8.2) {
        this.stage = 4;
      }

      dx = (this.stage === 0 && x < -0.75) || this.stage === 1 || this.stage === 3 ? 1 : 0;
    }

    if (this.pilot.grounded) {
      this.vertical = 0;
    }

    if (this.jumping) {
      this.vertical = 5.6;
    }

    this.jumping = false;

    // Ground snapping handles the descent. Avoid applying gravity along resting slopes.
    if (!this.pilot.grounded) {
      this.vertical -= 13 * dt;
    }

    this.pilot.move(this.displacement.set(dx * 4.3 * dt, this.vertical * dt, move.y * 4.3 * dt), dt);

    if (this.pilot.ceiling) {
      this.vertical = Math.min(this.vertical, 0);
    }

    if (this.pilot.position.y < -1.6) {
      this.restart(this.automatic);
    }

    if (!this.escaped && Math.abs(this.ball.position.x) > 7.2) {
      this.escaped = true;
      this.ball.setActive(false);

      for (const node of this.trail) {
        node.visible = false;
      }
    }

    for (let i = this.trail.length - 1; i > 0; i--) {
      this.trail[i]!.position.x = this.trail[i - 1]!.position.x;
    }

    this.trail[0]!.position.x = this.ball.position.x;
  }

  protected override stepWorld(): void {
    this.ferry.sync();
    this.mill.sync();
    this.robot.position.copy(this.pilot.position);
    const p = this.pilot.position;
    this.promptLabel.text =
      p.x >= 7.6 && this.pilot.grounded ? 'Delivery complete' : this.automatic ? (prompts[this.stage] ?? 'Arrived') : 'Manual control';
    this.stats.text = `${this.pilot.grounded ? 'Grounded' : 'Airborne'}   /   ${p.y.toFixed(
      2,
    )} m   /   ${this.mill.body.angularVelocity.z.toFixed(1)} rad/s`;
  }

  public override update(delta: Seconds): void {
    super.update(delta);
    this.status.text = `${this.app.backend.backendType.toUpperCase()}  ·  66 m/s ball  ·  ${
      this.escaped ? 'Missed the plate. Enable CCD to relaunch.' : `${this.reflections} plate hits`
    }`;
  }
}

export const app = new Application({
  backend: { type: spatialBackend() },
  scenes: { TideRunnerScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: Color.black,
});
await startExample(app, () => app.start(TideRunnerScene));
