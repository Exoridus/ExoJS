import { Application, Color, FixedResolutionCanvasSizing, type Seconds } from '@codexo/exojs';
import { PhysicsDebug3D } from '@codexo/exojs/debug/physics';
import { PhysicsBinding3D, type PhysicsBody3D } from '@codexo/exojs/physics/3d';
import { Graphics } from '@codexo/exojs/rendering';
import { createBox3D, createCylinder3D, createSphere3D, LitMaterial3D, Node3D } from '@codexo/exojs/rendering/3d';
import { startExample } from '@examples/runtime';
import { spatialBackend, SpatialShowcaseScene } from '@examples/spatial-showcase';
import { TransferStation } from '@examples/transfer';

class TransferScene extends SpatialShowcaseScene {
  protected override readonly heading = 'Transfer Station';
  protected override readonly subtitle =
    'One motor swings four linked hinges. The striped belt carries a crate and a capsule controller between reversals.';
  protected override readonly instructions = 'Right-drag orbit  ·  Scroll zoom';
  private readonly rig = new TransferStation();
  private readonly bindings: PhysicsBinding3D[] = [];
  private readonly rider = new Node3D();
  private readonly stripes: Node3D[] = [];
  private readonly lines = new Graphics();
  private readonly block = this.geometry(createBox3D());
  private readonly barrel = this.geometry(createCylinder3D(1, 1, 1, 32));
  private readonly sphere = this.geometry(createSphere3D(1, 24, 16));
  private debug!: PhysicsDebug3D;
  private show = false;

  private bind(body: PhysicsBody3D): Node3D {
    const node = new Node3D();
    this.spatialRoot.addChild(node);
    this.bindings.push(new PhysicsBinding3D(body, node).sync());

    return node;
  }

  protected override buildWorld(): void {
    this.track(this.rig.world);
    this.distance = 7.65;
    this.minimumDistance = 4;
    this.maximumDistance = 13;
    this.pitch = 0.26;
    this.yaw = 0.29;
    this.targetY = 1.56;
    this.view.clear = new Color(0x10162b);
    this.atmosphere.shadowExtent = 5;
    this.atmosphere.ambientIntensity = 0.84;
    this.atmosphere.fogStart = 9;
    this.atmosphere.fogEnd = 17;
    this.atmosphere.fogColor = [0.005, 0.009, 0.025];
    const banner = new Graphics();
    banner.fillColor = new Color(0x10162b, 0.86);
    banner.drawRectangle(0, 0, 1280, 118);
    this.root.addChild(this.lines, banner);
    this.debug = new PhysicsDebug3D(this.rig.world, this.view, this.lines);
    const paint = (color: number) => this.material(new LitMaterial3D({ color, specular: 0.57, emissive: 0.12 }));
    const ink = paint(0x16233d),
      slate = paint(0x34476a),
      orange = paint(0xff7849),
      mint = paint(0x1de4ca),
      cream = paint(0xffedc4);
    this.mesh(this.block, slate, 0, -0.12, 0).setScale(14, 0.24, 10);

    for (let i = -9; i <= 9; i++) {
      this.mesh(this.block, ink, 0, 0, i * 0.5).setScale(14, 0.002, 0.009);
      this.mesh(this.block, ink, i * 0.5, 0, 0).setScale(0.009, 0.002, 10);
    }

    this.mesh(this.block, ink, 0, 0.19, 0).setScale(4.2, 0.38, 1.08);
    this.mesh(this.block, mint, 0, 0.11, 0.54).setScale(3.9, 0.024, 0.01);

    for (const arm of this.rig.arms) {
      const link = this.bind(arm);
      this.mesh(this.block, arm.position.x < 0 ? orange : cream, 0, 0, 0, link).setScale(0.24, 1.75, 0.6);

      for (const y of [-0.875, 0.875]) {
        this.mesh(this.barrel, ink, 0, y, 0, link)
          .setScale(0.16, 1.3, 0.16)
          .setRotationEuler(0, Math.PI / 2);
        this.mesh(this.barrel, mint, 0, y, 0, link)
          .setScale(0.095, 1.32, 0.095)
          .setRotationEuler(0, Math.PI / 2);
      }
    }

    const belt = this.bind(this.rig.belt);
    this.mesh(this.block, ink, 0, 0, 0, belt).setScale(4.8, 0.22, 1.24);

    for (let i = 0; i < 16; i++) {
      const stripe = new Node3D();
      belt.addChild(stripe);
      this.mesh(this.block, mint, 0, 0.11, 0, stripe).setScale(0.045, 0.004, 1.24);
      this.mesh(this.block, mint, 0, 0.06, 0.62, stripe).setScale(0.045, 0.1, 0.004);
      this.stripes.push(stripe);
    }

    const cargo = this.bind(this.rig.cargo);
    this.mesh(this.block, orange, 0, 0, 0, cargo).setScale(0.54);

    for (const x of [-0.15, 0.15]) {
      this.mesh(this.block, cream, x, 0, 0, cargo).setScale(0.054, 0.544, 0.544);
    }

    this.spatialRoot.addChild(this.rider);
    this.mesh(this.barrel, mint, 0, 0, 0, this.rider).setScale(0.18, 0.44, 0.18);

    for (const y of [-0.22, 0.22]) {
      this.mesh(this.sphere, cream, 0, y, 0, this.rider).setScale(0.18);
    }

    this.mesh(this.sphere, ink, 0, 0.22, 0.11, this.rider).setScale(0.155, 0.076, 0.094);
    this.command('Reverse', 622, () => this.rig.reverse());
    this.command('Jump', 726, () => this.rig.jump());
    this.command('Reload', 830, () => this.rig.reload());
    this.command('Geometry', 934, () => {
      this.show = !this.show;
      this.lines.clear();
    });
  }

  public override fixedUpdate(h: Seconds): void {
    if (this.playing) {
      this.rig.step(h);
    }
  }

  protected override stepWorld(): void {
    for (const binding of this.bindings) {
      binding.sync(1);
    }

    const { x, y, z } = this.rig.rider.position;
    this.rider.setPosition(x, y, z);
    this.stripes.forEach((stripe, i) => stripe.setPosition(((i * 0.3 + this.rig.offset + 4.8) % 4.8) - 2.4, 0, 0));
  }

  public override update(delta: Seconds): void {
    super.update(delta);

    if (this.show) {
      this.debug.draw();
    }

    this.status.text = `Belt ${this.rig.speed.toFixed(2)} m/s  /  ${this.rig.rider.grounded ? 'Riding' : 'Airborne'}  /  Stops ±0.46 rad`;
  }

  public override destroy(): void {
    for (const binding of this.bindings) {
      binding.destroy();
    }

    super.destroy();
  }
}

export const app = new Application({
  backend: { type: spatialBackend() },
  scenes: { TransferScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: Color.black,
});
await startExample(app, () => app.start(TransferScene));
