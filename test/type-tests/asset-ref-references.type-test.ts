import { type AssetFactory, AssetRef, Assets, AssetType, type Loader, type LoadingQueue, textureType } from '@codexo/exojs';
import { SkeletonData } from '@codexo/exojs/skeleton';
import type { TileMap } from '@codexo/exojs/tilemap';
import { type AsepriteSchema, AsepriteSheet } from '@codexo/exojs-aseprite';
import { LdtkMap, LdtkProject } from '@codexo/exojs-ldtk';
import { TiledMap, TiledTileMap, TiledTileMapAssetType } from '@codexo/exojs-tiled';

type Equal<A, B> = (<G>() => G extends A ? 1 : 2) extends <G>() => G extends B ? 1 : 2 ? true : false;
type Expect<T extends true> = T;

declare const loader: Loader;

interface HeroSchema extends AsepriteSchema {
  readonly tags: 'attack' | 'idle';
  readonly layers: 'body';
  readonly slices: never;
}

// A class that declares its asset type names a path-backed reference directly.
const hero = new AssetRef(AsepriteSheet, 'hero.aseprite.json');
type _Hero = Expect<Equal<typeof hero, AssetRef<AsepriteSheet>>>;
const heroQueue = loader.load(hero);
type _HeroQueue = Expect<Equal<typeof heroQueue, LoadingQueue<AsepriteSheet>>>;

// A schema narrows the resource, but only to a subtype of what the type produces.
const typedHero = new AssetRef<AsepriteSheet<HeroSchema>>(AsepriteSheet, 'hero.aseprite.json');
typedHero.value.createAnimatedSprite().play('attack');
// @ts-expect-error - not a tag of the schema.
typedHero.value.createAnimatedSprite().play('run');
// @ts-expect-error - an Aseprite type cannot produce a tile map.
export const wrong = new AssetRef<TileMap>(AsepriteSheet, 'hero.aseprite.json');
// @ts-expect-error - a texture type cannot produce an Aseprite sheet.
export const wrongType = new AssetRef<AsepriteSheet>(textureType, 'hero.png');

export const references = [
  new AssetRef(SkeletonData, 'dragon.skeleton.json'),
  new AssetRef(LdtkMap, 'dungeon.ldtk'),
  new AssetRef(LdtkProject, 'dungeon.ldtk'),
  new AssetRef(TiledMap, 'world.tmj'),
  new TiledTileMap('world.tmj'),
] as const;

// ── AssetType classes as references ──────────────────────────────────────────
interface WorldSchema {
  readonly tileLayers: 'Ground';
  readonly imageLayers: never;
  readonly tilesets: 'terrain';
  readonly objectLayers: Record<never, never>;
}

const byClass = loader.load({ type: TiledTileMapAssetType, source: 'world.tmj' });
type _ByClass = Expect<Equal<typeof byClass, LoadingQueue<TileMap>>>;
loader.load({ type: TiledTileMapAssetType, source: 'world.json', format: 'tiled' });
// @ts-expect-error - not a format the Tiled type reads.
loader.load({ type: TiledTileMapAssetType, source: 'world.json', format: 'ldtk' });
// @ts-expect-error - not an option of the Tiled type.
loader.load({ type: TiledTileMapAssetType, source: 'world.tmj', scale: 2 });

const classRef = new AssetRef(TiledTileMapAssetType, 'world.tmj');
type _ClassRef = Expect<Equal<typeof classRef, AssetRef<TileMap>>>;
const typedWorld = new AssetRef<TileMap<WorldSchema>>(TiledTileMapAssetType, 'world.tmj');
typedWorld.value.getTileLayer('Ground');
// @ts-expect-error - an Aseprite resource is not what the Tiled type produces.
export const wrongClassRef = new AssetRef<AsepriteSheet>(TiledTileMapAssetType, 'world.tmj');

export const leaf = loader.get({ type: TiledTileMapAssetType, source: 'world.tmj' });
export const catalog = Assets.from({ world: { type: TiledTileMapAssetType, source: 'world.tmj' } });

class ConfiguredType extends AssetType<void, TileMap> {
  public readonly id = 'test.configured';

  public constructor(public readonly scale: number) {
    super();
  }

  public createFactory(): AssetFactory<void, TileMap> {
    throw new Error(String(this.scale));
  }
}

// @ts-expect-error - a class that needs constructor arguments is named by a configured instance.
loader.load({ type: ConfiguredType, source: 'world.tmj' });
loader.load({ type: new ConfiguredType(2), source: 'world.tmj' });
