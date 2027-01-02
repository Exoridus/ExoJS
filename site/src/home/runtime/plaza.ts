import { Application, ApplicationState, Color, ManualCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import { GltfAssetType, type GltfModel } from '@codexo/exojs/gltf';
import { PointLight3D, SpatialEnvironment } from '@codexo/exojs/lighting/3d';
import { Ray3, Vector3 } from '@codexo/exojs/math';
import type { PhysicsBody3D } from '@codexo/exojs/physics/3d';
import { BloomFilter, type RenderingContext, RenderTexture, Texture, TextureFormat, View } from '@codexo/exojs/rendering';
import {
  Camera3D,
  createBox3D,
  createQuad3D,
  Mesh3D,
  Node3D,
  PbrMaterial3D,
  SpatialView,
  UnlitMaterial3D,
} from '@codexo/exojs/rendering/3d';
import { MeshoptDecoder } from 'meshoptimizer/decoder';

import { DAWN, daylight, MIDNIGHT, NIGHT_HOUR } from './daylight';
import { type ClipInfo, Figure } from './figure';
import { DUSK, Garden, type GardenState, STAGE } from './garden';
import { type LetterId, LETTERS, Level, RING } from './level';
import { clamp, ease, mix, smooth, toHex, toLinear, V, type Vec3, wrap } from './math';
import { BLOCK_COLOURS, PALETTE } from './palette';
import { picture } from './picture';
import { PagePlatform } from './platform';
import { isPortrait, paths, type Shot, shotAt, START, stillShot } from './shots';
import { portalShader, releaseSurfaceShaders, surfaceShader } from './surfaces';
import { type Intent, Walker } from './walker';

/** The world behind the o is asked for again when somebody steps through. */
const ignore = (): void => undefined;

const LAMP_FULL = 14;
/** How long the scene keeps the view of the still picture it replaces, in seconds. */
const HOLD = 0.25;
const BLOCK = 0.32;
const MAX_BLOCKS = 36;

/**
 * page: the camera follows the scroll position. plaza: the visitor walks among the letters.
 * passing: the camera moves through the o. garden: the visitor plays the 2D world.
 */
export type Mode = 'page' | 'plaza' | 'passing' | 'garden';
export type Backend = 'auto' | 'webgpu' | 'webgl2';

export interface PlazaOptions {
  readonly canvas: HTMLCanvasElement;
  /** Folder with the plaza and figure files, ending in a slash. */
  readonly assets: string;
  /** Folder with the pictures of the world behind the o, ending in a slash. */
  readonly garden: string;
  readonly backend?: Backend;
  readonly hour?: number;
  /** Highest number of canvas pixels per CSS pixel. */
  readonly maxRatio?: number;
  /** The camera cuts instead of travelling, and the figure stays where a chapter ends. */
  readonly calm?: boolean;
  /** Called when the time of day changes the colour of the page. */
  readonly onPage?: (colour: string, dark: boolean, hour: number) => void;
  readonly onMode?: (mode: Mode) => void;
  readonly onGarden?: (state: GardenState) => void;
  readonly onLit?: (lit: readonly LetterId[]) => void;
  /** The visitor pushes against something without getting anywhere, or no longer does. */
  readonly onStuck?: (stuck: boolean) => void;
  /** A frame was drawn and is about to be handed to the browser. */
  readonly onFrame?: () => void;
  readonly onLost?: () => void;
  readonly onRestored?: () => void;
  readonly onError?: (error: Error) => void;
}

interface Files {
  readonly plaza: GltfModel;
  readonly ixa: GltfModel;
  readonly clips: readonly ClipInfo[];
  readonly maps: Record<'ground-day' | 'ground-night' | 'letters-day' | 'letters-night', Texture>;
}

/** The wordmark as a place: baked sky and lamps, a live sun, a figure and loose blocks. */
class PlazaScene extends Scene<PlazaOptions> {
  readonly world = new Node3D('plaza');
  readonly camera = new Camera3D({ fovY: 0.7, near: 0.1, far: 260 });
  readonly environment = new SpatialEnvironment();
  readonly level = new Level();
  view!: SpatialView;
  walker!: Walker;
  hour = 9;
  targetHour = 9;
  mode: Mode = 'page';
  progress = 0;
  portrait = false;
  look = { yaw: 0, pitch: 0.12 };
  intent: Intent = { move: [0, 0], gait: 'run' };
  pointer: readonly [number, number] = [0, 0];
  readonly lit = new Set<LetterId>();
  /** 0 is the flat logo, 1 the building. */
  targetDepth = 1;
  private shot: Shot | null = null;
  private letters!: Node3D;
  private depth = 1;
  private readonly lamps = new Map<LetterId, PointLight3D>();
  private readonly levels = new Map<LetterId, number>(LETTERS.map(({ id }) => [id, 1]));
  private readonly letterMaterials: {
    id: LetterId;
    material: PbrMaterial3D;
    glow: UnlitMaterial3D | null;
  }[] = [];
  private ground!: PbrMaterial3D;
  private sky!: PbrMaterial3D;
  private readonly blocks: { node: Node3D; body: PhysicsBody3D }[] = [];
  private readonly page = new Color(0, 0, 0);
  private pageKey = '';
  private transition = 1;

  private options!: PlazaOptions;
  private files!: Files;

  override async load(options: Readonly<PlazaOptions>) {
    this.options = options;
    this.hour = this.targetHour = options.hour ?? 9.5;
    const url = (file: string) => new URL(options.assets + file, document.baseURI).href;
    const type = new GltfAssetType(MeshoptDecoder);

    const map = async (name: keyof Files['maps']) => {
      const image = await picture(url(`plaza/${name}.webp`));

      return [name, this.track(new Texture(image, { premultiplyAlpha: false }))] as const;
    };

    const [plaza, ixa, clips, maps] = await Promise.all([
      this.loader.load({ type, source: url('plaza/plaza.glb') }),
      this.loader.load({ type, source: url('figure/ixa.glb') }),
      fetch(url('figure/ixa.clips.json')).then(r => r.json() as Promise<ClipInfo[]>),
      Promise.all((['ground-day', 'ground-night', 'letters-day', 'letters-night'] as const).map(map)),
    ]);
    this.files = { plaza, ixa, clips, maps: Object.fromEntries(maps) as Files['maps'] };
  }

  override init() {
    const { plaza, ixa, clips, maps } = this.files;
    this.attachComponentRoot(this.world);
    const sky = { texture: maps['letters-day'] };
    const night = { texture: maps['letters-night'] };
    const letters = plaza.instantiate({ name: 'letters' });
    const materials = new Map<LetterId, PbrMaterial3D>();
    const glows = new Map<LetterId, UnlitMaterial3D>();

    const letterMaterial = (id: LetterId) => {
      const known = materials.get(id);

      if (known) {
        return known;
      }

      const material = this.track(
        new PbrMaterial3D({
          baseColorFactor: [...toLinear(PALETTE.sun), 1],
          baseColorTexture: sky,
          emissiveTexture: night,
          emissiveFactor: [0, 0, 0],
        }),
      );
      material.shader = surfaceShader('letter');
      materials.set(id, material);

      return material;
    };

    for (const mesh of letters.meshes) {
      const name = this.nameOf(mesh);
      const id = name.split('_')[1] as LetterId;

      if (name.startsWith('lamp')) {
        let glow = glows.get(id);

        if (!glow) {
          glow = this.track(new UnlitMaterial3D({ color: 0xffd9a0, castShadow: false }));
          glows.set(id, glow);
        }

        mesh.material = glow;
      } else {
        mesh.material = letterMaterial(id);
      }
    }

    this.letters = letters;
    this.world.addChild(letters);

    for (const { id, centre } of LETTERS) {
      const material = materials.get(id);

      if (material) {
        this.letterMaterials.push({ id, material, glow: glows.get(id) ?? null });
      }

      const lamp = new PointLight3D({
        position: { x: centre, y: 1.7, z: 1.9 },
        color: [1, 0.72, 0.38],
        intensity: 0,
        radius: 12,
      });
      this.lamps.set(id, lamp);
      this.environment.pointLights.push(lamp);
    }

    this.ground = this.track(
      new PbrMaterial3D({
        baseColorTexture: { texture: maps['ground-day'] },
        emissiveTexture: { texture: maps['ground-night'] },
        castShadow: false,
      }),
    );
    this.ground.shader = surfaceShader('ground');
    this.world.addChild(new Mesh3D(this.track(createQuad3D(420, 420, { plane: 'xz' })), this.ground));

    this.sky = this.track(new PbrMaterial3D({ baseColorFactor: [0, 0, 0, 1], castShadow: false, doubleSided: true }));
    this.sky.shader = surfaceShader('sky');
    this.world.addChild(new Mesh3D(this.track(createBox3D(200, 200, 200)), this.sky));

    this.walker = new Walker(new Figure(ixa, clips), this.level, [START[0], 0, START[1]], 0.5);
    this.world.addChild(this.walker.figure.root);

    // There is no reflected surrounding in this scene, and polished metal would show a black one.
    for (const { material } of this.walker.figure.root.meshes) {
      if (material instanceof PbrMaterial3D) {
        material.metallicFactor = 0.2;
        material.roughnessFactor = 1;
        // Lamps behind her would leave a black silhouette. Her own colours carry a part of the light.
        material.emissiveTexture = material.baseColorTexture;
        this.skin.push(material);
      }
    }

    const size = this.app.canvas;
    this.view = this.track(
      new SpatialView(this.world, this.camera, {
        width: size.width,
        height: size.height,
        samples: 4,
        environment: this.environment,
        clear: this.page,
        present: false,
        shadowMapSize: 4096,
      }),
    );
    Object.assign(this.environment.sun, {
      shadows: true,
      shadowBias: 0.0009,
      shadowExtent: 21,
      shadowDistance: 60,
      shadowNear: 5,
      shadowFar: 120,
    });
    this.environment.sun.shadowTarget.set(0, 1, 2);
    this.applyHour(0);
  }

  private nameOf(mesh: Mesh3D) {
    for (let node: Node3D | null = mesh; node; node = node.parent) {
      if (node.name && /^(letter|lamp)/.test(node.name)) {
        return node.name;
      }
    }

    return 'letter_E';
  }

  private addBlock(position: Vec3) {
    this.blockGeometry ??= this.track(createBox3D(BLOCK * 2, BLOCK * 2, BLOCK * 2));
    this.blockMaterials ??= BLOCK_COLOURS.map(colour => {
      const material = this.track(new PbrMaterial3D({ baseColorFactor: [...toLinear(colour), 1] }));
      material.shader = surfaceShader('block');

      return material;
    });
    const material = this.blockMaterials[Math.floor(Math.random() * this.blockMaterials.length)];
    const node = new Mesh3D(this.blockGeometry, material);
    this.world.addChild(node);
    const [x, , z] = this.walker.at;
    const velocity: Vec3 = [clamp(x - position[0], -1, 1), 0, clamp(z - position[2], -1, 1)];
    const body = this.level.addBlock(position, BLOCK, Math.random() * 6, velocity);
    this.blocks.push({ node, body });
  }

  dropBlocks(left: number, top: number, bottom: number) {
    const count = 6 + Math.floor(Math.random() * 7);

    // Bodies evicted by this drop must not push their replacements out of view.
    while (this.blocks.length + count > MAX_BLOCKS) {
      const oldest = this.blocks.shift();

      if (oldest) {
        this.level.physics.remove(oldest.body);
        oldest.node.destroy();
      }
    }

    // Aim above the walker, keeping the group inside the exposed part of the frame
    // even while the camera and the walker are still moving to this chapter.
    const [walkerX, feet, walkerZ] = this.walker.at;
    const screen = new Vector3();
    this.camera.worldToScreen(this.walker.figure.root.position, 1, 1, screen);
    const spread = Math.min(0.23, (0.9 - left) / 2);
    const centre = clamp(screen.x, left + spread, 0.9 - spread);
    const ray = new Ray3();
    const spacing = 2 * Math.sqrt(3) * BLOCK;
    const position: Vec3 = [0, 0, 0];

    for (let i = 0; i < count; i++) {
      // Try open spots in front of the letters before stacking in a crowded shot.
      let lift = Infinity;

      for (let attempt = 0; attempt < 48 && lift > 0; attempt++) {
        const u = attempt < 12 ? centre + (2 * Math.random() - 1) * spread : mix(left, 0.92, Math.random());
        const v = mix(top, attempt < 12 ? bottom : bottom + 0.06, Math.random());
        const { origin, direction } = this.camera.screenToRay(u, v, 1, 1, ray);
        const z = RING.depth + 0.8 + ((i + attempt) % 5) * (spacing + 0.05);
        const distance = (z - origin.z) / direction.z;
        const x = clamp(origin.x + distance * direction.x, -18, 18);
        // A tight portrait lens can crop the space above the head. Beside the
        // capsule we can start lower while keeping the block in the picture.
        const overhead = (x - walkerX) ** 2 + (z - walkerZ) ** 2 < 1;
        const y = Math.max(feet + (overhead ? 2.6 : 2), origin.y + distance * direction.y);
        let height = y;
        let blocked = false;

        for (const { body } of this.blocks) {
          const at = body.position;
          const clearance = spacing * spacing - (x - at.x) ** 2 - (z - at.z) ** 2;

          if (clearance > 0) {
            blocked ||= (at.y - y) ** 2 < clearance;
            height = Math.max(height, at.y + Math.sqrt(clearance));
          }
        }

        if (!blocked) {
          height = y;
        }

        if (height - y < lift) {
          lift = height - y;
          position[0] = x;
          position[1] = height;
          position[2] = z;
        }
      }

      this.addBlock(position);
    }
  }

  setPigment(colour: string) {
    for (const { material } of this.letterMaterials) {
      material.baseColorFactor = [...toLinear(colour), this.targetDepth];
    }
  }

  lens = 1;
  private settled = false;
  private readonly skin: PbrMaterial3D[] = [];
  private blockGeometry: ReturnType<typeof createBox3D> | null = null;
  private blockMaterials: PbrMaterial3D[] | null = null;

  resize(width: number, height: number) {
    this.view.resize(width, height);
    this.picture?.resize(width, height);
    this.fitStage(width, height);
    this.camera.aspect = width / height;
    this.portrait = isPortrait(this.camera.aspect);

    if (!this.settled) {
      this.settled = true;
      const start = paths(this.portrait)[0]?.[0];

      if (this.portrait && start) {
        this.walker.teleport([start[0], 0, start[1]], -0.6);
      }
    }
  }

  private applyHour(seconds: number) {
    this.depth = this.options.calm || seconds === 0 ? this.targetDepth : ease(this.depth, this.targetDepth, 6, seconds);

    if (Math.abs(this.depth - this.targetDepth) < 0.002) {
      this.depth = this.targetDepth;
    }

    this.hour =
      Math.abs(this.targetHour - this.hour) < 0.004 || seconds === 0 || this.options.calm
        ? this.targetHour
        : ease(this.hour, this.targetHour, 3.2, seconds);
    const day = daylight(this.hour);
    this.glowing = day.night;
    const env = this.environment;
    env.sun.direction.set(...day.direction);
    env.sun.color = [...day.colour];
    const { depth } = this;
    env.sun.intensity = day.intensity * Math.PI;
    env.skyAmbient = day.sky;
    env.groundAmbient = [...V.mix(day.page, day.horizon, day.night)];
    env.ambientIntensity = 1;
    env.fogColor = day.page;
    env.fogDensity = 0;
    this.ground.baseColorFactor = [...day.shade, 1];
    this.ground.emissiveFactor = day.horizon;
    this.ground.metallicFactor = day.glow;
    this.sky.baseColorFactor = [...day.zenith, 1];
    this.sky.emissiveFactor = day.horizon;
    this.sky.metallicFactor = day.glow;
    this.sky.roughnessFactor = day.stars;

    for (const { id, material, glow } of this.letterMaterials) {
      const level = ease(this.levels.get(id) ?? 1, this.mode === 'page' || this.mode === 'garden' || this.lit.has(id) ? 1 : 0, 3, seconds);
      this.levels.set(id, level);
      const shine = level * day.night;
      material.emissiveFactor = [shine, day.glow * day.night, Math.max(day.night, day.glow * 0.45)];
      const lamp = this.lamps.get(id);

      if (lamp) {
        lamp.intensity = LAMP_FULL * shine;
      }

      if (glow) {
        glow.emissive = shine * 1.25;
      }

      // The alpha of an opaque surface is free. It tells the shader how solid the letters are.
      const [red = 1, green = 1, blue = 1] = material.baseColorFactor;

      if (material.baseColorFactor[3] !== depth) {
        material.baseColorFactor = [red, green, blue, depth];
      }
    }

    for (const material of this.skin) {
      material.emissiveFactor = V.mix([0.08, 0.06, 0.12], [0.6, 0.45, 0.85], day.night);
    }

    this.letters.scale.z = Math.max(0.004, depth);
    const hex = toHex(day.page);
    const key = `${hex} ${String(day.dark)} ${this.hour.toFixed(2)}`;

    if (key !== this.pageKey) {
      this.pageKey = key;
      this.page.setHex?.(parseInt(hex.slice(1), 16));
      this.options.onPage?.(hex, day.dark, this.hour);
    }
  }

  /** Told about every frame, before anything is clamped. */
  onPace: ((seconds: number) => void) | null = null;

  override update(delta: Seconds) {
    this.onPace?.(delta);
    const seconds = Math.min(0.05, delta);
    this.updateWorld(seconds);

    if (this.mode === 'garden') {
      return;
    }

    this.applyHour(seconds);
    this.level.advance(seconds, step => this.walker.step(step));

    if (this.mode === 'plaza') {
      this.steer(seconds);
    }

    const eye = this.camera.position;
    const look: Vec3 | null = this.mode === 'plaza' ? null : [eye.x + this.pointer[0] * 6, eye.y, eye.z];
    this.walker.update(seconds, this.mode === 'plaza' ? this.intent : this.stroll(seconds), look);

    for (const { node, body } of this.blocks) {
      const [a, b, r] = [body.previousPosition, body.position, body.rotation];
      const k = this.level.alpha;
      node.setPosition(mix(a.x, b.x, k), mix(a.y, b.y, k), mix(a.z, b.z, k));
      node.rotation.set(r.x, r.y, r.z, r.w);
    }

    this.touchLetters();

    if (this.walker.at[1] < -3) {
      this.reset();
    }

    const stuck = this.mode === 'plaza' && this.walker.held > 2.5;

    if (stuck !== this.stuck) {
      this.stuck = stuck;
      this.options.onStuck?.(stuck);
    }

    this.moveCamera(seconds);
  }

  // The 2D world behind the o
  private garden: Garden | null = null;
  private loading: Promise<void> | null = null;
  private picture: RenderTexture | null = null;
  private readonly stageView = new View(STAGE.width / 2, STAGE.height / 2, STAGE.width, STAGE.height);
  private portal: Mesh3D | null = null;
  private portalMaterial: UnlitMaterial3D | null = null;
  private open = 0;
  private passage = 0;
  private side = 1;
  private returnTo: 'page' | 'plaza' = 'page';
  private leavingWorld = false;

  /** Loads the 2D world. Safe to call early and often. */
  prepareWorld(): Promise<void> {
    this.loading ??= Garden.load(new URL(this.options.garden, document.baseURI).href).then(world => {
      if (this.lifecycleSignal.aborted) {
        world.destroy();

        return;
      }

      this.garden = world;
      const { width, height } = this.app.canvas;
      this.picture = this.track(new RenderTexture(width, height, { format: TextureFormat.Rgba8Srgb }));
      this.fitStage(width, height);
      this.portalMaterial = this.track(new UnlitMaterial3D({ texture: this.picture, castShadow: false, emissive: 0 }));
      this.portalMaterial.cullMode = 'none';
      this.portalMaterial.shader = portalShader();
      this.portal = new Mesh3D(this.track(createQuad3D(RING.inner * 2, RING.inner * 2, { centeredY: true })), this.portalMaterial);
      this.portal.setPosition(RING.x, RING.y, 0);
      this.portal.visible = false;
      this.world.addChild(this.portal);
    });
    this.loading.catch(() => {
      this.loading = null;
    });

    return this.loading;
  }

  private fitStage(width: number, height: number) {
    const aspect = width / height;
    const seen = Math.min(STAGE.width, STAGE.height * aspect);
    this.stageView.resize(seen, seen / aspect);

    if (this.garden) {
      this.garden.visibleWidth = seen;
    }
  }

  private setMode(mode: Mode) {
    if (mode === this.mode) {
      return;
    }

    this.mode = mode;

    if (mode === 'page') {
      this.comeHome();
    }

    this.options.onMode?.(mode);
  }

  /** After playing the figure walks back to its place in the chapter, starting where it can be seen. */
  private comeHome() {
    this.waypoint = 0;
    this.patience = 9;
    const [x, , z] = this.walker.at;

    if (z < RING.depth + 0.5) {
      this.walker.teleport([x, 0, RING.depth + 1.6], 0);
    }
  }

  /** Moves the camera through the o and hands over the figure behind it. */
  async enterWorld() {
    if (this.mode === 'passing' || this.mode === 'garden') {
      return;
    }

    this.returnTo = this.mode;
    await this.prepareWorld();

    // The visitor may have left while the world was loading.
    if (!this.garden || this.mode !== this.returnTo) {
      return;
    }

    this.side = this.mode === 'plaza' && this.walker.at[2] < 0 ? -1 : 1;
    this.garden.reset();
    this.leavingWorld = false;
    this.passage = 0;
    this.setMode('passing');
  }

  leaveWorld() {
    const inside = this.mode === 'garden';

    if (!inside && (this.mode !== 'passing' || this.leavingWorld)) {
      return;
    }

    this.leavingWorld = true;

    // On the way in the camera turns around where it is.
    if (inside) {
      this.passage = 1;
    }

    this.shot = null;

    if (this.returnTo === 'plaza') {
      this.walker.teleport([RING.x, 0, this.side * 2.6], this.side > 0 ? 0 : Math.PI);
    }

    this.walker.figure.root.visible = true;
    this.setMode('passing');
  }

  private updateWorld(seconds: number) {
    const world = this.garden;

    if (!world) {
      return;
    }

    const near = this.mode === 'page' && this.progress > 1.7 && this.progress < 4.3;
    const [x, , z] = this.walker.at;
    const visited = this.mode === 'plaza' && Math.hypot(x - RING.x, z) < 14;
    const wanted = near || visited || this.mode === 'passing' || this.mode === 'garden';
    this.open = ease(this.open, wanted ? 1 : 0, wanted ? 3 : 8, seconds);

    if (this.portal) {
      this.portal.visible = this.open > 0.02;
    }

    if (this.portalMaterial) {
      this.portalMaterial.emissive = this.open;
    }

    if (this.open <= 0.02) {
      return;
    }

    if (this.mode === 'passing') {
      world.axis = [0, 0];
    } else if (this.mode !== 'garden' && !this.options.calm) {
      world.drift();
    }

    world.update(seconds);
    this.framePortal(seconds);
    const task = world.poll();

    if (task && this.mode === 'garden') {
      this.options.onGarden?.(task);
    }

    if (this.mode === 'garden' && world.leaving) {
      this.leaveWorld();
    }

    if (this.mode === 'plaza' && Math.abs(x - RING.x) < 0.6 && Math.abs(z) < 0.45) {
      void this.enterWorld();
    }
  }

  private readonly ringOnScreen = new Vector3();
  private peek: readonly [number, number] = [0, 0];

  /** While the o is far away its small window follows the figure in it. The passage straightens it. */
  private framePortal(seconds: number) {
    const { width, height } = this.view.texture;
    const { width: seen, height: tall } = this.stageView;
    this.camera.worldToScreen({ x: RING.x, y: RING.y, z: 0 }, width, height, this.ringOnScreen);
    const [x, y] = this.garden?.visitor ?? [STAGE.width / 2, STAGE.height / 2];
    const near = this.mode === 'garden' ? 0 : 1 - smooth(0, 0.7, this.passage);
    const offset = (at: number, ring: number, extent: number, centre: number, most: number) =>
      clamp(at - centre - (ring - 0.5) * extent, -most, most) * near;
    const goal = [
      offset(x, this.ringOnScreen.x / width, seen, STAGE.width / 2, 380),
      offset(y, this.ringOnScreen.y / height, tall, STAGE.height / 2, 235),
    ] as const;
    this.peek = [ease(this.peek[0], goal[0], 6, seconds), ease(this.peek[1], goal[1], 6, seconds)];
    const [dx, dy] = this.mode === 'garden' ? [0, 0] : this.peek;
    this.stageView.setCenter(STAGE.width / 2 + dx, STAGE.height / 2 + dy);
  }

  private passageShot(seconds: number): Shot {
    this.passage = clamp(this.passage + (this.leavingWorld ? -1 : 1) * (seconds / 1.5), 0, 1);
    const fov = 0.72;
    const reach = Math.tan(fov / 2) * Math.hypot(1, this.camera.aspect);
    const cover = (RING.inner / reach) * 0.94;
    const eased = this.passage ** 2 * (3 - 2 * this.passage);
    const start = this.leavingWorld ? 6.5 : Math.max(5.2, cover * 2.4);
    const distance = mix(start, cover, eased);

    if (!this.leavingWorld && this.passage > 0.45) {
      this.walker.figure.root.visible = false;
    }

    return {
      position: [RING.x, RING.y + (1 - eased) * 0.4, this.side * distance],
      target: [RING.x, RING.y, 0],
      fov,
    };
  }

  private chapter = 0;
  private waypoint = 0;
  private patience = 0;

  /** The figure walks along with the page: onto the x, over to the o, past the S. */
  private stroll(seconds: number): Intent | null {
    if (this.mode !== 'page') {
      return null;
    }

    const chapter = Math.round(this.progress);

    if (chapter !== this.chapter) {
      this.chapter = chapter;
      this.waypoint = 0;
      this.patience = 9;
      const end = paths(this.portrait)[chapter]?.at(-1);

      if (this.options.calm && end) {
        this.walker.teleport([end[0], 0, end[1]], 0.3);
      }
    }

    if (this.options.calm) {
      return null;
    }

    const goal = paths(this.portrait)[chapter]?.[this.waypoint];

    if (!goal || this.patience <= 0) {
      return null;
    }

    const [x, , z] = this.walker.at;
    const [dx, dz] = [goal[0] - x, goal[1] - z];
    const distance = Math.hypot(dx, dz);

    if (distance < 0.3) {
      this.waypoint++;

      return null;
    }

    this.patience -= seconds;
    const pace = Math.min(1, distance / 0.6);

    return {
      move: [(dx / distance) * pace, (dz / distance) * pace],
      gait: distance > 2.2 || chapter === 2 ? 'run' : 'walk',
    };
  }

  private touchLetters() {
    if (this.mode !== 'plaza') {
      return;
    }

    const [x, , z] = this.walker.at;

    for (const { id, left, right } of LETTERS) {
      if (this.lit.has(id)) {
        continue;
      }

      const dx = Math.max(left - x, 0, x - right);
      const dz = Math.max(0, Math.abs(z) - RING.depth);

      if (Math.hypot(dx, dz) < 0.75) {
        this.lit.add(id);
        this.targetHour = Math.max(this.targetHour, mix(17, NIGHT_HOUR, this.lit.size / 5));
        this.options.onLit?.([...this.lit]);
      }
    }
  }

  /** Seconds since the page first showed the scene, or infinite once the visitor moved on. */
  private arrival = 0;

  /** The scene takes over from its still picture. It holds that view first, then finds its own. */
  private arrive(seconds: number) {
    const chapter = Math.round(this.progress);

    if (this.options.calm || Math.abs(this.progress - chapter) > 0.02) {
      this.arrival = Infinity;
    }

    this.arrival += seconds;

    return this.arrival < HOLD ? stillShot(chapter, this.camera.aspect) : null;
  }

  private moveCamera(seconds: number) {
    if (this.mode !== 'page') {
      this.arrival = Infinity;
    }

    this.transition = ease(this.transition, 1, 2.2, seconds);
    let goal: Shot;

    if (this.mode === 'passing') {
      goal = this.passageShot(seconds);
      const firm = smooth(this.leavingWorld ? 1 : 0, this.leavingWorld ? 0.9 : 0.55, this.passage);
      const from = this.shot ?? goal;
      const blend = this.leavingWorld ? 1 : Math.max(firm, 1 - Math.exp(-5 * seconds));
      this.shot = {
        position: V.mix(from.position, goal.position, blend),
        target: V.mix(from.target, goal.target, blend),
        fov: mix(from.fov, goal.fov, blend),
      };
      this.aim(this.shot);

      if (!this.leavingWorld && this.passage >= 1) {
        this.walker.figure.root.visible = true;
        this.setMode('garden');
        const task = this.garden?.state;

        if (task) {
          this.options.onGarden?.(task);
        }
      } else if (this.leavingWorld && this.passage <= 0) {
        if (this.returnTo === 'plaza') {
          this.look = { yaw: this.side > 0 ? 0 : Math.PI, pitch: 0.12 };
          this.transition = 0;
        }

        this.setMode(this.returnTo);
      }

      return;
    }

    if (this.mode === 'plaza') {
      const { yaw, pitch } = this.look;
      const head = this.walker.head;
      const back: Vec3 = [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)];
      const hit = this.level.ray(head, back, 4.6, 1);
      const distance = hit ? Math.max(0.9, hit.distance - 0.25) : 4.4;
      const position = V.add(head, V.mul(back, distance));
      position[1] = Math.max(position[1], 0.2);
      goal = { position, target: head, fov: 0.86 };
    } else {
      const still = this.arrive(seconds);

      if (still) {
        this.shot = still;
        this.aim(still);

        return;
      }

      const { calm } = this.options;
      goal = shotAt(calm ? Math.round(this.progress) : this.progress, this.camera.aspect);

      // Without motion the camera cuts from chapter to chapter.
      if (calm) {
        this.shot = null;
      }

      const [px, py] = this.pointer;
      goal = {
        ...goal,
        fov: goal.fov * this.lens,
        position: V.add(goal.position, [px * 0.5, -py * 0.25, 0]),
      };
    }

    const rate = this.mode === 'plaza' ? mix(3, 14, smooth(0.9, 1, this.transition)) : 7 * smooth(HOLD, HOLD + 0.9, this.arrival);
    this.shot =
      this.shot && seconds > 0
        ? {
            position: V.mix(this.shot.position, goal.position, 1 - Math.exp(-rate * seconds)),
            target: V.mix(this.shot.target, goal.target, 1 - Math.exp(-rate * seconds)),
            fov: ease(this.shot.fov, goal.fov, rate, seconds),
          }
        : goal;
    this.aim(this.shot);
  }

  private aim({ position, target: [x, y, z], fov }: Shot) {
    this.camera.fovY = fov;
    this.camera.position.set(...position);
    this.camera.lookAt({ x, y, z });
  }

  enterPlaza() {
    if (this.mode !== 'page') {
      return;
    }

    this.transition = 0;
    this.look = { yaw: 0.25, pitch: 0.1 };
    this.lit.clear();
    this.options.onLit?.([]);
    this.setMode('plaza');
    void this.prepareWorld().catch(ignore);
  }

  /** Ends any play at once, for example because the graphics are gone. */
  stop() {
    this.leavingWorld = false;
    this.passage = 0;
    this.shot = null;
    this.walker.figure.root.visible = true;
    this.stick = { x: 0, y: 0, gait: 'run' };
    this.setMode('page');
  }

  leavePlaza() {
    if (this.mode === 'plaza') {
      this.setMode('page');
    } else {
      this.leaveWorld();
    }
  }

  private stuck = false;

  /** Puts the figure back to where it started, whatever happened to it. */
  reset() {
    if (this.mode === 'garden') {
      this.garden?.reset();

      return;
    }

    if (this.mode !== 'plaza') {
      return;
    }

    const start = paths(this.portrait)[0]?.[0] ?? START;
    this.walker.teleport([start[0], 0, start[1]], 0.5);
    this.look = { yaw: 0.25, pitch: 0.1 };
    this.transition = 0;
  }

  jump() {
    if (this.mode === 'plaza') {
      this.walker.jump();
    }

    if (this.mode === 'garden') {
      this.garden?.jump();
    }
  }

  act() {
    if (this.mode === 'plaza') {
      this.walker.greet();
    }
  }

  /** Direction on the screen: x to the right, y towards the viewer. */
  move(x: number, y: number, gait: Intent['gait'] = 'run') {
    if (this.garden) {
      this.garden.axis = this.mode === 'garden' ? [x, y] : [0, 0];
    }

    this.stick = { x, y, gait };
  }

  private stick = { x: 0, y: 0, gait: 'run' as Intent['gait'] };
  private untouched = 0;

  /** The stick is read against the camera every frame, so looking around while running steers. */
  private steer(seconds: number) {
    const { x, y, gait } = this.stick;
    this.untouched += seconds;

    // Running sideways brings the camera around, or it would lose the letters behind it.
    if (this.untouched > 1.2 && !this.options.calm) {
      this.look.yaw = wrap(this.look.yaw - x * 0.75 * seconds);
    }

    const [s, c] = [Math.sin(this.look.yaw), Math.cos(this.look.yaw)];
    this.intent = { move: [x * c + y * s, -x * s + y * c], gait };
  }

  turn(dx: number, dy: number) {
    this.untouched = 0;
    this.look = {
      yaw: wrap(this.look.yaw - dx * 0.0046),
      pitch: clamp(this.look.pitch + dy * 0.0038, -0.35, 1.1),
    };
  }

  /** Jumps to the camera of the current scroll position. */
  cut() {
    this.shot = null;
  }

  private readonly bloom = this.track(new BloomFilter({ threshold: 0.62, levels: 3 }));
  private glowing = 0;

  override draw(context: RenderingContext) {
    const [world, picture] = [this.garden, this.picture];

    if (world && picture && this.open > 0.02) {
      context.renderTo(world.root, {
        target: picture,
        view: this.stageView,
        clear: DUSK,
      });
    }

    if (this.mode === 'garden' && world) {
      context.clear(DUSK);
      context.render(world.root, { view: this.stageView });

      return;
    }

    this.view.render(context);
    const display = this.view.display;
    display.width = context.screenView.width;
    display.height = context.screenView.height;
    // The lamps glow once they are the brightest thing around. By day the pass is not drawn at all.
    const wanted = this.glowing > 0.03;

    if (wanted !== display.filters.length > 0) {
      display.filters = wanted ? [this.bloom] : [];
    }

    this.bloom.intensity = this.glowing * 1.15;
    this.bloom.strength = display.height * 0.021;
    context.render(display, { view: context.screenView });
  }

  override destroy() {
    super.destroy();
    this.garden?.destroy();
    this.level.destroy();
    releaseSurfaceShaders();
  }
}

/**
 * Materials without a texture of their own share this one. The engine paints it on a 2D canvas, and a
 * browser that loses its graphics process loses that canvas too. Bytes can be uploaded again.
 */
const keepWhite = (): void => {
  Texture.white.setPixels({
    levels: [{ width: 1, height: 1, data: new Uint8Array([255, 255, 255, 255]) }],
    colorSpace: 'srgb',
    alphaMode: 'straight',
  });
};

/** The running scene, as the page sees it. */
export class Plaza {
  private ratio: number;
  private readonly pace: number[] = [];
  private warmUp = 90;
  private outgrown = false;

  private constructor(
    private readonly app: Application,
    private readonly scene: PlazaScene,
    private readonly platform: PagePlatform,
    private readonly options: PlazaOptions,
  ) {
    this.ratio = Math.min(devicePixelRatio, options.maxRatio ?? 1.5);

    platform.beforeFrame = () => {
      if (this.outgrown) {
        this.resize();
      }
    };

    if (!options.maxRatio) {
      scene.onPace = seconds => this.watch(seconds);
    }
  }

  /** Draws fewer pixels when most frames take longer than 1/45 s. It never goes back up. */
  private watch(seconds: number) {
    if (this.warmUp-- > 0) {
      return;
    }

    if (this.pace.push(seconds) < 50) {
      return;
    }

    const [median = 0] = this.pace.sort((a, b) => a - b).slice(25);
    this.pace.length = 0;

    if (median <= 1 / 45 || this.ratio <= 0.6) {
      return;
    }

    this.ratio = Math.max(0.6, this.ratio * 0.8);
    this.warmUp = 30;
    this.refit();
  }

  /** Canvas pixels per CSS pixel. */
  get resolution() {
    return this.ratio;
  }

  static async create(options: PlazaOptions): Promise<Plaza> {
    keepWhite();
    const platform = new PagePlatform(options.canvas);
    const [width, height] = Plaza.pixels(options.canvas, Math.min(devicePixelRatio, options.maxRatio ?? 1.5));
    const app = new Application({
      canvas: {
        element: options.canvas,
        width,
        height,
        pixelRatio: 1,
        sizing: new ManualCanvasSizing(),
      },
      backend: { type: options.backend ?? 'auto' },
      platform,
      hello: false,
    });
    // The document may be hidden while the canvas is in view. The clock then starts anew as well.
    app.pauseOnHidden = true;

    if (options.onFrame) {
      app.onFrame.add(options.onFrame);
    }

    if (options.onError) {
      app.onError.add(options.onError);
    }

    if (options.onLost) {
      app.onBackendLost.add(options.onLost);
    }

    if (options.onRestored) {
      app.onBackendRestored.add(options.onRestored);
    }

    try {
      await app.start(PlazaScene, { data: options });
      const scene = app.scenes.currentScene;

      if (!(scene instanceof PlazaScene)) {
        throw new Error('The scene did not start.');
      }

      const plaza = new Plaza(app, scene, platform, options);
      plaza.resize();

      return plaza;
    } catch (error) {
      await app.destroy();

      throw error;
    }
  }

  private static pixels(canvas: HTMLCanvasElement, ratio: number): [number, number] {
    return [Math.max(2, Math.round(canvas.clientWidth * ratio)), Math.max(2, Math.round(canvas.clientHeight * ratio))];
  }

  /** Takes the new size of the canvas with the next frame. Until then the last one stays, stretched. */
  refit() {
    this.outgrown = true;
  }

  resize() {
    this.outgrown = false;
    const [width, height] = Plaza.pixels(this.options.canvas, this.ratio);
    this.app.resize(width, height);
    this.scene.resize(width, height);
  }

  get backend(): string {
    return this.app.backend.backendType;
  }

  /** The scene itself. Pages use the methods of this class, tools may look inside. */
  get stage() {
    return this.scene;
  }

  get application() {
    return this.app;
  }

  get mode() {
    return this.scene.mode;
  }

  /** The frame loop stopped after too many broken frames. */
  get halted() {
    return this.app.state === ApplicationState.Stopped;
  }

  set running(value: boolean) {
    this.platform.running = value;
  }

  get running() {
    return this.platform.running;
  }

  set hour(value: number) {
    this.scene.targetHour = clamp(value, DAWN, MIDNIGHT);
  }

  get hour() {
    return this.scene.targetHour;
  }

  set progress(value: number) {
    this.scene.progress = value;
  }

  /** Colour of the letters as a CSS hex value. */
  set pigment(colour: string) {
    this.scene.setPigment(colour);
  }

  /** Field of view relative to the authored one. Below 1 the camera sees less and flattens. */
  set lens(factor: number) {
    this.scene.lens = clamp(factor, 0.4, 1.6);
  }

  /** How solid the letters are: 0 is the flat logo, 1 the building. */
  set depth(value: number) {
    this.scene.targetDepth = clamp(value, 0, 1);
  }

  /** Drop beside the physics card on wide screens or in the open space above it on phones. */
  dropBlocks(panel: DOMRectReadOnly) {
    const canvas = this.options.canvas.getBoundingClientRect();
    const right = (panel.right - canvas.left) / canvas.width;

    if (right < 0.6) {
      this.scene.dropBlocks(right + 0.08, 0.21, 0.37);
    } else {
      const room = clamp((panel.top - canvas.top) / canvas.height, 0, 1);
      this.scene.dropBlocks(0.1, room * 0.36, room * 0.69);
    }
  }

  destroy() {
    return this.app.destroy();
  }
}
