import { Application, Color, FixedResolutionCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import { Keyboard } from '@codexo/exojs/input';
import {
  Container,
  type RenderingContext,
  type Sprite,
  Spritesheet,
  type SpritesheetData,
  TextureRegion,
  View,
} from '@codexo/exojs/rendering';
import {
  type ChunkSource,
  ChunkStreamer,
  createSampledChunkSource,
  createWorkerSampledChunkSource,
  TILE_TRANSFORM_IDENTITY,
  TileLayer,
  TileMap,
  type TileMapView,
  TileSet,
} from '@codexo/exojs/tilemap';
import { assets } from '@codexo/exojs-assets';
import { choice, demoPanel, slider } from '@examples/runtime';
import { fbm } from '@examples/terrain-noise';

// #region guide:terrain-worker-import
import terrainWorkerSource from './worker-streamed-terrain.worker.ts?worker';
// #endregion guide:terrain-worker-import

// Both providers sample the same terrain-noise helper, bundled into the worker at build time.

const TILE = 64;
const FEATURE_SIZE = 28;
const MOVE_SPEED = 420;

// Biome mapping (elevation-style bands; localTileId values are solid
// full-square terrain-center tiles read off mapPack_tilesheet.png - 17
// columns, index = row * 17 + column).
const TILE_DEEP_WATER = 203; // patterned blue  (row 11, col 16)
const TILE_WATER = 186; // plain light blue (row 10, col 16)
const TILE_SAND = 18; // beige center     (row 1, col 1)
const TILE_GRASS = 23; // green center     (row 1, col 6)
const TILE_ROCK = 28; // gray center      (row 1, col 11)
const TILE_SNOW = 86; // white center     (row 5, col 1)

const biomeTileId = (value: number): number => {
  if (value < 0.34) {
    return TILE_DEEP_WATER;
  }

  if (value < 0.42) {
    return TILE_WATER;
  }

  if (value < 0.5) {
    return TILE_SAND;
  }

  if (value < 0.68) {
    return TILE_GRASS;
  }

  if (value < 0.8) {
    return TILE_ROCK;
  }

  return TILE_SNOW;
};

class WorkerStreamedTerrainScene extends Scene {
  private camera!: View;
  private explorer!: Sprite;
  private marker!: Sprite;
  private worldRoot!: Container;
  private mapView!: TileMapView;
  private terrain!: TileLayer;
  private tileset!: TileSet;
  private streamer!: ChunkStreamer;
  private seed = 1337;
  private providerMode: 'worker' | 'sync' = 'sync';
  private extraCost = 0;
  private workerSourceHandle: (ChunkSource & { destroy(): void }) | null = null;
  private moveX = 0;
  private moveY = 0;
  private hudTimer = 0;
  private frameIntervalMs = 0;
  private streamingMs = 0;
  private panel!: ReturnType<typeof demoPanel>;

  override async load(): Promise<void> {
    const tilesTexture = await this.loader.load(assets.textures.mapPackTilesheet);
    this.tileset = new TileSet({
      name: 'biomes',
      texture: new TextureRegion(tilesTexture, { x: 0, y: 0, width: tilesTexture.width, height: tilesTexture.height }),
      tileWidth: TILE,
      tileHeight: TILE,
      tileCount: 204,
      columns: 17,
    });

    // No width/height: the layer (and map) are unbounded - chunks exist
    // only where something writes them.
    this.terrain = new TileLayer({ id: 1, name: 'terrain', tileWidth: TILE, tileHeight: TILE, tilesets: [this.tileset] });
    const map = new TileMap({
      name: 'infinite-world',
      tileWidth: TILE,
      tileHeight: TILE,
      tilesets: [this.tileset],
      layers: [this.terrain],
    });
    this.mapView = map.createView({ bands: { terrain: ['terrain'] } });

    const characters = new Spritesheet(
      await this.loader.load(assets.textures.platformerCharactersImage),
      (await this.loader.load(assets.atlases.platformerCharacters)) as SpritesheetData,
    );

    this.explorer = characters.getFrameSprite('character_green_front').setAnchor(0.5);
    this.explorer.setPosition(0, 0);
    this.explorer.setScale(1.25);

    // Jank indicator: this sprite spins at a constant rate every frame
    // regardless of provider mode - any hitch on the main thread (the
    // sync provider under a high sample cost) is immediately visible as
    // a stutter in its rotation.
    this.marker = characters.getFrameSprite('character_beige_front').setAnchor(0.5);
    this.marker.setScale(0.75);
    this.marker.setPosition(96, -96);

    const actorLayer = new Container();
    actorLayer.addChild(this.explorer, this.marker);

    this.worldRoot = new Container();
    this.worldRoot.addChild(this.mapView.band('terrain'), actorLayer);

    // Camera follows the explorer - no setBounds: an unbounded map has no
    // edges to clamp the camera to.
    const { width, height } = app;

    this.camera = new View(this.explorer.x, this.explorer.y, width, height);
    this.camera.follow(this.explorer, { lerp: 0.12 });

    this.rebuildStreamer();
    this.setupInput();
    this.setupHud();
  }

  private rebuildStreamer(): void {
    // destroy() evicts every chunk this streamer loaded; the next
    // update() of the replacement streamer loads the whole initial
    // wanted set unbudgeted, so a mode/cost/seed change repopulates the
    // screen in one frame.
    this.streamer?.destroy();
    // Terminate the previous Worker on every rebuild - it leaks
    // otherwise, since createWorkerSampledChunkSource has no lifecycle
    // hook of its own beyond the destroy() it returns.
    this.workerSourceHandle?.destroy();
    this.workerSourceHandle = null;

    const seed = this.seed;
    const cost = this.extraCost;

    if (this.providerMode === 'worker') {
      // #region guide:create-worker-source
      this.workerSourceHandle = createWorkerSampledChunkSource(this.terrain, {
        // The worker runs the same fbm this file imports - bundled into
        // its source string, not restated - so both providers render an
        // identical world for a given seed.
        workerSource: terrainWorkerSource,
        // Seed and cost travel as data, so changing either does not mean
        // rebuilding a source string.
        initMessage: { type: 'terrain-init', seed, featureSize: FEATURE_SIZE, extraCost: cost },
        mapValueToTile: value => ({ tileset: this.tileset, localTileId: biomeTileId(value), transform: TILE_TRANSFORM_IDENTITY }),
      });
      this.streamer = new ChunkStreamer(this.terrain, this.workerSourceHandle, this.camera);
      // #endregion guide:create-worker-source
    } else {
      // #region guide:create-terrain
      const source = createSampledChunkSource(this.terrain, {
        sample: (tx, ty) => {
          let value = fbm(seed, tx / FEATURE_SIZE, ty / FEATURE_SIZE);

          for (let i = 0; i < cost; i++) {
            value = fbm(seed, tx / FEATURE_SIZE, ty / FEATURE_SIZE);
          }

          return value;
        },
        mapValueToTile: value => ({ tileset: this.tileset, localTileId: biomeTileId(value), transform: TILE_TRANSFORM_IDENTITY }),
      });
      this.streamer = new ChunkStreamer(this.terrain, source, this.camera);
      // #endregion guide:create-terrain
    }
  }

  private setupInput(): void {
    this.inputs.onActive(Keyboard.A, () => (this.moveX = -1));
    this.inputs.onStop(Keyboard.A, () => {
      if (this.moveX < 0) {
        this.moveX = 0;
      }
    });
    this.inputs.onActive(Keyboard.D, () => (this.moveX = 1));
    this.inputs.onStop(Keyboard.D, () => {
      if (this.moveX > 0) {
        this.moveX = 0;
      }
    });
    this.inputs.onActive(Keyboard.W, () => (this.moveY = -1));
    this.inputs.onStop(Keyboard.W, () => {
      if (this.moveY < 0) {
        this.moveY = 0;
      }
    });
    this.inputs.onActive(Keyboard.S, () => (this.moveY = 1));
    this.inputs.onStop(Keyboard.S, () => {
      if (this.moveY > 0) {
        this.moveY = 0;
      }
    });
  }

  private setupHud(): void {
    this.panel = demoPanel({
      scene: this,
      controls: {
        provider: choice('Provider', ['sync', 'worker']),
        cost: slider('Sample cost', { min: 0, max: 500, value: 0, step: 50, format: value => `${value}` }),
      },
      actions: {
        'New seed': () => {
          this.seed = (Math.random() * 0x7fffffff) | 0;
          this.rebuildStreamer();
        },
      },
      onChange: (key, value) => {
        // The initial values match the fields, so mounting does not rebuild.
        if (key === 'provider') {
          if (value === this.providerMode) {
            return;
          }

          this.providerMode = value as 'worker' | 'sync';
        } else {
          if (value === this.extraCost) {
            return;
          }

          this.extraCost = value as number;
        }

        this.rebuildStreamer();
      },
    });
  }

  override update(delta: Seconds): void {
    if (this.moveX !== 0 || this.moveY !== 0) {
      const length = Math.hypot(this.moveX, this.moveY) || 1;

      this.explorer.move((this.moveX / length) * MOVE_SPEED * delta, (this.moveY / length) * MOVE_SPEED * delta);
    }

    this.marker.rotation += 2 * delta;

    const streamStart = performance.now();

    this.streamer.update();

    const streamingMs = performance.now() - streamStart;

    // The raw frame-to-frame delta, not the clamped `update` delta, which would
    // cap exactly the stalls this comparison is about; the streaming time is
    // what the provider costs the main thread inside it. The moving averages
    // reflect sustained jank rather than GC blips.
    const { rawFrameDeltaMs } = this.app.backend.stats;

    this.frameIntervalMs = this.frameIntervalMs * 0.9 + rawFrameDeltaMs * 0.1;
    this.streamingMs = this.streamingMs * 0.9 + streamingMs * 0.1;
    this.hudTimer += delta;

    if (this.hudTimer >= 0.25) {
      const tx = Math.floor(this.explorer.x / TILE);
      const ty = Math.floor(this.explorer.y / TILE);

      this.hudTimer = 0;
      this.panel.status(
        `${this.providerMode} · ${this.frameIntervalMs.toFixed(1)} ms between frames · ${this.streamingMs.toFixed(1)} ms streaming on the main thread · ${this.streamer.residentCount} chunks · tile ${tx}, ${ty} · seed ${this.seed} · cost ${this.extraCost}`,
      );
    }
  }

  override draw(context: RenderingContext): void {
    context.render(this.worldRoot, { view: this.camera });
  }

  // #region guide:stop-terrain-worker
  override destroy(): void {
    this.panel?.dispose();
    this.streamer?.destroy();
    this.workerSourceHandle?.destroy();
    this.workerSourceHandle = null;
    super.destroy();
  }
  // #endregion guide:stop-terrain-worker
}

const app = new Application({
  scenes: { WorkerStreamedTerrainScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(38, 82, 128), // deep-water blue behind unloaded chunks
});

await app.start(WorkerStreamedTerrainScene);
