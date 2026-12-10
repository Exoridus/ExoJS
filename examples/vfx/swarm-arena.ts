import {
  Application,
  BlendModes,
  Color,
  Container,
  FixedResolutionCanvasSizing,
  Graphics,
  type RenderingContext,
  Scene,
  type Seconds,
  Text,
  Time,
} from '@codexo/exojs';
import {
  GpuField,
  GpuParticleEffectLayerType,
  GpuParticleProgram,
  type GpuParticleProgramOptions,
  GpuTrailParticles,
  ParticleSystem,
  VisualEffect,
  VisualEffectInstance,
} from '@codexo/exojs/vfx';
import { demoPanel, slider, startExample, toggle } from '@examples/runtime';

const width = 1280;
const height = 720;
const bounds = { x: 0, y: 0, width, height };
const cell = 40;
const columns = width / cell;
const rows = height / cell;

// '#' cells are walls: the drones bounce off them on the CPU, the sparks on the GPU occupancy field.
const layout = [
  '################################',
  '#..............................#',
  '#....###..........#.......###..#',
  '#....#............#.........#..#',
  '#....#.....####...#.........#..#',
  '#..........#..................#',
  '#..........#......######.......#',
  '#..##..........................#',
  '#..##.......##.........##......#',
  '#...........##.........##......#',
  '#......#...............##...#..#',
  '#......#......#####.........#..#',
  '#......#....................#..#',
  '#..............................#',
  '#..............................#',
  '#....######..........######....#',
  '#..............................#',
  '################################',
];
const solid = (x: number, y: number): boolean => layout[Math.floor(y / cell)]?.[Math.floor(x / cell)] !== '.';

const controls = {
  drones: slider('Drones', { min: 20, max: 400, step: 10, value: 120 }),
  collide: toggle('Wall collision', true),
  sigil: toggle('Sigil emission', true),
};

// Sparks: stage 0 flies and bounces, its death spawns a short ember (stage 1).
const sparkProgram: GpuParticleProgramOptions = {
  stages: [
    {
      lifetime: [0.5, 1.1],
      velocityX: [-260, 260],
      velocityY: [-260, 260],
      drag: 1.4,
      accelerationY: 220,
      scaleX: [1, 1.6],
      scaleY: [1, 1.6],
      color: 0xff5fd0ff,
      events: [{ on: 'death', stage: 1 }],
    },
    { lifetime: [0.2, 0.4], scaleX: 2.5, scaleY: 2.5, drag: 4, color: 0xff2a8cff },
  ],
};

/** Every drone impact plays this asset; its sparks go into one pooled population. */
const createImpact = (pool: ParticleSystem): VisualEffect =>
  new VisualEffect({
    id: 'drone-impact',
    layerTypes: [new GpuParticleEffectLayerType({ pools: [pool] })],
    timeline: [
      { id: 'flash', at: 0, duration: 0.25, layer: { type: 'ring', radius: 36, thickness: 6, tint: '#ffd27a', additive: true } },
      { id: 'sparks', at: 0, duration: 0.05, layer: { type: 'gpu-particles', program: sparkProgram, emissions: [{ at: 0, count: 48 }] } },
    ],
  });

interface Drone {
  readonly body: Graphics;
  vx: number;
  vy: number;
  cooldown: number;
}

class SwarmArenaScene extends Scene {
  private readonly background = new Container();
  private readonly foreground = new Container();
  private readonly walls = new Graphics();
  private readonly occupancy = new GpuField({ width: columns * 2, height: rows * 2, bounds });
  private readonly sigilField = new GpuField({ width: 256, height: 144, bounds });
  private readonly sigilArt = new Container();
  private readonly sparks = new ParticleSystem({
    capacity: 131072,
    simulationSpace: 'world',
    render: new GpuTrailParticles({ points: 6, width: 1.6, interval: 1 / 40, detach: true }),
    gpuProgram: new GpuParticleProgram(sparkProgram),
  });
  private readonly dust = new ParticleSystem({
    capacity: 32768,
    simulationSpace: 'world',
    gpuProgram: new GpuParticleProgram({
      stages: [
        { lifetime: [0.6, 1.4], velocityY: [-30, -10], scaleX: [1.5, 2.5], scaleY: [1.5, 2.5], color: 0xffffc070, curl: { strength: 40 } },
      ],
    }),
  });
  private readonly drones: Drone[] = [];
  private readonly impacts = new Set<VisualEffectInstance>();
  private impact!: VisualEffect;
  private panel!: ReturnType<typeof demoPanel<typeof controls>>;
  private pendingDelta = 0;
  private occupancyReady = false;
  private fields = '';
  private time = 0;
  private seed = 1;
  private total = 0;

  public override init(): void {
    this.track(this.occupancy);
    this.track(this.sigilField);
    this.track(this.background);
    this.track(this.foreground);
    this.track(this.sigilArt);
    this.impact = createImpact(this.sparks);
    this.buildArena();
    this.sparks.blendMode = BlendModes.Additive;
    this.dust.blendMode = BlendModes.Additive;
    this.root.addChild(this.dust, this.sparks);
    this.sparks.prepareParticleBackend(this.app.backend);
    this.dust.prepareParticleBackend(this.app.backend);
    this.panel = demoPanel({
      scene: this,
      title: 'SWARM ARENA',
      layout: 'bar',
      controls,
      hint: 'Every wall hit plays an impact asset whose sparks share one pooled device population; sparks collide with a GPU occupancy field and leave detached trails.',
      actions: { Clear: () => this.sparks.clearParticles() },
    });
  }

  public override update(delta: Seconds): void {
    const dt = Math.min(delta, 1 / 20);
    this.pendingDelta = Math.min(this.pendingDelta + dt, 1 / 15);
    this.time += dt;
    this.syncDrones();

    for (const drone of this.drones) {
      this.moveDrone(drone, dt);
    }

    for (const effect of this.impacts) {
      effect.update(dt);
    }

    this.panel.status(
      `${this.app.backend.backendType} | ${this.drones.length} drones | ${this.impacts.size} live impact instances, ${this.total} played | one pooled spark population of ${this.sparks.capacity} slots | occupancy ${this.occupancy.width} x ${this.occupancy.height}`,
    );
  }

  public override draw(context: RenderingContext): void {
    const dt = this.pendingDelta;
    this.pendingDelta = 0;

    if (!this.occupancyReady) {
      this.occupancy.prepare(context.backend);
      context.renderTo(this.walls, { target: this.occupancy.writeTexture, clear: Color.black });
      this.occupancy.swap();
      this.occupancyReady = true;
    }

    const sigil = this.panel.values.sigil;

    if (sigil) {
      this.sigilArt.rotation = this.time * 0.6;
      this.sigilField.prepare(context.backend);
      context.renderTo(this.sigilArt, { target: this.sigilField.writeTexture, clear: Color.black });
      this.sigilField.swap();
    }

    // Bindings change only with the toggle; the live publications are resolved again every step.
    const fields = `${this.panel.values.collide}`;

    if (fields !== this.fields) {
      this.sparks.setGpuFields(this.panel.values.collide ? { collision: this.occupancy, collisionRestitution: 0.45 } : null);
      this.dust.setGpuFields({ shape: this.sigilField });
      this.fields = fields;
    }

    if (dt > 0) {
      if (sigil) {
        this.dust.emitGpu(Math.round(dt * 6000), { fromShape: true, seed: this.seed++ });
      }

      this.sparks.update(Time.seconds(dt));
      this.dust.update(Time.seconds(dt));
    }

    super.draw(context);
    context.render(this.foreground);
  }

  private syncDrones(): void {
    const wanted = this.panel.values.drones;

    while (this.drones.length > wanted) {
      this.drones.pop()?.body.destroy();
    }

    while (this.drones.length < wanted) {
      const body = new Graphics();
      body.fillColor = new Color(0x9fe8ff);
      body.drawCircle(0, 0, 5);
      let x: number;
      let y: number;

      do {
        x = cell + Math.random() * (width - 2 * cell);
        y = cell + Math.random() * (height - 2 * cell);
      } while (solid(x, y));

      const angle = Math.random() * Math.PI * 2;
      body.setPosition(x, y);
      this.foreground.addChild(body);
      this.drones.push({ body, vx: Math.cos(angle) * 180, vy: Math.sin(angle) * 180, cooldown: 0 });
    }
  }

  private moveDrone(drone: Drone, dt: number): void {
    const { body } = drone;
    drone.cooldown -= dt;
    const x = body.x + drone.vx * dt;
    const y = body.y + drone.vy * dt;
    let hit = false;

    if (solid(x, body.y)) {
      drone.vx = -drone.vx;
      hit = true;
    }

    if (solid(body.x, y)) {
      drone.vy = -drone.vy;
      hit = true;
    }

    if (hit) {
      // A drone grazing a corner can bounce on consecutive frames; one impact per half second.
      if (drone.cooldown <= 0) {
        this.playImpact(body.x, body.y);
        drone.cooldown = 0.5;
      }
    } else {
      body.setPosition(x, y);
    }
  }

  private playImpact(x: number, y: number): void {
    const effect = new VisualEffectInstance(this.impact, { position: { x, y }, seed: this.seed++ });
    void effect.finished.then(() => {
      this.impacts.delete(effect);
      effect.destroy();
    });
    this.foreground.addChild(effect);
    this.impacts.add(effect);
    this.total++;
  }

  private buildArena(): void {
    const floor = new Graphics();
    floor.fillColor = new Color(0x0b1220);
    floor.drawRectangle(0, 0, width, height);
    const view = new Graphics();
    view.fillColor = new Color(0x22314d);
    // The occupancy raster draws the same blocks white, at field resolution.
    this.walls.fillColor = Color.white;
    this.walls.scale.set(this.occupancy.width / width, this.occupancy.height / height);

    for (const [row, line] of layout.entries()) {
      for (let column = 0; column < columns; column++) {
        if (line[column] !== '.') {
          view.drawRectangle(column * cell, row * cell, cell, cell);
          this.walls.drawRectangle(column * cell, row * cell, cell, cell);
        }
      }
    }

    const sigil = new Graphics();
    sigil.lineColor = Color.white;
    sigil.lineWidth = 16;
    sigil.drawCircle(0, 0, 150);
    sigil.drawStar(0, 0, 5, 130, 55);
    this.sigilArt.addChild(sigil);
    this.sigilArt.scale.set(this.sigilField.width / width, this.sigilField.height / height);
    this.sigilArt.setPosition((width / 2) * (this.sigilField.width / width), (height / 2 - 60) * (this.sigilField.height / height));
    const title = new Text('SWARM ARENA / POOLED IMPACTS, OCCUPANCY COLLISION, SHAPE EMISSION', {
      fontFamily: 'system-ui',
      fontSize: 20,
      fontWeight: '700',
      fillColor: new Color(0xe4efff),
    });
    title.setPosition(56, 8);
    this.background.addChild(floor, view, title);
    this.root.addChild(this.background);
  }
}

const app = new Application({
  scenes: { SwarmArenaScene },
  backend: { type: 'webgpu' },
  canvas: { width, height, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(0x060d18),
});
await startExample(app, () => app.start(SwarmArenaScene));
