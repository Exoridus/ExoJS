import type * as Monaco from 'monaco-editor';

import type { PlaygroundProject } from './project-types';
import { buildPublicUrl } from './url-builder';

export interface AssetSuggestion {
  key: string;
  path: string;
  type: string;
  category: string;
  bytes: number;
  source?: string;
  blob?: Blob;
  local: boolean;
}

let catalogRequest: Promise<readonly AssetSuggestion[]> | undefined;

/** A single small manifest is shared; media is fetched only for an inspected asset. */
export const loadAssetSuggestions = (): Promise<readonly AssetSuggestion[]> => {
  catalogRequest ??= fetch(buildPublicUrl('vendor/exojs-demo-assets/manifest.json'))
    .then(async response => {
      if (!response.ok) {
        throw new Error(`The demo asset catalog could not be loaded (${response.status}).`);
      }

      const value = (await response.json()) as { entries?: unknown[] };

      if (!Array.isArray(value.entries) || value.entries.length > 2000) {
        throw new Error('The demo asset catalog has an unsupported format.');
      }

      return value.entries
        .filter((entry): entry is { key: string; path: string; type: string; category: string; bytes: number; profile: string } => {
          if (!entry || typeof entry !== 'object') {
            return false;
          }

          const item = entry as Record<string, unknown>;

          return (
            item.profile === 'standard' &&
            typeof item.key === 'string' &&
            /^[a-zA-Z_$][\w$]*$/.test(item.key) &&
            typeof item.path === 'string' &&
            /^[\w./-]+$/.test(item.path) &&
            !item.path.split('/').includes('..') &&
            typeof item.type === 'string' &&
            typeof item.category === 'string' &&
            typeof item.bytes === 'number'
          );
        })
        .map(entry => ({ ...entry, local: false, source: buildPublicUrl(`vendor/exojs-demo-assets/media/${entry.path}`) }));
    })
    .catch(error => {
      catalogRequest = undefined;

      throw error;
    });

  return catalogRequest;
};

export const localAssetSuggestions = (project: PlaygroundProject): AssetSuggestion[] =>
  Object.entries(project.files)
    .filter((entry): entry is [string, { kind: 'asset'; blob: Blob }] => entry[1].kind === 'asset')
    .map(([path, file]) => ({
      key: path,
      path,
      type: assetMediaKind(path),
      category: 'Local files',
      bytes: file.blob.size,
      blob: file.blob,
      local: true,
    }));

export const assetMediaKind = (path: string): 'image' | 'audio' | 'video' | 'file' => {
  if (/\.(png|jpe?g|gif|webp|avif|svg)$/i.test(path)) {
    return 'image';
  }

  if (/\.(wav|ogg|mp3|m4a|flac|aac)$/i.test(path)) {
    return 'audio';
  }

  if (/\.(mp4|webm)$/i.test(path)) {
    return 'video';
  }

  return 'file';
};

/** Only recognize catalog identifiers the author has actually imported or created. */
export const assetCatalogAliases = (source: string): string[] => {
  const aliases = new Set<string>();

  for (const match of source.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"]@codexo\/exojs-demo-assets(?:\/standard)?['"]/g)) {
    const asset = /(?:^|,)\s*demoAssets(?:\s+as\s+([\w$]+))?\s*(?:,|$)/.exec(match[1]);

    if (asset) {
      aliases.add(asset[1] ?? 'demoAssets');
    }
  }

  for (const match of source.matchAll(/\b(?:const|let)\s+([\w$]+)\s*=\s*createDemoAssets\s*\(/g)) {
    aliases.add(match[1]);
  }

  return [...aliases];
};

export const suggestedAssetType = (prefix: string): 'image' | 'audio' | 'video' | null => {
  const context = prefix.slice(-180);

  if (/\b(?:video|VideoTexture)\b[^;\n]*$/i.test(context)) {
    return 'video';
  }

  if (/\b(?:sound|music|audio|Sound|AudioStream)\b[^;\n]*$/i.test(context)) {
    return 'audio';
  }

  if (/\b(?:texture|image|Sprite|Texture)\b[^;\n]*$/i.test(context)) {
    return 'image';
  }

  return null;
};

export const localAssetReference = (path: string, sourcePath: string): string => {
  if (path.startsWith('public/')) {
    return `/${path.slice(7)}`;
  }

  const base = sourcePath.split('/').slice(0, -1);
  const target = path.split('/');

  while (base.length && target.length && base[0] === target[0]) {
    base.shift();
    target.shift();
  }

  return `${base.length ? '../'.repeat(base.length) : './'}${target.join('/')}`;
};

/** Escape a path for an existing source string without changing its delimiter. */
export const escapeAssetPath = (path: string, quote: string): string =>
  JSON.stringify(path)
    .slice(1, -1)
    .replaceAll("'", quote === "'" ? "\\'" : "'");

/** Find the still-open path string on the current line, respecting escapes and its actual delimiter. */
export const assetStringContext = (prefix: string): { quote: string; opening: number } | null => {
  let quote = '';
  let opening = -1;
  let blockComment = false;

  for (let index = 0; index < prefix.length; index++) {
    const character = prefix[index];

    if (blockComment) {
      if (character === '*' && prefix[index + 1] === '/') {
        blockComment = false;
        index++;
      }
    } else if (quote) {
      if (character === '\\') {
        index++;
      } else if (character === quote) {
        quote = '';
      }
    } else if (character === '/' && prefix[index + 1] === '/') {
      break;
    } else if (character === '/' && prefix[index + 1] === '*') {
      blockComment = true;
      index++;
    } else if (character === "'" || character === '"' || character === '`') {
      quote = character;
      opening = index;
    }
  }

  return quote === "'" || quote === '"' ? { quote, opening } : null;
};

/** Plan an edit in source offsets so quoted paths become expressions, not expression-shaped strings. */
export const assetReferenceInsertion = (
  source: string,
  start: number,
  end: number,
  sourcePath: string,
  asset: AssetSuggestion,
): { start: number; end: number; text: string; importText?: string } => {
  const aliases = assetCatalogAliases(source);
  let alias = aliases[0] ?? 'demoAssets';

  if (!aliases.length) {
    let suffix = 0;

    while (new RegExp(`\\b${alias}\\b`).test(source)) {
      alias = `demoAssetCatalog${suffix++ || ''}`;
    }
  }

  const reference = localAssetReference(asset.path, sourcePath);
  let text = asset.local ? `new URL(${JSON.stringify(reference)}, import.meta.url).href` : `${alias}.${asset.key}`;
  const prefix = source.slice(source.lastIndexOf('\n', start - 1) + 1, start);
  const quoted = assetStringContext(prefix);
  const typed = /([\w$]+)\.([\w$]*)$/.exec(prefix);

  if (quoted && !source.slice(start, end).includes('\n')) {
    const { quote } = quoted;
    const opening = start - prefix.length + quoted.opening;
    let closing = end;

    while (closing < source.length && source[closing] !== '\n' && source[closing] !== quote) {
      closing += source[closing] === '\\' ? 2 : 1;
    }

    const before = source.slice(0, opening).replaceAll('=>', '');

    if (!asset.local && /(?:\bfrom|\bimport(?:\s*\()?)\s*$/.test(before)) {
      throw new Error('Catalog entries are values. Insert one into an expression, or choose a local file for this import.');
    }

    const jsxAttribute =
      /\.[jt]sx$/.test(sourcePath) && /[\w:-]+\s*=\s*$/.test(before) && before.lastIndexOf('<') > before.lastIndexOf('>');
    start = opening;
    end = source[closing] === quote ? closing + 1 : end;
    text = asset.local ? JSON.stringify(reference) : `${alias}.${asset.key}`;

    if (!asset.local && jsxAttribute) {
      text = `{${text}}`;
    }
  } else if (!asset.local && typed && aliases.includes(typed[1])) {
    start -= typed[2].length;
    text = asset.key;
  }

  const importText =
    !asset.local && !aliases.length
      ? `import { demoAssets${alias === 'demoAssets' ? '' : ` as ${alias}`} } from '@codexo/exojs-demo-assets';\n`
      : undefined;

  return { start, end, text, importText };
};

const imageMetadata = new Map<string, Promise<string>>();
let pendingImages = 0;

const imageDimensions = (entry: AssetSuggestion): Promise<string> => {
  if (!entry.source || assetMediaKind(entry.path) !== 'image' || typeof Image === 'undefined') {
    return Promise.resolve('');
  }

  const existing = imageMetadata.get(entry.source);

  if (existing) {
    return existing;
  }

  if (pendingImages >= 2) {
    return Promise.resolve('');
  }

  while (imageMetadata.size >= 64) {
    imageMetadata.delete(imageMetadata.keys().next().value!);
  }

  pendingImages++;
  const request = new Promise<string>(resolve => {
    const picture = new Image();

    const finish = (value: string): void => {
      clearTimeout(deadline);
      picture.onload = null;
      picture.onerror = null;
      pendingImages--;
      resolve(value);
    };

    const deadline = setTimeout(() => {
      picture.removeAttribute('src');
      finish('');
    }, 8000);
    picture.onload = () => finish(`${picture.naturalWidth} × ${picture.naturalHeight}`);
    picture.onerror = () => finish('');
    picture.src = entry.source!;
  });
  imageMetadata.set(entry.source, request);

  return request;
};

const documentation = (entry: AssetSuggestion, dimensions = ''): Monaco.IMarkdownString => ({
  value: `**${entry.key}** · ${entry.type} · ${(entry.bytes / 1024).toFixed(1)} KB${dimensions ? ` · ${dimensions}` : ''}\n\n\`${entry.path}\`${entry.source && assetMediaKind(entry.path) === 'image' ? `\n\n![${entry.key}](${entry.source}|width=180)` : ''}\n\nUse the asset picker for explicit media playback.`,
  isTrusted: false,
  supportHtml: false,
});

/** Uses only Monaco's documented completion and hover APIs; no suggestion widget DOM access. */
export const installAssetIntelligence = (
  api: typeof Monaco,
  editor: Monaco.editor.IStandaloneCodeEditor,
  getProject: () => PlaygroundProject,
  getCatalog: () => readonly AssetSuggestion[],
): Monaco.IDisposable => {
  const provider: Monaco.languages.CompletionItemProvider = {
    triggerCharacters: ['.', '/', '"', "'"],
    async resolveCompletionItem(item, token) {
      const label = typeof item.label === 'string' ? item.label : item.label.label;
      const entry = getCatalog().find(candidate => candidate.key === label);

      if (!entry) {
        return item;
      }

      const dimensions = await imageDimensions(entry);

      return token.isCancellationRequested ? item : { ...item, documentation: documentation(entry, dimensions) };
    },
    provideCompletionItems(model, position) {
      if (model !== editor.getModel()) {
        return { suggestions: [] };
      }

      const source = model.getValue();
      const before = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
      const aliases = assetCatalogAliases(source);
      const typed = /([\w$]+)\.([\w$]*)$/.exec(before);
      const quoted = assetStringContext(before);
      const word = model.getWordUntilPosition(position);
      const range = new api.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);

      if (typed && aliases.includes(typed[1])) {
        const kind = suggestedAssetType(before.slice(0, -typed[0].length));

        return {
          suggestions: getCatalog()
            .filter(entry => !kind || assetMediaKind(entry.path) === kind)
            .map(entry => ({
              label: entry.key,
              kind: api.languages.CompletionItemKind.Field,
              insertText: entry.key,
              range,
              detail: `${entry.type} · ${entry.category}`,
              documentation: documentation(entry),
            })),
        };
      }

      if (quoted && /(?:new URL\(|(?:src|source|url)\s*:|\b(?:import|from)\s*)[^\n]*['"][^'"]*$/.test(before)) {
        const project = getProject();
        const path = model.uri.path.split('/').slice(4).join('/') || project.activeFile;

        return {
          suggestions: localAssetSuggestions(project).map(entry => {
            const insertText = localAssetReference(entry.path, path);

            return {
              label: insertText,
              kind: api.languages.CompletionItemKind.File,
              insertText: escapeAssetPath(insertText, quoted.quote),
              range: new api.Range(position.lineNumber, quoted.opening + 2, position.lineNumber, position.column),
              detail: `Local ${entry.type} · ${(entry.bytes / 1024).toFixed(1)} KB`,
            };
          }),
        };
      }

      return { suggestions: [] };
    },
  };
  const hover: Monaco.languages.HoverProvider = {
    async provideHover(model, position, token) {
      if (model !== editor.getModel()) {
        return null;
      }

      const word = model.getWordAtPosition(position);

      if (!word) {
        return null;
      }

      const prefix = model.getLineContent(position.lineNumber).slice(0, word.startColumn - 1);
      const alias = /([\w$]+)\.$/.exec(prefix)?.[1];

      if (!alias || !assetCatalogAliases(model.getValue()).includes(alias)) {
        return null;
      }

      const entry = getCatalog().find(item => item.key === word.word);
      const dimensions = entry ? await imageDimensions(entry) : '';

      if (token.isCancellationRequested) {
        return null;
      }

      return entry
        ? {
            range: new api.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn),
            contents: [documentation(entry, dimensions)],
          }
        : null;
    },
  };
  const registrations = ['typescript', 'javascript'].flatMap(language => [
    api.languages.registerCompletionItemProvider(language, provider),
    api.languages.registerHoverProvider(language, hover),
  ]);

  return { dispose: () => registrations.forEach(registration => registration.dispose()) };
};
