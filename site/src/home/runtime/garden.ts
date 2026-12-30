import { Color } from '@codexo/exojs';
import { Rectangle } from '@codexo/exojs/math';
import { BlendModes, Container, Sprite, Texture } from '@codexo/exojs/rendering';

import { SHEETS } from './gardenFrames';
import { COLUMNS, GardenWalker, isGround, isLedge, ROWS, TILE, tiles, WIDTH } from './gardenLevel';
import { clamp } from './math';
import { picture } from './picture';

/** Logical size of the stage. */
export const STAGE = { width: 1600, height: 900 };

type Sheet = keyof typeof SHEETS;

export interface GardenState {
  readonly collected: number;
  readonly total: number;
}

interface Layer {
  readonly root: Container;
  /** Share of the camera movement this layer follows. */
  readonly depth: number;
}

/** Edge of one picture of the trees, in logical pixels. */
const BACKDROP = 720;
/** The sky, and what a white part of the backdrop becomes. */
export const DUSK = new Color(88, 62, 150);
const NIGHT = new Color(196, 184, 255);
const WARM = new Color(255, 158, 64, 0.42);

/** A white dot that fades to nothing, as plain numbers: browsers that protect against fingerprints add noise to a canvas that is read. */
const softDot = (): Texture => {
  const size = 96;
  const data = new Uint8Array(size * size * 4).fill(255);

  for (let i = 0; i < size * size; i++) {
    const far = Math.hypot((i % size) - 47.5, Math.floor(i / size) - 47.5) / 48;
    data[i * 4 + 3] = 255 * Math.max(0, 1 - far) ** 2;
  }

  return Texture.fromPixels({ levels: [{ width: size, height: size, data }], colorSpace: 'srgb', alphaMode: 'straight' });
};

/**
 * The 2D world behind the o: a small platform level made of sprites. Its art is the New Platformer
 * Pack by Kenney (CC0), in the copy the example library publishes.
 */
export class Garden {
  public readonly root = new Container();
  public axis: readonly [number, number] = [0, 0];
  /** Width of the visible part of the stage in logical pixels. Narrow screens see less. */
  public visibleWidth = STAGE.width;
  private readonly walker = new GardenWalker();
  private readonly layers: Layer[] = [];
  private readonly figure: Sprite;
  private readonly stars: Sprite[];
  private readonly doors: ReadonlyArray<{ sprite: Sprite; open: boolean }>;
  private readonly torches: Array<{ flame: Sprite; glow: Sprite }> = [];
  private time = 0;
  private camera = STAGE.width / 2;
  private left = 0;
  private reported = '';

  public static async load(folder: string): Promise<Garden> {
    const names = ['tiles', 'backgrounds', 'characters'] as const;
    const pictures = await Promise.all(names.map(name => picture(`${folder}platformer-${name}-image.png`)));

    return new Garden(new Map(names.map((name, i) => [name, new Texture(pictures[i] ?? null)])), softDot());
  }

  private constructor(
    private readonly textures: ReadonlyMap<Sheet, Texture>,
    private readonly glow: Texture,
  ) {
    const layer = (depth: number): Container => {
      const root = new Container();
      this.root.addChild(root);
      this.layers.push({ root, depth });

      return root;
    };

    const [trees, light, world] = [layer(0.4), layer(0), layer(1)];
    // The last light of the day, low behind the trees.
    const glimmer = new Sprite(this.glow);
    glimmer.setAnchor(0.5, 0.5);
    glimmer.setPosition(STAGE.width * 0.62, 640);
    glimmer.setScale(20, 9);
    glimmer.setTint(new Color(255, 96, 90, 0.5));
    glimmer.blendMode = BlendModes.Additive;
    light.addChild(glimmer);

    for (let i = 0; i < 6; i++) {
      this.add(trees, 'backgrounds', 'background_fade_trees', [i * BACKDROP, STAGE.height - BACKDROP], BACKDROP / 256).setTint(DUSK);
    }

    const tile = (kind: string, frame: string, lift = 0): Sprite[] =>
      tiles(kind).map(([column, row]) => this.add(world, 'tiles', frame, [column * TILE, (row - lift) * TILE], TILE / 64));

    for (const [column, row] of tiles('#')) {
      const end = isGround(column + 1, row) ? '' : '_right';
      const side = isGround(column - 1, row) ? end : '_left';
      const frame = isGround(column, row - 1) ? side || '_center' : `_top${side}`;
      this.add(world, 'tiles', `terrain_purple_block${frame}`, [column * TILE, row * TILE], TILE / 64).setTint(NIGHT);
    }

    for (const [column, row] of tiles('=')) {
      const end = isLedge(column + 1, row) ? 'middle' : 'right';
      const frame = isLedge(column - 1, row) ? end : 'left';
      this.add(world, 'tiles', `terrain_purple_cloud_${frame}`, [column * TILE, row * TILE], TILE / 64).setTint(NIGHT);
    }

    for (const [kind, frame] of [
      ['g', 'grass_purple'],
      ['m', 'mushroom_red'],
      ['r', 'rock'],
      ['f', 'fence'],
    ] as const) {
      for (const sprite of tile(kind, frame)) {
        sprite.setTint(NIGHT);
      }
    }

    this.doors = [true, false].flatMap(open =>
      ['', '_top'].flatMap((part, lift) => tile('d', `door_${open ? 'open' : 'closed'}${part}`, lift).map(sprite => ({ sprite, open }))),
    );
    this.stars = [...tiles('*')]
      .sort(([a], [b]) => a - b)
      .map(([column, row]) => {
        const sprite = this.add(world, 'tiles', 'star', [(column + 0.5) * TILE, (row + 0.5) * TILE], TILE / 64);
        sprite.setAnchor(0.5, 0.5);

        return sprite;
      });

    for (const [column, row] of tiles('t')) {
      const flame = this.add(world, 'tiles', 'torch_on_a', [column * TILE, row * TILE], TILE / 64);
      const glow = new Sprite(this.glow);
      glow.setAnchor(0.5, 0.5);
      glow.setPosition((column + 0.5) * TILE, (row + 0.35) * TILE);
      glow.setTint(WARM);
      glow.blendMode = BlendModes.Additive;
      world.addChild(glow);
      this.torches.push({ flame, glow });
    }

    this.figure = this.add(world, 'characters', 'character_yellow_idle', [0, 0], 1);
    // The feet of the figure stand a little above the lower edge of its frame.
    this.figure.setAnchor(0.5, 0.96);
    this.update(0);
  }

  public get state(): GardenState {
    return { collected: this.walker.collected.size, total: this.walker.stars.length };
  }

  /** The visitor walks back out to the left, or stands in the open door. */
  public get leaving(): boolean {
    return this.walker.atDoor || this.left > 0.25;
  }

  /** Where the figure stands on the stage, in logical pixels. */
  public get visitor(): readonly [number, number] {
    return [STAGE.width / 2 + this.walker.x - this.camera, this.stageY(this.walker.y) - 60];
  }

  public reset(): void {
    this.walker.reset();
    this.left = 0;
    this.camera = this.focus();
  }

  public jump(): void {
    this.walker.jump();
  }

  /** Walks alone while nobody plays, and starts over once every star is found. */
  public drift(): void {
    if (this.walker.atDoor) {
      this.walker.reset();
    }

    this.axis = [this.walker.stroll(), 0];
  }

  public update(seconds: number): void {
    const dt = Math.min(0.05, seconds);
    const { walker } = this;
    this.time += dt;
    walker.step(dt, this.axis[0]);
    this.left = walker.x < TILE && this.axis[0] < 0 ? this.left + dt : 0;
    this.camera += (this.focus() - this.camera) * (1 - Math.exp(-dt * 5));

    const step = Math.floor(walker.x / 46) % 2 ? 'walk_a' : 'walk_b';
    const standing = walker.running ? step : 'idle';
    const pose = walker.grounded ? standing : 'jump';
    this.figure.setTextureFrame(this.frame('characters', `character_yellow_${pose}`));
    this.figure.setScale(walker.facing, 1);
    this.figure.setPosition(walker.x, walker.y);

    this.stars.forEach((star, i) => {
      const found = walker.collected.has(i);
      const size = TILE / 64;
      const share = found ? Math.max(0, star.tint.a - dt * 4) : 1;
      star.setTint(new Color(255, 255, 255, share));
      star.setScale(size * (1 + (1 - share) * 1.2));
      star.rotation = Math.sin(this.time * 2 + i) * 9;
      star.visible = share > 0;
    });

    for (const { sprite, open } of this.doors) {
      sprite.visible = open === walker.done;
    }

    this.torches.forEach(({ flame, glow }, i) => {
      flame.setTextureFrame(this.frame('tiles', Math.floor(this.time * 7 + i) % 2 ? 'torch_on_a' : 'torch_on_b'));
      glow.setScale(4.4 + 0.25 * Math.sin(this.time * 9 + i * 2));
    });

    for (const { root, depth } of this.layers) {
      root.setPosition(STAGE.width / 2 - this.camera * depth - (1 - depth) * (STAGE.width / 2), depth === 1 ? this.stageY(0) : 0);
    }
  }

  /** Reports the state once per change. */
  public poll(): GardenState | null {
    const state = this.state;
    const key = `${state.collected}/${state.total}`;

    if (key === this.reported) {
      return null;
    }

    this.reported = key;

    return state;
  }

  public destroy(): void {
    this.root.destroy();
    this.glow.destroy();

    for (const texture of this.textures.values()) {
      texture.destroy();
    }
  }

  /** The level is higher than the stage. Its last row lies at the lower edge. */
  private stageY(y: number): number {
    return y + STAGE.height - ROWS * TILE;
  }

  private focus(): number {
    const half = Math.min(this.visibleWidth, COLUMNS * TILE) / 2;

    return clamp(this.walker.x + 60, half, WIDTH - half);
  }

  private frame(sheet: Sheet, name: string): Rectangle {
    const [x, y, size] = (SHEETS[sheet] as Record<string, readonly [number, number, number]>)[name] ?? [0, 0, 64];

    return new Rectangle(x, y, size, size);
  }

  private add(parent: Container, sheet: Sheet, name: string, [x, y]: readonly [number, number], scale: number): Sprite {
    const sprite = new Sprite(this.textures.get(sheet) ?? null);
    sprite.setTextureFrame(this.frame(sheet, name));
    sprite.setScale(scale);
    sprite.setPosition(x, y);
    parent.addChild(sprite);

    return sprite;
  }
}
