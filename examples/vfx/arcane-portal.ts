import { Application, Color, FixedResolutionCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import { Keyboard } from '@codexo/exojs/input';
import { Rectangle } from '@codexo/exojs/math';
import { Container, Graphics, RadialGradient, type RenderingContext, ScaleModes, Sprite, type Texture } from '@codexo/exojs/rendering';
import { DistortionField, DistortionPass, DistortionSource, OpticalGlow } from '@codexo/exojs/vfx';
import { assets } from '@codexo/exojs-assets';
import { startExample } from '@examples/runtime';

const width = 1088;
const height = 612;
const gate = { x: 544, y: 217, radius: 104 };
const wand = { x: 591, y: 448 };

const glow = (x: number, y: number, radius: number, color: number, ring = false): Graphics => {
  const halo = new Graphics().setPosition(x, y);
  halo.fillStyle = new RadialGradient(
    [
      { offset: 0, color: ring ? Color.transparentBlack : new Color(color) },
      { offset: ring ? 0.66 : 0.12, color: new Color(color) },
      { offset: 1, color: Color.transparentBlack },
    ],
    [0.5, 0.5],
    0.5,
  );
  halo.drawRectangle(-radius, -radius, 2 * radius, 2 * radius);

  return halo;
};

class PortalScene extends Scene {
  // All three forces share a single capture of the chamber.
  private readonly room = this.track(new Container());
  private readonly field = this.track(
    new DistortionField({ width: 272, height: 153, bounds: { x: 0, y: 0, width, height }, maxSources: 3 }),
  );
  private readonly lens = this.field.add(new DistortionSource({ ...gate, kind: 'lens', radius: 132 }));
  private readonly swirl = this.field.add(new DistortionSource({ ...gate, kind: 'swirl', radius: 164 }));
  private readonly wave = this.field.add(new DistortionSource({ kind: 'wave', thickness: 0.12, chromatic: 0.04 }));
  private readonly distortion = this.track(new DistortionPass(this.room, this.field));
  private readonly ward = this.track(new OpticalGlow({ ...gate, mode: 'shield', color: [0.02, 0.64, 1], intensity: 1.75, resolution: 1 }));
  private readonly portal = this.track(
    new OpticalGlow({ ...gate, mode: 'portal', color: [0.49, 0.09, 1], thickness: 0.046, resolution: 1 }),
  );
  private readonly halo = this.track(glow(gate.x, gate.y, 158, 0x14648b, true));
  private readonly seal = new Container().setPosition(gate.x, gate.y);
  private readonly trail: Graphics[] = [];
  private readonly ripple = new Graphics();
  private readonly flare = glow(wand.x, wand.y, 100, 0xff924c);
  private readonly torches: Graphics[] = [];
  private readonly motes: Graphics[] = [];
  private wizard!: Sprite;
  private elapsed = 0;
  private castTime = Infinity;
  private hitTime = Infinity;
  private aimX = gate.x;
  private aimY = gate.y;
  private wardAge = Infinity;

  override async load(): Promise<void> {
    const atlas = await this.loader.load({
      ...assets.textures.tinyDungeonTiles,
      textureOptions: { scaleMode: ScaleModes.Nearest, generateMipMap: false },
    });
    this.buildChamber(atlas);
  }

  override init(): void {
    this.app.input.onPointerDown.add(this.cast);
    this.inputs.onTrigger(Keyboard.Space, () => this.cast(null, gate.x, gate.y));
    this.inputs.onTrigger(Keyboard.R, () => {
      this.castTime = this.hitTime = Infinity;
      this.wardAge = Infinity;
      this.elapsed = 0;
    });
  }

  private buildChamber(atlas: Texture): void {
    // Tiny Dungeon has twelve columns of 16-pixel tiles. Crop the baked-in
    // sand from the bases of the columns and fountains on our blue floor.
    const tile = (index: number, x: number, y: number, tint = 0xffffff, size = 64) => {
      const frame = new Rectangle((index % 12) * 16, Math.floor(index / 12) * 16, 16, index === 30 ? 3 : index === 32 ? 13 : 16);
      const sprite = new Sprite(atlas)
        .setTextureFrame(frame)
        .setPosition(x, y)
        .setScale(size / 16)
        .setTint(new Color(tint));
      this.room.addChild(sprite);

      return sprite;
    };

    for (let col = 0; col < 17; col++) {
      const x = col * 64;
      const edge = Math.abs(col - 8);

      for (let row = 0; row < 10; row++) {
        const y = row * 64;

        if (row < 4) {
          tile(row === 3 ? 28 : row === 1 && edge === 6 ? 41 : 40, x, y, edge > 6 ? 0x383056 : 0x544979);
        } else {
          const floor = (row + col) % 3 === 0 ? 49 : 48;
          const light = Math.max(0, 1 - Math.hypot((col - 8) / 9, (row - 4) / 8));
          tile(floor, x, y).setTint(new Color(21 + 32 * light, 39 + 48 * light, 101 + 140 * light));
        }
      }

      if (edge <= 3) {
        tile(37, x, 320, 0x8c88bd);
      }

      if (edge >= 5) {
        tile(28, x, 548, 0x312c55);
      }

      if (edge === 8) {
        for (let row = 0; row < 9; row++) {
          tile(58, x, row * 64, 0x282640);
        }
      }
    }

    // A recessed gateway, two flowing gargoyles and a pair of torchlit piers.
    for (const side of [-1, 1]) {
      const pillarX = 512 + side * 192;
      tile(6, pillarX, 44, 0x6773b4);
      tile(18, pillarX, 108, 0xaaa1dd);
      tile(30, pillarX, 172, 0xaaa1dd);
      const fountainX = 512 + side * 320;
      tile(20, fountainX, 128, 0xaecbf6);
      tile(32, fountainX, 192, 0xaecbf6);
      this.room.addChild(glow(fountainX + 32, 198, 98, 0x0b6779));

      for (const row of [1, 6]) {
        const x = 512 + side * (row === 1 ? 448 : 288);
        const y = row * 64;
        tile(6, x, y, 0x8c7190);
        tile(18, x, y + 64, 0x8c7190);
        tile(30, x, y + 128, 0x8c7190);

        const fire = glow(x + 32, y + 24, 174, 0xff6327);
        this.room.addChild(fire);
        this.torches.push(fire);
        tile(29, x, y + 4);
        this.room.addChild(glow(x + 32, y + 24, 46, 0xffdb62));
      }
    }

    tile(10, 416, 64, 0x9693c8, 128);
    tile(11, 544, 64, 0x9693c8, 128);
    tile(22, 416, 192, 0x9693c8, 128);
    tile(23, 544, 192, 0x9693c8, 128);
    tile(90, 132, 316, 0xb38fb6);
    tile(115, 188, 336, 0xc3b3df);
    tile(74, 896, 296, 0xa699ce);
    tile(116, 900, 272, 0xc3b3df);
    this.room.addChild(glow(gate.x, gate.y, 296, 0x2a267b), glow(544, 324, 210, 0x3064bd).setScale(1, 0.23));

    const crest = new Graphics();
    crest.fillColor = new Color(0x121133);
    crest.lineColor = new Color(0x5dfeff);
    crest.lineWidth = 3;
    crest.drawStar(0, 0, 4, 68, 31);
    crest.drawCircle(0, 0, 35);
    crest.lineWidth = 0;
    crest.fillColor = new Color(0xffde82);
    crest.drawCircle(0, -8, 12);
    crest.drawPolygon([-5, -4, 5, -4, 11, 20, -11, 20]);
    this.seal.addChild(glow(0, 0, 85, 0x076fae), crest);
    const shadow = new Graphics();
    shadow.fillColor = new Color(6, 7, 23, 0.75);
    shadow.drawEllipse(544, 552, 65, 13);
    this.room.addChild(glow(544, 536, 175, 0x423790).setScale(1, 0.42), shadow);
    this.wizard = tile(84, 488, 444, 0xffffff, 112);
    tile(130, 527, 448, 0xffffff, 112).setRotation(13);
    this.ripple.fillColor = Color.transparentBlack;
    this.ripple.lineColor = new Color(0xffdfad);
    this.ripple.lineWidth = 1;
    this.ripple.drawCircle(0, 0, 110);
    this.root.addChild(this.seal, this.flare, this.ripple);

    for (let i = 0; i < 16; i++) {
      const spark = new Graphics();
      spark.fillColor = new Color(255, 255 - i * 9, 205 - i * 12);
      spark.drawCircle(0, 0, 13 - i * 0.8);
      this.trail.push(spark);
      this.root.addChild(spark);
    }

    for (let i = 0; i < 60; i++) {
      const mote = new Graphics();
      mote.fillColor = new Color(i % 3 === 0 ? 0x67fbff : 0xffbb60);
      mote.drawRectangle(-2, -2, 4, 4);
      this.motes.push(mote);
      this.root.addChild(mote);
    }
  }

  private readonly cast = (_pointer: unknown, x: number, y: number): void => {
    this.aimX = x;
    this.aimY = y;
    this.castTime = 0;
  };

  private impact(): void {
    this.hitTime = 0;
    this.wave.x = this.aimX;
    this.wave.y = this.aimY;

    if (Math.hypot(this.aimX - gate.x, this.aimY - gate.y) <= gate.radius) {
      this.ward.impact(this.aimX, this.aimY, 1.3);
      this.wardAge = 0;
    }
  }

  override update(delta: Seconds): void {
    const dt = Math.min(delta, 1 / 15);
    this.elapsed += dt;
    this.hitTime += dt;
    this.wardAge += dt;
    this.ward.time = this.portal.time = this.elapsed;
    const flight = 0.32;

    if (this.castTime < flight && this.castTime + dt >= flight) {
      this.impact();
    }

    this.castTime += dt;
    this.wave.enabled = this.hitTime < 1.1;

    if (this.wave.enabled) {
      this.wave.radius = 7 + this.hitTime * 620;
      this.wave.strength = 52 * Math.exp(-this.hitTime * 2.7);
    }

    this.ripple.visible = this.hitTime < 0.7;

    if (this.ripple.visible) {
      this.ripple.setPosition(this.wave.x, this.wave.y).setScale(this.wave.radius / 110);
      this.ripple.alpha = 0.85 * (1 - this.hitTime / 0.7) ** 2;
    }

    // Let the hit travel across the shield before revealing the vortex.
    const active = this.wardAge > 0.42 && this.wardAge < 4.2;
    this.portal.intensity = active ? 2.7 + 2 * Math.exp(-this.wardAge) : 0;
    this.lens.strength = active ? 72 : 26;
    this.swirl.strength = active ? 80 + 16 * Math.sin(this.elapsed * 3) : 4;
    this.halo.visible = !active;
    this.seal.visible = !active;
    this.seal.setScale(1 + 0.06 * Math.sin(this.elapsed * 2.7));
    this.seal.y = gate.y + 7 * Math.sin(this.elapsed * 2.2);
    this.wizard.y = 444 + Math.round(2 * Math.sin(this.elapsed * 3)) - 10 * Math.max(0, 1 - this.castTime / flight);
    this.flare.alpha = 0.55 + 0.15 * Math.sin(this.elapsed * 5);

    for (const [index, fire] of this.torches.entries()) {
      fire.alpha = 0.49 + 0.12 * Math.sin(this.elapsed * 11 + index * 2);
    }

    for (let i = 0; i < this.motes.length; i++) {
      const mote = this.motes[i];
      const age = (i * 0.618 + this.elapsed * (0.14 + (i % 6) * 0.02)) % 1;
      mote.alpha = Math.sin(age * Math.PI) ** 2;
      mote.setPosition(120 + ((i * 73) % 846) + Math.sin(age * 7 + i) * 16, 500 - age * 422);
    }

    for (let i = 0; i < this.trail.length; i++) {
      const spark = this.trail[i];
      const t = (this.castTime - i * 0.012) / flight;
      spark.visible = t >= 0 && t <= 1;

      if (spark.visible) {
        const x = wand.x + (this.aimX - wand.x) * t;
        const y = wand.y + (this.aimY - wand.y) * t - 45 * Math.sin(t * Math.PI);
        spark.setPosition(x, y);
      }
    }
  }

  override draw(context: RenderingContext): void {
    this.distortion.execute(context);
    context.render(this.halo);

    if (this.portal.intensity > 0) {
      this.portal.execute(context);
    } else {
      this.ward.execute(context);
    }

    context.render(this.root);
  }

  override destroy(): void {
    this.app.input.onPointerDown.remove(this.cast);
    super.destroy();
  }
}

const app = new Application({
  scenes: { PortalScene },
  canvas: { width, height, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  rendering: { color: { workingFormat: 'hdr', exposure: 0.16 } },
  clearColor: new Color(0x070722),
});
await startExample(app, () => app.start(PortalScene));
