import type { AssetFactory } from '#assets/AssetFactory';
import type { LoaderScope } from '#assets/LoaderScope';
import { AssetType } from '#assets/AssetType';
import type { MapLevelLoadContext } from '#tilemap/MapWorldRuntime';
import type { MapWorld } from '#tilemap/MapWorld';
import type { TileMap } from '#tilemap/TileMap';
import type { TileSet } from '#tilemap/TileSet';
import { MapWorldRuntime } from '#tilemap/MapWorldRuntime';

import type { LdtkData, LdtkLevel } from './LdtkData';
import { ldtkProjectFormat } from './ldtkFormat';
import type { LdtkLevelEntry } from './ldtkLevelEntries';
import { getLdtkLevelEntries } from './ldtkLevelEntries';
import type { LdtkSchema } from './LdtkMap';
import { ldtkToMapWorld } from './ldtkToMapWorld';
import { ldtkLevelToTileMap } from './ldtkToTileMap';
import { loadLdtkProject } from './loadLdtkProject';
import { resolveLdtkUrl } from './url';
import { validateLdtkLevelData } from './validate';

/** Options for {@link LdtkProject.createRuntime}. */
export interface LdtkRuntimeOptions {
  /**
   * Parent scope for everything the runtime loads. The runtime creates its own
   * child scope under it and never destroys this one.
   */
  readonly scope: LoaderScope;
  /**
   * Which world of a multi-world project to stream, by identifier. Defaults to
   * the first world in document order, which is the only one a single-world
   * project has.
   */
  readonly world?: string;
}

/**
 * A loaded LDtk project, prepared for streaming: world layout and tileset
 * atlases are resident, level payloads are not.
 *
 * This is the entry point for a game that loads levels as it needs them. Read
 * {@link worlds} to decide what to load, then drive a
 * {@link MapWorldRuntime} from {@link createRuntime} to load and unload
 * individual levels, each with its own asset scope.
 *
 * What is eager, and why:
 *
 * - the `.ldtk` document itself, because the world layout is what the game
 *   navigates by;
 * - every tileset atlas. This is a prefetch policy, not a technical
 *   requirement, and it is bounded: LDtk declares tilesets once per project
 *   (`defs.tilesets`), never per level, so the count does not grow with the
 *   number of levels. Paying for them once keeps a level load off the network
 *   entirely for a non-externalized project, and off the *image* network for an
 *   externalized one.
 *
 * The atlases are claimed by this asset's own scope, so their residency is tied
 * to how long the `ldtkProject` asset is held - not to a
 * {@link MapWorldRuntime}. Releasing the asset releases them; destroying a
 * runtime does not.
 *
 * What is lazy:
 *
 * - external `.ldtkl` level payloads - fetched when the level loads, claimed
 *   by that level's scope, released when it unloads;
 * - the conversion of a level into a runtime `TileMap`;
 * - anything the level's {@link import('@codexo/exojs/tilemap').MapObjectSpawner} creates.
 *
 * Load the whole project at once with the `ldtkMap` asset type instead
 * ({@link import('./LdtkMap').LdtkMap}) when a game is small enough not to
 * need any of this.
 *
 * @example
 * ```ts
 * const project = await scene.loader.load({ type: 'ldtkProject', source: 'world.ldtk' });
 * const runtime = project.createRuntime({ scope: scene.loader });
 *
 * const forest = await runtime.loadLevel(project.world.getLevelByName('Forest')!.id, {
 *   spawner,
 *   context: { services, save },
 * });
 *
 * const view = forest.map.createView();
 *
 * for (const layer of view.layers) {
 *   scene.addChild(layer);
 * }
 *
 * // Release the view before runtime.unloadLevel(); it owns its layer nodes.
 * view.destroy();
 *
 * runtime.unloadLevel(forest.id);
 * ```
 */
export class LdtkProject<Schema extends LdtkSchema = LdtkSchema> {
  /**
   * The asset type that loads an LDtk project for streaming. Naming the class
   * in a descriptor is enough to load one; no extension is needed:
   * `load({ type: LdtkProject, source: 'world.ldtk' })`.
   */
  public static get assetType(): LdtkProjectAssetType {
    return ldtkProjectType;
  }

  /** Resolved URL this project was loaded from. */
  public readonly source: string;
  /** The raw parsed LDtk document. Externalized levels still carry `layerInstances: null`. */
  public readonly data: LdtkData;
  /** Runtime tilesets keyed by LDtk tileset uid, shared by every level of the project. */
  public readonly tilesets: ReadonlyMap<number, TileSet>;
  /** World layout, one entry per LDtk world. See {@link import('./ldtkToMapWorld').ldtkToMapWorld}. */
  public readonly worlds: readonly MapWorld[];

  private readonly _entries: readonly LdtkLevelEntry[];

  /** Projects are produced by the `ldtkProject` asset binding. @internal */
  public constructor(source: string, data: LdtkData, tilesets: ReadonlyMap<number, TileSet>) {
    this.source = source;
    this.data = data;
    this.tilesets = tilesets;
    this.worlds = ldtkToMapWorld(data);
    this._entries = getLdtkLevelEntries(data);
  }

  /**
   * The project's only world. For a multi-world project this is the first in
   * document order; read {@link worlds} to reach the others.
   */
  public get world(): MapWorld {
    const [first] = this.worlds;

    if (first === undefined) {
      throw new Error(`LdtkProject: "${this.source}" declares no world.`);
    }

    return first;
  }

  /** The world with this identifier, or `undefined`. */
  public getWorld(name: Schema['worlds']): MapWorld | undefined {
    return this.worlds.find(world => world.name === name);
  }

  /**
   * Create the live runtime that loads and unloads this project's levels.
   *
   * The runtime is a separate lifetime from the project: destroying it unloads
   * every level it holds and leaves the project - document, world layout and
   * tilesets - intact, ready for a new runtime.
   *
   * @throws {Error} when `options.world` names no world of this project.
   */
  public createRuntime(options: LdtkRuntimeOptions): MapWorldRuntime {
    const world = options.world === undefined ? this.world : this.getWorld(options.world);

    if (world === undefined) {
      throw new Error(`LdtkProject: "${this.source}" has no world named "${options.world ?? ''}".`);
    }

    return new MapWorldRuntime({
      world,
      scope: options.scope,
      load: context => this._loadLevel(context),
    });
  }

  private async _loadLevel(context: MapLevelLoadContext): Promise<TileMap> {
    const entry = this._entries[context.level.index];

    if (entry === undefined) {
      throw new Error(`LdtkProject: level "${context.level.id}" has index ${context.level.index}, which is outside "${this.source}".`);
    }

    const level = await this._resolveLevel(entry.level, context.scope);

    return ldtkLevelToTileMap(level, entry.worldIid, context.level.index, this.data, this.tilesets);
  }

  /**
   * Fetch an externalized level's `.ldtkl` payload and merge it into the level
   * record. The fetch is claimed by the level's own scope, so it is released
   * when the level unloads and re-fetched (or served from the loader's cache)
   * on a later load.
   */
  private async _resolveLevel(level: LdtkLevel, scope: LoaderScope): Promise<LdtkLevel> {
    if (
      level.layerInstances !== null ||
      level.externalRelPath === undefined ||
      level.externalRelPath === null ||
      level.externalRelPath === ''
    ) {
      return level;
    }

    const url = resolveLdtkUrl(level.externalRelPath, this.source);
    // Validated as strictly as an inlined level, with the `.ldtkl` file as the
    // error source - a malformed external payload must fail as loudly.
    const external = validateLdtkLevelData(await scope.load({ type: 'json', source: url }), url);
    const fieldInstances = external.fieldInstances ?? level.fieldInstances;

    return {
      ...level,
      layerInstances: external.layerInstances,
      ...(fieldInstances !== undefined && { fieldInstances }),
    };
  }
}

/**
 * The streaming entry point: an LDtk world's layout and tileset atlases, with
 * no level payload loaded.
 *
 * It claims no suffix, so a bare `.ldtk` path keeps resolving to the eager
 * {@link LdtkMapAssetType} it always did. Both read the same URL, and loading
 * one does not make the other resident. Levels are loaded and unloaded
 * individually through {@link LdtkProject.createRuntime}.
 */
export class LdtkProjectAssetType extends AssetType<void, LdtkProject> {
  public readonly id = ldtkProjectFormat.id;
  public override readonly _token = LdtkProject;

  public override unacquiredSource(): { source: void } {
    return { source: undefined };
  }

  public createFactory(): AssetFactory<void, LdtkProject> {
    return { create: (_source, context) => loadLdtkProject(context) };
  }
}

/** The streaming LDtk project asset type, installed on first use through {@link LdtkProject.assetType}. */
export const ldtkProjectType = new LdtkProjectAssetType();
