import type { AssetConstructor } from './AssetConstructor';
import type { AssetTypeName } from './AssetDefinitions';
import { type AssetPackMountState, packAssetOptions, resolveMountedAsset } from './assetPackMounts';
import type { AssetTypeRegistry } from './AssetTypeRegistry';
import type { AssetVariant, AssetVariantSet } from './AssetVariantSet';
import { type CanonicalAsset, canonicalizeSource, resourceKey, sourceKey } from './canonicalKey';

/** Captured only for declared dependencies of a mounted acquisition. @internal */
export interface DependencySources {
  readonly variants: Pick<AssetVariantSet, 'resolve' | '_resolveCandidate'>;
  readonly mounts: Pick<AssetPackMountState, 'sources'>;
  has(source: string): boolean;
}

/** Retain only reachable providers. An overlay or variant edit cannot redirect an in-flight document. */
export const captureDependencySources = (
  asset: CanonicalAsset,
  variants: DependencySources['variants'],
  mounts: AssetPackMountState | undefined,
  derived: boolean,
): DependencySources | undefined => {
  if (!asset.pack || asset.packKey === undefined || !mounts) {
    return undefined;
  }

  const dependencies = asset.pack.entry(asset.packKey)?.dependencies;

  if (!dependencies || (!derived && dependencies.length === 0)) {
    return undefined;
  }

  const pending = [...dependencies];
  const bindings = new Map<string, AssetVariant | undefined>();
  const logical = (name: string): string => canonicalizeSource(asset.basePath ?? '', name).normalize('NFC');
  const sources: AssetPackMountState['sources'] = new Map();

  if (derived) {
    // A derived factory may await additional work before loading its own
    // document. The selected path must not be resolved a second time.
    bindings.set(logical(asset.source), undefined);
    sources.set(asset.locator.normalize('NFC'), { pack: asset.pack, key: asset.packKey });
  }

  while (pending.length > 0) {
    const name = pending.pop();

    if (name === undefined) {
      throw new TypeError('Expected a mounted dependency name.');
    }

    const id = logical(name);

    if (bindings.has(id)) {
      continue;
    }

    const variant = variants._resolveCandidate(name);
    const selected = variant?.source ?? name;
    bindings.set(id, variant);
    const locator = canonicalizeSource(asset.basePath ?? '', selected);
    const binding = resolveMountedAsset(mounts, locator, selected);

    if (binding) {
      sources.set(locator.normalize('NFC'), { pack: binding.pack, key: binding.key });

      for (const child of binding.pack.entry(binding.key)?.dependencies ?? []) {
        pending.push(child);
      }
    }
  }

  return {
    variants: {
      resolve: name => bindings.get(logical(name))?.source ?? name,
      _resolveCandidate: name => bindings.get(logical(name)),
    },
    mounts: { sources },
    has: name => bindings.has(logical(name)),
  };
};

/** Resolve the requested resource type from mounted metadata or the ordinary extension table. @internal */
export const resolveAssetPath = (
  registry: AssetTypeRegistry,
  variants: DependencySources['variants'],
  mounts: Pick<AssetPackMountState, 'sources'> | undefined,
  input: string,
  basePath: string,
): { type: AssetTypeName; source: string; ctor: AssetConstructor } => {
  const source = variants.resolve(input);
  const named = source === input ? `"${input}"` : `"${source}" (selected as a variant of "${input}")`;
  const mounted = mounts === undefined ? undefined : resolveMountedAsset(mounts, canonicalizeSource(basePath, source), source);
  const type = mounted?.pack.entry(mounted.key)?.type ?? registry._resolveTypeForPath(source);

  if (type === undefined) {
    throw new Error(
      `Loader: no installed asset type claims any extension of ${named}. Install a type that does, map the suffix with ` +
        `loader.registerType(extension, type), or name the type with a descriptor: { type, source: "${source}" }.`,
    );
  }

  const ctor = registry.resolveTypeName(type);

  if (ctor === undefined) {
    throw new Error(`Loader: no asset type "${type}" is installed on this application (inferred from ${named}).`);
  }

  return { type, source, ctor };
};

/** Resolve logical identity before acquisition, binding a physical provider without keying on it. @internal */
export const canonicalizeAssetRequest = (
  registry: AssetTypeRegistry,
  variants: DependencySources['variants'],
  mounts: Pick<AssetPackMountState, 'sources'> | undefined,
  type: AssetConstructor,
  source: string,
  options: unknown,
  basePath: string,
): CanonicalAsset => {
  // Source variants retain the established source-identity contract. Cooking
  // changes only the bound representation, never the selected logical source.
  const variant = variants._resolveCandidate(source);
  const selected = variant?.source ?? source;
  let locator = canonicalizeSource(basePath, selected);
  const mounted = resolveMountedAsset(mounts, locator, selected);
  const representation = mounted?.pack.entry(mounted.key);

  if (mounted !== undefined) {
    if (representation === undefined) {
      throw new Error(`The mounted pack no longer provides "${mounted.key}".`);
    }

    locator = locator.normalize('NFC');

    if (representation.type === registry._typeIdentity(type)) {
      options = packAssetOptions(representation.options, options);
    }
  }

  // A resource discriminator never participates in SourceKey: independent
  // views of the same source must still share its acquisition identity.
  const acquired = sourceKey(locator, registry._sourceDiscriminator(type, selected, options));

  return {
    key: resourceKey(registry._typeIdentity(type), acquired, registry._identityDiscriminator(type, selected, options)),
    sourceKey: acquired,
    locator,
    type,
    source: selected,
    basePath,
    requested: source,
    ...(variant?.resolution !== undefined && { variantResolution: variant.resolution }),
    ...(options !== undefined && { options }),
    ...(mounted !== undefined &&
      representation !== undefined && { pack: mounted.pack, packKey: mounted.key, format: representation.format }),
  };
};

/** Implicit web-font family is a fallback; a cooked declaration can name the intended family. @internal */
export const bareAssetPathOptions = (
  mounts: Pick<AssetPackMountState, 'sources'> | undefined,
  type: string,
  source: string,
  basePath: string,
): unknown => {
  if (type !== 'font') {
    return undefined;
  }

  const mounted = mounts === undefined ? undefined : resolveMountedAsset(mounts, canonicalizeSource(basePath, source), source);
  const defaults = mounted?.pack.entry(mounted.key)?.options;

  if (defaults !== null && typeof defaults === 'object' && Object.hasOwn(defaults, 'family')) {
    return undefined;
  }

  return { family: (source.split('/').pop()?.split(/[?#]/)[0] ?? '').replace(/\.[^.]+$/, '') };
};
