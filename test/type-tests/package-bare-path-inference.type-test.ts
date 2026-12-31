// Type contract for the bare-path suffixes of shipped format packages.
// `Loader.load(path)`/`Loader.get(path)` infer through `ExtensionKindMap`
// (suffix -> asset type). Importing a format package installs nothing at
// runtime, so it must not claim a suffix at the type level either: a literal
// `'world.tmj'` would otherwise type as a TileMap on an application that cannot
// decode it. Class-named loads carry their type and infer without any map.
// Compiled by `tsconfig.type-tests.json` via `pnpm typecheck:type-tests`.

// Side-effect imports: the `declare module '@codexo/exojs/assets'` augmentations ride
// on each package's public surface.
import '@codexo/exojs/aseprite';
import '@codexo/exojs/ldtk';
import '@codexo/exojs/tiled';

import { type AssetRef, Assets, type KindByPath, type Loader, type LoadingQueue } from '@codexo/exojs/assets';
import { type Texture } from '@codexo/exojs/rendering';
import type { TileMap } from '@codexo/exojs/tilemap';
import { AsepriteSheet } from '@codexo/exojs/aseprite';
import { LdtkMap, LdtkProject } from '@codexo/exojs/ldtk';
import { TiledMap, TiledTileMapAssetType } from '@codexo/exojs/tiled';

import type { CatalogValueLeaf } from './helpers/catalog-leaf';

type Equal<A, B> = (<G>() => G extends A ? 1 : 2) extends <G>() => G extends B ? 1 : 2 ? true : false;
type Expect<T extends true> = T;

declare const loader: Loader;

// ── No format package claims a suffix by being imported ─────────────────────
type _TmjUnclaimed = Expect<Equal<KindByPath<'world.tmj'>, never>>;
type _LdtkUnclaimed = Expect<Equal<KindByPath<'world.ldtk'>, never>>;

// @ts-expect-error - a literal path with an unclaimed suffix names no decoder.
void loader.load('world.tmj');
// @ts-expect-error - same for LDtk.
void loader.load('levels/world.ldtk');

// A dynamic path stays loadable and honestly untyped.
declare const dynamicPath: string;
const dynamicQueue = loader.load(dynamicPath);
type _DynamicIsUnknown = Expect<Equal<typeof dynamicQueue, LoadingQueue<unknown>>>;

// ── Class-named loads infer the resource without any suffix map ──────────────
const tiledQueue = loader.load({ type: TiledTileMapAssetType, source: 'world.tmj' });
type _TiledTileMapResolves = Expect<Equal<typeof tiledQueue, LoadingQueue<TileMap>>>;

const tiledSourceQueue = loader.load({ type: TiledMap, source: 'world.tmj' });
type _TiledSourceResolves = Expect<Equal<typeof tiledSourceQueue, LoadingQueue<TiledMap>>>;

const ldtkQueue = loader.load({ type: LdtkMap, source: 'levels/world.ldtk' });
type _LdtkLoadResolves = Expect<Equal<typeof ldtkQueue, LoadingQueue<LdtkMap>>>;

const ldtkProjectQueue = loader.load({ type: LdtkProject, source: 'levels/world.ldtk' });
type _LdtkProjectResolves = Expect<Equal<typeof ldtkProjectQueue, LoadingQueue<LdtkProject>>>;

const asepriteQueue = loader.load({ type: AsepriteSheet, source: 'hero.aseprite.json' });
type _AsepriteResolves = Expect<Equal<typeof asepriteQueue, LoadingQueue<AsepriteSheet>>>;

const groupQueue = loader.load({
  world: { type: TiledTileMapAssetType, source: 'world.tmj' },
  hero: { type: AsepriteSheet, source: 'hero.aseprite.json' },
});
type _GroupResolves = Expect<Equal<typeof groupQueue, LoadingQueue<{ world: TileMap; hero: AsepriteSheet }>>>;

// ── get() must agree with the RUNTIME leaf shape ─────────────────────────────
//
// An asset type's `leaf` defaults to `'ref'` at runtime, so a package type
// that ships no seamless adapter hands out an `AssetRef` wrapper - never the
// bare resource. `LeafForPath` decides the same question
// from `ValueAssetKind`, which the package mirrors with `isValue: true` on its
// `AssetDefinitions` entry. If the two ever drift, `get(path)` type-checks as
// the unwrapped resource while returning an `AssetRef` at runtime, and
// `loader.get('world.tmj').someTileMapMethod()` compiles and then crashes.
// The same contract on the descriptor path, which was already reachable before
// bare paths were (a `{ type, source }` descriptor of a value kind is typed as an `AssetRef`, and
// both `get(descriptor)` and a catalog leaf resolve it to `AssetRef<T>`).
// Unlike the bare-path results above, a descriptor leaf is minted by `createLeaf`
// and therefore comes back BRANDED - still an `AssetRef` for a value kind.
const tiledFromDescriptor = loader.get({ type: 'tiledSource', source: 'world.tmj' });
type _TiledDescriptorIsRef = Expect<Equal<typeof tiledFromDescriptor, CatalogValueLeaf<TiledMap>>>;
const tiledPlainRef: AssetRef<TiledMap> = tiledFromDescriptor;

const asepriteFromDescriptor = loader.get({ type: 'asepriteSheet', source: 'hero.aseprite.json' });
type _AsepriteDescriptorIsRef = Expect<Equal<typeof asepriteFromDescriptor, CatalogValueLeaf<AsepriteSheet>>>;

void tiledPlainRef;

const catalog = Assets.from({
  map: { type: 'tileMap', source: 'world.tmj' },
  sheet: { type: 'asepriteSheet', source: 'hero.aseprite.json' },
});
type _CatalogLeavesAreRefs = Expect<Equal<(typeof catalog)['map'], CatalogValueLeaf<TileMap>>>;
type _CatalogSheetIsRef = Expect<Equal<(typeof catalog)['sheet'], CatalogValueLeaf<AsepriteSheet>>>;

// A resource kind with a seamless adapter still resolves unwrapped - the marker
// must not turn every package kind into a ref.
const shipLeaf = loader.get('sprites/ship.png');
type _SeamlessStaysUnwrapped = Expect<Equal<typeof shipLeaf, Texture>>;
