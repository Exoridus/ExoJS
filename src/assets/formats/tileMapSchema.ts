import type { AssetSchemaType } from '#assets/formats/contract';

/** Code-unit order, so generated output is identical on every machine. */
const compareNames = (a: string, b: string): number => {
  if (a === b) {
    return 0;
  }

  return a < b ? -1 : 1;
};

const byName = <T>(entries: Iterable<readonly [string, T]>): Array<readonly [string, T]> =>
  [...entries].sort(([a], [b]) => compareNames(a, b));

/** The properties of one map object: each key's value type, and whether the runtime may omit it. */
export type TileMapObjectProperties = ReadonlyMap<string, { readonly type: AssetSchemaType; readonly optional?: boolean }>;

/**
 * The objects an analyzer found on a map's object layers, collected into the
 * per-layer object schemas of a `TileMapSchema`.
 */
export class TileMapObjectTypes {
  private readonly _layers = new Map<string, Map<string, TileMapObjectProperties[]>>();

  /** Declares an object layer, so a layer without objects still appears in the schema. */
  public addLayer(layer: string): void {
    this._layer(layer);
  }

  /** Adds one object of `type` with its properties to `layer`. */
  public add(layer: string, type: string, properties: TileMapObjectProperties): void {
    const types = this._layer(layer);

    types.set(type, [...(types.get(type) ?? []), properties]);
  }

  private _layer(layer: string): Map<string, TileMapObjectProperties[]> {
    const existing = this._layers.get(layer);

    if (existing !== undefined) {
      return existing;
    }

    const created = new Map<string, TileMapObjectProperties[]>();

    this._layers.set(layer, created);

    return created;
  }

  /**
   * The `objectLayers` schema: per layer, per object type, the merged
   * properties. A key every object of a type carries is required unless one
   * declares it optional, any other is optional, and differing value types
   * become a union.
   */
  public toSchema(): AssetSchemaType {
    return {
      members: byName(this._layers.entries()).map(([layer, types]) => ({
        name: layer,
        type: { members: byName(types.entries()).map(([type, objects]) => ({ name: type, type: mergeProperties(objects) })) },
      })),
    };
  }
}

const mergeProperties = (objects: readonly TileMapObjectProperties[]): AssetSchemaType => {
  const keys = [...new Set(objects.flatMap(object => [...object.keys()]))].sort(compareNames);

  return {
    members: keys.map(name => {
      const present = objects.flatMap(object => {
        const entry = object.get(name);

        return entry === undefined ? [] : [entry];
      });

      return {
        name,
        type: { union: present.map(entry => entry.type) },
        optional: present.length < objects.length || present.some(entry => entry.optional === true),
      };
    }),
  };
};

/** A `TileMapSchema` type from the names a map declares. */
export const tileMapSchemaType = (
  tileLayers: readonly string[],
  imageLayers: readonly string[],
  tilesets: readonly string[],
  objectLayers: TileMapObjectTypes,
): AssetSchemaType => ({
  members: [
    { name: 'tileLayers', type: { literals: tileLayers } },
    { name: 'imageLayers', type: { literals: imageLayers } },
    { name: 'tilesets', type: { literals: tilesets } },
    { name: 'objectLayers', type: objectLayers.toSchema() },
  ],
});
