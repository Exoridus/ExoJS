import { logger } from '#core/Logger';

import type { AssetConstructor } from './AssetConstructor';
import type { AssetTypeName } from './AssetDefinitions';
import type { AssetFactory } from './AssetFactory';
import type { AssetMeta } from './assetMeta';
import type { AnyAssetType, AssetLeaf, AssetRequest } from './AssetType';
import { _instantiateAssetType, _isAssetTypeClass, AssetType } from './AssetType';
import { normalizeExtension } from './extensions';
import type { SeamlessAdapter } from './seamless';

/** One asset type as it exists on one {@link Loader}: the descriptor, its dispatch token, and its factory. */
export interface InstalledAssetType {
  readonly type: AnyAssetType;
  /** The constructor loader APIs address this type by - the type's own, or one minted for it. */
  readonly token: AssetConstructor;
  /** Built once at install, torn down with the loader. */
  readonly factory: AssetFactory<unknown, unknown, unknown>;
}

/**
 * A dispatch token for a type that brought no constructor of its own.
 *
 * Residency, claims and diagnostics are keyed by a constructor, so a type
 * without one is given a token at install. It is loader-local and carries no
 * behaviour: what survives a reload is the type's own id.
 */
const mintToken = (id: string): AssetConstructor => {
  const token = class {};

  // The token appears verbatim in loader diagnostics; an anonymous class would
  // report every such type under the same empty name.
  Object.defineProperty(token, 'name', { value: id, configurable: true });

  return token;
};

interface PendingAssetType {
  readonly type: AnyAssetType;
  readonly token: AssetConstructor;
  readonly extensions: readonly string[];
}

/**
 * The asset types installed on one {@link Loader}: what each is called, which
 * suffixes name it, what dispatches to it, and the factory that builds it.
 *
 * Everything here is per-application. Two applications in one process may
 * install different types, and may map the same suffix to different types,
 * without either seeing the other's.
 */
export class AssetTypeRegistry {
  private readonly _byId = new Map<string, InstalledAssetType>();
  private readonly _byToken = new Map<AssetConstructor, InstalledAssetType>();
  private readonly _referenced = new Set<AssetConstructor>();
  private readonly _shared = new Map<AssetConstructor, InstalledAssetType[]>();
  private readonly _usedTokens = new Set<AssetConstructor>();
  /** Suffixes claimed by an installed type. */
  private readonly _extensionTypes = new Map<string, AssetTypeName>();
  // An AssetType class named as a reference resolves to the type it installed, once per application.
  private readonly _byTypeClass = new Map<new () => AnyAssetType, InstalledAssetType>();
  /** Explicit app-local overrides, written only by {@link registerType}. */
  private readonly _extensionOverrides = new Map<string, AssetTypeName>();

  private _installing = false;

  public constructor(private readonly _selectVariant: (source: string) => string = source => source) {}

  /**
   * Installs a set of types, atomically: every key the whole set claims is
   * validated - against each other and against what is already installed -
   * and every factory is created before anything is written, so a rejected
   * set leaves the registry exactly as it was.
   *
   * `createFactory` runs here, which is what makes the mutable half of a type
   * loader-local: a descriptor shared between applications never shares the
   * instance it describes. When one of them throws, the factories already
   * created for the set are destroyed, newest first, and the error is
   * rethrown; nothing installed before the call is touched. A `createFactory`
   * that installs types on the same registry is rejected, because it would
   * invalidate the validation its own set already passed.
   */
  public installAll(assetTypes: readonly AnyAssetType[]): void {
    this._install(assetTypes);
  }

  /**
   * Installs a type the application never listed, because a request named it
   * explicitly: by its {@link AssetType} instance, or by a class that declares
   * the type as its static `assetType`.
   *
   * The type claims none of its file suffixes. Bare-path resolution must not
   * depend on which explicit request happened to run first, so suffixes stay
   * an opt-in made at construction. An id the application already installed
   * keeps its installed type, which is how an application overrides a format.
   */
  private _installReferenced(type: AnyAssetType | undefined): InstalledAssetType | undefined {
    if (type === undefined) {
      return undefined;
    }

    let installed = this._byId.get(type.id);

    // A class-wide override of the class's own default format predates multi-format dispatch.
    if (installed === undefined && type._token !== undefined && ownAssetType(type._token)?.id === type.id) {
      const current = this._byToken.get(type._token);

      if (current?.type.extensions.length === 0 && type.extensions.length > 0 && !this._shared.has(type._token)) {
        installed = current;
      }
    }

    if (installed !== undefined) {
      // The reference's static resource type comes from the type it names, so
      // an override must produce the same resource: a type dispatching on the
      // same class, or, for a type without one, a subclass of that type.
      const compatible =
        installed.type === type ||
        (type._token === undefined
          ? installed.type instanceof (type.constructor as abstract new (...args: never[]) => AnyAssetType)
          : installed.type._token === type._token);

      if (!compatible) {
        throw new Error(
          `Asset type "${type.id}" is installed on this application as ${installed.type.constructor.name}, which neither extends ` +
            `${type.constructor.name} nor produces the same resource class, so loading a reference to the latter would not yield the resource it is typed as.`,
        );
      }

      return installed;
    }

    this._install([type], undefined, false);

    // Another request can install a sibling format while the first download is in flight.
    if (type._token !== undefined) {
      this._referenced.add(type._token);
    }

    return this._byId.get(type.id);
  }

  /** Installs a definition or replaces the same class and id before any request uses them. @internal */
  public define(type: AnyAssetType): void {
    const token = type._token;

    if (token === undefined) {
      throw new Error('Asset definitions require a dispatch constructor.');
    }

    const previous = this._byId.get(type.id);
    const current = this._byToken.get(token);

    if (previous !== undefined && previous.type._token !== token) {
      throw new Error(`Asset type "${type.id}" is already installed for another class.`);
    }

    if (previous === undefined && current !== undefined && type.extensions.length === 0) {
      throw new Error(
        `Asset type "${current.type.id}" cannot change its stable id to "${type.id}". Give the new format its own extensions.`,
      );
    }

    if (previous !== undefined && this._usedTokens.has(previous.token)) {
      throw new Error(`Asset type "${type.id}" is already in use by this application.`);
    }

    this._install([type], previous);
  }

  /** Once requests exist, their key, codec, adapter and disposer must keep referring to one definition. @internal */
  public markUsed(token: AssetConstructor): void {
    this._usedTokens.add(token);
  }

  private _install(assetTypes: readonly AnyAssetType[], previous?: InstalledAssetType, claimExtensions = true): void {
    if (this._installing) {
      throw new Error('AssetTypeRegistry: installAll() cannot be called from a createFactory() of a set still being installed.');
    }

    this._installing = true;

    try {
      this._installAll(assetTypes, previous, claimExtensions);
    } finally {
      this._installing = false;
    }
  }

  private _installAll(assetTypes: readonly AnyAssetType[], previous: InstalledAssetType | undefined, claimExtensions: boolean): void {
    const prepared = this._prepare(this._validate(assetTypes, previous, claimExtensions));

    if (previous !== undefined) {
      for (const [extension, id] of this._extensionTypes) {
        if (id === previous.type.id) {
          this._extensionTypes.delete(extension);
        }
      }
    }

    for (const { installed, extensions } of prepared) {
      const { type, token } = installed;

      const resource = type._token;
      const first = resource === undefined ? undefined : this._byToken.get(resource);

      if (resource !== undefined && first !== undefined) {
        const formats = this._shared.get(resource) ?? [first];

        if (previous === undefined) {
          formats.push(installed);
          this._shared.set(resource, formats);
        } else {
          formats[formats.indexOf(previous)] = installed;
          this._byTypeClass.clear();
        }
      }

      this._byId.set(type.id, installed);
      this._byToken.set(token, installed);

      for (const extension of extensions) {
        this._extensionTypes.set(extension, type.id);
      }
    }

    if (previous !== undefined) {
      if (![...this._byId.values()].some(installed => installed.factory === previous.factory)) {
        try {
          previous.factory.destroy?.();
        } catch (error) {
          logger.error(`Failed to destroy the replaced factory for asset type "${previous.type.id}".`, { data: { error } });
        }
      }

      if (__DEV__) {
        logger.info(`Replaced the definition for asset type "${previous.type.id}".`);
      }
    }
  }

  /** Check a whole set against itself and the installed types before anything is created. */
  private _validate(
    assetTypes: readonly AnyAssetType[],
    previous: InstalledAssetType | undefined,
    claimExtensions: boolean,
  ): PendingAssetType[] {
    const pending: PendingAssetType[] = [];
    const seenIds = new Set<string>();
    const seenTokens = new Set<AssetConstructor>();
    const seenExtensions = new Set<string>();

    for (const type of assetTypes) {
      const { id } = type;

      if (typeof id !== 'string' || id.length === 0) {
        throw new Error(`An asset type needs a non-empty string id, got ${JSON.stringify(id)}.`);
      }

      const installedById = this._byId.get(id);

      if (seenIds.has(id) || (installedById !== undefined && installedById !== previous)) {
        throw new Error(`Asset type id "${id}" is already installed on this application. An id identifies exactly one type.`);
      }

      seenIds.add(id);

      const extensions = claimExtensions
        ? this._validateExtensions(id, type.extensions.map(normalizeExtension), seenExtensions, previous?.type.id)
        : [];

      // Never re-key an earlier format: it may already own claims and in-flight work.
      const resource = type._token;
      const token =
        previous?.token ?? (resource === undefined || seenTokens.has(resource) || this._byToken.has(resource) ? mintToken(id) : resource);

      seenTokens.add(token);
      pending.push({ type, token, extensions });
    }

    return pending;
  }

  private _validateExtensions(
    id: string,
    extensions: readonly string[],
    seenExtensions: Set<string>,
    previousId: string | undefined,
  ): readonly string[] {
    const ownExtensions = new Set<string>();

    for (const extension of extensions) {
      if (ownExtensions.has(extension)) {
        throw new Error(`Asset type "${id}" declares the extension ".${extension}" twice.`);
      }

      ownExtensions.add(extension);

      const existing = this._extensionTypes.get(extension);

      if (seenExtensions.has(extension) || (existing !== undefined && existing !== previousId)) {
        const owner = existing ?? '(another type in this set)';

        throw new Error(
          `File extension ".${extension}" is already claimed by asset type "${owner}" on this application, so "${id}" cannot claim it too. ` +
            `Use a compound suffix (e.g. "${id}.${extension}") or name individual assets explicitly.`,
        );
      }

      seenExtensions.add(extension);
    }

    return extensions;
  }

  /** Create every factory of a validated set, destroying the ones already created, newest first, if one throws. */
  private _prepare(
    pending: readonly PendingAssetType[],
  ): Array<{ readonly installed: InstalledAssetType; readonly extensions: readonly string[] }> {
    const prepared: Array<{ readonly installed: InstalledAssetType; readonly extensions: readonly string[] }> = [];
    const known = new Set([...this._byId.values()].map(installed => installed.factory));
    const created: Array<InstalledAssetType['factory']> = [];

    try {
      for (const { type, token, extensions } of pending) {
        const factory = type.createFactory() as AssetFactory<unknown, unknown, unknown>;
        prepared.push({ installed: { type, token, factory }, extensions });

        if (!known.has(factory)) {
          known.add(factory);
          created.push(factory);
        }
      }
    } catch (error) {
      for (const factory of created.reverse()) {
        try {
          factory.destroy?.();
        } catch {
          // The creation failure is the error the caller needs; a factory that
          // also fails to tear down must not hide it or stop the rest.
        }
      }

      throw error;
    }

    return prepared;
  }

  /** The type installed under `token`, or `undefined`. @internal */
  public getInstalled(token: AssetConstructor): InstalledAssetType | undefined {
    return this._byToken.get(token);
  }

  /** Whether a type is installed under `token`. */
  public hasLoadable(token: AssetConstructor): boolean {
    return this._byToken.has(token);
  }

  /** Whether a type is installed under `name`. */
  public hasAssetType(name: string): boolean {
    return this._byId.has(name);
  }

  /** Whether an installed type claims `extension`. */
  public hasExtension(extension: string): boolean {
    return this._extensionTypes.has(normalizeExtension(extension));
  }

  /** The dispatch token a type name resolves to, or `undefined`. */
  public resolveTypeName(name: string): AssetConstructor | undefined {
    return this._byId.get(name)?.token;
  }

  /**
   * The installed type a descriptor's `type` names - an id, the class the type
   * produces, or an {@link AssetType} instance (matched by its id) - or
   * `undefined` when none is installed. An {@link AssetType} instance, an
   * {@link AssetType} class, or a class declaring a type as its static
   * `assetType` is installed on first use.
   * @internal
   */
  public _resolveReference(reference: unknown, source?: unknown): InstalledAssetType | undefined {
    if (typeof reference === 'string') {
      return this._byId.get(reference);
    }

    if (reference instanceof AssetType) {
      return this._installReferenced(reference);
    }

    if (typeof reference !== 'function') {
      return undefined;
    }

    if (_isAssetTypeClass(reference)) {
      return this._resolveTypeClass(reference);
    }

    const resource = reference as AssetConstructor;
    const installed = this._byToken.get(resource);
    const declared = ownAssetType(resource);
    const selected = typeof source === 'string' ? this._selectVariant(source) : undefined;

    if (installed === undefined) {
      return this._installReferenced(declared);
    }

    if (
      declared !== undefined &&
      !this._byId.has(declared.id) &&
      selected !== undefined &&
      (matches(declared, selected) || !matches(installed.type, selected))
    ) {
      this._installReferenced(declared);
    }

    const formats = this._shared.get(resource);

    if (formats === undefined) {
      return installed;
    }

    if (selected !== undefined) {
      const path = basenameOf(selected);

      for (let dot = path.indexOf('.'); dot >= 0; dot = path.indexOf('.', dot + 1)) {
        const suffix = path.slice(dot + 1);
        const override = this._extensionOverrides.get(suffix);
        const candidates = formats.filter(({ type }) =>
          override === undefined ? type.extensions.some(extension => normalizeExtension(extension) === suffix) : type.id === override,
        );

        if (candidates.length === 1) {
          return candidates[0];
        }

        if (candidates.length > 1) {
          break;
        }
      }
    }

    const ids = formats
      .map(format => format.type.id)
      .sort()
      .join(', ');

    throw new Error(
      `Asset type for ${this._describeType(resource)} is ambiguous (${ids}). Specify an asset type id or AssetType explicitly.`,
    );
  }

  /** Whether downloads can be shared by multiple formats for this class. @internal */
  public canShareDownload(resource: AssetConstructor): boolean {
    return this._shared.has(resource) || this._referenced.has(resource);
  }

  /** Preserve the original snapshot shape for classes with a single format. @internal */
  public inspectionType(token: AssetConstructor): { type: AssetConstructor; typeId?: string } {
    const type = this.classOf(token);

    return this._shared.has(type) ? { type, typeId: this._typeIdentity(token) } : { type };
  }

  /** Resource constructor exposed to observers, independent of which format was installed first. @internal */
  public classOf(token: AssetConstructor): AssetConstructor {
    return this._byToken.get(token)?.type._token ?? token;
  }

  /**
   * The type an {@link AssetType} class stands for on this application: the
   * type it installed before, else an instance installed now, subject to the
   * same id and override rules as an instance reference.
   */
  private _resolveTypeClass(type: new () => AnyAssetType): InstalledAssetType | undefined {
    const known = this._byTypeClass.get(type);

    if (known !== undefined) {
      return known;
    }

    const installed = this._installReferenced(_instantiateAssetType(type));

    if (installed !== undefined) {
      this._byTypeClass.set(type, installed);
    }

    return installed;
  }

  /**
   * The dispatch token a stamped handle names: for a handle carrying its type,
   * that type under the same override rules as a descriptor naming it;
   * otherwise the type installed with its `kind`.
   * @internal
   */
  public _resolveMeta(meta: AssetMeta): AssetConstructor | undefined {
    if (meta.byClass === true && meta.type?._token !== undefined) {
      return this._resolveReference(meta.type._token, meta.src)?.token;
    }

    return meta.type?.id === meta.kind ? this._installReferenced(meta.type)?.token : this.resolveTypeName(meta.kind);
  }

  /** What the type named `name` hands out as a catalog leaf, or `undefined` when no such type is installed. @internal */
  public leafFor(name: string): AssetLeaf<unknown> | undefined {
    return this._byId.get(name)?.type.leaf as AssetLeaf<unknown> | undefined;
  }

  /** The seamless adapter for `token`, or `undefined` when its type hands out something else. */
  public getSeamlessAdapter(token: AssetConstructor): SeamlessAdapter<unknown> | undefined {
    const leaf = this._byToken.get(token)?.type.leaf as AssetLeaf<unknown> | undefined;

    return typeof leaf === 'object' ? leaf : undefined;
  }

  /** Whether the type dispatching on `token` heals its handles in place. */
  public hasSeamlessAdapter(token: AssetConstructor): boolean {
    return typeof this._byToken.get(token)?.type.leaf === 'object';
  }

  /**
   * The identity a resource key names `token` by: the stable id of the type
   * installed under it.
   * @internal
   */
  public _typeIdentity(token: AssetConstructor): string {
    const installed = this._byToken.get(token);

    if (installed === undefined) {
      throw this._missingTypeError(token);
    }

    return installed.type.id;
  }

  /**
   * What the type contributes to a request's resource identity beyond
   * `type + locator`, or `undefined` when the source alone identifies it.
   *
   * The option bag is handed over untouched rather than merged into a flat
   * config: canonicalization runs on every request, so it must not walk (and
   * possibly trip over) properties no type declares as identity-relevant.
   * @internal
   */
  public _identityDiscriminator(token: AssetConstructor, source: string, options?: unknown): string | undefined {
    return this._byToken.get(token)?.type.resourceIdentity?.(request(source, options));
  }

  /**
   * What the type contributes to a request's SOURCE identity, or `undefined`
   * when the locator alone identifies the acquired data.
   * @internal
   */
  public _sourceDiscriminator(token: AssetConstructor, source: string, options?: unknown): string | undefined {
    return this._byToken.get(token)?.type.sourceIdentity?.(request(source, options));
  }

  /** @internal */
  public _persistedOptions(
    token: AssetConstructor,
    resource: object | undefined,
    options?: Readonly<Record<string, unknown>>,
    donor?: unknown,
  ): Readonly<Record<string, unknown>> | undefined {
    const type = this._byToken.get(token)?.type;

    return type?.persistedOptions === undefined ? options : type.persistedOptions(resource, options, donor);
  }

  /**
   * Resolves a whole path to the type that claims it, matching the basename's
   * dot-suffixes longest-first: `hero.aseprite.json` tries `aseprite.json`
   * before `json`. Query and fragment are ignored.
   * @internal
   */
  public _resolveTypeForPath(path: string): AssetTypeName | undefined {
    const parts = basenameOf(path).split('.');

    for (let i = 1; i < parts.length; i++) {
      const type = this.resolveExtensionType(parts.slice(i).join('.'));

      if (type !== undefined) {
        return type;
      }
    }

    return undefined;
  }

  /**
   * Registers an app-local suffix override, which outranks the type that
   * claimed the suffix by declaring it. Overriding a claimed suffix
   * (`registerType('json', 'ldtkMap')`) is the intended use, not a conflict.
   *
   * Idempotent for the same pair; a DIFFERENT override for one suffix throws,
   * because two competing app-wide answers for one suffix are ambiguous.
   */
  public registerType(extension: string, type: AssetTypeName): void {
    const key = normalizeExtension(extension);
    const existing = this._extensionOverrides.get(key);

    if (existing !== undefined && existing !== type) {
      throw new Error(
        `AssetTypeRegistry: extension ".${key}" is already registered to type "${existing}" on this ` +
          `app, cannot also register it as "${type}". Use { type, source } for a one-off exception ` +
          `instead of a second app-wide override.`,
      );
    }

    this._extensionOverrides.set(key, type);
  }

  /** The type a suffix resolves to on this application: the explicit override first, then the type that claimed it. */
  public resolveExtensionType(extension: string): AssetTypeName | undefined {
    const key = normalizeExtension(extension);

    return this._extensionOverrides.get(key) ?? this._extensionTypes.get(key);
  }

  /** @internal */
  public _describeType(token: AssetConstructor): string {
    return token.name.length > 0 ? token.name : '(anonymous type)';
  }

  /**
   * The standard "no type installed" error for `token`, shared by every
   * dispatch path that requires one.
   * @internal
   */
  public _missingTypeError(token: AssetConstructor): Error {
    return new Error(`No asset type is installed for ${this._describeType(token)}. Install it through an extension's "assets" list first.`);
  }

  /** Destroys every installed factory, then rethrows the first teardown failure, if any. */
  public destroy(): void {
    const factories = new Set([...this._byId.values()].map(installed => installed.factory));
    const errors: unknown[] = [];

    this._byId.clear();
    this._byToken.clear();
    this._shared.clear();
    this._referenced.clear();
    this._usedTokens.clear();
    this._extensionTypes.clear();
    this._extensionOverrides.clear();
    this._byTypeClass.clear();

    for (const factory of factories) {
      try {
        factory.destroy?.();
      } catch (error) {
        errors.push(error);
      }
    }

    if (errors.length > 0) {
      throw errors[0];
    }
  }
}

const basenameOf = (path: string): string => (path.split(/[?#]/, 1)[0]?.split('/').pop() ?? '').toLowerCase();

const matches = (type: AnyAssetType, source: string): boolean => {
  const name = basenameOf(source);

  return type.extensions.some(extension => name.endsWith(`.${normalizeExtension(extension)}`));
};

/**
 * The asset type a class declares as its OWN static `assetType`, provided that
 * type dispatches on the class itself. A subclass inheriting the static does
 * not thereby become a second token for its base's type.
 */
const ownAssetType = (ctor: AssetConstructor): AnyAssetType | undefined => {
  const type = Object.hasOwn(ctor, 'assetType') ? (ctor as { readonly assetType?: unknown }).assetType : undefined;

  return type instanceof AssetType && type._token === ctor ? type : undefined;
};

/** The shape an identity hook sees. Options are omitted entirely when the request carried none. */
const request = (source: string, options: unknown): AssetRequest<unknown> =>
  options === undefined || options === null ? { source } : { source, options };
