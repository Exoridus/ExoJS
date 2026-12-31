// Type contract for schema-typed format resources: a schema (normally from
// generated asset types) narrows the name parameters of TileMap, Tiled,
// Aseprite, LDtk and skeleton lookups, keeps undefined-returning lookups, and
// leaves the unparameterised classes accepting any string.

import { type AnimationEvent } from '@codexo/exojs/animation';
import { AssetRef, type Loader, type LoadingQueue } from '@codexo/exojs/assets';
import { type AnimatedSprite } from '@codexo/exojs/rendering';
import type { Skeleton, SkeletonData, SkeletonSchema } from '@codexo/exojs/skeleton';
import type { ImageLayer, ObjectLayer, TileLayer, TileMap, TileMapSchema, TileSet } from '@codexo/exojs/tilemap';
import type { AsepriteSchema, AsepriteSheet } from '@codexo/exojs/aseprite';
import type { LdtkMap, LdtkProject, LdtkSchema } from '@codexo/exojs/ldtk';
import { TiledTileMapAssetType } from '@codexo/exojs/tiled';

type Equal<A, B> = (<G>() => G extends A ? 1 : 2) extends <G>() => G extends B ? 1 : 2 ? true : false;
type Expect<T extends true> = T;

declare const loader: Loader;

// ── TileMap / Tiled ──────────────────────────────────────────────────────────
interface WorldSchema extends TileMapSchema {
  readonly tileLayers: 'Ground' | 'Collision';
  readonly imageLayers: 'Sky';
  readonly tilesets: 'terrain';
  readonly objectLayers: {
    readonly Enemies: { readonly goblin: { readonly hp: number; readonly speed: number } };
  };
}

declare const world: TileMap<WorldSchema>;

const ground = world.getTileLayer('Ground');
type _Ground = Expect<Equal<typeof ground, TileLayer | undefined>>;
// @ts-expect-error - not a declared tile layer.
world.getTileLayer('Water');
const sky = world.getImageLayer('Sky');
type _Sky = Expect<Equal<typeof sky, ImageLayer | undefined>>;
const terrain = world.getTileset('terrain');
type _Terrain = Expect<Equal<typeof terrain, TileSet | undefined>>;
// @ts-expect-error - not a declared tileset.
world.getTileset('props');

const enemies = world.getObjectLayer('Enemies');
type _Enemies = Expect<
  Equal<typeof enemies, ObjectLayer<{ readonly goblin: { readonly hp: number; readonly speed: number } }> | undefined>
>;
// @ts-expect-error - not a declared object layer.
world.getObjectLayer('Pickups');

// A plain TileMap keeps accepting any name, including the explicit object-schema form.
declare const plainMap: TileMap;
plainMap.getTileLayer('anything');
// A type alias, not an interface: ObjectSchema is an index-signature record.
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions
type LevelObjects = { readonly door: { readonly target: string } };
const doors = plainMap.getObjectLayer<LevelObjects>('Doors');
type _Doors = Expect<Equal<typeof doors, ObjectLayer<LevelObjects> | undefined>>;

// A schema-typed map is still a TileMap.
const asPlainMap: TileMap = world;
void asPlainMap;

// A Tiled reference carries its schema into the loaded map.
const typedWorld = loader.load(new AssetRef<TileMap<WorldSchema>>(TiledTileMapAssetType, 'maps/world.tmj'));
type _TypedWorld = Expect<Equal<typeof typedWorld, LoadingQueue<TileMap<WorldSchema>>>>;

// ── Aseprite ─────────────────────────────────────────────────────────────────
interface HeroSchema extends AsepriteSchema {
  readonly tags: 'idle' | 'run' | 'attack';
  readonly layers: 'body' | 'sword';
  readonly slices: 'hitbox';
}

declare const hero: AsepriteSheet<HeroSchema>;

const heroSprite = hero.createAnimatedSprite();
type _HeroSprite = Expect<Equal<typeof heroSprite, AnimatedSprite<'idle' | 'run' | 'attack'>>>;
heroSprite.play('attack');
// @ts-expect-error - not a frame tag of the export.
heroSprite.play('jump');
hero.getSlice('hitbox', 0);
// @ts-expect-error - not a slice of the export.
hero.getSlice('hurtbox', 0);
hero.layers.get('sword');

declare const plainSheet: AsepriteSheet;
plainSheet.createAnimatedSprite().play('anything');

// ── LDtk ─────────────────────────────────────────────────────────────────────
interface ProjectSchema extends LdtkSchema {
  readonly worlds: 'Overworld';
  readonly levels: 'Forest' | 'Cave';
  readonly layers: {
    readonly tileLayers: 'Tiles' | 'IntGrid';
    readonly imageLayers: never;
    readonly tilesets: 'Cavernas';
    readonly objectLayers: { readonly Entities: { readonly Player: { readonly lives: number } } };
  };
}

declare const project: LdtkMap<ProjectSchema>;
const forest = project.getLevelByName('Forest');
// @ts-expect-error - not a level of the project.
project.getLevelByName('Desert');
forest?.getTileLayer('IntGrid');
const entities = forest?.getObjectLayer('Entities');
type _Entities = Expect<Equal<typeof entities, ObjectLayer<{ readonly Player: { readonly lives: number } }> | undefined>>;

declare const streaming: LdtkProject<ProjectSchema>;
streaming.getWorld('Overworld');
// @ts-expect-error - not a world of the project.
streaming.getWorld('Underworld');

// ── Skeleton ─────────────────────────────────────────────────────────────────
interface TitanSchema extends SkeletonSchema {
  readonly bones: 'root' | 'arm' | 'cannon';
  readonly slots: 'body' | 'arm';
  readonly skins: 'default' | 'gold';
  readonly attachments: 'body' | 'arm' | 'arm-gold';
  readonly constraints: 'aim';
  readonly animations: 'idle' | 'fire';
}

declare const titanRig: SkeletonData<AnimationEvent, TitanSchema>;
titanRig.animation('fire');
// @ts-expect-error - not an animation of the rig.
titanRig.animation('walk');
titanRig.findConstraint('aim');
titanRig.findAttachment(0, 'arm-gold', 'gold');
// @ts-expect-error - not a skin of the rig.
titanRig.findAttachment(0, 'arm', 'silver');

declare const titan: Skeleton<TitanSchema>;
titan.bone('cannon');
// @ts-expect-error - not a bone of the rig.
titan.bone('leg');
titan.slot('arm');

declare const plainRig: SkeletonData;
plainRig.animation('anything');
