import type { AssetFactory } from '#assets/AssetFactory';
import { AssetType } from '#assets/AssetType';
import type { MapWorld } from '#tilemap/MapWorld';
import type { TileMap, TileMapSchema } from '#tilemap/TileMap';

import type { LdtkData } from './LdtkData';
import { ldtkMapFormat } from './ldtkFormat';
import { getLdtkLevelEntries } from './ldtkLevelEntries';
import { ldtkToMapWorld } from './ldtkToMapWorld';
import { loadLdtkMap } from './loadLdtkMap';

/**
 * The statically known names of an LDtk project: its worlds, its levels, and
 * the layer, tileset and entity names its levels share (LDtk defines layers
 * project-wide, so every level map has the same {@link TileMapSchema}). Entity
 * layers are object layers whose {@link ObjectSchema} maps each entity
 * identifier to its field types. Generated asset types supply it from the
 * project file; each member defaults to the unconstrained form.
 */
export interface LdtkSchema {
  readonly worlds: string;
  readonly levels: string;
  readonly layers: TileMapSchema;
}

/**
 * A parsed LDtk world document: holds the raw JSON data and the converted
 * runtime {@link TileMap} for each level.
 *
 * `LdtkMap` is the parsed source model. Each LDtk level is independently
 * convertible to a format-independent `TileMap`; access them via
 * {@link levels} (by document order) or by name via {@link getLevelByName}.
 *
 * Construction is cheap - the runtime `TileMap[]` is supplied externally
 * (built by {@link import('./ldtkToTileMap').ldtkToTileMap}). The map does
 * **not** own tileset textures; those remain in the Loader cache.
 */
export class LdtkMap<Schema extends LdtkSchema = LdtkSchema> {
  /**
   * The asset type that loads a whole LDtk world eagerly. Naming the class in
   * a descriptor is enough to load one; no extension is needed:
   * `load({ type: LdtkMap, source: 'world.ldtk' })`.
   */
  public static get assetType(): LdtkMapAssetType {
    return ldtkMapType;
  }

  /** Resolved URL this map was loaded from. */
  public readonly source: string;
  /** The raw parsed LDtk document. */
  public readonly data: LdtkData;
  /**
   * Runtime TileMaps - one per LDtk level, in document order.
   *
   * The index here corresponds to
   * {@link import('./ldtkLevelEntries').getLdtkLevelEntries}`(data)[i]`, not
   * `data.levels[i]` - the latter is empty for multi-world documents, where
   * levels live under `data.worlds[].levels` instead. `loadLdtkMap` fully
   * resolves external `.ldtkl` levels before conversion, so every entry here
   * is always a fully converted `TileMap`.
   */
  public readonly levels: ReadonlyArray<TileMap<Schema['layers']>>;

  private _worlds?: readonly MapWorld[];

  public constructor(source: string, data: LdtkData, levels: ReadonlyArray<TileMap<Schema['layers']>>) {
    this.source = source;
    this.data = data;
    this.levels = levels;
  }

  /**
   * The document's world layout: level placement, bounds and neighbour graph,
   * one {@link MapWorld} per LDtk world (exactly one for a single-world
   * project). Built on first access and cached.
   *
   * This is metadata about *where* levels are, independent of the runtime maps
   * in {@link levels}. Use it to navigate; use
   * {@link import('./LdtkProject').LdtkProject} with
   * {@link import('#tilemap/index').MapWorldRuntime} instead when levels
   * should be loaded on demand rather than all at once.
   */
  public get worlds(): readonly MapWorld[] {
    this._worlds ??= ldtkToMapWorld(this.data);

    return this._worlds;
  }

  /**
   * The document's only world. Convenience for the single-world case; for a
   * multi-world project this is the first world in document order and
   * {@link worlds} is what to read instead.
   */
  public get world(): MapWorld {
    const [first] = this.worlds;

    if (first === undefined) {
      throw new Error(`LdtkMap: "${this.source}" declares no world.`);
    }

    return first;
  }

  /**
   * Find a level's runtime {@link TileMap} by the LDtk level `identifier`,
   * or `undefined` when no level with that name exists.
   *
   * Searches across {@link import('./ldtkLevelEntries').getLdtkLevelEntries}'s
   * flattened level set rather than `data.levels` directly, so this works for
   * both single-world and multi-world documents - `data.levels` alone is
   * empty for the latter.
   *
   * The lookup is O(n) in the number of levels.
   */
  public getLevelByName(identifier: Schema['levels']): TileMap<Schema['layers']> | undefined {
    const index = getLdtkLevelEntries(this.data).findIndex(entry => entry.level.identifier === identifier);

    if (index === -1) {
      return undefined;
    }

    return this.levels[index];
  }

  /**
   * Destroy all owned runtime TileMaps.
   *
   * Is idempotent. Does NOT destroy tileset textures (Loader-owned) or any
   * SceneNodes - the application is responsible for those.
   */
  public destroy(): void {
    for (const level of this.levels) {
      level.destroy();
    }
  }
}

/**
 * A fully assembled LDtk world: every referenced tileset image loaded, every
 * externalized `.ldtkl` level resolved, and one runtime
 * {@link import('@codexo/exojs/tilemap').TileMap} per level.
 *
 * It claims the `.ldtk` suffix, so a bare `.ldtk` path on a loader that has
 * this type installed resolves here rather than to {@link LdtkProjectAssetType}.
 */
export class LdtkMapAssetType extends AssetType<void, LdtkMap> {
  public readonly id = ldtkMapFormat.id;
  public override readonly extensions = ldtkMapFormat.extensions;
  public override readonly _token = LdtkMap;

  /**
   * The document is acquired as an ordinary JSON asset by the factory, so one
   * `.ldtk` file is downloaded and cached once however many LDtk types read it.
   */
  public override unacquiredSource(): { source: void } {
    return { source: undefined };
  }

  public createFactory(): AssetFactory<void, LdtkMap> {
    return { create: (_source, context) => loadLdtkMap(context) };
  }
}

/** The eager LDtk world asset type, installed on first use through {@link LdtkMap.assetType}. */
export const ldtkMapType = new LdtkMapAssetType();
