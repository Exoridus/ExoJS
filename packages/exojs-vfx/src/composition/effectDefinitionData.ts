import type { EffectResource } from './EffectDefinition';
import { EffectFormatError } from './EffectFormatError';

/** Definitions own recursively immutable author data; playback borrows live resources separately. */
export const freezeEffectDocument = (value: object): void => {
  for (const child of Object.values(value) as unknown[]) {
    if (typeof child === 'object' && child !== null && !Object.isFrozen(child)) {
      freezeEffectDocument(child);
    }
  }

  Object.freeze(value);
};

/** The supplied objects for exactly the document's declared external resources. */
export const borrowedEffectResources = (
  definitions: Readonly<Record<string, EffectResource>>,
  supplied: Readonly<Record<string, object>> = {},
): Map<string, object> => {
  const resources = new Map(Object.entries(supplied));
  const declared = Object.entries(definitions).filter(([, resource]) => resource.type === 'external');

  if (declared.length !== resources.size || declared.some(([name]) => !(resources.get(name) instanceof Object))) {
    throw new EffectFormatError('resources', 'supply exactly the declared external resources');
  }

  return resources;
};
