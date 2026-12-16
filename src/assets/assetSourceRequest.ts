import type { AssetConstructor } from './AssetConstructor';
import type { AssetTypeName } from './AssetDefinitions';
import { type AssetPackMountState, packAssetOptions, resolveMountedAsset } from './assetPackMounts';
import type { AssetTypeRegistry } from './AssetTypeRegistry';
import type { AssetVariantSet } from './AssetVariantSet';
import { type CanonicalAsset, canonicalizeSource, resourceKey, sourceKey } from './canonicalKey';

/** Resolve the requested resource type from mounted metadata or the ordinary extension table. @internal */
export const resolveAssetPath = (
  registry: AssetTypeRegistry,
  variants: AssetVariantSet,
  mounts: AssetPackMountState | undefined,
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
  variants: AssetVariantSet,
  mounts: AssetPackMountState | undefined,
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
export const bareAssetPathOptions = (mounts: AssetPackMountState | undefined, type: string, source: string, basePath: string): unknown => {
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
