const COMMIT = '__EXOJS_PREVIEW_COMMIT__';
const SHORT_COMMIT = '__EXOJS_PREVIEW_SHORT_COMMIT__';
const BASE = '__EXOJS_PREVIEW_BASE__';
const PULL_LABEL = '__EXOJS_PREVIEW_PULL_LABEL__';
const PULL_URL = '__EXOJS_PREVIEW_PULL_URL__';
const ASSET = '__EXOJS_PREVIEW_ASSET__';
const ISLAND = '__EXOJS_PREVIEW_ISLAND__';
const assetPath = /_astro\/[\w.-]+/g;
const assetToken = /__EXOJS_PREVIEW_ASSET__([\w.-]+)~/g;
const islandToken = /__EXOJS_PREVIEW_ISLAND__(\d+)~/g;

/** Match only unique entry names. Multiple chunks with the same name keep their original paths. */
export const previewAssetNames = (paths: Iterable<string>): Record<string, string> => {
  const named = new Map<string, string | null>();

  for (const path of paths) {
    const match = /^_astro\/([\w.-]+)\.[\w-]{8}\.([a-z0-9]+)$/.exec(path);

    if (!match) {
      continue;
    }

    const name = `${match[1]}.${match[2]}`;
    named.set(name, named.has(name) ? null : path);
  }

  return Object.fromEntries([...named].filter((entry): entry is [string, string] => entry[1] !== null));
};

const identifiers = (commit: string, base: string): Array<[string, string]> => {
  const pr = base.split('/')[3];

  return [
    [COMMIT, commit],
    [SHORT_COMMIT, commit.slice(0, 12)],
    [BASE, base],
    [PULL_LABEL, `PR #${pr}`],
    [PULL_URL, `https://github.com/Exoridus/ExoJS/pull/${pr}`],
  ];
};

/** Rendered preview pages differ by deployment identity even when their content is unchanged. */
export const previewHtmlTemplate = (
  html: string,
  commit: string,
  base: string,
  names: ReadonlyMap<string, string>,
  islands: string[],
): string => {
  const values = identifiers(commit, base);

  if (html.includes(ASSET) || html.includes(ISLAND) || values.some(([token]) => html.includes(token))) {
    throw new Error('Artifact contains a reserved preview placeholder');
  }

  const template = values.reduce((result, [token, value]) => result.replaceAll(value, token), html);

  return template
    .replace(assetPath, path => (names.has(path) ? `${ASSET}${names.get(path)}~` : path))
    .replace(/<astro-island uid="([\w-]+)"/g, (_tag, uid: string) => {
      const index = islands.push(uid) - 1;

      return `<astro-island uid="${ISLAND}${index}~"`;
    });
};

export const restorePreviewHtml = (
  html: string,
  commit: string,
  base: string,
  assets: Readonly<Record<string, string>> = {},
  islands: readonly string[] = [],
): string => {
  const restored = identifiers(commit, base).reduce((result, [token, value]) => result.replaceAll(token, value), html);

  return restored
    .replace(assetToken, (_token, name: string) => {
      if (!Object.hasOwn(assets, name)) {
        throw new Error('Preview asset is missing from its application manifest');
      }

      return assets[name];
    })
    .replace(islandToken, (_token, index: string) => {
      const uid = islands[Number(index)];

      if (!uid) {
        throw new Error('Preview island is missing from its application manifest');
      }

      return uid;
    });
};
