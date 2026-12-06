import { AssetRef, type Loader, type LoadingQueue, textureType } from '@codexo/exojs';
import { SkeletonData } from '@codexo/exojs/skeleton';
import type { TileMap } from '@codexo/exojs/tilemap';
import { type AsepriteSchema, AsepriteSheet } from '@codexo/exojs-aseprite';
import { LdtkMap, LdtkProject } from '@codexo/exojs-ldtk';
import { TiledMap, TiledTileMap } from '@codexo/exojs-tiled';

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
