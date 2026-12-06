/**
 * Format definitions for build tooling. Free of browser APIs, so this entry
 * loads in Node without an application or a renderer.
 *
 * @module
 */
import type { AssetAnalysisContext, AssetImportFormat, AssetSchemaType } from '@codexo/exojs/formats';
import {
  isJsonRecord,
  jsonRecords,
  jsonString,
  type TileMapObjectProperties,
  TileMapObjectTypes,
  tileMapSchemaType,
} from '@codexo/exojs/formats';

import { tileMapFormat } from './tiledFormat';

export { tiledSourceFormat, tileMapFormat } from './tiledFormat';

const TILEMAP = '@codexo/exojs/tilemap';

/** Code-unit order, so generated output is identical on every machine. */
const compareNames = (a: string, b: string): number => {
  if (a === b) {
    return 0;
  }

  return a < b ? -1 : 1;
};

/** A raw Tiled class member: scalars pass through, nested classes recurse, as the property converter does. */
const classMemberType = (value: unknown): AssetSchemaType => {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return { ref: typeof value };
  }

  return isJsonRecord(value)
    ? {
        members: Object.keys(value)
          .sort()
          .map(name => ({ name, type: classMemberType(value[name]) })),
      }
    : { ref: 'TilePropertyValue', from: TILEMAP };
};

/** The runtime value type of one Tiled property, as the property converter produces it. */
const propertyType = (property: Record<string, unknown>): AssetSchemaType => {
  switch (property.type ?? 'string') {
    case 'string':
    case 'color':
    case 'file':
      return { ref: 'string' };
    case 'int':
    case 'float':
      return { ref: 'number' };
    case 'bool':
      return { ref: 'boolean' };
    case 'object':
      return { ref: 'TilePropertyObjectRef', from: TILEMAP };
    case 'class': {
      const value = isJsonRecord(property.value) ? property.value : {};
      const className = typeof property.propertytype === 'string' ? property.propertytype : undefined;
      // The converter writes the class name last, so it wins over a same-named member.
      const members = Object.keys(value)
        .filter(name => className === undefined || name !== 'tiledClassName')
        .map(name => ({ name, type: classMemberType(value[name]) }));

      if (className !== undefined) {
        members.push({ name: 'tiledClassName', type: { literals: [className] } });
      }

      return { members: members.sort((a, b) => compareNames(a.name, b.name)) };
    }
    default:
      return { ref: 'TilePropertyValue', from: TILEMAP };
  }
};

const properties = (context: AssetAnalysisContext, list: unknown, what: string): TileMapObjectProperties => {
  const bag = new Map<string, { readonly type: AssetSchemaType }>();

  for (const [index, property] of jsonRecords(context, list, what, true).entries()) {
    bag.set(jsonString(context, property, 'name', `${what}[${index}]`), { type: propertyType(property) });
  }

  return bag;
};

/** Merges properties by name the way template instantiation does: the instance's own override the template's. */
const mergeProperties = (inherited: unknown, own: unknown): unknown => {
  if (!Array.isArray(own) || !Array.isArray(inherited)) {
    return own ?? inherited;
  }

  const ownNames = new Set((own as unknown[]).map(property => (isJsonRecord(property) ? property.name : undefined)));

  return [...(inherited as unknown[]).filter(property => !isJsonRecord(property) || !ownNames.has(property.name)), ...(own as unknown[])];
};

const readReference = (context: AssetAnalysisContext, reference: string, what: string): Record<string, unknown> => {
  const path = context.resolve(reference);
  let text: string;

  try {
    text = context.read(path);
  } catch {
    return context.fail(`${what} "${reference}" cannot be read`);
  }

  if (text.trimStart().startsWith('<')) {
    context.fail(`${what} "${reference}" is in Tiled's XML format; save it as JSON`);
  }

  let data: unknown;

  try {
    data = JSON.parse(text);
  } catch {
    return context.fail(`${what} "${reference}" is not valid JSON`);
  }

  return isJsonRecord(data) ? data : context.fail(`${what} "${reference}" is not a JSON object`);
};

/** The object's runtime type: Tiled 1.9 wrote the class as `class`, every other version as `type`. */
const objectType = (object: Record<string, unknown>): string => {
  if (typeof object.class === 'string' && object.class !== '') {
    return object.class;
  }

  return typeof object.type === 'string' ? object.type : '';
};

/** A template instance merged with its template: own name and class win, properties merge by name. */
const instantiate = (
  context: AssetAnalysisContext,
  object: Record<string, unknown>,
  template: Record<string, unknown>,
  reference: string,
): Record<string, unknown> => {
  const base = isJsonRecord(template.object) ? template.object : context.fail(`object template "${reference}" has no "object"`);
  const merged: Record<string, unknown> = { ...base };

  for (const field of ['name', 'type', 'class']) {
    if (object[field] !== undefined) {
      merged[field] = object[field];
    }
  }

  merged.properties = mergeProperties(base.properties, object.properties);

  return merged;
};

/**
 * Tiled maps (`*.tmj`), typed with their tile, image and object layers,
 * tilesets, and each object type's properties, as the runtime converter names
 * them: group layers flatten into their leaf layers, an object's type is its
 * `class` when non-empty and else its `type`, and template instances inherit
 * the template's class and merge its properties by name. External tilesets
 * and templates are read as dependencies of the map.
 */
export const tileMapImport: AssetImportFormat = {
  ...tileMapFormat,
  runtime: { module: '@codexo/exojs-tiled', name: 'TiledTileMapAssetType' },
  resource: { imports: [{ module: TILEMAP, name: 'TileMap' }], type: schema => `TileMap<${schema}>` },
  analyze(context) {
    const data = context.json();

    if (!isJsonRecord(data) || !Array.isArray(data.layers) || !Array.isArray(data.tilesets)) {
      return context.fail('not a Tiled map (expected "layers" and "tilesets" arrays)');
    }

    const tileLayers: string[] = [];
    const imageLayers: string[] = [];
    const objectLayers = new TileMapObjectTypes();
    const templates = new Map<string, Record<string, unknown>>();

    const template = (reference: string): Record<string, unknown> => {
      const loaded = templates.get(reference) ?? readReference(context, reference, 'object template');

      templates.set(reference, loaded);

      return loaded;
    };

    const visit = (layers: unknown, at: string): void => {
      for (const [index, layer] of jsonRecords(context, layers, at).entries()) {
        const layerPath = `${at}[${index}]`;
        const name = jsonString(context, layer, 'name', layerPath);

        if (layer.type === 'group') {
          visit(layer.layers, `${layerPath}.layers`);
        } else if (layer.type === 'tilelayer') {
          tileLayers.push(name);
        } else if (layer.type === 'imagelayer') {
          imageLayers.push(name);
        } else if (layer.type === 'objectgroup') {
          objectLayers.addLayer(name);

          for (const [objectIndex, raw] of jsonRecords(context, layer.objects ?? [], `${layerPath}.objects`).entries()) {
            const object = typeof raw.template === 'string' ? instantiate(context, raw, template(raw.template), raw.template) : raw;

            objectLayers.add(
              name,
              objectType(object),
              properties(context, object.properties, `${layerPath}.objects[${objectIndex}].properties`),
            );
          }
        }
      }
    };

    visit(data.layers, 'layers');

    const tilesets = jsonRecords(context, data.tilesets, 'tilesets').map((ref, index) => {
      const tileset = typeof ref.source === 'string' ? readReference(context, ref.source, 'external tileset') : ref;

      return jsonString(context, tileset, 'name', `tilesets[${index}]`);
    });

    return { schema: tileMapSchemaType(tileLayers, imageLayers, tilesets, objectLayers) };
  },
};
