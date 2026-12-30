import type * as Monaco from 'monaco-editor';

import type { ContentManifest } from '../../../packages/exojs-assets/src/content';
import type { PlaygroundProject } from './project-types';
import { buildPublicUrl } from './url-builder';

export interface AssetSuggestion {
  key: string;
  path: string;
  type: string;
  category: string;
  bytes: number;
  source?: string;
  title?: string;
  description?: string;
  preview?: string;
  format?: string;
  credit?: string;
  properties?: string;
  blob?: Blob;
  local: boolean;
}

// The preview, asset suggestions and standalone exports must agree on each model URL.
export const catalogResolver = async (): Promise<(path: string) => string> => {
  const url = buildPublicUrl('vendor/exojs-assets/esm/assetUrl.js');

  if (new URL(url).origin !== location.origin) {
    throw new Error('Expected a local catalog resolver');
  }

  return (await import(/* @vite-ignore */ url)).assetUrl;
};

const safePath = (path: string): boolean =>
  /^(?:[\w.-]+\/)*[\w.-]+$/.test(path) && !path.split('/').some(part => part === '.' || part === '..');

let manifestRequest: Promise<ContentManifest> | undefined;

export const loadContentManifest = (): Promise<ContentManifest> => {
  manifestRequest ??= fetch(buildPublicUrl('vendor/exojs-assets/manifest.json'))
    .then(async response => {
      if (!response.ok) {
        throw new Error(`The asset catalog could not be loaded (${response.status}).`);
      }

      const manifest = (await response.json()) as ContentManifest;

      if (
        manifest.schemaVersion !== 2 ||
        !Array.isArray(manifest.entries) ||
        !Array.isArray(manifest.files) ||
        manifest.entries.length > 2000 ||
        !manifest.files.every(file => safePath(file.path))
      ) {
        throw new Error('The asset catalog has an unsupported format.');
      }

      return manifest;
    })
    .catch(error => {
      manifestRequest = undefined;

      throw error;
    });

  return manifestRequest;
};

/** Media is fetched only when the editor displays an available preview. */
export const loadAssetSuggestions = async (): Promise<AssetSuggestion[]> => {
  const [{ entries, provenance }, assetUrl] = await Promise.all([loadContentManifest(), catalogResolver()]);

  return entries
    .filter(entry => safePath(entry.path))
    .map(entry => {
      const { media } = entry;
      const width = media?.width ?? media?.video?.width;
      const height = media?.height ?? media?.video?.height;
      const properties = [
        width && height ? `${width} × ${height}` : undefined,
        media?.durationSeconds === undefined ? undefined : `${media.durationSeconds.toFixed(2)} s`,
        media?.video?.codec,
      ]
        .filter(Boolean)
        .join(' · ');
      const credit = provenance[entry.provenance];
      const preview = entry.preview ?? (entry.bytes <= 32_768 && assetMediaKind(entry.path) === 'image' ? entry.path : undefined);

      return {
        ...entry,
        source: assetUrl(entry.path),
        preview: preview && safePath(preview) ? assetUrl(preview) : undefined,
        properties: properties === '' ? undefined : properties,
        credit: credit && `${credit.author} · ${credit.license}`,
        local: false,
      };
    });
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
  if (/\.(png|jpe?g|gif|webp|avif|jxl|svg)$/i.test(path)) {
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

  for (const match of source.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"]@codexo\/exojs-assets['"]/g)) {
    const asset = /(?:^|,)\s*assets(?:\s+as\s+([\w$]+))?\s*(?:,|$)/.exec(match[1]);

    if (asset) {
      aliases.add(asset[1] ?? 'assets');
    }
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
  let alias = aliases[0] ?? 'assets';

  if (!aliases.length) {
    let suffix = 0;

    while (new RegExp(`\\b${alias}\\b`).test(source)) {
      alias = `assetLibrary${suffix++ || ''}`;
    }
  }

  const reference = localAssetReference(asset.path, sourcePath);
  let text = asset.local ? `new URL(${JSON.stringify(reference)}, import.meta.url).href` : `${alias}.${asset.category}.${asset.key}`;
  const prefix = source.slice(source.lastIndexOf('\n', start - 1) + 1, start);
  const quoted = assetStringContext(prefix);
  const typed = /([\w$]+)\.(?:([\w$]+)\.)?([\w$]*)$/.exec(prefix);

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
    text = asset.local ? JSON.stringify(reference) : `${alias}.${asset.category}.${asset.key}`;

    if (!asset.local && jsxAttribute) {
      text = `{${text}}`;
    }
  } else if (!asset.local && typed && aliases.includes(typed[1])) {
    start -= typed[3].length + (typed[2] ? typed[2].length + 1 : 0);
    text = `${asset.category}.${asset.key}`;
  }

  const importText =
    !asset.local && !aliases.length
      ? `import { assets${alias === 'assets' ? '' : ` as ${alias}`} } from '@codexo/exojs-assets';\n`
      : undefined;

  return { start, end, text, importText };
};

const documentation = (entry: AssetSuggestion): Monaco.IMarkdownString => ({
  value: [
    `**${entry.title ?? entry.key}**`,
    [entry.category, entry.format, entry.properties, `${(entry.bytes / 1024).toFixed(1)} KB`].filter(Boolean).join(' · '),
    entry.description,
    `\`${entry.path}\``,
    entry.credit,
    entry.preview ? `![${entry.title ?? entry.key}](${entry.preview}|width=110)` : undefined,
  ]
    .filter(Boolean)
    .join('\n\n'),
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
    triggerCharacters: ['/', '"', "'"],
    provideCompletionItems(model, position) {
      if (model !== editor.getModel()) {
        return { suggestions: [] };
      }

      const before = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
      const quoted = assetStringContext(before);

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
    provideHover(model, position) {
      if (model !== editor.getModel()) {
        return null;
      }

      const word = model.getWordAtPosition(position);

      if (!word) {
        return null;
      }

      const prefix = model.getLineContent(position.lineNumber).slice(0, word.startColumn - 1);
      const reference = /([\w$]+)\.([\w$]+)\.$/.exec(prefix);

      if (!reference || !assetCatalogAliases(model.getValue()).includes(reference[1])) {
        return null;
      }

      const entry = getCatalog().find(item => item.category === reference[2] && item.key === word.word);

      return entry
        ? {
            range: new api.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn),
            contents: [documentation(entry)],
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
