import { Color } from '@codexo/exojs';
import { type RenderingContext } from '@codexo/exojs/rendering';
import {
  Camera3D,
  createBox3D,
  createTorus3D,
  InstancedMesh3D,
  LitMaterial3D,
  Mesh3D,
  Node3D,
  SpatialView,
  TextureArray3D,
} from '@codexo/exojs/rendering/3d';
import { SpatialEnvironment } from '@codexo/exojs/lighting/3d';

import { ConsumerScene } from './ConsumerScene.ts';
import { recordFeature, runOptions } from './telemetry.ts';

export class SpatialScene extends ConsumerScene {
  private readonly world = this.track(new Node3D());
  private readonly camera = this.track(new Camera3D({ fovY: 0.75, near: 0.1, far: 100 }));
  private readonly topCamera = this.track(new Camera3D({ projection: 'orthographic', orthoHeight: 28, near: 0.1, far: 100 }));
  private readonly environment = new SpatialEnvironment();
  private view!: SpatialView;
  private inset!: SpatialView;
  private instances!: InstancedMesh3D;
  private readonly movingSlots: number[] = [];

  public override init(): void {
    this.attachComponentRoot(this.world);
    this.environment.ambientIntensity = 0.6;
    this.environment.sun.direction.set(-0.4, 0.8, 0.3);
    this.environment.sun.intensity = 1.1;
    this.environment.shadowEnabled = true;
    this.environment.shadowExtent = 18;
    const floorGeometry = this.track(createBox3D(28, 0.4, 28));
    const floorMaterial = this.track(new LitMaterial3D({ color: 0x385253 }));
    this.world.addChild(new Mesh3D(floorGeometry, floorMaterial).setPosition(0, -0.5, 0));
    const torus = this.track(createTorus3D(4.5, 0.17, 64, 10));
    const gold = this.track(new LitMaterial3D({ color: 0xdfb57b, specular: 0.5 }));
    this.world.addChild(new Mesh3D(torus, gold).setPosition(0, 2, 0));
    const layers = [
      [89, 190, 166],
      [111, 143, 217],
      [224, 172, 111],
    ].map(color => new Uint8Array(Array.from({ length: 16 }, () => [...color, 255]).flat()));
    const textureArray = this.track(new TextureArray3D(4, 4, layers));
    const geometry = this.track(createBox3D(0.19, 0.7, 0.19));
    const material = this.track(new LitMaterial3D({ color: 0xffffff, specular: 0.1 }));
    this.instances = new InstancedMesh3D(geometry, material, {
      initialCapacity: runOptions.population,
      textures: { textures: [], textureArray },
    });

    for (let index = 0; index < runOptions.population; index++) {
      const angle = index * 2.39996;
      const radius = 5 + Math.sqrt(index / runOptions.population) * 6;
      const slot = this.instances.add({
        position: { x: Math.cos(angle) * radius, y: 0.2, z: Math.sin(angle) * radius },
        texSlot: index % 3,
        userId: index,
      });

      if (index % 100 === 0) {
        this.movingSlots.push(slot);
      }
    }

    this.world.addChild(this.instances);
    this.view = this.track(
      new SpatialView(this.world, this.camera, {
        width: 960,
        height: 600,
        environment: this.environment,
        clear: new Color(0x0d1d27),
        present: false,
        shadowMapSize: 512,
      }),
    );
    this.inset = this.track(
      new SpatialView(this.world, this.topCamera, {
        width: 230,
        height: 150,
        environment: this.environment,
        clear: new Color(0x22343c),
        present: false,
        shadowMapSize: 512,
      }),
    );
    this.root.addChild(this.view.display);
    this.inset.display.setPosition(705, 422);
    this.root.addChild(this.inset.display);
    this.topCamera.setOrbit(0, 1.4, 28, 0, 0, 0);
    this.title(
      'ONE WORLD / TWO VIEWS',
      `${runOptions.population.toLocaleString()} texture-array instances. Dynamic 1% updates. Native spatial light and shadows.`,
    );
    recordFeature(
      'Native spatial rendering',
      'pass',
      'Existing SpatialView, LitMaterial3D, texture arrays, instancing and shared-scene cameras.',
    );
  }

  protected override step(): void {
    this.camera.setOrbit(0.5 + this.elapsed * 0.05, 0.65, 24, 0, 0, 0);

    for (const slot of this.movingSlots) {
      const angle = slot * 2.39996;
      const radius = 5 + Math.sqrt(slot / runOptions.population) * 6;
      this.instances.setPositionFast(
        slot,
        Math.cos(angle) * radius,
        0.4 + Math.sin(this.elapsed * 2 + slot) * 0.3,
        Math.sin(angle) * radius,
      );
    }
  }

  protected override paint(context: RenderingContext): void {
    this.view.render(context);
    this.inset.render(context);
    super.paint(context);
  }
}
