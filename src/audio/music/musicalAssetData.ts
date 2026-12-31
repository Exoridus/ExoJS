import { MusicalAssetError } from './MusicalAssetError';

export const musicalRecord = (value: unknown, source: string, label: string): Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new MusicalAssetError(source, `${label} must be an object.`);
  }

  return value as Record<string, unknown>;
};

export const musicalDocument = (value: unknown, source: string, format: string): Record<string, unknown> => {
  const document = musicalRecord(value, source, 'document');

  if (document.format !== format || document.version !== 1) {
    throw new MusicalAssetError(source, `expected ${format} version 1.`);
  }

  return document;
};

export const musicalArray = (value: unknown, source: string, label: string, maximum = 4096): readonly unknown[] => {
  if (!Array.isArray(value) || value.length > maximum) {
    throw new MusicalAssetError(source, `${label} must be an array of at most ${maximum} items.`);
  }

  return value;
};

export const musicalPath = (value: unknown, source: string): string => {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > 4096) {
    throw new MusicalAssetError(source, 'sample and resource paths must be nonempty strings of at most 4096 characters.');
  }

  for (const character of value) {
    if (character.charCodeAt(0) < 32) {
      throw new MusicalAssetError(source, 'resource paths cannot contain control characters.');
    }
  }

  return value.replaceAll('\\', '/');
};

/** Resolve against the authored locator; the Loader applies its base path exactly once. */
export const resolveMusicalPath = (reference: string, source: string): string => {
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/|\/)/i.test(reference)) {
    return reference;
  }

  if (/^[a-z][a-z\d+.-]*:/i.test(source)) {
    return new URL(reference, source).href;
  }

  if (source.startsWith('//')) {
    return new URL(reference, `https:${source}`).href.slice('https:'.length);
  }

  const origin = 'https://exojs.invalid/';
  const resolved = new URL(reference, origin + source.replace(/^\/+/, '')).href.slice(origin.length);

  return source.startsWith('/') ? `/${resolved}` : resolved;
};

/** Reject misspellings instead of silently publishing an instrument that sounds different. */
export const musicalKeys = (data: Record<string, unknown>, keys: readonly string[], source: string, label: string): void => {
  for (const key of Object.keys(data)) {
    if (!keys.includes(key)) {
      throw new MusicalAssetError(source, `${label} contains unsupported field ${key}.`);
    }
  }
};

export const musicalNumbers = (data: Record<string, unknown>, keys: readonly string[], source: string, label: string): void => {
  for (const key of keys) {
    const value = data[key];

    if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value))) {
      throw new MusicalAssetError(source, `${label}.${key} must be a finite number.`);
    }
  }
};
