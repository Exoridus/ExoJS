import { Application, Color, FixedResolutionCanvasSizing } from '@codexo/exojs';
import { AnimationClip, AnimationController } from '@codexo/exojs/animation';
import { ActionMap, Keyboard, VectorAction } from '@codexo/exojs/input';
import { PointLight3D } from '@codexo/exojs/lighting/3d';
import { Rectangle } from '@codexo/exojs/math';
import { ScaleModes, Texture } from '@codexo/exojs/rendering';
import {
  createArchBridge3D,
  createBox3D,
  createQuad3D,
  createTerrainGrid3D,
  InstancedMesh3D,
  LitMaterial3D,
  Sprite3D,
  UnlitMaterial3D,
} from '@codexo/exojs/rendering/3d';
import { startExample } from '@examples/runtime';
import {
  createVillageGeometry,
  gardenTree,
  spatialBackend,
  SpatialShowcaseScene,
  surfaceTexture,
  villageHouse,
} from '@examples/spatial-showcase';

const heroSheet = (): Texture => {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 48;
  const ctx = canvas.getContext('2d');

  if (ctx === null) {
    throw new Error('Pixel-art texture creation needs Canvas2D.');
  }

  for (let frame = 0; frame < 4; frame++) {
    const x = frame * 32;
    const step = frame % 2 === 0 ? 0 : 2;
    ctx.fillStyle = '#172d38';
    ctx.fillRect(x + 10, 34, 5, 9 - step);
    ctx.fillRect(x + 18, 34, 5, 7 + step);
    ctx.fillStyle = '#e5c783';
    ctx.fillRect(x + 9, 41 - step, 6, 3);
    ctx.fillRect(x + 18, 41 + step, 6, 3);
    ctx.fillStyle = '#7b293d';
    ctx.fillRect(x + 8, 20, 17, 18);
    ctx.fillStyle = '#ca6957';
    ctx.fillRect(x + 11, 19, 11, 15);
    ctx.fillStyle = '#f6d69d';
    ctx.fillRect(x + 11, 10, 12, 11);
    ctx.fillRect(x + 6, 25 + step, 4, 9);
    ctx.fillRect(x + 24, 23 - step, 3, 9);
    ctx.fillStyle = '#3e2e2f';
    ctx.fillRect(x + 9, 6, 16, 7);
    ctx.fillRect(x + 8, 10, 6, 7);
    ctx.fillStyle = '#f3e7c7';
    ctx.fillRect(x + 14, 23, 8, 3);
    ctx.fillStyle = '#29353a';
    ctx.fillRect(x + 19, 14, 2, 2);
    ctx.fillStyle = '#3d694b';
    ctx.fillRect(x + 6, 24, 5, 12);
    ctx.fillStyle = '#a4bca3';
    ctx.fillRect(x + 26, 19, 2, 19);
  }

  return new Texture(canvas, { scaleMode: ScaleModes.Nearest, generateMipMap: false });
};

class LanternValeScene extends SpatialShowcaseScene {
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
  private hero!: Sprite3D;
  private animation!: AnimationController;
  private bridgeRoute = true;
  private automatic = true;
  private readonly lanterns: PointLight3D[] = [];
  private fireflies!: InstancedMesh3D;

  protected override buildWorld(): void {
    this.distance = 34;
    this.pitch = 0.55;
    this.targetY = 0.8;
    this.inputs.attach(this.actions);

    const switchPath = (): void => {
      this.bridgeRoute = !this.bridgeRoute;
      this.automatic = true;
    };

    this.view.display.onPointerTap.add(switchPath);
    this.inputs.onTrigger(Keyboard.B, switchPath);
    this.inputs.onTrigger(Keyboard.Space, () => {
      this.playing = !this.playing;
    });
    const stone = this.material(new LitMaterial3D({ texture: this.track(surfaceTexture('stone')), color: 0xd9cfb4 }));
    const grass = this.material(new LitMaterial3D({ texture: this.track(surfaceTexture('grass')), color: 0xd2dc98, specular: 0 }));
    const roof = this.material(new LitMaterial3D({ texture: this.track(surfaceTexture('roof')), color: 0xa2c8cd }));
    const wood = this.material(new LitMaterial3D({ texture: this.track(surfaceTexture('wood')), color: 0xb29369 }));
    const leaves = this.material(new LitMaterial3D({ color: 0x6d8d62, specular: 0 }));
    const windows = this.material(new LitMaterial3D({ color: 0xffc968, emissive: 1.7 }));
    const village = createVillageGeometry(this);
    const heightAt = (x: number, z: number): number => (Math.abs(x) < 2.3 ? -0.65 : 0.08 + Math.sin(x * 0.35) * Math.cos(z * 0.3) * 0.18);
    this.mesh(this.geometry(createTerrainGrid3D(42, 35, 90, 60, heightAt)), grass, 0, -0.08, 0).name = 'Rolling riverbank';
    this.mesh(this.geometry(createBox3D(48, 1.6, 39)), this.material(new LitMaterial3D({ color: 0x2e4141 })), 0, -1.7, 0);
    const water = this.material(
      new LitMaterial3D({ color: 0x488b9b, opacity: 0.82, transparency: 'sorted', specular: 1.4, castShadow: false }),
    );
    this.mesh(this.geometry(createQuad3D(4.5, 35, { plane: 'xz', uvScaleV: 9 })), water, 0, -0.38, 0).name = 'River / sorted transparency';
    this.mesh(this.geometry(createArchBridge3D(10, 3.2, 2.5, 1.85, 24)), stone, 0, 0, 0).name = 'Stone bridge / above and below';
    const paths = this.geometry(createBox3D(5, 0.055, 3));
    this.mesh(paths, stone, -7, 0.12, 0);
    this.mesh(paths, stone, 7, 0.12, 0);

    for (const [x, z, scale] of [
      [-7, -5, 1.35],
      [6.8, -5.2, 1.25],
      [-11, -9, 1.15],
      [12, -8, 1.6],
      [8, 6, 0.9],
    ]) {
      villageHouse(this.spatialRoot, x ?? 0, z ?? 0, scale ?? 1, stone, roof, wood, windows, village);
    }

    for (let index = 0; index < 34; index++) {
      const x = (index % 2 === 0 ? -1 : 1) * (4 + ((index * 71) % 130) / 10);
      const z = -13 + ((index * 37) % 270) / 10;

      if (Math.abs(z) < 2.5) {
        continue;
      }

      gardenTree(this.spatialRoot, x, heightAt(x, z), z, 0.65 + (index % 5) * 0.14, wood, leaves, village);
    }

    const rocks = new InstancedMesh3D(village.crown, this.material(new LitMaterial3D({ color: 0x8b9b8e, specular: 0 })), {
      initialCapacity: 72,
    });

    for (let index = 0; index < 72; index++) {
      const x = (index % 2 === 0 ? -1 : 1) * (2.5 + (index % 5) * 0.11);
      const z = -16.3 + Math.floor(index / 2) * 0.92;
      rocks.add({
        position: { x, y: heightAt(x, z) + 0.06, z },
        scale: { x: 0.3 + (index % 4) * 0.04, y: 0.16 + (index % 3) * 0.03, z: 0.36 },
      });
    }

    rocks.name = 'Riverbank stones';
    this.spatialRoot.addChild(rocks);

    const post = this.geometry(createBox3D(0.1, 2.4, 0.1));
    const glow = this.geometry(createBox3D(0.25, 0.4, 0.25));

    for (const x of [-5.7, 5.7]) {
      this.mesh(post, wood, x, 1.2, 2);
      this.mesh(glow, windows, x, 2.35, 2);
      const lamp = new PointLight3D({ position: { x, y: 2.35, z: 2 }, color: [1, 0.43, 0.12], radius: 5.5, intensity: 3.2 });
      this.lanterns.push(lamp);
      this.atmosphere.pointLights.push(lamp);
    }

    const image = this.track(heroSheet());
    this.hero = new Sprite3D(image, {
      width: 1.1,
      height: 1.7,
      billboard: 'cylindrical',
      material: this.material(new LitMaterial3D({ transparency: 'cutout', cullMode: 'none', specular: 0 })),
    });
    this.hero.name = 'The traveler';
    this.hero.setTextureFrame(new Rectangle(0, 0, 32, 48));
    this.spatialRoot.addChild(this.hero);
    const walk = AnimationClip.frames(
      [0, 1, 2, 3].map(frame => new Rectangle(frame * 32, 0, 32, 48)),
      { fps: 7 },
    );
    this.animation = this.track(new AnimationController({ target: this.hero, states: { walk } }));
    this.fireflies = new InstancedMesh3D(
      this.geometry(createQuad3D(0.05, 0.05, { centeredY: true })),
      this.material(new UnlitMaterial3D({ color: 0xe9da8d, emissive: 2, castShadow: false, cullMode: 'none' })),
    );

    for (let index = 0; index < 36; index++) {
      this.fireflies.add({ position: { x: 0, y: 0, z: 0 }, flags: 6 });
    }

    this.spatialRoot.addChild(this.fireflies);
  }

  protected override stepWorld(delta: number): void {
    const move = this.actions.move.value;

    if (move.x !== 0 || move.y !== 0) {
      this.automatic = false;
      this.hero.position.x = Math.max(-12, Math.min(12, this.hero.position.x + move.x * delta * 3));
      this.hero.position.z = Math.max(-12, Math.min(12, this.hero.position.z + move.y * delta * 3));
    }

    if (this.automatic) {
      this.hero.position.x = this.bridgeRoute ? Math.sin(this.elapsed * 0.25) * 7 : 0.5;
      this.hero.position.z = this.bridgeRoute ? 0.3 : Math.sin(this.elapsed * 0.3) * 6;
    }

    const x = this.hero.position.x;
    const z = this.hero.position.z;
    const deck = 2.5 * (0.18 + 0.82 * Math.max(0, 1 - (x / 5) ** 2) ** 0.55);
    this.hero.position.y = this.bridgeRoute && Math.abs(x) < 5 && Math.abs(z) < 1.5 ? deck + 0.04 : Math.abs(x) < 2.3 ? -0.27 : 0.16;
    this.animation.update(delta);

    for (let index = 0; index < 36; index++) {
      this.fireflies.setPositionFast(
        index,
        Math.sin(index * 2.4 + this.elapsed * 0.15) * 9,
        1 + Math.sin(index + this.elapsed) * 0.7,
        Math.cos(index * 1.7 + this.elapsed * 0.11) * 8,
      );
    }

    for (const lamp of this.lanterns) {
      lamp.intensity = 3.2 + Math.sin(this.elapsed * 4 + lamp.position.x) * 0.18;
    }
  }
}

export const app = new Application({
  backend: { type: spatialBackend() },
  scenes: { LanternValeScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: Color.black,
});
await startExample(app, () => app.start(LanternValeScene));
