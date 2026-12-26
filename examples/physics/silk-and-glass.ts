import { Application, Color, FixedResolutionCanvasSizing, Graphics, Label, Mesh, type Pointer, Scene, type Seconds } from '@codexo/exojs';
import { BoxShape, Cloth2D, Fracture2D, type FragmentGroup, PhysicsBody, PhysicsWorld, PolygonShape } from '@codexo/exojs/physics';

const columns = 25,
  rows = 21;
const glass = new PolygonShape([
  { x: 0, y: -154 },
  { x: 120, y: -55 },
  { x: 94, y: 86 },
  { x: 0, y: 154 },
  { x: -94, y: 86 },
  { x: -120, y: -55 },
]);
const gold = new Color(0xffcb78);
const center = { x: 927, y: 352 };
const inks = [0x41bdb4, 0x71eed3, 0x409baf, 0xffcb78].map(c => new Color(c));

class SilkAndGlass extends Scene {
  private readonly world = this.track(new PhysicsWorld({ gravity: { x: 0, y: 780 } }));
  private readonly brush = { x: 200, y: 451 };
  private readonly target = { ...this.brush };
  private readonly sheet = this.track(
    new Cloth2D({
      columns,
      rows,
      width: 384,
      height: 320,
      origin: { x: 160, y: 184 },
      pins: [0, 6, 12, 18, 24],
      obstacles: [{ center: this.brush, radius: 36 }],
      stretch: 0.00004,
      shear: 0.0003,
      bend: 0.001,
      area: 0.05,
      damping: 5,
    }),
  );
  private readonly fabric = new Mesh({
    vertices: new Float32Array(columns * rows * 2),
    indices: this.sheet.indices,
    colors: Uint32Array.from({ length: columns * rows }, (_, i) => {
      const x = Math.abs((i % columns) - 12),
        y = Math.abs(Math.floor(i / columns) - 10);

      return new Color(x + y === 7 || x === 11 || y === 9 ? 0xffcb78 : x + y < 7 ? 0x8e2647 : i % 2 ? 0xfa7962 : 0xec4758).toRgba8();
    }),
  });
  private readonly art = new Graphics();
  private crystal!: PhysicsBody;
  private shards?: FragmentGroup<PhysicsBody>;
  private clock = 0;

  override init(): void {
    const backdrop = new Graphics();
    backdrop.fillColor = new Color(0x243451);

    for (let i = 0; i < 80; i++) {
      backdrop.drawCircle((i * 277) % 1280, 120 + ((i * 137) % 485), 1 + (i % 3));
    }

    backdrop.fillColor = new Color(0x25354b);
    backdrop.drawRectangle(0, 610, 1280, 110);
    backdrop.fillColor = gold;
    backdrop.drawRectangle(131, 177, 442, 8);
    backdrop.drawRectangle(0, 610, 1280, 2);
    const title = new Label('Silk & Glass', { fontFamily: 'Georgia', fontSize: 46, fillColor: new Color(0xfff0ce) });
    title.setPosition(78, 39);
    const hint = new Label('Move the gold brush through the silk.   Click the glass to cut it.   Click again to recast.', {
      fontSize: 20,
      fillColor: new Color(0xe4ddca),
    });
    hint.setPosition(78, 653);
    this.root.addChild(backdrop, title, hint, this.fabric, this.art);
    this.world.add(new PhysicsBody({ type: 'static', position: { x: 640, y: 660 }, colliders: [{ shape: new BoxShape(1280, 100) }] }));
    this.cast();
    this.app.input.onPointerMove.add(this.move);
    this.app.input.onPointerDown.add(this.cut);
  }

  private cast(): void {
    this.shards?.destroy();
    this.shards = undefined;
    this.crystal = this.world.add(
      new PhysicsBody({ type: 'static', position: center, colliders: [{ shape: glass, density: 0.0001, restitution: 0.35 }] }),
    );
  }

  private readonly move = (_: Pointer, x: number, y: number): void => {
    this.target.x = Math.min(600, Math.max(70, x));
    this.target.y = Math.min(565, Math.max(235, y));
  };

  private readonly cut = (_: Pointer, x: number, y: number): void => {
    if (x < 640) {
      return;
    }

    if (this.shards) {
      this.cast();

      return;
    }

    if (!this.world.queryPoint({ x, y }).some(c => c.body === this.crystal)) {
      return;
    }

    const slope = Math.round((x - center.x) / 15) / 12;
    // The pointer steers two intersecting cuts through the solid interior.
    const point = { x: 80 * slope, y: 6 * Math.round((y - center.y) / 15) };
    const plan = new Fracture2D(glass, [
      { point, normal: { x: 1, y: slope } },
      { point, normal: { x: 0.35 - slope, y: 1 } },
    ]);
    this.shards = plan.activate(this.world, this.crystal, { fragment: 0, point: { x, y }, impulse: { x: -195, y: -315 } });
  };

  override fixedUpdate(dt: Seconds): void {
    this.clock += dt;
    this.brush.x += Math.max(-540 * dt, Math.min(540 * dt, this.target.x - this.brush.x));
    this.brush.y += Math.max(-540 * dt, Math.min(540 * dt, this.target.y - this.brush.y));
    this.world.step(dt);
    this.sheet.setAcceleration({ x: 180 * Math.sin(this.clock * 2), y: 600 });
    this.sheet.step(dt);
  }

  override update(): void {
    this.sheet.sync(this.fabric, this.app.frameAlpha);
    const g = this.art;
    g.clear();
    g.fillColor = gold;
    g.drawCircle(this.brush.x, this.brush.y, 36);
    g.fillColor = new Color(0xfff1bc);
    g.drawCircle(this.brush.x - 9, this.brush.y - 10, 12);
    g.lineWidth = 3;
    g.lineColor = new Color(0x152338);
    const pieces = this.shards?.bodies ?? [this.crystal];
    pieces.forEach((b, i) => {
      g.fillColor = inks[i]!;
      g.drawPolygon([...b.colliders[0]!.worldVertices]);
    });

    if (!this.shards) {
      g.fillColor = inks[1]!;
      g.drawPolygon([927, 198, 1047, 297, 927, 409, 807, 297]);
      g.fillColor = inks[2]!;
      g.drawPolygon([807, 297, 927, 409, 927, 506, 833, 438]);
    }
  }

  override destroy(): void {
    this.app.input.onPointerMove.remove(this.move);
    this.app.input.onPointerDown.remove(this.cut);
    super.destroy();
  }
}

const app = new Application({
  scenes: { SilkAndGlass },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(0x122139),
});
await app.start(SilkAndGlass);
