import type { AnyAssetConfig, KindByPath, ResourceForKind } from './AssetDefinitions';
import { _isAssetDescriptor, type AssetDescriptor, type AssetDescriptorResource, type ValidatedAssetDescriptor } from './AssetDescriptor';
import { _readMeta, type CatalogLeafBrand } from './assetMeta';
import type { AssetResidency } from './AssetResidency';
import type { AssetStatus } from './AssetStatus';

/**
 * A load in progress. Native handles expose the complete lifecycle. Custom
 * handles need only provide the promise for their current load.
 */
export interface AssetLoadHandle<T = unknown> extends Partial<AssetStatus> {
  /** Resolves to the resource itself or, for an AssetRef, its value. */
  readonly loaded: PromiseLike<T>;
}

/**
 * One entry of a load: a path, a handle, a catalog leaf or an asset descriptor.
 * The built-in descriptor shapes are listed so a literal's options are
 * contextually typed.
 */
export type AssetLoadEntry = string | AssetLoadHandle | CatalogLeafBrand<unknown> | AnyAssetConfig | AssetDescriptor;

/** A single entry, or an array, tuple or named object of entries whose shape a load preserves. Named groups reserve `type` for descriptors. */
export type AssetLoadInput = AssetLoadEntry | readonly AssetLoadEntry[] | Readonly<Record<string, AssetLoadEntry>>;

/**
 * Project-generated logical paths and their resource types. Augment this
 * interface in `@codexo/exojs`; it has no runtime representation.
 */
export interface ProjectAssetMap {}

/**
 * Project typing policy. Generated definitions may add `strictPaths: true`
 * to require known paths. Descriptors remain available for dynamic and external sources.
 */
export interface ProjectAssetOptions {}

/** Known project paths, kept as a flat map so large projects need no combinatorial path unions. */
export type ProjectAssetPath = Extract<keyof ProjectAssetMap, string>;

// Keep membership separate from narrowing: intersecting each generic group
// entry with a large catalog union makes TypeScript construct a cross-product.
type IsProjectAssetPath<Path extends string> = [Path] extends [keyof ProjectAssetMap] ? true : false;

/** The value one {@link AssetLoadEntry} resolves to. */
export type LoadedAssetEntry<E> = E extends string
  ? IsProjectAssetPath<E> extends true
    ? ProjectAssetMap extends Record<E, infer Resource>
      ? Resource
      : ProjectAssetMap extends Partial<Record<E, infer OptionalResource>>
        ? OptionalResource | undefined
        : never
    : [KindByPath<E>] extends [never]
      ? unknown
      : ResourceForKind<KindByPath<E>>
  : E extends CatalogLeafBrand<infer T>
    ? T
    : E extends AssetLoadHandle
      ? Awaited<E['loaded']>
      : E extends AssetDescriptor
        ? AssetDescriptorResource<E>
        : never;

/** Replaces each entry of an {@link AssetLoadInput} with the value loading it produces. */
export type LoadedAssets<Input> = Input extends AssetLoadEntry
  ? LoadedAssetEntry<Input>
  : { -readonly [Key in keyof Input]: LoadedAssetEntry<Input[Key]> };

/**
 * The diagnostic a literal path with an unclaimed suffix turns into. The
 * offending string is not assignable to it, so the error names the path and the
 * way out.
 */
export type UnclaimedAssetPath<S extends string> =
  `ExoJS: no asset type claims the suffix of "${S}". Name its type explicitly, for example { type: Video, source: "${S}" }.`;

/** Diagnostic for a path outside a project's strict generated catalog. */
export type UnknownProjectAssetPath<S extends string> =
  `ExoJS: "${S}" is not a generated project asset. Regenerate asset definitions, or use an explicit descriptor for a dynamic or external source.`;

type ValidatedEntry<E> = E extends string
  ? ProjectAssetOptions extends { strictPaths: true }
    ? IsProjectAssetPath<E> extends true
      ? E
      : UnknownProjectAssetPath<E>
    : IsProjectAssetPath<E> extends true
      ? E
      : string extends E
        ? E
        : [KindByPath<E>] extends [never]
          ? UnclaimedAssetPath<E>
          : E
  : E extends CatalogLeafBrand<unknown> | AssetLoadHandle
    ? E
    : E extends AssetDescriptor
      ? ValidatedAssetDescriptor<E>
      : E;

/** {@link AssetLoadInput} with every literal path and descriptor checked against what its type accepts. */
export type ValidatedAssetLoadInput<Input> = Input extends AssetLoadEntry
  ? ValidatedEntry<Input>
  : { readonly [Key in keyof Input]: Key extends 'type' ? never : ValidatedEntry<Input[Key]> };

// A named group can itself have a "loaded" entry. Only a thenable denotes an external handle.
export const externalLoad = (input: unknown): PromiseLike<unknown> | undefined => {
  const loaded = (input as Partial<AssetLoadHandle> | null)?.loaded;

  return typeof loaded?.then === 'function' ? loaded : undefined;
};

export const loadGroupEntries = (
  input: unknown,
  residency: AssetResidency,
): {
  shape: 'single' | 'array' | 'record';
  candidates: Array<[key: string | symbol, entry: unknown]>;
} => {
  if (Array.isArray(input)) {
    return { shape: 'array', candidates: Array.from(input as unknown[], (entry, index) => [String(index), entry]) };
  }

  if (
    typeof input === 'string' ||
    _readMeta(input) !== undefined ||
    _isAssetDescriptor(input) ||
    residency._handleAsset(input) !== undefined
  ) {
    return { shape: 'single', candidates: [['0', input]] };
  }

  const loaded = externalLoad(input);

  if (loaded !== undefined) {
    return { shape: 'single', candidates: [['0', { loaded }]] };
  }

  const prototype: unknown = typeof input === 'object' && input !== null ? Object.getPrototypeOf(input) : undefined;

  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError(
      `Loader.load() expects a path, an asset handle, an asset descriptor, or an array or plain object of those, got ${String(input)}.`,
    );
  }

  const record = input as Record<string | symbol, unknown>;

  return {
    shape: 'record',
    candidates: Reflect.ownKeys(record)
      .filter(key => Object.getOwnPropertyDescriptor(record, key)?.enumerable === true)
      .map(key => [key, record[key]]),
  };
};
