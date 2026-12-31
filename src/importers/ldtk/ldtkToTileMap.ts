import type { TileMapObject } from '#tilemap/ObjectLayer';
import { ObjectLayer } from '#tilemap/ObjectLayer';
import type { TileCellSource } from '#tilemap/tileCollision';
import { TileLayer } from '#tilemap/TileLayer';
import { TileMap } from '#tilemap/TileMap';
import type { TileSet } from '#tilemap/TileSet';
import type { TileProperties, TilePropertyValue } from '#tilemap/types';
import { TILE_TRANSFORM_IDENTITY, TilePropertyKind } from '#tilemap/types';

import type {
  LdtkData,
  LdtkEntityInstance,
  LdtkFieldEnumType,
  LdtkFieldInstance,
  LdtkIntGridValueDef,
  LdtkLayerInstance,
  LdtkLevel,
  LdtkTileData,
} from './LdtkData';
import { isLdtkFieldEnumType, LDTK_FLIP_X, LDTK_FLIP_Y } from './LdtkData';
import { getLdtkLevelEntries } from './ldtkLevelEntries';
import { LdtkMap } from './LdtkMap';
import type { LdtkLayerParallax } from './ldtkParallax';
import { resolveLdtkLayerParallax } from './ldtkParallax';

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Options for {@link ldtkToTileMap}.
 */
export interface LdtkToTileMapOptions {
  /**
   * Source URL of the loaded `.ldtk` file, used as {@link LdtkMap.source}.
   * Defaults to an empty string when omitted (e.g. programmatic / test usage).
   */
  readonly source?: string;
  /**
   * Pre-loaded runtime {@link TileSet}s keyed by LDtk tileset UID.
   *
   * When provided, tile layers are populated with tile data from
   * `gridTiles` / `autoLayerTiles`. Without this map, tile layers are created
   * with the correct dimensions but no tiles are placed; IntGrid layers still
   * expose their raw CSV and value definitions, and level/entity metadata is
   * unaffected.
   *
   * Populate via {@link import('./loadLdtkMap').loadLdtkMap} for asset-loading
   * flows, or pass a hand-crafted map for testing.
   */
  readonly tilesets?: ReadonlyMap<number, TileSet>;
}

/**
 * Convert a raw {@link LdtkData} document into an {@link LdtkMap} containing
 * one runtime {@link TileMap} per LDtk level.
 *
 * Tile layers (`Tiles` / `AutoLayer`) become renderable `TileLayer`s. IntGrid
 * layers become dimension-correct `TileLayer`s - tile data is placed only when
 * the layer carries `autoLayerTiles`. Entity layers become data-only
 * `ObjectLayer`s with entity position, size, and scalar field properties.
 *
 * Pass `options.tilesets` to populate tile data; omit it for structure-only
 * conversion (useful in unit tests that do not need textures).
 *
 * Externalized levels (`layerInstances: null`) convert to empty maps -
 * resolve their `.ldtkl` payloads through `loadLdtkMap` or
 * {@link import('./LdtkProject').LdtkProject}.
 *
 * Transparently handles both LDtk root shapes via {@link getLdtkLevelEntries}:
 * single-world (`data.levels`) and multi-world (`data.worlds[].levels`) - in
 * the latter case every converted level's `TileMap.properties` is additionally
 * tagged with its owning world's iid under the reserved `ldtkWorldIid` key.
 */
export const ldtkToTileMap = (data: LdtkData, options?: LdtkToTileMapOptions): LdtkMap => {
  const source = options?.source ?? '';
  const tilesets = options?.tilesets ?? new Map<number, TileSet>();

  const levels = getLdtkLevelEntries(data).map((entry, levelIndex) =>
    convertLevel(entry.level, entry.worldIid, levelIndex, data, tilesets),
  );

  return new LdtkMap(source, data, levels);
};

// ── Level conversion ──────────────────────────────────────────────────────────

/**
 * Convert one already-resolved LDtk level into its runtime {@link TileMap}.
 *
 * `level.layerInstances` must be present: an externalized level has to have its
 * `.ldtkl` payload merged in first, or the result is an empty map.
 * @internal
 */
export const ldtkLevelToTileMap = (
  level: LdtkLevel,
  worldIid: string | undefined,
  levelIndex: number,
  data: LdtkData,
  tilesets: ReadonlyMap<number, TileSet>,
): TileMap => convertLevel(level, worldIid, levelIndex, data, tilesets);

const convertLevel = (
  level: LdtkLevel,
  worldIid: string | undefined,
  levelIndex: number,
  data: LdtkData,
  tilesets: ReadonlyMap<number, TileSet>,
): TileMap => {
  // Derive map-level tile size from the first non-entity layer, or fall back.
  const gridSize = pickLevelGridSize(level, data.defaultGridSize ?? 16);
  const mapWidth = Math.max(1, Math.ceil(level.pxWid / gridSize));
  const mapHeight = Math.max(1, Math.ceil(level.pxHei / gridSize));

  const runtimeTilesets: TileSet[] = [...tilesets.values()];
  const runtimeLayers: TileLayer[] = [];
  const runtimeObjectLayers: ObjectLayer[] = [];

  // LDtk stores layers top-to-bottom (first = top-most); preserve that order.
  const layerInstances = level.layerInstances ?? [];
  let entityCounter = 0;

  for (const layerInst of layerInstances) {
    // Layer IDs must be unique within a TileMap (= one level).
    // Use layerDefUid directly - it is unique per layer definition in the file.
    const layerId = layerInst.layerDefUid;
    const parallax = resolveLdtkLayerParallax(data, layerInst);

    switch (layerInst.__type) {
      case 'Tiles':
      case 'AutoLayer':
        runtimeLayers.push(convertTilesOrAutoLayer(layerInst, layerId, runtimeTilesets, tilesets, parallax));
        break;

      case 'IntGrid':
        runtimeLayers.push(convertIntGridLayer(layerInst, layerId, runtimeTilesets, tilesets, data, parallax));
        break;

      case 'Entities':
        runtimeObjectLayers.push(convertEntitiesLayer(layerInst, layerId, levelIndex, entityCounter, parallax));
        entityCounter += layerInst.entityInstances?.length ?? 0;
        break;
    }
  }

  return new TileMap({
    name: level.identifier,
    width: mapWidth,
    height: mapHeight,
    tileWidth: gridSize,
    tileHeight: gridSize,
    tilesets: runtimeTilesets,
    layers: runtimeLayers,
    objectLayers: runtimeObjectLayers,
    backgroundColor: parseLdtkColor(level.__bgColor ?? level.bgColor ?? data.defaultLevelBgColor),
    properties: buildLdtkLevelProperties(level, worldIid),
  });
};

/** A `#rrggbb` LDtk colour as `0xRRGGBB`, or `null` when absent or malformed. */
const parseLdtkColor = (color: string | null | undefined): number | null =>
  color !== null && color !== undefined && /^#[\da-f]{6}$/i.test(color) ? Number.parseInt(color.slice(1), 16) : null;

/**
 * The property bag a level contributes to its runtime representation - user
 * fields first, then the reserved LDtk keys, so a same-named user field can
 * never clobber them. `ldtkWorldIid` is added only for multi-world documents;
 * a single-world document's properties stay exactly as they were before
 * multi-world support existed.
 * @internal
 */
export const buildLdtkLevelProperties = (level: LdtkLevel, worldIid: string | undefined): TileProperties => ({
  ...convertFieldInstances(level.fieldInstances ?? []),
  ldtkUid: level.uid,
  ldtkIid: level.iid,
  worldX: level.worldX,
  worldY: level.worldY,
  ...(worldIid !== undefined && { ldtkWorldIid: worldIid }),
});

// ── Helpers: per-layer-type level conversion ─────────────────────────────────

/** Convert a `Tiles`/`AutoLayer` LDtk layer instance into a runtime {@link TileLayer}. */
const convertTilesOrAutoLayer = (
  layerInst: LdtkLayerInstance,
  layerId: number,
  runtimeTilesets: readonly TileSet[],
  tilesets: ReadonlyMap<number, TileSet>,
  parallax: LdtkLayerParallax,
): TileLayer => {
  const rLayer = makeTileLayer(layerInst, layerId, runtimeTilesets, parallax);
  const tiles = layerInst.__type === 'Tiles' ? (layerInst.gridTiles ?? []) : (layerInst.autoLayerTiles ?? []);
  const tsUid = layerInst.__tilesetDefUid;

  if (tsUid !== undefined && tsUid !== null) {
    const rts = tilesets.get(tsUid);

    if (rts) {
      populateTileLayer(rLayer, tiles, rts, layerInst.__gridSize);
    }
  }

  return rLayer;
};

/** Convert an `IntGrid` LDtk layer instance into a runtime {@link TileLayer}. */
const convertIntGridLayer = (
  layerInst: LdtkLayerInstance,
  layerId: number,
  runtimeTilesets: readonly TileSet[],
  tilesets: ReadonlyMap<number, TileSet>,
  data: LdtkData,
  parallax: LdtkLayerParallax,
): TileLayer => {
  const intGridProperties = buildIntGridProperties(layerInst, data);
  const rLayer = makeTileLayer(layerInst, layerId, runtimeTilesets, parallax, intGridProperties);
  // IntGrid layers may carry auto-tiles when "Auto-layer" rules are
  // configured. Use those for rendering; raw intGridCsv is exposed as
  // data-only layer properties (see buildIntGridProperties).
  const autoTiles = layerInst.autoLayerTiles ?? [];
  const tsUid = layerInst.__tilesetDefUid;

  if (autoTiles.length > 0 && tsUid !== undefined && tsUid !== null) {
    const rts = tilesets.get(tsUid);

    if (rts) {
      populateTileLayer(rLayer, autoTiles, rts, layerInst.__gridSize);
    }
  }

  return rLayer;
};

/** Convert an `Entities` LDtk layer instance into a runtime {@link ObjectLayer}. */
const convertEntitiesLayer = (
  layerInst: LdtkLayerInstance,
  layerId: number,
  levelIndex: number,
  entityCounter: number,
  parallax: LdtkLayerParallax,
): ObjectLayer => {
  const objects = convertEntityLayer(layerInst, layerInst.__gridSize, levelIndex, entityCounter);

  return new ObjectLayer({
    id: layerId,
    name: layerInst.__identifier,
    visible: layerInst.visible,
    opacity: layerInst.opacity ?? 1,
    offsetX: parallax.offsetX + (layerInst.pxOffsetX ?? 0),
    offsetY: parallax.offsetY + (layerInst.pxOffsetY ?? 0),
    parallaxX: parallax.parallaxX,
    parallaxY: parallax.parallaxY,
    parallaxScale: parallax.parallaxScale,
    objects,
  });
};

// ── Helpers: TileLayer ────────────────────────────────────────────────────────

const makeTileLayer = (
  layerInst: LdtkLayerInstance,
  layerId: number,
  tilesets: readonly TileSet[],
  parallax: LdtkLayerParallax,
  properties?: TileProperties,
): TileLayer =>
  new TileLayer({
    id: layerId,
    name: layerInst.__identifier,
    width: layerInst.__cWid,
    height: layerInst.__cHei,
    tilesets,
    tileWidth: layerInst.__gridSize,
    tileHeight: layerInst.__gridSize,
    visible: layerInst.visible,
    opacity: layerInst.opacity ?? 1,
    offsetX: parallax.offsetX + (layerInst.pxOffsetX ?? 0),
    offsetY: parallax.offsetY + (layerInst.pxOffsetY ?? 0),
    parallaxX: parallax.parallaxX,
    parallaxY: parallax.parallaxY,
    parallaxScale: parallax.parallaxScale,
    ...(properties && { properties }),
  });

const populateTileLayer = (layer: TileLayer, tiles: readonly LdtkTileData[], tileset: TileSet, gridSize: number): void => {
  for (const tile of tiles) {
    const tx = Math.floor(tile.px[0] / gridSize);
    const ty = Math.floor(tile.px[1] / gridSize);

    if (!layer.inBounds(tx, ty)) {
      continue;
    }

    const localTileId = tile.t;

    if (localTileId < 0 || localTileId >= tileset.tileCount) {
      continue;
    }

    const f = tile.f;
    layer.setTileAt(tx, ty, {
      tileset,
      localTileId,
      transform: {
        flipX: (f & LDTK_FLIP_X) !== 0,
        flipY: (f & LDTK_FLIP_Y) !== 0,
        diagonal: false,
      },
    });
  }
};

// ── Helpers: IntGrid ──────────────────────────────────────────────────────────

/**
 * Reserved {@link TileLayer.properties} key holding the JSON-encoded raw
 * IntGrid CSV array (`readonly number[]`) for a `TileLayer` converted from an
 * LDtk `IntGrid` layer instance. Index = `y * layer.width + x`; `0` = empty.
 * Prefer {@link getLdtkIntGridValueAt} over reading this directly.
 */
export const ldtkIntGridCsvProperty = 'ldtkIntGridCsv';

/**
 * Reserved {@link TileLayer.properties} key holding the JSON-encoded
 * {@link LdtkIntGridValueDef} array for a `TileLayer` converted from an LDtk
 * `IntGrid` layer instance - the raw-int → named/coloured mapping declared on
 * the owning layer definition (`data.defs.layers[].intGridValues`).
 * Prefer {@link getLdtkIntGridValueAt} over reading this directly.
 */
export const ldtkIntGridValuesProperty = 'ldtkIntGridValues';

/**
 * Build the reserved IntGrid properties for a `TileLayer` from an LDtk
 * `IntGrid` layer instance, or `undefined` when the layer carries no
 * `intGridCsv` data (nothing to expose).
 *
 * {@link TileLayer.properties} values are scalar-only, so the raw CSV array
 * and the value-definition mapping are JSON-encoded into two reserved string
 * properties rather than stored as nested structures - the same
 * `properties`-bag mechanism the Tiled adapter already uses for per-layer
 * metadata, just serialized to fit its scalar-only value type.
 */
const buildIntGridProperties = (layerInst: LdtkLayerInstance, data: LdtkData): TileProperties | undefined => {
  const csv = layerInst.intGridCsv;

  if (!csv || csv.length === 0) {
    return undefined;
  }

  const layerDef = data.defs.layers.find(def => def.uid === layerInst.layerDefUid);
  const values = layerDef?.intGridValues ?? [];

  return Object.freeze({
    [ldtkIntGridCsvProperty]: JSON.stringify(csv),
    [ldtkIntGridValuesProperty]: JSON.stringify(values),
  });
};

/** Parsed, cached form of a `TileLayer`'s {@link ldtkIntGridCsvProperty} / {@link ldtkIntGridValuesProperty}. */
interface ParsedIntGridData {
  readonly csv: readonly number[];
  readonly values: readonly LdtkIntGridValueDef[];
}

/**
 * Per-`TileLayer` cache of parsed IntGrid CSV/value-defs data, populated
 * lazily on first {@link getLdtkIntGridValueAt} lookup for a given layer.
 *
 * Keyed by the `TileLayer` instance itself (`WeakMap`), so an entry is
 * naturally garbage-collected once the layer it was derived from is no
 * longer referenced - no manual invalidation needed since
 * {@link TileLayer.properties} is frozen and copied at construction time and
 * can never change afterwards.
 */
const intGridCache = new WeakMap<TileLayer, ParsedIntGridData>();

/**
 * Parse (or retrieve from {@link intGridCache}) the IntGrid CSV/value-defs
 * data attached to `layer`, or `undefined` when `layer` carries no such data
 * (not converted from an IntGrid layer instance).
 */
const getParsedIntGridData = (layer: TileLayer): ParsedIntGridData | undefined => {
  const cached = intGridCache.get(layer);

  if (cached) {
    return cached;
  }

  const csvRaw = layer.properties[ldtkIntGridCsvProperty];
  const valuesRaw = layer.properties[ldtkIntGridValuesProperty];

  if (typeof csvRaw !== 'string' || typeof valuesRaw !== 'string') {
    return undefined;
  }

  const parsed: ParsedIntGridData = {
    csv: JSON.parse(csvRaw) as readonly number[],
    values: JSON.parse(valuesRaw) as readonly LdtkIntGridValueDef[],
  };
  intGridCache.set(layer, parsed);

  return parsed;
};

/**
 * Look up the named/coloured {@link LdtkIntGridValueDef} at a tile coordinate
 * on a `TileLayer` converted from an LDtk `IntGrid` layer instance.
 *
 * Returns `undefined` when the coordinate is out of bounds, the cell's raw
 * value is `0` (empty), the raw value has no matching definition, or `layer`
 * was not converted from an IntGrid layer instance (no IntGrid data attached
 * via {@link ldtkIntGridCsvProperty} / {@link ldtkIntGridValuesProperty}).
 *
 * The underlying JSON-encoded CSV/value-defs properties are parsed once per
 * layer and cached (see {@link getParsedIntGridData}) - safe to call from a
 * hot path (e.g. per-cell or per-frame collision/classification checks).
 */
export const getLdtkIntGridValueAt = (layer: TileLayer, x: number, y: number): LdtkIntGridValueDef | undefined => {
  // `inBounds()` is unconditionally true for an unbounded layer (it has no
  // fixed grid to be out of), but the flat IntGrid CSV this function reads
  // is inherently a bounded-grid concept - LDtk itself only ever produces
  // bounded layers today, but `layer` is typed generically, so guard here
  // rather than let `layer.width` narrow away from `number | undefined`.
  if (!layer.inBounds(x, y) || layer.width === undefined) {
    return undefined;
  }

  const parsed = getParsedIntGridData(layer);

  if (!parsed) {
    return undefined;
  }

  const raw = parsed.csv[y * layer.width + x];

  if (raw === undefined || raw === 0) {
    return undefined;
  }

  return parsed.values.find(v => v.value === raw);
};

/**
 * Per-cell collision classification for a `TileLayer` converted from an LDtk
 * `IntGrid` layer instance, or `undefined` when the layer carries no IntGrid
 * data (not converted from an IntGrid layer instance, or unbounded).
 *
 * The classification is the value's LDtk-authored identifier, falling back to
 * the raw integer as a string when the value definition declares none. Cells
 * whose raw value is `0` (empty) classify as `null`. Distinct IntGrid values
 * stay distinct strings: what they mean - solid, water, hazard - is the
 * caller's to decide, and an unrecognised value is data, not an error.
 *
 * The result reads the layer's frozen IntGrid data, so it is stable for the
 * lifetime of the layer and safe to hand to a consumer that samples it while
 * building geometry.
 *
 * ```ts
 * const geometry = buildTileCollisionGeometry(layer, { cells: createLdtkIntGridCellSource(layer) });
 * ```
 */
export const createLdtkIntGridCellSource = (layer: TileLayer): TileCellSource | undefined => {
  const parsed = getParsedIntGridData(layer);
  const width = layer.width;

  // The flat IntGrid CSV is indexed by row stride, which an unbounded layer
  // has no value for; LDtk never produces one, but `layer` is typed generically.
  if (!parsed || width === undefined) {
    return undefined;
  }

  const identifiers = new Map<number, string>();

  for (const value of parsed.values) {
    identifiers.set(value.value, value.identifier ?? String(value.value));
  }

  return (tx, ty) => {
    if (!layer.inBounds(tx, ty)) {
      return null;
    }

    const raw = parsed.csv[ty * width + tx];

    if (raw === undefined || raw === 0) {
      return null;
    }

    return identifiers.get(raw) ?? String(raw);
  };
};

// ── Helpers: ObjectLayer ──────────────────────────────────────────────────────

const convertEntityLayer = (layerInst: LdtkLayerInstance, _gridSize: number, levelIndex: number, baseCounter: number): TileMapObject[] => {
  const instances = layerInst.entityInstances ?? [];
  const objects: TileMapObject[] = [];

  for (let i = 0; i < instances.length; i++) {
    const entity = instances[i];

    if (entity === undefined) {
      continue;
    }

    // Build a deterministic numeric id: (levelIndex * 1_000_000) + counter.
    const id = levelIndex * 1_000_000 + baseCounter + i;
    objects.push(convertEntity(entity, id));
  }

  return objects;
};

const convertEntity = (entity: LdtkEntityInstance, id: number): TileMapObject => {
  // entity.px is the pivot-adjusted anchor, not the bounding box's top-left
  // corner - undo the pivot offset to recover the corner TileMapObject expects.
  const x = entity.px[0] - entity.width * entity.__pivot[0];
  const y = entity.px[1] - entity.height * entity.__pivot[1];

  return {
    kind: 'rectangle',
    id,
    // The iid is the only identity LDtk guarantees stable across re-export and
    // level re-ordering, which is what a spawn session and a savegame key on;
    // the numeric id above is derived from document position and is not.
    sourceId: entity.iid,
    name: entity.__identifier,
    type: entity.__identifier,
    x,
    y,
    width: entity.width,
    height: entity.height,
    rotation: 0,
    visible: true,
    properties: buildLdtkEntityProperties(entity),
    source: entity,
  };
};

/**
 * An entity's property bag: its fields, then `ldtkTags` - the tags of its
 * definition - when it has any, so spawn code can dispatch on a tag such as
 * `Enemy` without reading the raw entity. Like the level keys, the reserved
 * key wins over a same-named field.
 */
const buildLdtkEntityProperties = (entity: LdtkEntityInstance): TileProperties => {
  const properties = convertFieldInstances(entity.fieldInstances);
  const tags = entity.__tags ?? [];

  return tags.length === 0 ? properties : { ...properties, ldtkTags: [...tags] };
};

/**
 * Project LDtk field instances to a flat {@link TileProperties} bag.
 * Every LDtk field type maps to a canonical {@link TilePropertyValue}
 * (scalars and enum entries pass through as their raw value;
 * `Point`/`EntityRef`/`Tile` become their tagged structured variants;
 * `Array<T>` fields recursively convert each element).
 * A field whose raw `__value` is `null` (LDtk's "not set" convention) is
 * omitted from the bag entirely, matching the property-absent case rather
 * than a present-but-null value.
 */
const convertFieldInstances = (fields: readonly LdtkFieldInstance[]): TileProperties => {
  if (fields.length === 0) {
    return Object.freeze({});
  }

  const out: Record<string, TilePropertyValue> = {};

  for (const field of fields) {
    const value = convertField(field);

    if (value !== undefined) {
      out[field.__identifier] = value;
    }
  }

  return Object.freeze(out);
};

/**
 * Type guard narrowing to the `Array<T>` member of {@link LdtkFieldInstance}.
 * `String.prototype.startsWith` alone does not narrow a template-literal
 * union member for the compiler; a predicate on `field` itself does.
 */
const isLdtkArrayField = (field: LdtkFieldInstance): field is Extract<LdtkFieldInstance, { readonly __type: `Array<${string}>` }> =>
  field.__type.startsWith('Array<');

/** See {@link isLdtkArrayField} for why the narrowing needs a predicate on `field`. */
const isLdtkEnumField = (field: LdtkFieldInstance): field is Extract<LdtkFieldInstance, { readonly __type: LdtkFieldEnumType }> =>
  isLdtkFieldEnumType(field.__type);

/** Convert one {@link LdtkFieldInstance} to its canonical {@link TilePropertyValue}, or `undefined` for a `null` (unset) field. */
const convertField = (field: LdtkFieldInstance): TilePropertyValue | undefined => {
  switch (field.__type) {
    case 'Int':
    case 'Float':
    case 'Bool':
    case 'String':
    case 'Multilines':
    case 'Color':
    case 'FilePath':
    case 'Enum':
    case 'Point':
    case 'EntityRef':
    case 'Tile':
      return mapLdtkFieldValue(field.__type, field.__value);

    default:
      break;
  }

  if (isLdtkEnumField(field)) {
    return mapLdtkFieldValue(field.__type, field.__value);
  }

  if (isLdtkArrayField(field)) {
    if (field.__value === null) {
      return undefined;
    }

    const elementType = field.__type.slice('Array<'.length, -1);
    const elements: TilePropertyValue[] = [];

    for (const raw of field.__value) {
      const converted = mapLdtkFieldValue(elementType, raw);

      if (converted !== undefined) {
        elements.push(converted);
      }
    }

    return Object.freeze(elements);
  }

  // Exhaustiveness check: if LDtk ever adds a new field type, `field` will
  // fail to narrow to `never` here and tsc will error.
  field satisfies never;

  throw new Error(`convertFieldInstances: unrecognised LDtk field type "${(field as LdtkFieldInstance).__type}".`);
};

/**
 * Map a single raw LDtk field value (or array element) to its canonical
 * {@link TilePropertyValue}, given the LDtk type name it was declared with.
 * Shared by {@link convertField} (top-level fields) and array-element
 * conversion (`typeName` is the `T` extracted from an `Array<T>` field).
 * Returns `undefined` for a `null` value; throws on a type name this package
 * does not model, at the top level and inside an array alike, so an
 * unsupported field type is never mistaken for an absent or empty one.
 */
const mapLdtkFieldValue = (typeName: string, value: unknown): TilePropertyValue | undefined => {
  if (value === null || value === undefined) {
    return undefined;
  }

  // An enum entry is its identifier; the enum's own name is only in the type.
  if (isLdtkFieldEnumType(typeName)) {
    return value as string;
  }

  switch (typeName) {
    case 'Int':
    case 'Float':
    case 'Bool':
    case 'String':
    case 'Multilines':
    case 'Color':
    case 'FilePath':
    case 'Enum':
      return value as string | number | boolean;

    case 'Point': {
      const v = value as { cx: number; cy: number };

      return { kind: TilePropertyKind.Point, cx: v.cx, cy: v.cy };
    }

    case 'EntityRef': {
      const v = value as { entityIid: string; layerIid: string; levelIid: string; worldIid: string };

      return {
        kind: TilePropertyKind.ObjectRef,
        id: v.entityIid,
        layerIid: v.layerIid,
        levelIid: v.levelIid,
        worldIid: v.worldIid,
      };
    }

    case 'Tile': {
      const v = value as { tilesetUid: number; x: number; y: number; w: number; h: number };

      return { kind: TilePropertyKind.TileRef, tilesetUid: v.tilesetUid, x: v.x, y: v.y, w: v.w, h: v.h };
    }

    default:
      throw new Error(`convertFieldInstances: unrecognised LDtk field type "${typeName}".`);
  }
};

// ── Helpers: grid size ────────────────────────────────────────────────────────

const pickLevelGridSize = (level: LdtkLevel, fallback: number): number => {
  const instances = level.layerInstances ?? [];

  for (const layer of instances) {
    if (layer.__type !== 'Entities' && layer.__gridSize > 0) {
      return layer.__gridSize;
    }
  }

  return fallback;
};

// Re-export identity transform constant for convenience (tree-shake friendly).
export { TILE_TRANSFORM_IDENTITY };
