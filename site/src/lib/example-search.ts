import { buildGalleryExampleHref, getGalleryCategoryTitle } from './playground-gallery';

interface SearchExample {
  path: string;
  title: string;
  description: string;
  text: string;
}

export interface ExampleSearchHit {
  href: string;
  title: string;
  excerpt: string;
  group: string;
}

const catalogs = new Map<string, Promise<readonly SearchExample[] | null>>();

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];

const parseCatalog = (value: unknown): SearchExample[] | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }

  const examples: SearchExample[] = [];

  for (const [section, entries] of Object.entries(value)) {
    if (!Array.isArray(entries)) {
      return null;
    }

    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') {
        continue;
      }

      const { path, title, description, backend, level, tags, capabilities } = entry as Record<string, unknown>;

      if (
        typeof path !== 'string' ||
        !/^(?:[A-Za-z0-9_-]+\/)+[A-Za-z0-9_-]+\.js$/.test(path) ||
        typeof title !== 'string' ||
        typeof description !== 'string'
      ) {
        continue;
      }

      examples.push({
        path,
        title,
        description,
        text: [
          title,
          description,
          getGalleryCategoryTitle(section),
          typeof backend === 'string' ? backend : '',
          typeof level === 'string' ? level : '',
          ...strings(tags),
          ...strings(capabilities),
        ]
          .join(' ')
          .toLowerCase(),
      });
    }
  }

  return examples;
};

/** Search the deployed catalog lazily, without starting the Playground or loading its editor/runtime. */
export const searchExamples = async (baseUrl: string, locale: 'en' | 'de', query: string): Promise<ExampleSearchHit[] | null> => {
  let pending = catalogs.get(baseUrl);

  if (!pending) {
    pending = fetch(`${baseUrl}examples/examples.json`)
      .then(async response => (response.ok ? parseCatalog(await response.json()) : null))
      .catch(() => null);
    catalogs.set(baseUrl, pending);
  }

  const examples = await pending;

  if (!examples) {
    return null;
  }

  const normalized = query.trim().toLowerCase();
  const terms = normalized.split(/\s+/).filter(Boolean);

  if (terms.length === 0) {
    return [];
  }

  const rank = (example: SearchExample): number =>
    example.title.toLowerCase() === normalized ? 2 : Number(example.title.toLowerCase().startsWith(normalized));

  return examples
    .filter(example => terms.every(term => example.text.includes(term)))
    .sort((left, right) => rank(right) - rank(left) || left.title.localeCompare(right.title))
    .slice(0, 12)
    .map(example => ({
      href: buildGalleryExampleHref(example.path, 'current', locale, baseUrl),
      title: example.title,
      excerpt: example.description,
      group: example.path === 'debug-layer/asset-browser.js' ? 'Tool' : 'Example',
    }));
};
