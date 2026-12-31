import type { AssetFactoryContext } from '#assets/AssetFactory';
import type { Texture } from '#rendering/texture/Texture';

import type { EffectResource } from './effectDefinition';

const origin = 'https://exojs.invalid/';

/** Resolve dependency source identity before the native loader applies its base path. */
export const resolveEffectResource = (reference: string, source: string): string => {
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

/** Native dependency scope retains textures; the effect definition only borrows them. */
export const loadEffectTextures = async (
  resources: Readonly<Record<string, EffectResource>>,
  context: AssetFactoryContext,
): Promise<ReadonlyMap<string, Texture>> => {
  const entries = await Promise.all(
    Object.entries(resources).flatMap(([name, resource]) =>
      resource.type === 'texture'
        ? [
            context.dependencies
              .load({ type: 'texture', source: resolveEffectResource(resource.source, context.source) })
              .then((texture: Texture) => [name, texture] as const),
          ]
        : [],
    ),
  );

  return new Map(entries);
};
