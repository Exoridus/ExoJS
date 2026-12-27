import { Application, Color, FixedResolutionCanvasSizing, type RenderingContext, Scene } from 'exojs-022';
import { Camera3D, createBox3D, createCylinder3D, Mesh3D, Node3D, SpatialEnvironment, SpatialView } from 'exojs-022/spatial';
import { GltfAssetType, type GltfModel } from 'exojs-022/spatial/gltf';
import { PbrMaterial3D } from 'exojs-022/spatial/pbr';

export const stage = async (mount: HTMLElement, signal: AbortSignal) => {
  const width = 960;
  const height = 540;
  const source = `${import.meta.env.BASE_URL}vendor/exojs-assets/media/models/wayfarer.glb`;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let swap!: () => void;
  class Couriers extends Scene {
    private model!: GltfModel;
    private view!: SpatialView;

    public override async load(): Promise<void> {
      this.model = await this.loader.load({ type: GltfAssetType, source });
    }

    public override init(): void {
      const world = this.track(new Node3D());
      this.attachComponentRoot(world);
      const camera = this.track(new Camera3D({ fovY: 0.6, near: 0.1, far: 60 }));
      camera.setOrbit(0, 0.14, 4.85, 0, 1.12, 0);
      const environment = new SpatialEnvironment();
      environment.sun.direction.set(-0.65, 0.75, 0.6);
      environment.sun.color = [1, 0.84, 0.68];
      environment.sun.intensity = 2.6;
      environment.ambientIntensity = 0.65;
      environment.shadowEnabled = true;
      environment.shadowExtent = 4;
      this.view = this.track(
        new SpatialView(world, camera, { width, height, environment, clear: new Color(0x664398), present: false, shadowMapSize: 512 }),
      );
      this.root.addChild(this.view.display);

      const violet = this.track(new PbrMaterial3D({ baseColorFactor: [0.18, 0.09, 0.34, 1] }));
      const gold = this.track(new PbrMaterial3D({ baseColorFactor: [1, 0.5, 0.05, 1], emissiveFactor: [1, 0.42, 0.02] }));
      const floor = new Mesh3D(this.track(createBox3D(18, 0.2, 12)), violet);
      floor.setPosition(0, -0.23, 0);
      world.addChild(floor);
      const disc = this.track(createCylinder3D(1.95, 1.95, 0.06, 72));
      const sun = new Mesh3D(disc, gold);
      sun.setPosition(0, 1.02, -2).setRotationEuler(0, Math.PI / 2, 0);
      world.addChild(sun);
      const base = this.track(createCylinder3D(0.86, 0.92, 0.16, 48));
      const rim = this.track(createCylinder3D(0.89, 0.9, 0.024, 48));
      const actors = [-1.05, 1.05].map(x => {
        for (const [geometry, material, y] of [
          [base, violet, -0.08],
          [rim, gold, -0.055],
        ] as const) {
          const plinth = new Mesh3D(geometry, material);
          plinth.setPosition(x, y, 0);
          world.addChild(plinth);
        }

        const actor = this.model.instantiate({ loop: true });
        actor.setPosition(x, 0, 0).setRotationEuler(-0.52 * x);
        world.addChild(actor);

        return actor;
      });
      let flipped = false;

      swap = () => {
        actors.forEach((actor, i) => {
          actor.playAnimation((i === 0) === flipped ? 'Action' : 'Run');

          if (actor.animator) {
            actor.animator.paused = reduced;
            actor.animator.seek(0.32).evaluate();
          }
        });
        flipped = !flipped;
      };

      swap();
    }

    public override draw(context: RenderingContext): void {
      this.view.render(context);
      context.render(this.root);
    }
  }

  const backend = new URLSearchParams(location.search).get('backend');
  const app = new Application({
    backend: { type: backend === 'webgl2' || backend === 'webgpu' ? backend : 'auto' },
    scenes: { Couriers },
    canvas: { width, height, mount, pixelRatio: 1, sizing: new FixedResolutionCanvasSizing() },
  });
  signal.addEventListener(
    'abort',
    () => {
      void app.destroy();
    },
    { once: true },
  );
  await app.start(Couriers);

  return { swap, backend: app.backend.backendType };
};
