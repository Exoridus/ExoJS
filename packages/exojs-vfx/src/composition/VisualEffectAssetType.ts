import { type AssetFactory, type AssetSourceCodec, AssetType, jsonSourceCodec, type Texture } from '@codexo/exojs';

import { visualEffectFormat } from '#formats/visualEffectFormat';

import type { VisualEffectDocument } from './EffectDefinition';
import type { AnyEffectLayerType } from './EffectLayerType';
import { effectRecord, normalizeEffectDocument } from './effectValidation';
import { VisualEffect } from './VisualEffect';

const origin = 'https://exojs.invalid/';

/** Resolve dependency source identity before the native loader applies its base path. */
const resolveResource = (reference: string, source: string): string => {
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/|\/)/i.test(reference)) {
    return reference;
  }

  if (/^[a-z][a-z\d+.-]*:/i.test(source)) {
    return new URL(reference, source).href;
  }

  const relative = new URL(reference, origin + source.replace(/^\/+/, '')).href.slice(origin.length);

  if (source.startsWith('//')) {
    return `//${relative}`;
  }

  return source.startsWith('/') ? `/${relative}` : relative;
};

/**
 * Converts a parsed document whose `version` is missing or unknown into version 1 or 2 data. The
 * result is validated like any other document; the loader then records the original version as
 * `metadata.migratedFrom`. Version 1 documents migrate to version 2 without a hook.
 */
export type VisualEffectMigration = (document: Readonly<Record<string, unknown>>) => unknown;

/** Loader options for {@link VisualEffectAssetType}. */
export interface VisualEffectAssetTypeOptions {
  /** Without a migration, documents of any version other than 1 or 2 fail to load. */
  readonly migrate?: VisualEffectMigration;
}

const decodeDocument = (data: unknown, migrate: VisualEffectMigration | undefined): VisualEffectDocument => {
  const version = (data as { version?: unknown } | null)?.version;

  if (migrate === undefined || version === 1 || version === 2) {
    return normalizeEffectDocument(data);
  }

  const migrated = normalizeEffectDocument(migrate(effectRecord(data, '$')));

  return normalizeEffectDocument({
    ...migrated,
    metadata: { ...migrated.metadata, migratedFrom: typeof version === 'number' ? String(version) : 'unversioned' },
  });
};

/** Native loader binding. Configure custom types and migrations per loader, without a process-global registry. */
export class VisualEffectAssetType extends AssetType<VisualEffectDocument, VisualEffect, undefined, string> {
  public readonly id = visualEffectFormat.id;
  public override readonly extensions = visualEffectFormat.extensions;
  public override readonly _token = VisualEffect;
  public override readonly codec: AssetSourceCodec<VisualEffectDocument, string> = {
    fromResponse: (response, context) => jsonSourceCodec.fromResponse(response, context),
    fromBytes: bytes => Promise.resolve(new TextDecoder().decode(bytes)),
    decode: stored => Promise.resolve(decodeDocument(JSON.parse(stored), this._migrate)),
  };

  private readonly _migrate: VisualEffectMigration | undefined;

  public constructor(
    private readonly _layerTypes: readonly AnyEffectLayerType[] = [],
    options: VisualEffectAssetTypeOptions = {},
  ) {
    super();
    this._migrate = options.migrate;
  }

  public createFactory(): AssetFactory<VisualEffectDocument, VisualEffect> {
    const layerTypes = [...this._layerTypes];

    return {
      async create(document, context) {
        const entries = await Promise.all(
          Object.entries(document.resources).flatMap(([name, resource]) =>
            resource.type === 'texture'
              ? [
                  context.dependencies
                    .load({ type: 'texture', source: resolveResource(resource.source, context.source) })
                    .then((texture: Texture) => [name, texture] as const),
                ]
              : [],
          ),
        );

        return VisualEffect.fromJSON(document, { textures: new Map(entries), layerTypes });
      },
    };
  }
}
