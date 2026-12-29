import { Application, Color, FixedResolutionCanvasSizing, Scene } from '@codexo/exojs';
import { GltfAssetType, type GltfInstance, type GltfModel } from '@codexo/exojs/gltf';
import { type InteractionEvent, Keyboard } from '@codexo/exojs/input';
import { SpatialEnvironment } from '@codexo/exojs/lighting/3d';
import { Rectangle } from '@codexo/exojs/math';
import { Container, Graphics, type RenderingContext, Sprite, Text } from '@codexo/exojs/rendering';
import { Camera3D, createQuad3D, Mesh3D, Node3D, SpatialView } from '@codexo/exojs/spatial';
import { PbrMaterial3D } from '@codexo/exojs/spatial/pbr';
import { radio } from '@codexo/exojs-assets/models';
import { startExample } from '@examples/runtime';
import { spatialBackend } from '@examples/spatial-showcase';

const portrait = window.innerHeight > window.innerWidth;
const width = portrait ? 640 : 1280;
const height = portrait ? 1280 : 720;
const ink = new Color(0x302b24);
const finishes = [
  { name: 'Clementine', color: 0xe94e18 },
  { name: 'Lagoon', color: 0x168e8a },
  { name: 'Honey', color: 0xeaa521 },
  { name: 'Iris', color: 0x8263bc },
];

interface Exhibit {
  readonly instance: GltfInstance;
  readonly caption: Text;
  readonly marker: Graphics;
  finish: number;
  yaw: number;
}

class RadioShowroom extends Scene {
  private model!: GltfModel;
  private view!: SpatialView;
  private readonly exhibits: Exhibit[] = [];
  private readonly lamps = new Graphics();
  private illuminated = true;

  public override async load(): Promise<void> {
    this.model = await this.loader.load({ type: GltfAssetType, source: radio.source });
  }

  public override init(): void {
    const stage = this.track(new Node3D());
    const camera = this.track(new Camera3D({ projection: 'orthographic', orthoHeight: 5.94, near: 0.1, far: 80 }));
    camera.setOrbit(0, 0.21, 28, 0, 1.48, 0);
    const environment = new SpatialEnvironment();
    environment.sun.direction.set(portrait ? -0.12 : -0.265, 1, 0.68);
    environment.sun.color = [1, 0.96, 0.89];
    environment.sun.intensity = 2.45;
    environment.ambientIntensity = 0.72;
    environment.skyAmbient = [0.61, 0.66, 0.73];
    environment.groundAmbient = [0.47, 0.42, 0.36];
    environment.shadowEnabled = true;
    environment.shadowExtent = 6;
    this.view = this.track(
      new SpatialView(stage, camera, {
        width: 1280,
        height: 720,
        environment,
        samples: 4,
        shadowMapSize: 1024,
        present: false,
        onDemand: true,
      }),
    );
    const paper = this.track(
      new PbrMaterial3D({ baseColorFactor: [0.946, 0.86, 0.722, 1], metallicFactor: 0, roughnessFactor: 1, castShadow: false }),
    );
    stage.addChild(new Mesh3D(this.track(createQuad3D(20, 56, { plane: 'xz' })), paper));

    // The GLB supplies the grille instances, switchable case materials and a light anchored to each dial.
    for (const [index, side] of [-1, 1].entries()) {
      const instance = this.model.instantiate({ environment });
      stage.addChild(instance);
      instance.setPosition(side * 2.45, 0, 0);
      // Reframe the same spatial pass as two stacked product views on portrait screens.
      const display = new Sprite(this.view.texture);
      const frame = new Rectangle(index * 640, portrait ? 40 * (index + 1) : 0, 640, portrait ? 640 : 720);
      display.setTextureFrame(frame).setPosition(portrait ? 0 : frame.x, portrait ? index * 640 : 0);
      this.root.addChild(display);
      const exhibit = this.makePalette(instance, portrait ? 320 : 640 + side * 297, display.y + 610 - frame.y);
      this.bindRadio(exhibit, display, frame);
      this.exhibits.push(exhibit);
      this.inputs.onTrigger(index === 0 ? Keyboard.One : Keyboard.Two, () => this.cycle(exhibit));
    }

    this.masthead();
    this.reset();
    this.inputs.onTrigger(Keyboard.L, () => this.light(!this.illuminated));
    this.inputs.onTrigger(Keyboard.R, () => this.reset());
  }

  private finish(exhibit: Exhibit, index: number): void {
    const { name } = finishes[index]!;

    if (index === 0) {
      exhibit.instance.resetVariant();
    } else {
      exhibit.instance.selectVariant(name);
    }

    exhibit.finish = index;
    exhibit.caption.text = name;
    exhibit.marker.x = 48 * index;
    this.view.requestRender();
  }

  private cycle(exhibit: Exhibit): void {
    this.finish(exhibit, (exhibit.finish + 1) % finishes.length);
  }

  private light(enabled: boolean): void {
    this.illuminated = enabled;

    for (const { instance } of this.exhibits) {
      for (const { light, definition } of instance.lights) {
        light.intensity = enabled ? definition.intensity : 0;
      }
    }

    this.lamps.clear();
    this.lamps.fillColor = enabled ? new Color(0xd94a18) : new Color(0x887f70);
    this.lamps.drawRoundedRectangle(0, 0, 53, 29, 15);
    this.lamps.fillColor = new Color(0xfff9ea);
    this.lamps.drawCircle(enabled ? 38 : 15, 14.5, 10.5);
    this.view.requestRender();
  }

  private reset(): void {
    for (const [index, exhibit] of this.exhibits.entries()) {
      exhibit.yaw = index === 0 ? 0.38 : -0.38;
      exhibit.instance.setRotationEuler(exhibit.yaw);
      this.finish(exhibit, index);
    }

    this.light(true);
  }

  private bindRadio(exhibit: Exhibit, display: Sprite, frame: Rectangle): void {
    const { instance } = exhibit;
    let drag: { pointer: number; x: number; yaw: number } | undefined;

    const overRadio = (event: InteractionEvent): boolean => {
      const hit = this.view.pick(event.x - display.x + frame.x, event.y - display.y + frame.y, { mode: 'bounds' });

      return hit !== null && (instance.meshes.some(mesh => mesh === hit.node) || instance.instancedMeshes.some(mesh => mesh === hit.node));
    };

    display.interactive = true;
    display.onPointerDown.add(event => {
      if (overRadio(event)) {
        drag = { pointer: event.pointer.id, x: event.x, yaw: exhibit.yaw };
      }
    });
    display.onPointerMove.add(event => {
      if (drag?.pointer === event.pointer.id && Math.abs(event.x - drag.x) > 5) {
        exhibit.yaw = drag.yaw + (event.x - drag.x) * 0.009;
        instance.setRotationEuler(exhibit.yaw);
      }
    });

    const release = (event: InteractionEvent): void => {
      if (drag?.pointer === event.pointer.id) {
        drag = undefined;
      }
    };

    display.onPointerUp.add(release);
    display.onPointerOut.add(release);
    display.onPointerTap.add(event => {
      if (overRadio(event)) {
        this.cycle(exhibit);
      }
    });
  }

  private makePalette(instance: GltfInstance, x: number, y: number): Exhibit {
    const caption = new Text('', { fontFamily: 'Georgia', fontSize: 29, fontWeight: '700', fillColor: ink })
      .setAnchor(1, 0.5)
      .setPosition(x - 25, y);
    const palette = new Container().setPosition(x + 22, y);
    const marker = new Graphics();
    marker.lineWidth = 2;
    marker.lineColor = ink;
    marker.drawCircle(0, 0, 21);
    palette.addChild(marker);
    const exhibit = { instance, caption, marker, finish: 0, yaw: 0 };

    for (const [index, finish] of finishes.entries()) {
      const swatch = new Graphics().setPosition(index * 48, 0);
      swatch.fillColor = new Color(finish.color);
      swatch.drawCircle(0, 0, 15);
      swatch.hitArea = new Rectangle(-24, -25, 48, 50);
      swatch.interactive = true;
      swatch.cursor = 'pointer';
      swatch.onPointerTap.add(() => this.finish(exhibit, index));
      palette.addChild(swatch);
    }

    this.root.addChild(caption, palette);

    return exhibit;
  }

  private masthead(): void {
    const logo = new Graphics();
    logo.fillColor = new Color(0xd94a18);

    for (const [index, height] of [18, 38, 56, 32, 46, 22].entries()) {
      logo.drawRoundedRectangle(53 + index * 11, 68 - height / 2, 7, height, 3.5);
    }

    const title = new Text('Duet', { fontFamily: 'Georgia', fontSize: 76, fontWeight: '700', fillColor: ink })
      .setAnchor(0, 0.5)
      .setPosition(129, 63);
    const label = (text: string, x: number, y: number) =>
      new Text(text, { fontFamily: 'Arial', fontSize: 18, fontWeight: '700', fillColor: ink }).setAnchor(0, 0.5).setPosition(x, y);

    if (!portrait) {
      const dial = new Graphics();
      dial.fillColor = ink;

      for (let i = 0; i <= 80; i++) {
        const x = 349 + i * 7;
        dial.drawRectangle(x, 58, i % 8 === 0 ? 2 : 1, i % 8 === 0 ? 25 : i % 4 === 0 ? 17 : 10);

        if (i % 16 === 0) {
          this.root.addChild(label(String(88 + i / 4), x, 40).setAnchor(0.5));
        }
      }

      dial.fillColor = new Color(0xd94a18);
      dial.drawRectangle(719, 33, 4, 62);
      this.root.addChild(dial, label('FM', 929, 65), label('1   Left   ·   2   Right   ·   L   Lights', 686, 679));
    }

    this.lamps.setPosition(width - 111, 48);
    this.lamps.interactive = true;
    this.lamps.cursor = 'pointer';
    this.lamps.hitArea = new Rectangle(-128, -15, 194, 60);
    this.lamps.onPointerTap.add(() => this.light(!this.illuminated));
    const reset = label('Reset  [R]', width - 144, height - 41);
    reset.hitArea = new Rectangle(-15, -20, 130, 55);
    reset.interactive = true;
    reset.cursor = 'pointer';
    reset.onPointerTap.add(() => this.reset());
    this.root.addChild(
      logo,
      title,
      label('Dial lights', width - 217, 63),
      this.lamps,
      reset,
      label('Tap to change finish   /   Drag to rotate', 53, height - 41),
    );
  }

  public override draw(context: RenderingContext): void {
    this.view.render(context);
    context.render(this.root);
  }
}

export const app = new Application({
  backend: { type: spatialBackend() },
  scenes: { RadioShowroom },
  canvas: { width, height, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
});
await startExample(app, () => app.start(RadioShowroom));
