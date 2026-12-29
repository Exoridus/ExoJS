import {
  Application,
  BloomFilter,
  Color,
  FixedResolutionCanvasSizing,
  Graphics,
  type RenderingContext,
  Scene,
  type Seconds,
  Text,
  Time,
} from 'exojs-022';
import {
  Camera3D,
  createBox3D,
  createCylinder3D,
  createSphere3D,
  LitMaterial3D,
  Mesh3D,
  Node3D,
  PointLight3D,
  SpatialEnvironment,
  SpatialView,
  UnlitMaterial3D,
} from 'exojs-022/spatial';
import { GltfAssetType, type GltfModel } from 'exojs-022/spatial/gltf';
import { SweptTrail3D } from 'exojs-022/vfx';

// Fox.glb from Khronos glTF Sample Assets. See the accompanying credits.
export const stage = async (mount: HTMLElement, signal: AbortSignal, breakdown = false) => {
  const source = `${import.meta.env.BASE_URL}blog/fox.glb`;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let action!: (index: number) => string;
  class Clearing extends Scene {
    private model!: GltfModel;
    private view!: SpatialView;
    private tick!: (dt: number) => void;

    public override async load(): Promise<void> {
      this.model = await this.loader.load({ type: GltfAssetType, source });
    }

    public override init(): void {
      const world = this.track(new Node3D());
      this.attachComponentRoot(world);
      const camera = this.track(new Camera3D({ fovY: 0.54, near: 0.1, far: 90 }));
      const environment = new SpatialEnvironment();
      environment.sun.direction.set(-0.65, 0.82, 0.46);
      environment.sun.color = [1, 0.71, 0.4];
      environment.sun.intensity = 2.2;
      environment.skyAmbient = [0.35, 0.52, 1];
      environment.ambientIntensity = 0.85;
      environment.shadowEnabled = true;
      environment.shadowExtent = 5;
      environment.fogColor = [0.12, 0.29, 0.46];
      environment.fogStart = 8;
      environment.fogEnd = 20;
      this.view = this.track(
        new SpatialView(world, camera, {
          width: 960,
          height: 540,
          environment,
          clear: new Color(0xff9175),
          present: false,
          shadowMapSize: 512,
        }),
      );
      this.view.display.filters = [this.track(new BloomFilter({ threshold: 0.78, intensity: 0.42, strength: 7, levels: 3 }))];
      const display = this.view.display;
      const paper = new Graphics();
      paper.fillColor = new Color(0x101c32);
      paper.drawRectangle(0, 0, 960, 540);
      this.root.addChild(paper, display);
      const label = new Graphics();
      label.fillColor = new Color(0x101c32);
      label.drawRectangle(34, 34, 266, 56);
      label.fillColor = new Color(0xffc21c);
      label.drawRectangle(34, 34, 7, 56);
      const caption = (text: string, x: number, y: number, color = 0xfff6dc) =>
        new Text(text, { fontSize: 26, fillColor: new Color(color) }).setPosition(x, y);
      const explanation = caption('2D  /  TEXT', 58, 135, 0xffc21c);
      const sprite = caption('3D  /  ONE SPRITE', 619, 462);
      explanation.visible = sprite.visible = false;
      const marker = caption('01   FOX TRAIL', 60, 46);
      label.visible = marker.visible = !breakdown;
      this.root.addChild(label, marker, explanation, sprite);

      const actor = this.model.instantiate({ loop: true });
      actor.setScale(0.026).setPosition(-0.22, 0.01, 0).setRotationEuler(1.13);
      world.addChild(actor);
      actor.playAnimation('Survey');

      if (actor.animator) {
        actor.animator.paused = still;
        actor.animator.seek(0.65).evaluate();
      }

      const cube = this.track(createBox3D(1, 1, 1));
      const pine = this.track(createCylinder3D(1, 0.01, 1, 7));
      const stone = this.track(createCylinder3D(0.8, 1, 1, 7));
      const globe = this.track(createSphere3D(1, 20, 12));
      const lit = (color: number) => this.track(new LitMaterial3D({ color, specular: 0.03 }));
      const glow = (color: number, emissive: number) => this.track(new UnlitMaterial3D({ color, emissive, castShadow: false }));

      const forest: Mesh3D[] = [];

      const add = (
        shape: typeof cube,
        material: LitMaterial3D | UnlitMaterial3D,
        x: number,
        y: number,
        z: number,
        w: number,
        h = w,
        d = w,
      ) => {
        const mesh = new Mesh3D(shape, material);
        mesh.setPosition(x, y, z).setScale(w, h, d);
        world.addChild(mesh);
        if (material === bark || needles.some(needle => needle === material)) forest.push(mesh);

        return mesh;
      };

      let seed = 832;

      const random = () => {
        seed = (seed * 16807) % 2147483647;

        return seed / 2147483647;
      };

      const bark = lit(0x332139),
        needles = [lit(0x0b2436), lit(0x134453), lit(0x206764)];
      const slate = lit(0x25344c),
        jade = lit(0x317672),
        grass = lit(0x54b99a),
        saffron = glow(0xff9827, 0.75);
      const disc = glow(0xffc867, 0.72);
      add(globe, disc, 2.65, 2.93, -11.6, 1.81);
      const ridge = [glow(0xc96773, 0), glow(0x714673, 0), glow(0x383357, 0)];

      for (let i = 0; i < 32; i++) {
        const band = i % 3,
          x = ((i % 11) - 5) * 2.65 + random() * 1.7;
        const h = 3 + random() * 2.2 + Math.abs(x) * 0.4 - band * 0.83;
        add(pine, ridge[band], x, h / 2 - 2, -10.7 + band * 2, 3.2, h, 2.3).setRotationEuler(random() * 2, 0, random() * 0.43 - 0.2);
      }

      add(cube, slate, 0, -0.6, 0, 22, 0.84, 16);

      for (let i = 0; i < 22; i++) {
        const side = i % 2 ? 1 : -1;
        const x = side * (3.42 + random() * 5);
        const z = 1.6 - random() * 8 - Math.max(0, 5 - Math.abs(x));
        const height = 3.7 + random() * 5;
        add(stone, bark, x, height / 2 - 0.3, z, 0.17, height, 0.17);
        for (let j = 0; j < 3; j++) add(pine, needles[j], x, height * (0.32 + 0.22 * j), z, 1.9 - j * 0.36, height * 0.62, 1.6 - j * 0.3);
      }

      add(stone, jade, 0, -0.27, 0, 3.6, 0.54, 2.1);

      for (let i = 0; i < 52; i++) {
        const x = (random() - 0.5) * 12;
        const z = (random() - 0.5) * 6;
        if (Math.abs(x) < 2.1 && z < 2.1) continue;
        const h = random() * 0.74 + 0.12;
        add(stone, i % 3 ? slate : jade, x, -0.24, z, h, h * 1.6, h).setRotationEuler(random() * 3, 0.12, random() * 0.26);
        for (let j = 0; j < 4; j++)
          add(
            pine,
            j === 0 ? saffron : grass,
            x + random() * 0.6,
            0.05,
            z + random() * 0.25,
            0.05,
            0.15 + random() * 0.51,
            0.06,
          ).setRotationEuler(0, 0, random() - 0.5);
      }

      const cap = this.track(createSphere3D(1, 8, 4, { hemisphere: true }));
      const scarlet = glow(0xff3d35, 0.44),
        ivory = glow(0xffedb5, 0.28);

      for (const [x, z, r] of [
        [-2.37, 0.5, 0.26],
        [-2, 0.63, 0.16],
        [1.68, 1.1, 0.14],
        [1.97, 1, 0.23],
        [2.28, 0.84, 0.1],
        [-1.42, 1.35, 0.09],
      ] as const) {
        add(stone, ivory, x, r * 0.68, z, r * 0.32, r * 1.42, r * 0.32);
        add(cap, scarlet, x, r * 1.32, z, r * 1.12, r * 0.82, r * 1.12);
        for (let j = 0; j < 3; j++)
          add(globe, ivory, x + r * (j - 1) * 0.45, r * (j === 1 ? 2.08 : 1.75), z + r * (j === 1 ? 0.34 : 0.84), r * 0.123);
      }

      for (let i = 0; i < 32; i++) {
        const x = (random() - 0.5) * 4.5;
        const z = 1.2 + random() * 0.32 - Math.abs(x) * 0.17;
        for (let j = -1; j < 2; j++)
          add(pine, i % 7 ? grass : saffron, x + j * 0.06, 0.05, z, 0.038, 0.1 + random() * 0.28, 0.05).setRotationEuler(0, 0, -j * 0.49);
      }

      const gold = glow(0xffba39, 2.5);
      for (let i = 0; i < 46; i++) add(globe, gold, (random() - 0.5) * 12, random() * 4, -random() * 6, 0.009 + random() * 0.023);
      const wisp = add(globe, glow(0xbaffff, 4), 0, 1, 0, 0.087);
      const lamp = new PointLight3D({ color: [0.15, 0.9, 1], intensity: 4, radius: 3 });
      environment.pointLights.push(lamp);
      const trail = new SweptTrail3D({
        capacity: 80,
        duration: 0.78,
        distance: 0.025,
        material: this.track(
          new UnlitMaterial3D({ color: 0x45e6fa, emissive: 2, transparency: 'wboit', cullMode: 'none', castShadow: false }),
        ),
      });
      world.addChild(trail);
      let time = 0.56,
        night = false,
        reverse = false;

      const orbit = (t: number) => {
        const x = 2.18 * Math.cos(t),
          z = 1.35 * Math.sin(t),
          y = 1.28 + 0.66 * Math.cos(t + 0.81);
        wisp.setPosition(x, y, z);
        lamp.position.set(x, y, z);
        trail.sample({ x, y: y - 0.034, z }, { x, y: y + 0.034, z });
      };

      const pose = () => {
        camera.setOrbit(reverse ? 0.68 : -0.085, 0.14, 8.35, 0, 1.11, 0);
        for (let i = 36; i >= 0; i--) orbit(time - i * 0.034);
      };

      pose();

      this.tick = dt => {
        if (!still) {
          time += dt * 1.95;
          trail.update(Time.seconds(dt));
          orbit(time);
        }
      };

      action = index => {
        if (index === 0) {
          night = !night;
          this.view.clear = new Color(night ? 0x383569 : 0xff9175);
          disc.color = night ? 0x86cfff : 0xffc867;
          ridge.forEach((m, i) => {
            m.color = (night ? [0x46458a, 0x293364, 0x182444] : [0xc96773, 0x714673, 0x383357])[i]!;
          });
          environment.sun.intensity = night ? 0.52 : 2.2;
          environment.ambientIntensity = night ? 0.58 : 0.85;
          environment.fogColor = night ? [0.02, 0.025, 0.1] : [0.12, 0.29, 0.46];

          return night ? 'Moonlight' : 'Sunset';
        }

        if (index === 3) {
          const apart = !sprite.visible;
          explanation.visible = sprite.visible = apart;
          display.setScale(apart ? 0.65 : 1);
          display.setPosition(apart ? 304 : 0, apart ? 90 : 0);

          return apart ? 'The label stays put. Only the 3D sprite shrinks.' : 'Layers together';
        }

        if (index === 2) {
          time += Math.PI;
          trail.clear();
          if (!still) return 'Spark moved half an orbit. The trail starts over.';
          pose();

          return Math.sin(time) > 0 ? 'Light in front' : 'Light behind';
        }

        reverse = !reverse;
        camera.setOrbit(reverse ? 0.68 : -0.085, 0.14, 8.35, 0, 1.11, 0);

        return reverse ? 'Side view' : 'Front view';
      };

      if (breakdown) {
        const change = action;
        change(0);
        change(1);
        const filters = [...this.view.display.filters];
        let trees = true,
          bloom = true;

        action = index => {
          if (index === 0) {
            trees = !trees;
            for (const tree of forest) tree.visible = trees;

            return trees ? 'Pines restored' : 'Pines hidden. Look at the cones on the skyline.';
          }

          if (index === 1) return change(1);

          if (index === 2) {
            bloom = !bloom;
            this.view.display.filters = bloom ? filters : [];

            return bloom ? 'Bloom on' : 'Bloom off. The point light still reaches the ground.';
          }

          return change(2);
        };
      }
    }

    public override update(delta: Seconds): void {
      this.tick(Math.min(delta, 0.06));
    }

    public override draw(context: RenderingContext): void {
      this.view.render(context);
      context.render(this.root);
    }
  }
  const backend = new URLSearchParams(location.search).get('backend');
  const app = new Application({
    backend: { type: backend === 'webgl2' || backend === 'webgpu' ? backend : 'auto' },
    scenes: { Clearing },
    canvas: { width: 960, height: 540, mount, pixelRatio: 1, sizing: new FixedResolutionCanvasSizing() },
  });
  signal.addEventListener(
    'abort',
    () => {
      void app.destroy();
    },
    { once: true },
  );
  await app.start(Clearing);

  return { action, backend: app.backend.backendType };
};
