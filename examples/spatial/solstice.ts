import { Application, Color, FixedResolutionCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import { Keyboard } from '@codexo/exojs/input';
import { PointLight3D, SpatialEnvironment } from '@codexo/exojs/lighting/3d';
import { type RenderingContext, Texture } from '@codexo/exojs/rendering';
import {
  Camera3D,
  createBox3D,
  createQuad3D,
  createSphere3D,
  createTorus3D,
  InstancedMesh3D,
  LitMaterial3D,
  Material3D,
  Mesh3D,
  Node3D,
  SpatialView,
} from '@codexo/exojs/rendering/3d';
import { Label } from '@codexo/exojs/ui';
import { startExample, unitsPerCssPixel } from '@examples/runtime';
import { spatialBackend } from '@examples/spatial-showcase';

const count = 128;
const tau = Math.PI * 2;
const amber: [number, number, number] = [1, 0.28, 0.04];
const ice: [number, number, number] = [0.04, 0.66, 0.84];

// Soft light around each visible filament. The point lights themselves illuminate the architecture.
const haloTexture = (): Texture => {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  const halo = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);

  for (const stop of [0, 0.04, 0.16, 0.42, 0.72, 1]) {
    halo.addColorStop(stop, `rgba(255,255,255,${(1 - stop) ** 4})`);
  }

  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, 128, 128);

  return new Texture(canvas);
};

class Solstice extends Scene {
  private readonly world = new Node3D();
  private readonly eye = new Camera3D({ fovY: 0.72, near: 0.12, far: 48 });
  private readonly hall = new SpatialEnvironment();
  private view!: SpatialView;
  private sparks!: InstancedMesh3D;
  private halos!: InstancedMesh3D;
  private readonly caption = new Label('', { fontSize: 16, outlineColor: Color.black, outlineWidth: 1.5, fillColor: new Color(0xffdfae) });
  private readonly details = new Label('', { fontSize: 16, outlineColor: Color.black, outlineWidth: 1.5, fillColor: new Color(0xbdeafa) });
  private time = 0;
  private phase = 0;
  private frozen = false;
  private compact = false;
  private nextReadout = 0;

  public override init(): void {
    this.track(this.world);
    this.track(this.eye);
    const hall = this.hall;
    // Keep the default automatic assignment and reserve a budget for the hall.
    hall.maxPointLights = count;
    hall.shadowEnabled = false;
    hall.sun.direction.set(0.5, 0.9, -0.5);
    hall.sun.color = [0.35, 0.52, 0.85];
    hall.sunIntensity = 0.12;
    hall.ambientIntensity = 0.1;
    hall.fogColor = [0.018, 0.04, 0.08];
    hall.fogStart = 16;
    hall.fogEnd = 36;
    hall.fogDensity = 0.8;
    this.view = this.track(
      new SpatialView(this.world, this.eye, { width: 1280, height: 720, environment: hall, clear: new Color(0x081120), present: false }),
    );
    this.root.addChild(this.view.display);
    this.view.display.interactive = true;
    this.view.display.onPointerDown.add(() => this.advance());
    this.inputs.onStart(Keyboard.Space, () => {
      this.frozen = !this.frozen;
    });
    this.inputs.onStart(Keyboard.D, () => {
      this.details.visible = !this.details.visible;
    });
    this.inputs.onStart(Keyboard.L, () => {
      this.details.visible = true;
      hall.shareLists = !hall.shareLists;
      this.nextReadout = 0;
    });

    const box = this.track(createBox3D());
    const metal = this.track(new LitMaterial3D({ specular: 0.75 }));
    const luminous = this.track(new Material3D({ unlit: true, castShadow: false }));
    const panels = new InstancedMesh3D(box, metal);
    const inlays = new InstancedMesh3D(box, luminous);
    this.world.addChild(panels, inlays);
    const slate: [number, number, number] = [0.08, 0.12, 0.18];
    const gold: [number, number, number] = [0.57, 0.32, 0.13];

    const trim = (x: number, y: number, z: number, w: number, h: number, d: number, rgb = slate, angle = 0, lit = false): void => {
      (lit ? inlays : panels).add({
        position: { x, y, z },
        scale: { x: w, y: h, z: d },
        color: [...rgb, 1],
        rotation: { x: 0, y: 0, z: Math.sin(angle / 2), w: Math.cos(angle / 2) },
      });
    };

    // A brass causeway, recessed channels and a succession of vaulted ribs.
    for (let i = 0; i < 22; i++) {
      const z = 11 - i * 1.1;

      for (let j = -4; j <= 4; j++) {
        trim(j * 1.16, -0.16, z, 1.14, 0.3, 1.075);
      }

      for (const side of [-1, 1]) {
        trim(side * 2.35, 0, z, 0.05, 0.04, 1.08, gold);
        trim(side * 3.6, 0, z, 0.047, 0.04, 0.61, ice, 0, true);
        trim(side * 2.65, 0, z, 0.22, 0.035, 0.032, gold);
      }
    }

    for (const side of [-1, 1]) {
      trim(side * 5.9, 4, 0, 0.5, 11, 25);

      for (let i = 0; i < 10; i++) {
        const z = 9 - i * 2.25;
        trim(side * 5, 3.8, z, 0.66, 8, 0.82);
        trim(side * 4.64, 3.8, z, 0.11, 8, 0.46, gold);
        trim(side * 4.55, 3.6, z, 0.025, 4.6, 0.05, ice, 0, true);
        trim(side * 4.85, 0.52, z, 1.22, 1, 1.18);
        trim(side * 4.85, 1.06, z, 1.28, 0.09, 1.24, gold);
        trim(side * 3.5, 6.85, z, 0.46, 4.2, 0.65, slate, side * 0.81);
        trim(side * 3.32, 6.51, z, 0.045, 4.2, 0.12, gold, side * 0.81);
      }
    }

    trim(0, 4, -11, 15, 12, 0.6);
    trim(0, 8.6, 0, 12, 0.5, 24);

    for (let i = 0; i < 5; i++) {
      trim(0, i * 0.145, -6 - i * 0.42, 7 - i * 0.45, 0.16, 4, gold);
    }

    const ring = (r: number, tube: number, z: number, material: Material3D): void => {
      const mesh = new Mesh3D(this.track(createTorus3D(r, tube, 96, 10)), material);
      mesh.setPosition(0, 3.55, z).setRotationEuler(0, Math.PI / 2, 0);
      this.world.addChild(mesh);
    };

    const brass = this.track(new LitMaterial3D({ color: 0xe69750, specular: 0.85 }));
    const sun = this.track(new Material3D({ color: 0xffe6a1, unlit: true }));

    for (const radius of [2.28, 2.52, 3.1, 3.25]) {
      ring(radius, 0.073, -5, brass);
    }

    for (let i = 0; i < 6; i++) {
      const rail = new Mesh3D(this.track(createTorus3D(4.4 + i * 0.25, 0.04, 96, 6)), brass);
      rail.setPosition(0, 3.55, -6 - i * 0.17).setRotationEuler(0, Math.PI / 2, 0);
      this.world.addChild(rail);
    }

    ring(1.87, 0.072, -4.78, sun);
    ring(2.98, 0.016, -4.85, sun);

    for (let i = 0; i < 96; i++) {
      const a = (i / 96) * tau;
      const major = i % 8 === 0;
      trim(-Math.sin(a) * 2.77, 3.55 + Math.cos(a) * 2.77, -4.95, major ? 0.085 : 0.035, major ? 0.57 : 0.21, 0.14, gold, a, major);
    }

    const quad = this.track(createQuad3D(1, 1, { centeredY: true }));
    const glow = this.track(new Material3D({ texture: this.track(haloTexture()), unlit: true, transparency: 'sorted', opacity: 0.34 }));
    const corona = new Mesh3D(
      quad,
      this.track(new Material3D({ texture: glow.texture, color: 0xff922c, unlit: true, transparency: 'sorted' })),
    );
    corona.setPosition(0, 3.55, -5.45).setScale(14);
    const eclipse = new Mesh3D(
      this.track(createSphere3D(1.78, 64, 32)),
      this.track(new LitMaterial3D({ color: 0x151625, specular: 0.15 })),
    );
    eclipse.setPosition(0, 3.55, -4.7);
    this.world.addChild(corona, eclipse);

    this.sparks = new InstancedMesh3D(this.track(createSphere3D(0.031, 8, 5)), luminous);
    this.halos = new InstancedMesh3D(quad, glow);
    this.world.addChild(this.sparks, this.halos);

    for (let i = 0; i < count; i++) {
      const color = i % 4 === 0 ? ice : amber;
      const light = new PointLight3D({ color });
      hall.pointLights.push(light);
      const tint: [number, number, number, number] = [...color, 1];
      this.sparks.add({ position: light.position, color: tint });
      this.halos.add({ position: light.position, color: tint, scale: { x: 0.98, y: 0.98, z: 1 } });
    }

    this.caption.setPosition(36, 672);
    this.details.setPosition(36, 638);
    this.details.visible = false;
    this.ui.addChild(this.caption, this.details);
    this.advance();
  }

  private advance(): void {
    this.nextReadout = 0;
    this.phase = (this.phase + 1) % 3;
  }

  private updateCaption(): void {
    const compact = unitsPerCssPixel(this.app, this.app.canvas as HTMLCanvasElement) > 1.7;

    if (compact !== this.compact) {
      this.compact = compact;
      const fontSize = compact ? 40 : 16;
      this.caption.setTextStyle({ fontSize }).setPosition(36, compact ? 644 : 672);
      this.details.setTextStyle({ fontSize }).setPosition(36, compact ? 586 : 638);
    }

    const phase = ['Procession', 'Eclipse', 'Convergence'][this.phase];
    this.caption.text = compact
      ? `${phase} · Tap to shift lights`
      : `SOLSTICE / ${phase} · Tap to shift lights · Space to pause · D for details`;
  }

  public override update(delta: Seconds): void {
    if (!this.frozen) {
      this.time += Math.min(delta, 0.05);
    }

    const t = this.time;
    this.eye.setOrbit(Math.sin(t * 0.18) * 0.085, 0.055, 10.2, 0, 3.35, 0);

    for (let i = 0; i < count; i++) {
      const light = this.hall.pointLights[i]!;
      const angle = (i * tau) / count + t * 0.22;
      const flood = this.phase === 1 && i % 10 === 0;

      if (i % 8 === 0) {
        light.position.set(i % 16 === 0 ? -3.58 : 3.58, 0.3, 7.7 - Math.floor(i / 16) * 1.8);
      } else if (this.phase === 0) {
        light.position.set((i % 2 ? 1 : -1) * (2.9 + 0.6 * Math.sin(angle * 5)), 0.45 + 0.38 * Math.cos(angle * 6), 8 - (i >> 1) * 0.25);
      } else if (this.phase === 1) {
        const r = 2.28 + (i % 7) * 0.36;
        light.position.set(Math.cos(angle) * r, 3.5 + Math.sin(angle) * r * 0.7, -4.2 + (i % 9) * 0.84);
      } else {
        light.position.set(1.35 * Math.cos(angle * 3), 2.9 + Math.sin(angle * 2) * 1.62, Math.sin(angle * 5) * 1.42);
      }

      light.radius = flood ? 72 : this.phase === 2 ? 3 : 1.9;
      light.intensity = flood ? 0.014 : this.phase === 2 ? 0.095 : 2.4;
      const { x, y, z } = light.position;
      this.sparks.setPositionFast(i, x, y, z);
      this.halos.setPositionFast(i, x, y, z);
    }

    this.nextReadout -= delta;
  }

  public override draw(context: RenderingContext): void {
    this.view.render(context);
    const m = this.view.metrics;

    if (m && this.nextReadout <= 0) {
      this.nextReadout = 0.2;
      this.updateCaption();

      if (this.details.visible) {
        const path = m.lightAssignmentListViews ? 'Full list' : 'Clusters';
        const sharing = this.hall.shareLists ? 'Sharing on' : 'Sharing off';
        this.details.text = this.compact
          ? `${path} · ${count} lights · ${sharing}`
          : `${path} · L / ${sharing} · ${count} lights · ${m.clusterLightPairs} pairs · ${(m.lightAssignmentUploadedBytes / 1024).toFixed(1)} KiB · ${m.lightAssignmentCpuMs.toFixed(2)} ms CPU`;
      }
    }

    context.render(this.root);
  }
}

export const app = new Application({
  backend: { type: spatialBackend() },
  scenes: { Solstice },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: Color.black,
});
await startExample(app, () => app.start(Solstice));
