import { Application, Color, FixedResolutionCanvasSizing, Scene, type Seconds, SystemOrder } from '@codexo/exojs';
import { Keyboard, type Pointer } from '@codexo/exojs/input';
import { BoxShape, CircleShape, PhysicsBody, PhysicsWorld } from '@codexo/exojs/physics/2d';
import { Graphics, LinearGradient, type RenderingContext, Text } from '@codexo/exojs/rendering';
import { startExample } from '@examples/runtime';

const floorY = 523;
const radius = 55;
const startY = 146;
const surfaces = [
  { name: 'Wood', friction: 0.45, restitution: 0.4, base: 0xc3623a, edge: 0x7d3440, light: 0xffae51 },
  { name: 'Metal', friction: 0.08, restitution: 0.85, base: 0x438db4, edge: 0x22517c, light: 0xaceaef },
  { name: 'Stone', friction: 0.9, restitution: 0.08, base: 0x85789a, edge: 0x494768, light: 0xbdb9cc },
];

const paint = (g: Graphics, color: number, alpha = 1): Graphics => {
  g.fillColor = new Color(color, alpha);

  return g;
};

class MaterialsPlaygroundScene extends Scene {
  private world!: PhysicsWorld;
  private readonly balls: Array<{
    body: PhysicsBody;
    startX: number;
    sprite: Graphics;
    label: Text;
    stats: Text;
    burst: Graphics;
    shadow: Graphics;
    age: number;
    speed: number;
  }> = [];
  private readonly stage = this.track(new Graphics());
  private readonly hint = this.track(
    new Text('Tap to drop   ·   Hold to compare', { fontSize: 34, fontWeight: '700', fillColor: new Color(0x173d67) }),
  )
    .setPosition(640, 54)
    .setAnchor(0.5);
  private pressed: number | null = null;
  private held = 0;
  private compare = false;

  override init(): void {
    this.world = this.systems.add(new PhysicsWorld({ gravity: { x: 0, y: 1000 } }), { order: SystemOrder.Physics });
    this.drawSky();

    surfaces.forEach((surface, index) => {
      const x = 230 + index * 410;
      const startX = x - 92;
      this.drawPlatform(x, index);
      const floor = new PhysicsBody({ type: 'static', position: { x, y: floorY + 50 } });
      floor.addCollider({ shape: new BoxShape(370, 100), friction: surface.friction, restitution: surface.restitution });
      this.world.add(floor);

      const sprite = this.drawBall(index);
      const body = this.world.attach(sprite, {
        type: 'dynamic',
        position: { x: startX, y: startY },
        shape: new CircleShape(radius),
        // The same smooth ball slides on all three surfaces. Lock rotation to isolate sliding friction.
        fixedRotation: true,
        friction: 0.016,
        restitution: 0,
      });

      const lettering = { fontWeight: '800' as const, fillColor: Color.white, outlineColor: new Color(surface.edge), outlineWidth: 3 };
      const label = this.track(new Text(surface.name, { ...lettering, fontSize: 46 }))
        .setAnchor(0.5)
        .setPosition(x, floorY + 71);
      const stats = this.track(
        new Text(`${surface.name}\nBounce  ${surface.restitution}\nFriction  ${surface.friction}`, {
          ...lettering,
          fontSize: 28,
          align: 'center',
        }),
      )
        .setAnchor(0.5)
        .setPosition(x, floorY + 71);
      const shadow = paint(this.track(new Graphics()), 0x273452, 0.42).drawEllipse(0, 0, 49, 9);
      const burst = paint(this.track(new Graphics()), 0xfff79b);

      for (const side of [-1, 1]) {
        burst.drawStar(71 * side, -42, 4, 24, 8).drawStar(98 * side, -18, 4, 10, 4);
      }

      this.balls.push({ sprite, body, startX, label, stats, shadow, burst, age: 1, speed: 0 });
    });
    this.app.input.onPointerDown.add(this.press);
    this.app.input.onPointerUp.add(this.release);
    this.app.input.onPointerCancel.add(this.cancel);
    this.inputs.onStart(Keyboard.C, () => {
      this.compare = true;
    });
    this.inputs.onStop(Keyboard.C, () => {
      this.compare = false;
    });
    this.inputs.onTrigger([Keyboard.R, Keyboard.Space], () => this.reset());
    this.reset();
  }

  private drawSky(): void {
    const g = this.stage;
    g.fillStyle = new LinearGradient(
      [
        { offset: 0, color: new Color(0x61cbf0) },
        { offset: 1, color: new Color(0xfff3c6) },
      ],
      [0, 0],
      [0, 1],
    );
    g.drawRectangle(0, 0, 1280, 720);
    paint(g, 0xfffcde).drawCircle(1126, 143, 76);

    const cloud = (x: number, y: number, r: number): void => {
      paint(g, 0xf3ffff)
        .drawRoundedRectangle(x - 2 * r, y - r, 4 * r, r, r / 2)
        .drawCircle(x - r * 0.45, y - r, r)
        .drawCircle(x + r * 0.64, y - r * 0.77, r * 0.72);
    };

    cloud(60, 246, 64);
    cloud(432, 187, 38);
    cloud(824, 280, 54);
    cloud(1190, 216, 49);

    for (let i = 0; i < 9; i++) {
      const x = i * 176 - 40;
      const h = 156 + Math.cos(i * 2.7) * 63;
      paint(g, 0x83cebf).drawRoundedRectangle(x, 704 - h - 112, 125, h + 193, 62);
      paint(g, 0xb0ebc8).drawRoundedRectangle(x + 17, 643 - h, 12, 52, 6);
    }

    for (let i = 0; i < 8; i++) {
      paint(g, 0x41b299).drawEllipse(i * 204, 677, 189, 136 + 32 * Math.sin(i * 2.1));
    }

    for (let i = 0; i < 18; i++) {
      paint(g, 0x268982).drawCircle(i * 83, 736, 75 + 28 * Math.sin(i * 3.5));
      paint(g, 0x76ca86).drawCircle(i * 83, 782, 79 + 30 * Math.cos(i * 2.2));
    }
  }

  private drawPlatform(x: number, index: number): void {
    const g = this.stage;
    const surface = surfaces[index]!;
    const y = floorY;
    paint(g, surface.edge).drawRoundedRectangle(x - 189, y - 3, 378, 144, 27);
    paint(g, surface.base).drawRoundedRectangle(x - 182, y + 5, 364, 118, 20);
    paint(g, surface.light).drawRoundedRectangle(x - 182, y + 3, 364, 24, 12);

    if (index === 0) {
      for (let i = 0; i < 4; i++) {
        const side = i % 2 === 0 ? -1 : 1;
        const l = 20 + i * 9;
        paint(g, surface.light, 0.65)
          .drawRoundedRectangle(x - 166, y + 39 + i * 21, l, 7, 3)
          .drawRoundedRectangle(x + 92, y + 44 + i * 21, 60 - l / 2, 6, 3);
        paint(g, surface.edge, 0.6).drawEllipse(x + 146 * side, y + 49 + i * 17, 13, 5);
      }
    } else if (index === 1) {
      for (let i = 0; i < 6; i++) {
        const left = x - 151 + i * 55;
        paint(g, 0xffffff, 0.66).drawPolygon([left, y + 26, left + 14, y + 3, left + 39, y + 3, left + 25, y + 26]);
      }

      for (const side of [-1, 1]) {
        for (const h of [52, 97]) {
          paint(g, surface.edge).drawCircle(x + 145 * side, y + h, 12);
          paint(g, surface.light).drawCircle(x + 145 * side, y + h - 3, 8);
        }
      }
    } else {
      for (const side of [-1, 1]) {
        const left = x + 115 * side;
        paint(g, surface.edge).drawRoundedRectangle(left, y + 4, 6, 120, 3);
        paint(g, surface.edge).drawRectangle(side === 1 ? left : x - 182, y + 62, 66, 7);
        paint(g, surface.light)
          .drawRoundedRectangle(x - 158 * side - 7, y + 44, 19, 9, 4)
          .drawCircle(x + 141 * side, y + 90, 6);
      }
    }
  }

  private drawBall(index: number): Graphics {
    const ball = this.track(new Graphics());
    paint(ball, 0x863342).drawCircle(0, 0, radius);
    paint(ball, 0xff8029).drawCircle(0, 0, radius - 5);
    paint(ball, 0xffd447).drawEllipse(0, -6, 50, 44);
    paint(ball, 0xfff8bf).drawEllipse(-17, -34, 11, 6).drawCircle(-31, -24, 4);

    for (const side of [-1, 1]) {
      paint(ball, 0xff7861).drawEllipse(31 * side, 9, 9, 6);
      paint(ball, 0x382842).drawEllipse(20 * side, -5, 6, index === 2 ? 3 : 10);

      if (index !== 2) {
        paint(ball, 0xffffff).drawCircle(20 * side + 2, -9, 2.4);
      }
    }

    if (index === 1) {
      paint(ball, 0x382842).drawEllipse(0, 14, 10, 12);
      paint(ball, 0xff7970).drawEllipse(0, 20, 7, 4);
    } else {
      ball.lineWidth = 5;
      ball.lineColor = new Color(0x382842);
      ball.drawArc(0, 7, 10, 0.25, Math.PI - 0.25);
    }

    return ball;
  }

  private readonly press = (pointer: Pointer, _x: number, _y: number, button = 0): void => {
    if (this.pressed === null && button === 0) {
      this.pressed = pointer.id;
      this.held = 0;
    }
  };

  private readonly release = (pointer: Pointer, x: number, y: number): void => {
    if (this.pressed !== pointer.id) {
      return;
    }

    if (this.held < 0.24) {
      this.reset(y >= floorY ? Math.max(0, Math.min(2, Math.round((x - 230) / 410))) : undefined);
    }

    this.cancel();
  };

  private readonly cancel = (): void => {
    this.pressed = null;
    this.held = 0;
  };

  private reset(only?: number): void {
    this.balls.forEach((ball, i) => {
      if (only !== undefined && only !== i) {
        return;
      }

      const { body, startX } = ball;
      body.setTransform({ x: startX, y: startY }, 0);
      body.linearVelocityX = 90;
      body.linearVelocityY = 0;
      body.angularVelocity = 0;
      ball.age = 1;
      ball.speed = 0;
    });
  }

  override update(delta: Seconds): void {
    if (this.pressed !== null) {
      this.held += delta;
    }

    for (const ball of this.balls) {
      const { body, shadow, burst } = ball;

      if (ball.speed > 120 && body.linearVelocityY <= 0) {
        ball.age = 0;
        burst.setPosition(body.x, floorY);
      }

      ball.speed = body.linearVelocityY;
      ball.age = Math.min(1, ball.age + delta);
      burst.alpha = Math.max(0, 1 - ball.age * 3);
      burst.setScale(0.75 + ball.age * 1.6);
      shadow.setPosition(body.x, floorY + 4);
      shadow.setScale(1 - (floorY - body.y - radius) / 560);
    }
  }

  override draw(context: RenderingContext): void {
    context.render(this.stage);
    const compare = this.compare || this.held >= 0.24;

    for (const { sprite, label, stats, burst, shadow } of this.balls) {
      context.render(shadow);
      context.render(sprite);

      if (burst.alpha > 0) {
        context.render(burst);
      }

      context.render(compare ? stats : label);
    }

    this.hint.text = compare ? 'Surface properties' : 'Tap to drop   ·   Hold to compare';
    context.render(this.hint);
  }

  override destroy(): void {
    this.app.input.onPointerDown.remove(this.press);
    this.app.input.onPointerUp.remove(this.release);
    this.app.input.onPointerCancel.remove(this.cancel);
    super.destroy();
  }
}

const app = new Application({
  scenes: { MaterialsPlaygroundScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(0x61cbf0),
});

await startExample(app, () => app.start(MaterialsPlaygroundScene));
