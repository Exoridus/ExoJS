/**
 * Format definitions for build tooling. Free of browser APIs, so this entry
 * loads in Node without an application or a renderer.
 *
 * @module
 */
import type { AssetAnalysis, AssetAnalysisContext, AssetImportFormat, AssetSchemaType } from '#assets/formats/contract';
import { isJsonRecord, jsonNames, jsonRecords, jsonString } from '#assets/formats/analysis';
import { type TileMapObjectProperties, TileMapObjectTypes, tileMapSchemaType } from '#assets/formats/tileMapSchema';

import { ldtkMapFormat, ldtkProjectFormat } from './ldtkFormat';

export { ldtkMapFormat, ldtkProjectFormat } from './ldtkFormat';

const TILEMAP = '@codexo/exojs/tilemap';
const TILE_LAYER_TYPES = new Set(['AutoLayer', 'IntGrid', 'Tiles']);

/** The runtime value type of an LDtk field, as the field converter produces it. */
const fieldType = (typeName: string, enums: ReadonlyMap<string, readonly string[]>): AssetSchemaType => {
  if (typeName.startsWith('Array<') && typeName.endsWith('>')) {
    return { array: fieldType(typeName.slice('Array<'.length, -1), enums) };
  }

  const enumName = /^(?:Local|Extern)Enum\.(.+)$/.exec(typeName)?.[1];

  if (enumName !== undefined) {
    const values = enums.get(enumName);

    return values === undefined ? { ref: 'string' } : { literals: values };
  }

  switch (typeName) {
    case 'Int':
    case 'Float':
      return { ref: 'number' };
    case 'Bool':
      return { ref: 'boolean' };
    case 'String':
    case 'Multilines':
    case 'Color':
    case 'FilePath':
    case 'Enum':
      return { ref: 'string' };
    case 'Point':
      return { ref: 'TilePropertyPoint', from: TILEMAP };
    case 'EntityRef':
      return { ref: 'TilePropertyObjectRef', from: TILEMAP };
    case 'Tile':
      return { ref: 'TilePropertyTileRef', from: TILEMAP };
    default:
      return { ref: 'TilePropertyValue', from: TILEMAP };
  }
};

const stringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];

interface Entity {
  readonly identifier: string;
  readonly tags: readonly string[];
  readonly properties: TileMapObjectProperties;
}

const entity = (
  context: AssetAnalysisContext,
  definition: Record<string, unknown>,
  at: string,
  enums: ReadonlyMap<string, readonly string[]>,
): Entity => {
  const tags = stringList(definition.tags);
  const properties = new Map<string, { readonly type: AssetSchemaType; readonly optional: boolean }>();

  for (const [index, field] of jsonRecords(context, definition.fieldDefs, `${at}.fieldDefs`, true).entries()) {
    const typeName = jsonString(context, field, '__type', `${at}.fieldDefs[${index}]`);

    // An unset (null) field is left out; an array is never null, only its elements.
    properties.set(jsonString(context, field, 'identifier', `${at}.fieldDefs[${index}]`), {
      type: fieldType(typeName, enums),
      optional: field.canBeNull === true && !typeName.startsWith('Array<'),
    });
  }

  // The reserved key is written after the fields, so it wins over a same-named field.
  if (tags.length > 0) {
    properties.set('ldtkTags', { type: { array: { literals: tags } }, optional: false });
  }

  return { identifier: jsonString(context, definition, 'identifier', at), tags, properties };
};

/** LDtk's layer tag filter: an entity needs any required tag and no excluded one. */
const layerAccepts = (layer: Record<string, unknown>, candidate: Entity): boolean => {
  const required = stringList(layer.requiredTags);
  const excluded = stringList(layer.excludedTags);

  return (
    (required.length === 0 || candidate.tags.some(tag => required.includes(tag))) && !candidate.tags.some(tag => excluded.includes(tag))
  );
};

/**
 * Reads the project definitions, so externalized levels need not be read:
 * Tiles, AutoLayer and IntGrid layers become tile layers and Entities layers
 * object layers; an entity's type is its identifier and its properties are
 * its fields plus `ldtkTags` when its definition is tagged; only tilesets with
 * an atlas image become runtime tilesets. A single-world project has one
 * unnamed world.
 */
const analyzeLdtk = (context: AssetAnalysisContext): AssetAnalysis => {
  const data = context.json();

  if (!isJsonRecord(data) || !isJsonRecord(data.defs) || !Array.isArray(data.levels)) {
    return context.fail('not an LDtk project (expected "defs" and "levels")');
  }

  const defs = data.defs;
  const worlds = Array.isArray(data.worlds) && data.worlds.length > 0 ? jsonRecords(context, data.worlds, 'worlds') : undefined;
  const levels =
    worlds === undefined
      ? jsonNames(context, data.levels, 'levels', 'identifier')
      : worlds.flatMap((world, index) => jsonNames(context, world.levels, `worlds[${index}].levels`, 'identifier'));
  const enums = new Map<string, readonly string[]>();

  for (const key of ['enums', 'externalEnums']) {
    for (const [index, definition] of jsonRecords(context, defs[key], `defs.${key}`, true).entries()) {
      enums.set(
        jsonString(context, definition, 'identifier', `defs.${key}[${index}]`),
        jsonNames(context, definition.values, `defs.${key}[${index}].values`, 'id'),
      );
    }
  }

  const entities = jsonRecords(context, defs.entities, 'defs.entities', true).map((definition, index) =>
    entity(context, definition, `defs.entities[${index}]`, enums),
  );
  const tileLayers: string[] = [];
  const objectLayers = new TileMapObjectTypes();

  for (const [index, layer] of jsonRecords(context, defs.layers, 'defs.layers', true).entries()) {
    const identifier = jsonString(context, layer, 'identifier', `defs.layers[${index}]`);
    const type = layer.__type ?? layer.type;

    if (typeof type === 'string' && TILE_LAYER_TYPES.has(type)) {
      tileLayers.push(identifier);
    } else if (type === 'Entities') {
      objectLayers.addLayer(identifier);

      for (const candidate of entities.filter(item => layerAccepts(layer, item))) {
        objectLayers.add(identifier, candidate.identifier, candidate.properties);
      }
    }
  }

  const tilesets = jsonRecords(context, defs.tilesets, 'defs.tilesets', true).flatMap((tileset, index) => {
    const identifier = jsonString(context, tileset, 'identifier', `defs.tilesets[${index}]`);

    return typeof tileset.relPath === 'string' && tileset.relPath !== '' ? [identifier] : [];
  });

  return {
    schema: {
      members: [
        { name: 'worlds', type: { literals: worlds === undefined ? [''] : jsonNames(context, worlds, 'worlds', 'identifier') } },
        { name: 'levels', type: { literals: levels } },
        { name: 'layers', type: tileMapSchemaType(tileLayers, [], tilesets, objectLayers) },
      ],
    },
  };
};

/**
 * LDtk projects (`*.ldtk`) loaded eagerly as an {@link LdtkMap}, typed with
 * their worlds, levels, layers, tilesets and each entity's fields.
 */
export const ldtkMapImport: AssetImportFormat = {
  ...ldtkMapFormat,
  runtime: { module: '@codexo/exojs/ldtk', name: 'LdtkMap' },
  resource: { imports: [{ module: '@codexo/exojs/ldtk', name: 'LdtkMap' }], type: schema => `LdtkMap<${schema}>` },
  analyze: analyzeLdtk,
};

/**
 * The same `.ldtk` files as a streaming {@link LdtkProject}, contributed as the
 * named export `project` beside the eager map:
 * `import dungeon, { project } from './dungeon.ldtk'`.
 */
export const ldtkProjectImport: AssetImportFormat = {
  id: ldtkProjectFormat.id,
  extensions: ldtkMapFormat.extensions,
  exportName: 'project',
  runtime: { module: '@codexo/exojs/ldtk', name: 'LdtkProject' },
  resource: { imports: [{ module: '@codexo/exojs/ldtk', name: 'LdtkProject' }], type: schema => `LdtkProject<${schema}>` },
  analyze: analyzeLdtk,
};
