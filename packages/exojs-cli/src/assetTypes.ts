/**
 * Pure analysis and code generation behind `exo assets types`: authored asset
 * files in, one TypeScript module out. Nothing here touches the file system;
 * the caller lists the files and supplies a reader.
 */

/** A file that could not be typed, reported as `<path>: <reason>`. */
export interface AssetTypesProblem {
  /** Root-relative path with `/` separators. */
  readonly path: string;
  readonly reason: string;
}

/** What {@link generateAssetTypes} reads. */
export interface AssetTypesInput {
  /** Every file under the asset root, root-relative with `/` separators. Order does not matter. */
  readonly files: readonly string[];
  /**
   * Reads a root-relative path as UTF-8 text. Called for the asset files and for
   * the files they reference (external Tiled tilesets and templates), which may
   * lie outside the root (`../shared/terrain.tsj`). Throws when it cannot.
   */
  readonly read: (path: string) => string;
  /** How the header names the asset root; keep it machine-independent. */
  readonly rootLabel: string;
}

/** The generated module, or the problems that kept files from being typed. */
export interface AssetTypesResult {
  /** The module text. Only meaningful when {@link problems} is empty. */
  readonly code: string;
  readonly problems: readonly AssetTypesProblem[];
}

/** Audio extensions a sound sprite sidecar may sit beside, in the order that picks the sound's source. */
export const AUDIO_EXTENSIONS = ['ogg', 'mp3', 'wav', 'm4a', 'webm', 'opus', 'flac'] as const;

type AssetKind = 'aseprite' | 'ldtk' | 'skeleton' | 'sound' | 'tiled';

interface Member {
  readonly name: string;
  readonly type: TypeExpr;
  readonly optional?: boolean;
}

/** A TypeScript type: a type reference or literal union as text, an object type, a union, or a readonly array. */
type TypeExpr = string | { readonly members: readonly Member[] } | { readonly union: readonly TypeExpr[] } | { readonly array: TypeExpr };

interface AnalyzedAsset {
  readonly kind: AssetKind;
  readonly source: string;
  /** Path without the format suffix; the identifier is derived from it. */
  readonly stem: string;
  /** Schema body: an object type, or a union for sound sprites. */
  readonly schema: TypeExpr;
  readonly sprites?: string;
}

class FormatProblem extends Error {}

const fail = (reason: string): never => {
  throw new FormatProblem(reason);
};

const SCHEMA_SUFFIX: Readonly<Record<AssetKind, string>> = {
  aseprite: 'Aseprite',
  ldtk: 'Ldtk',
  skeleton: 'Skeleton',
  sound: 'Sprites',
  tiled: 'TileMap',
};

// ── Helpers ──────────────────────────────────────────────────────────────────

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Code-unit order: locale-independent, so output is identical on every machine. */
const compare = (a: string, b: string): number => {
  if (a === b) {
    return 0;
  }

  return a < b ? -1 : 1;
};

const sortedUnique = (values: Iterable<string>): string[] => [...new Set(values)].sort(compare);

const quote = (value: string): string => `'${JSON.stringify(value).slice(1, -1).replaceAll('\\"', '"').replaceAll("'", "\\'")}'`;

/** A union of string literals, or `never` when there are none. */
const literalUnion = (values: Iterable<string>): string => {
  const sorted = sortedUnique(values);

  return sorted.length === 0 ? 'never' : sorted.map(quote).join(' | ');
};

const dirname = (path: string): string => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

/** Resolve `reference` against the directory of `from`, both root-relative. May climb above the root. */
const resolveRelative = (from: string, reference: string): string => {
  const parts = dirname(from) === '' ? [] : dirname(from).split('/');

  for (const segment of reference.replaceAll('\\', '/').split('/')) {
    if (segment === '' || segment === '.') {
      continue;
    }

    if (segment === '..' && parts.length > 0 && parts.at(-1) !== '..') {
      parts.pop();
    } else {
      parts.push(segment);
    }
  }

  return parts.join('/');
};

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch (error: unknown) {
    return fail(`not valid JSON (${error instanceof Error ? error.message : String(error)})`);
  }
};

const names = (list: unknown, what: string, key = 'name'): string[] => {
  if (list === undefined || list === null) {
    return [];
  }

  if (!Array.isArray(list)) {
    return fail(`"${what}" is not an array`);
  }

  return list.map((entry: unknown, index) => {
    const name = isRecord(entry) ? entry[key] : undefined;

    return typeof name === 'string' ? name : fail(`${what}[${index}] has no string "${key}"`);
  });
};

/** An optional object; absent means empty. */
const optionalRecord = (value: unknown, what: string): Record<string, unknown> => {
  if (value === undefined || value === null) {
    return {};
  }

  return isRecord(value) ? value : fail(`"${what}" is not an object`);
};

const recordKeys = (value: unknown, what: string): string[] => Object.keys(optionalRecord(value, what));

const MAX_LINE = 140;
const IDENTIFIER = /^[\p{L}_$][\p{L}\p{N}_$]*$/u;

const propertyKey = (name: string): string => (IDENTIFIER.test(name) ? name : quote(name));

/** `head body;`, breaking a long literal union one member per line as the formatter would. */
const typed = (head: string, type: TypeExpr, body: string, indent: string): string => {
  if (typeof type === 'string' && body.includes(' | ') && `${head} ${body};`.length > MAX_LINE) {
    return `${head}\n${body
      .split(' | ')
      .map(literal => `${indent}  | ${literal}`)
      .join('\n')};`;
  }

  return `${head} ${body};`;
};

const renderType = (type: TypeExpr, indent: string): string => {
  if (typeof type === 'string') {
    return type;
  }

  if ('array' in type) {
    return typeof type.array === 'string' && /^[A-Za-z_$][\w$]*$/.test(type.array)
      ? `readonly ${type.array}[]`
      : `ReadonlyArray<${renderType(type.array, indent)}>`;
  }

  if ('union' in type) {
    return type.union.map(member => renderType(member, indent)).join(' | ');
  }

  if (type.members.length === 0) {
    return 'Record<never, never>';
  }

  const inner = `${indent}  `;
  const lines = type.members.map(member =>
    typed(
      `${inner}readonly ${propertyKey(member.name)}${member.optional === true ? '?' : ''}:`,
      member.type,
      renderType(member.type, inner),
      inner,
    ),
  );

  return `{\n${lines.join('\n')}\n${indent}}`;
};

/** Union of distinct types, collapsing duplicates; a single type stays itself. */
const unionOf = (types: readonly TypeExpr[]): TypeExpr => {
  const byKey = new Map<string, TypeExpr>();

  for (const type of types) {
    for (const member of typeof type === 'object' && 'union' in type ? type.union : [type]) {
      byKey.set(renderType(member, ''), member);
    }
  }

  const distinct = [...byKey.entries()].sort(([a], [b]) => compare(a, b)).map(([, type]) => type);

  const [only] = distinct;

  return distinct.length === 1 && only !== undefined ? only : { union: distinct };
};

/** One object's properties: each key's value type, and whether the runtime may omit it. */
type PropertyBag = ReadonlyMap<string, { readonly type: TypeExpr; readonly optional?: boolean }>;

/**
 * Merge the property bags of several objects of one type: a key every object
 * carries is required unless declared optional, any other is optional, and
 * differing value types become a union.
 */
const mergeBags = (bags: readonly PropertyBag[]): TypeExpr => {
  const keys = sortedUnique(bags.flatMap(bag => [...bag.keys()]));

  return {
    members: keys.map(name => {
      const present = bags.flatMap(bag => {
        const entry = bag.get(name);

        return entry === undefined ? [] : [entry];
      });

      return {
        name,
        type: unionOf(present.map(entry => entry.type)),
        optional: present.length < bags.length || present.some(entry => entry.optional === true),
      };
    }),
  };
};

const objectLayersType = (layers: ReadonlyMap<string, ReadonlyMap<string, readonly PropertyBag[]>>): TypeExpr => ({
  members: [...layers.entries()]
    .sort(([a], [b]) => compare(a, b))
    .map(([layer, types]) => ({
      name: layer,
      type: {
        members: [...types.entries()].sort(([a], [b]) => compare(a, b)).map(([type, bags]) => ({ name: type, type: mergeBags(bags) })),
      },
    })),
});

type ObjectLayers = Map<string, Map<string, PropertyBag[]>>;

const addObject = (layers: ObjectLayers, layer: string, type: string, bag: PropertyBag): void => {
  const types = layers.get(layer) ?? new Map<string, PropertyBag[]>();

  types.set(type, [...(types.get(type) ?? []), bag]);
  layers.set(layer, types);
};

const tileMapSchema = (
  tileLayers: Iterable<string>,
  imageLayers: Iterable<string>,
  tilesets: Iterable<string>,
  objectLayers: ObjectLayers,
): TypeExpr => ({
  members: [
    { name: 'tileLayers', type: literalUnion(tileLayers) },
    { name: 'imageLayers', type: literalUnion(imageLayers) },
    { name: 'tilesets', type: literalUnion(tilesets) },
    { name: 'objectLayers', type: objectLayersType(objectLayers) },
  ],
});

// ── Tiled ────────────────────────────────────────────────────────────────────

/** A raw Tiled class member: scalars pass through, nested classes recurse (see `convertClassPropertyValue`). */
const tiledClassMemberType = (value: unknown): TypeExpr => {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return typeof value;
  }

  return isRecord(value)
    ? {
        members: Object.keys(value)
          .sort(compare)
          .map(name => ({ name, type: tiledClassMemberType(value[name]) })),
      }
    : 'TilePropertyValue';
};

/** The runtime value type of one Tiled property, as `convertPropertyValue` produces it. */
const tiledPropertyType = (property: Record<string, unknown>): TypeExpr => {
  switch (property.type ?? 'string') {
    case 'string':
    case 'color':
    case 'file':
      return 'string';
    case 'int':
    case 'float':
      return 'number';
    case 'bool':
      return 'boolean';
    case 'object':
      return 'TilePropertyObjectRef';
    case 'class': {
      const members = isRecord(property.value)
        ? Object.keys(property.value).map(name => ({ name, type: tiledClassMemberType((property.value as Record<string, unknown>)[name]) }))
        : [];

      // The converter writes the class name last, so it wins over a same-named member.
      const named = typeof property.propertytype === 'string' ? [{ name: 'tiledClassName', type: quote(property.propertytype) }] : [];

      return {
        members: [...members.filter(member => named.length === 0 || member.name !== 'tiledClassName'), ...named].sort((a, b) =>
          compare(a.name, b.name),
        ),
      };
    }
    default:
      return 'TilePropertyValue';
  }
};

const tiledProperties = (properties: unknown, what: string): PropertyBag => {
  const bag = new Map<string, { readonly type: TypeExpr }>();

  if (properties === undefined) {
    return bag;
  }

  if (!Array.isArray(properties)) {
    return fail(`"${what}" is not an array`);
  }

  for (const [index, property] of properties.entries()) {
    if (!isRecord(property) || typeof property.name !== 'string') {
      fail(`${what}[${index}] has no string "name"`);
    }

    bag.set((property as Record<string, unknown>).name as string, { type: tiledPropertyType(property as Record<string, unknown>) });
  }

  return bag;
};

/** Merge properties by name the way template instantiation does: the instance's own override the template's. */
const mergeTiledProperties = (inherited: unknown, own: unknown): unknown => {
  if (!Array.isArray(own) || !Array.isArray(inherited)) {
    return own ?? inherited;
  }

  const ownList = own as unknown[];
  const ownNames = new Set(ownList.map(property => (isRecord(property) ? property.name : undefined)));

  return [...(inherited as unknown[]).filter(property => !isRecord(property) || !ownNames.has(property.name)), ...ownList];
};

const readTiledReference = (input: AssetTypesInput, from: string, reference: string, what: string): Record<string, unknown> => {
  const path = resolveRelative(from, reference);
  let text: string;

  try {
    text = input.read(path);
  } catch {
    return fail(`${what} "${reference}" cannot be read`);
  }

  if (text.trimStart().startsWith('<')) {
    fail(`${what} "${reference}" is in Tiled's XML format; save it as JSON`);
  }

  let data: unknown;

  try {
    data = JSON.parse(text);
  } catch {
    return fail(`${what} "${reference}" is not valid JSON`);
  }

  return isRecord(data) ? data : fail(`${what} "${reference}" is not a JSON object`);
};

const asRecordList = (value: unknown, what: string): Array<Record<string, unknown>> => {
  if (!Array.isArray(value)) {
    return fail(`"${what}" is not an array`);
  }

  return value.map((entry: unknown, index) => (isRecord(entry) ? entry : fail(`${what}[${index}] is not an object`)));
};

/** The object's runtime type: Tiled 1.9 wrote the class as `class`, every other version as `type`. */
const tiledObjectType = (object: Record<string, unknown>): string => {
  if (typeof object.class === 'string' && object.class !== '') {
    return object.class;
  }

  return typeof object.type === 'string' ? object.type : '';
};

/** A template instance merged with its template: own name and class win, properties merge by name. */
const instantiateTiledTemplate = (
  object: Record<string, unknown>,
  template: Record<string, unknown>,
  reference: string,
): Record<string, unknown> => {
  const base = isRecord(template.object) ? template.object : fail(`object template "${reference}" has no "object"`);
  const merged: Record<string, unknown> = { ...base };

  for (const field of ['name', 'type', 'class']) {
    if (object[field] !== undefined) {
      merged[field] = object[field];
    }
  }

  merged.properties = mergeTiledProperties(base.properties, object.properties);

  return merged;
};

/**
 * Tiled: group layers flatten into their leaf layers (`TiledMap.toTileMap`);
 * an object's type is its `class` when non-empty, else its `type`
 * (`TiledObject`); template instances inherit the template's class and merge
 * its properties by name (`resolveTiledTemplates`).
 */
const analyzeTiled = (input: AssetTypesInput, path: string, data: unknown): TypeExpr => {
  if (!isRecord(data) || !Array.isArray(data.layers) || !Array.isArray(data.tilesets)) {
    return fail('not a Tiled map (expected "layers" and "tilesets" arrays)');
  }

  const tileLayers: string[] = [];
  const imageLayers: string[] = [];
  const objectLayers: ObjectLayers = new Map();
  const templates = new Map<string, Record<string, unknown>>();

  const template = (reference: string): Record<string, unknown> => {
    const loaded = templates.get(reference) ?? readTiledReference(input, path, reference, 'object template');

    templates.set(reference, loaded);

    return loaded;
  };

  const addObjectLayer = (name: string, objects: unknown, at: string): void => {
    objectLayers.set(name, objectLayers.get(name) ?? new Map<string, PropertyBag[]>());

    for (const [index, raw] of asRecordList(objects ?? [], at).entries()) {
      const object = typeof raw.template === 'string' ? instantiateTiledTemplate(raw, template(raw.template), raw.template) : raw;

      addObject(objectLayers, name, tiledObjectType(object), tiledProperties(object.properties, `${at}[${index}].properties`));
    }
  };

  const visit = (layers: unknown, at: string): void => {
    for (const [index, layer] of asRecordList(layers, at).entries()) {
      const layerPath = `${at}[${index}]`;
      const name = typeof layer.name === 'string' ? layer.name : fail(`${layerPath} has no string "name"`);

      if (layer.type === 'group') {
        visit(layer.layers, `${layerPath}.layers`);
      } else if (layer.type === 'tilelayer') {
        tileLayers.push(name);
      } else if (layer.type === 'imagelayer') {
        imageLayers.push(name);
      } else if (layer.type === 'objectgroup') {
        addObjectLayer(name, layer.objects, `${layerPath}.objects`);
      }
    }
  };

  visit(data.layers, 'layers');

  const tilesets = asRecordList(data.tilesets, 'tilesets').map((ref, index) => {
    const tileset = typeof ref.source === 'string' ? readTiledReference(input, path, ref.source, 'external tileset') : ref;

    return typeof tileset.name === 'string' ? tileset.name : fail(`tilesets[${index}] has no string "name"`);
  });

  return tileMapSchema(tileLayers, imageLayers, tilesets, objectLayers);
};

// ── LDtk ─────────────────────────────────────────────────────────────────────

const LDTK_TILE_LAYER_TYPES = new Set(['AutoLayer', 'IntGrid', 'Tiles']);

/** The runtime value type of an LDtk field, as `mapLdtkFieldValue` produces it. */
const ldtkFieldType = (typeName: string, enums: ReadonlyMap<string, readonly string[]>): TypeExpr => {
  if (typeName.startsWith('Array<') && typeName.endsWith('>')) {
    return { array: ldtkFieldType(typeName.slice('Array<'.length, -1), enums) };
  }

  const enumName = /^(?:Local|Extern)Enum\.(.+)$/.exec(typeName)?.[1];

  if (enumName !== undefined) {
    const values = enums.get(enumName);

    return values === undefined ? 'string' : literalUnion(values);
  }

  switch (typeName) {
    case 'Int':
    case 'Float':
      return 'number';
    case 'Bool':
      return 'boolean';
    case 'String':
    case 'Multilines':
    case 'Color':
    case 'FilePath':
    case 'Enum':
      return 'string';
    case 'Point':
      return 'TilePropertyPoint';
    case 'EntityRef':
      return 'TilePropertyObjectRef';
    case 'Tile':
      return 'TilePropertyTileRef';
    default:
      return 'TilePropertyValue';
  }
};

const stringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];

/** An optional array of objects; absent means empty. */
const optionalRecordList = (value: unknown, what: string): Array<Record<string, unknown>> =>
  value === undefined ? [] : asRecordList(value, what);

const stringField = (record: Record<string, unknown>, key: string, what: string): string => {
  const value = record[key];

  return typeof value === 'string' ? value : fail(`${what} has no string "${key}"`);
};

interface LdtkEntity {
  readonly identifier: string;
  readonly tags: readonly string[];
  readonly bag: PropertyBag;
}

const ldtkEntity = (definition: Record<string, unknown>, at: string, enums: ReadonlyMap<string, readonly string[]>): LdtkEntity => {
  const tags = stringList(definition.tags);
  const bag = new Map<string, { readonly type: TypeExpr; readonly optional: boolean }>();

  for (const [index, field] of optionalRecordList(definition.fieldDefs, `${at}.fieldDefs`).entries()) {
    const typeName = stringField(field, '__type', `${at}.fieldDefs[${index}]`);

    // An unset (null) field is left out of the bag; an array is never null, only its elements.
    bag.set(stringField(field, 'identifier', `${at}.fieldDefs[${index}]`), {
      type: ldtkFieldType(typeName, enums),
      optional: field.canBeNull === true && !typeName.startsWith('Array<'),
    });
  }

  // The reserved key is written after the fields, so it wins over a same-named field.
  if (tags.length > 0) {
    bag.set('ldtkTags', { type: { array: literalUnion(tags) }, optional: false });
  }

  return { identifier: stringField(definition, 'identifier', at), tags, bag };
};

/** LDtk's layer tag filter: an entity needs any required tag and no excluded one. */
const ldtkLayerAccepts = (layer: Record<string, unknown>, entity: LdtkEntity): boolean => {
  const required = stringList(layer.requiredTags);
  const excluded = stringList(layer.excludedTags);

  return (required.length === 0 || entity.tags.some(tag => required.includes(tag))) && !entity.tags.some(tag => excluded.includes(tag));
};

/**
 * LDtk, from the project definitions so externalized levels need not be read:
 * Tiles, AutoLayer and IntGrid layers become tile layers and Entities layers
 * object layers (`ldtkToTileMap`); an entity's type is its identifier, its
 * properties are its fields (a nullable field is omitted when unset) plus
 * `ldtkTags` when its definition is tagged; only tilesets with an atlas image
 * become runtime tilesets (`loadLdtkTileset`). A single-world project has one
 * unnamed world (`ldtkToMapWorld`).
 */
const analyzeLdtk = (data: unknown): TypeExpr => {
  if (!isRecord(data) || !isRecord(data.defs) || !Array.isArray(data.levels)) {
    return fail('not an LDtk project (expected "defs" and "levels")');
  }

  const defs = data.defs;
  const worlds = Array.isArray(data.worlds) && data.worlds.length > 0 ? asRecordList(data.worlds, 'worlds') : undefined;
  const levels =
    worlds === undefined
      ? names(data.levels, 'levels', 'identifier')
      : worlds.flatMap((world, index) => names(world.levels, `worlds[${index}].levels`, 'identifier'));
  const enums = new Map<string, readonly string[]>();

  for (const key of ['enums', 'externalEnums']) {
    for (const [index, definition] of optionalRecordList(defs[key], `defs.${key}`).entries()) {
      enums.set(
        stringField(definition, 'identifier', `defs.${key}[${index}]`),
        names(definition.values, `defs.${key}[${index}].values`, 'id'),
      );
    }
  }

  const entities = optionalRecordList(defs.entities, 'defs.entities').map((definition, index) =>
    ldtkEntity(definition, `defs.entities[${index}]`, enums),
  );
  const tileLayers: string[] = [];
  const objectLayers: ObjectLayers = new Map();

  for (const [index, layer] of optionalRecordList(defs.layers, 'defs.layers').entries()) {
    const identifier = stringField(layer, 'identifier', `defs.layers[${index}]`);
    const type = layer.__type ?? layer.type;

    if (typeof type === 'string' && LDTK_TILE_LAYER_TYPES.has(type)) {
      tileLayers.push(identifier);
    } else if (type === 'Entities') {
      objectLayers.set(identifier, new Map<string, PropertyBag[]>());

      for (const entity of entities.filter(candidate => ldtkLayerAccepts(layer, candidate))) {
        addObject(objectLayers, identifier, entity.identifier, entity.bag);
      }
    }
  }

  const tilesets = optionalRecordList(defs.tilesets, 'defs.tilesets').flatMap((tileset, index) => {
    const identifier = stringField(tileset, 'identifier', `defs.tilesets[${index}]`);

    return typeof tileset.relPath === 'string' && tileset.relPath !== '' ? [identifier] : [];
  });

  return {
    members: [
      { name: 'worlds', type: worlds === undefined ? quote('') : literalUnion(names(worlds, 'worlds', 'identifier')) },
      { name: 'levels', type: literalUnion(levels) },
      { name: 'layers', type: tileMapSchema(tileLayers, [], tilesets, objectLayers) },
    ],
  };
};

// ── Aseprite, skeleton, sound sprites ────────────────────────────────────────

/** Aseprite: clips and `tags` are keyed by frame tag name, `layers` and `slices` by name (`AsepriteSheet.parse`). */
const analyzeAseprite = (data: unknown): TypeExpr => {
  if (!isRecord(data) || !isRecord(data.meta) || (!Array.isArray(data.frames) && !isRecord(data.frames))) {
    return fail('not an Aseprite JSON export (expected "frames" and "meta")');
  }

  return {
    members: [
      { name: 'tags', type: literalUnion(names(data.meta.frameTags, 'meta.frameTags')) },
      { name: 'layers', type: literalUnion(names(data.meta.layers, 'meta.layers')) },
      { name: 'slices', type: literalUnion(names(data.meta.slices, 'meta.slices')) },
    ],
  };
};

/** Native skeleton: names as `SkeletonData` compiles them from a `SkeletonDefinition`. */
const analyzeSkeleton = (data: unknown): TypeExpr => {
  if (!isRecord(data) || !Array.isArray(data.bones) || data.bones.length === 0) {
    return fail('not a skeleton definition (expected a non-empty "bones" array)');
  }

  const skins = optionalRecord(data.skins, 'skins');
  const attachments = Object.entries(skins).flatMap(([skin, slots]) =>
    Object.entries(optionalRecord(slots, `skins.${skin}`)).flatMap(([slot, byName]) => recordKeys(byName, `skins.${skin}.${slot}`)),
  );

  return {
    members: [
      { name: 'bones', type: literalUnion(names(data.bones, 'bones')) },
      { name: 'slots', type: literalUnion(names(data.slots, 'slots')) },
      { name: 'skins', type: literalUnion(Object.keys(skins)) },
      { name: 'attachments', type: literalUnion(attachments) },
      { name: 'constraints', type: literalUnion(names(data.constraints, 'constraints')) },
      { name: 'animations', type: literalUnion(recordKeys(data.animations, 'animations')) },
    ],
  };
};

/** Sound sprite sidecar, validated as `loadSoundSpriteSheet` validates it. */
const analyzeSoundSprites = (data: unknown): TypeExpr => {
  if (!isRecord(data)) {
    return fail('expected an object mapping sprite names to clips');
  }

  for (const [name, clip] of Object.entries(data)) {
    if (!isRecord(clip)) {
      fail(`the entry "${name}" is not a clip object`);
    }

    const { start, end, loop } = clip as Record<string, unknown>;

    if (typeof start !== 'number' || !Number.isFinite(start) || typeof end !== 'number' || !Number.isFinite(end)) {
      fail(`the entry "${name}" needs finite "start" and "end" times in seconds`);
    }

    if (loop !== undefined && typeof loop !== 'boolean') {
      fail(`the entry "${name}" has a non-boolean "loop"`);
    }
  }

  return literalUnion(Object.keys(data));
};

// ── Detection ────────────────────────────────────────────────────────────────

interface Candidate {
  readonly kind: AssetKind;
  readonly path: string;
  readonly stem: string;
  /** For a sound: the audio file the sidecar describes. */
  readonly audio?: string;
}

const SUFFIXES: ReadonlyArray<readonly [string, AssetKind]> = [
  ['.aseprite.json', 'aseprite'],
  ['.skeleton.json', 'skeleton'],
  ['.ldtk', 'ldtk'],
  ['.tmj', 'tiled'],
];

const detect = (files: readonly string[]): Candidate[] => {
  const present = new Set(files);
  const candidates: Candidate[] = [];

  for (const path of files) {
    const match = SUFFIXES.find(([suffix]) => path.endsWith(suffix) && path.length > suffix.length);

    if (match !== undefined) {
      candidates.push({ kind: match[1], path, stem: path.slice(0, -match[0].length) });
      continue;
    }

    if (path.endsWith('.json')) {
      const stem = path.slice(0, -'.json'.length);
      const audio = AUDIO_EXTENSIONS.map(extension => `${stem}.${extension}`).find(candidate => present.has(candidate));

      if (audio !== undefined) {
        candidates.push({ kind: 'sound', path, stem, audio });
      }
    }
  }

  return candidates;
};

const analyze = (input: AssetTypesInput, candidate: Candidate): AnalyzedAsset => {
  const data = parseJson(input.read(candidate.path));

  switch (candidate.kind) {
    case 'aseprite':
      return { kind: 'aseprite', source: candidate.path, stem: candidate.stem, schema: analyzeAseprite(data) };
    case 'skeleton':
      return { kind: 'skeleton', source: candidate.path, stem: candidate.stem, schema: analyzeSkeleton(data) };
    case 'ldtk':
      return { kind: 'ldtk', source: candidate.path, stem: candidate.stem, schema: analyzeLdtk(data) };
    case 'tiled':
      return { kind: 'tiled', source: candidate.path, stem: candidate.stem, schema: analyzeTiled(input, candidate.path, data) };
    case 'sound':
      return {
        kind: 'sound',
        source: candidate.audio ?? candidate.path,
        stem: candidate.stem,
        schema: analyzeSoundSprites(data),
        sprites: candidate.path,
      };
  }
};

// ── Identifiers ──────────────────────────────────────────────────────────────

const RESERVED = new Set(
  (
    'break case catch class const continue debugger default delete do else enum export extends false finally for function if import in ' +
    'instanceof new null return super switch this throw true try typeof var void while with yield let static implements interface ' +
    'package private protected public await arguments eval undefined'
  ).split(' '),
);

const words = (stem: string): string[] => {
  const parts = stem.split(/[^\p{L}\p{N}]+/u).filter(part => part !== '');

  const [first] = parts;

  return first !== undefined && /^\p{N}/u.test(first) ? ['asset', ...parts] : parts;
};

const capitalize = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

const camelCase = (parts: readonly string[]): string =>
  parts.map((part, index) => (index === 0 ? part.charAt(0).toLowerCase() + part.slice(1) : capitalize(part))).join('');

interface NamedAsset extends AnalyzedAsset {
  readonly id: string;
  readonly schemaName: string;
}

/**
 * Identifiers are the camelCase root-relative path without its format suffix.
 * Files that share one get the schema suffix appended (`heroAseprite`,
 * `heroSkeleton`); a name that still collides is an error, because silently
 * numbering it would rename the export whenever a file is added.
 */
const assignNames = (
  assets: readonly AnalyzedAsset[],
  taken: ReadonlySet<string>,
): { named: NamedAsset[]; problems: AssetTypesProblem[] } => {
  const problems: AssetTypesProblem[] = [];
  const base = assets.map(asset => {
    let parts = words(asset.stem);

    if (parts.length > 0 && RESERVED.has(camelCase(parts))) {
      parts = ['asset', ...parts];
    }

    return { asset, parts, id: camelCase(parts) };
  });
  const counts = new Map<string, number>();

  for (const { id } of base) {
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }

  const named = base.map(({ asset, parts, id }): NamedAsset => {
    const suffix = SCHEMA_SUFFIX[asset.kind];

    return { ...asset, id: (counts.get(id) ?? 0) > 1 ? `${id}${suffix}` : id, schemaName: `${capitalize(camelCase(parts))}${suffix}` };
  });
  const owners = new Map<string, string>();

  for (const asset of named) {
    if (words(asset.stem).length === 0) {
      problems.push({
        path: asset.sprites ?? asset.source,
        reason: 'cannot derive an identifier from this file name; rename it to contain a letter or digit',
      });
      continue;
    }

    for (const name of [asset.id, asset.schemaName]) {
      const owner = owners.get(name) ?? (taken.has(name) ? 'a generated import' : undefined);

      if (owner !== undefined) {
        problems.push({
          path: asset.sprites ?? asset.source,
          reason: `its identifier "${name}" is also derived from ${owner}; rename one of the files`,
        });
      } else {
        owners.set(name, asset.sprites ?? asset.source);
      }
    }
  }

  return { named, problems };
};

// ── Rendering ────────────────────────────────────────────────────────────────

const MODULE_ORDER = [
  '@codexo/exojs',
  '@codexo/exojs/skeleton',
  '@codexo/exojs/tilemap',
  '@codexo/exojs-aseprite',
  '@codexo/exojs-ldtk',
  '@codexo/exojs-tiled',
];

const TILE_PROPERTY_TYPES = ['TilePropertyObjectRef', 'TilePropertyPoint', 'TilePropertyTileRef', 'TilePropertyValue'];

/** Every name the module may import; exported names may not reuse them. */
const IMPORTABLE = [
  'AnimationEvent',
  'AssetConstructor',
  'AssetType',
  'AsepriteSheet',
  'LdtkMap',
  'SkeletonData',
  'Sound',
  'TiledLoadOptions',
  'TileMap',
  'tileMapType',
  ...TILE_PROPERTY_TYPES,
];

class Imports {
  private readonly _byModule = new Map<string, Map<string, boolean>>();

  public add(module: string, name: string, typeOnly: boolean): void {
    const specifiers = this._byModule.get(module) ?? new Map<string, boolean>();

    specifiers.set(name, (specifiers.get(name) ?? true) && typeOnly);
    this._byModule.set(module, specifiers);
  }

  public render(): string[] {
    return MODULE_ORDER.flatMap(module => {
      const specifiers = this._byModule.get(module);

      return specifiers === undefined ? [] : [Imports._statement(module, specifiers)];
    });
  }

  private static _statement(module: string, specifiers: ReadonlyMap<string, boolean>): string {
    const entries = [...specifiers.entries()].sort(([a], [b]) => compare(a.toLowerCase(), b.toLowerCase()) || compare(a, b));

    if (entries.every(([, typeOnly]) => typeOnly)) {
      return `import type { ${entries.map(([name]) => name).join(', ')} } from '${module}';`;
    }

    return `import { ${entries.map(([name, typeOnly]) => (typeOnly ? `type ${name}` : name)).join(', ')} } from '${module}';`;
  }
}

const descriptorType = (asset: NamedAsset, imports: Imports): { type: string; value: string } => {
  switch (asset.kind) {
    case 'aseprite':
      imports.add('@codexo/exojs', 'AssetConstructor', true);
      imports.add('@codexo/exojs-aseprite', 'AsepriteSheet', false);

      return { type: `AssetConstructor<AsepriteSheet<${asset.schemaName}>>`, value: 'AsepriteSheet' };
    case 'ldtk':
      imports.add('@codexo/exojs', 'AssetConstructor', true);
      imports.add('@codexo/exojs-ldtk', 'LdtkMap', false);

      return { type: `AssetConstructor<LdtkMap<${asset.schemaName}>>`, value: 'LdtkMap' };
    case 'skeleton':
      imports.add('@codexo/exojs', 'AnimationEvent', true);
      imports.add('@codexo/exojs', 'AssetConstructor', true);
      imports.add('@codexo/exojs/skeleton', 'SkeletonData', false);

      return { type: `AssetConstructor<SkeletonData<AnimationEvent, ${asset.schemaName}>>`, value: 'SkeletonData' };
    case 'tiled':
      imports.add('@codexo/exojs', 'AssetType', true);
      imports.add('@codexo/exojs/tilemap', 'TileMap', true);
      imports.add('@codexo/exojs-tiled', 'TiledLoadOptions', true);
      imports.add('@codexo/exojs-tiled', 'tileMapType', false);

      // `tileMapType` is typed for a plain TileMap and its schema parameter is
      // invariant, so narrowing it to the authored schema - what a
      // TiledTileMap<Schema> handle does - takes a cast through unknown.
      return {
        type: `AssetType<void, TileMap<${asset.schemaName}>, TiledLoadOptions>`,
        value: `tileMapType as unknown as AssetType<void, TileMap<${asset.schemaName}>, TiledLoadOptions>`,
      };
    case 'sound':
      imports.add('@codexo/exojs', 'AssetConstructor', true);
      imports.add('@codexo/exojs', 'Sound', false);

      return { type: `AssetConstructor<Sound<${asset.schemaName}>>`, value: 'Sound' };
  }
};

const renderAsset = (asset: NamedAsset, imports: Imports): string => {
  const schemaText = renderType(asset.schema, '');

  for (const name of TILE_PROPERTY_TYPES) {
    if (new RegExp(`\\b${name}\\b`).test(schemaText)) {
      imports.add('@codexo/exojs/tilemap', name, true);
    }
  }

  const schema =
    asset.kind === 'sound'
      ? typed(`export type ${asset.schemaName} =`, asset.schema, schemaText, '')
      : `export interface ${asset.schemaName} ${schemaText}`;
  const { type, value } = descriptorType(asset, imports);
  const fields: Array<readonly [string, string]> = [
    ['type', type],
    ['source', quote(asset.source)],
    ...(asset.sprites === undefined ? [] : [['sprites', quote(asset.sprites)] as const]),
  ];
  const values = [
    `type: ${value}`,
    `source: ${quote(asset.source)}`,
    ...(asset.sprites === undefined ? [] : [`sprites: ${quote(asset.sprites)}`]),
  ];

  return [
    schema,
    '',
    `export const ${asset.id}: {`,
    ...fields.map(([name, fieldType]) => `  readonly ${name}: ${fieldType};`),
    `} = { ${values.join(', ')} };`,
  ].join('\n');
};

/**
 * Generate the typed asset module for the authored files under an asset root.
 *
 * Output is byte-stable: files and names are sorted by code unit, formatting is
 * fixed, lines end in LF and nothing machine-specific is written. Every file
 * that cannot be typed is reported; the code is only usable when there are none.
 */
export const generateAssetTypes = (input: AssetTypesInput): AssetTypesResult => {
  const problems: AssetTypesProblem[] = [];
  const analyzed: AnalyzedAsset[] = [];

  for (const candidate of detect([...input.files].sort(compare))) {
    try {
      analyzed.push(analyze(input, candidate));
    } catch (error: unknown) {
      if (!(error instanceof FormatProblem)) {
        // A file listed a moment ago can be gone by the time it is read.
        problems.push({ path: candidate.path, reason: `cannot be read (${error instanceof Error ? error.message : String(error)})` });
        continue;
      }

      problems.push({ path: candidate.path, reason: error.message });
    }
  }

  const named = assignNames(analyzed, new Set(IMPORTABLE));

  problems.push(...named.problems);

  const imports = new Imports();
  const blocks = named.named.map(asset => renderAsset(asset, imports));
  const header = [
    `// Generated by \`exo assets types\` from ${input.rootLabel} (relative to this file).`,
    '// Do not edit: rerun `exo assets types <asset-root> --out <this file>` when the assets change.',
  ];
  const importLines = imports.render();
  const code = [...header, '', ...(importLines.length > 0 ? [...importLines, ''] : []), ...blocks.flatMap(block => [block, ''])].join('\n');

  return { code: blocks.length === 0 ? `${header.join('\n')}\n\nexport {};\n` : code, problems };
};
