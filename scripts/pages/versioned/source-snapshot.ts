import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { extractSnippetRegionFromText } from '../../../site/src/lib/source-snippets.ts';
import {
  isResourcePath,
  type ResourceKind,
  type ResourceRef,
  type VersionEntry,
  type VersionSearchRecord,
} from '../../../site/src/lib/version-content.ts';
import { ContentStore, jsonBytes } from './store.ts';

const walk = (root: string): string[] => {
  if (!existsSync(root)) {
    return [];
  }

  const stat = lstatSync(root);

  if (stat.isFile()) {
    return [root];
  }

  if (!stat.isDirectory()) {
    throw new Error(`Unsupported source entry: ${root}`);
  }

  return readdirSync(root)
    .sort()
    .flatMap(name => walk(join(root, name)));
};

interface ApiRecord {
  title: string;
  description: string;
  symbol: string;
  kind: string;
  sections: Array<{ members: Array<{ name: string; signature: string; description: string }>; paragraphs: string[] }>;
}
interface ExampleRecord {
  path: string;
  title: string;
  description: string;
  tags?: string[];
  featured?: boolean;
  language?: string;
}

const titleFromGuide = (text: string, fallback: string): string => /^title:\s*['"]?(.+?)['"]?\s*$/m.exec(text)?.[1] ?? fallback;

export const classifySource = (path: string): ResourceKind => {
  if (path.startsWith('site/src/content/api/')) {
    return 'api';
  }

  if (path.startsWith('site/src/content/guide/')) {
    return 'guide';
  }

  if (path === 'examples/examples.json') {
    return 'catalog';
  }

  if (path.startsWith('examples/assets/') || path.startsWith('site/public/brand/')) {
    return 'asset';
  }

  if (path.startsWith('site/public/playground-media/')) {
    return 'media';
  }

  return 'example';
};

/** Migrate an exact Git object, never the dirty working tree or a moving raw GitHub URL.
 * Generated API JSON and guides must exist at the selected revision. No historical runtime is inferred.
 */
export const snapshotSource = (store: ContentStore, repoRoot: string, ref: string, kind: 'release' | 'next'): VersionEntry => {
  const git = (args: string[]): Buffer => execFileSync('git', args, { cwd: repoRoot, maxBuffer: 512 * 1024 * 1024 });
  const sha = git(['rev-parse', '--verify', `${ref}^{commit}`])
    .toString()
    .trim();

  if (!/^[a-f0-9]{40}$/.test(sha)) {
    throw new Error('Invalid source revision');
  }

  const { version } = JSON.parse(git(['show', `${sha}:package.json`]).toString()) as { version: string };

  if (
    kind === 'release' &&
    (ref !== `v${version}` ||
      git(['rev-parse', '--verify', `refs/tags/${ref}^{commit}`])
        .toString()
        .trim() !== sha)
  ) {
    throw new Error('Release must identify its exact local tag and package version');
  }

  const temporary = mkdtempSync(join(tmpdir(), 'exo-version-source-'));

  try {
    const paths = ['examples', 'site/src/content/api', 'site/src/content/guide', 'site/public/brand', 'site/public/playground-media'];
    // Avoid executing anything from a historical checkout; archive only named trees.
    const exists = paths.filter(path => git(['ls-tree', '--name-only', sha, path]).toString().trim() !== '');
    const archive = join(temporary, 'source.tar');
    git(['archive', '--format=tar', `--output=${archive}`, sha, '--', ...exists]);
    execFileSync('tar', ['-xf', archive, '-C', temporary]);
    const resources = new Map<string, ResourceRef>();
    const search: VersionSearchRecord[] = [];
    const snippets: Record<string, Array<{ source: string; region: string; resource: string }>> = {};
    const apiIndex: Array<{ id: string; title: string; symbol: string; kind: string; resource: string }> = [];
    let apiCount = 0;
    let guideCount = 0;

    const put = (path: string, kind: ResourceKind, bytes: Uint8Array): void => {
      const ref = store.resource(path, kind, bytes);
      const old = resources.get(path);

      if (old && old.sha256 !== ref.sha256) {
        throw new Error(`Conflicting resource ${path}`);
      }

      resources.set(path, ref);
    };

    for (const root of exists) {
      for (const file of walk(join(temporary, root))) {
        const path = relative(temporary, file).split('\\').join('/');
        const type = classifySource(path);
        const bytes = readFileSync(file);

        if (type === 'api' && path.endsWith('.json')) {
          const data = JSON.parse(bytes.toString()) as ApiRecord;

          if (!data.symbol || !Array.isArray(data.sections)) {
            throw new Error(`Unsupported API data schema: ${path}`);
          }

          // Keep the entire authoritative record, only remove JSON indentation.
          put(path, type, jsonBytes(data));
          const id = path.slice('site/src/content/api/'.length, -'.json'.length);
          search.push({
            id: `api/${id}`,
            kind: 'api',
            title: data.title,
            route: `api/${id}/`,
            text: [
              data.symbol,
              data.description,
              ...data.sections.flatMap(section => section.members.map(member => `${member.name} ${member.signature}`)),
            ].join(' '),
          });
          apiIndex.push({ id, title: data.title, symbol: data.symbol, kind: data.kind, resource: path });
          apiCount++;
        } else {
          put(path, type, bytes);

          if (type === 'guide' && /\.(md|mdx)$/.test(path)) {
            const text = bytes.toString();
            const id = path.slice('site/src/content/guide/'.length).replace(/\.(md|mdx)$/, '');
            search.push({
              id: `guide/${id}`,
              kind: 'guide',
              title: titleFromGuide(text, id),
              text: text.replace(/<[^>]+>/g, ' '),
              route: `guide/${id}/`,
            });
            guideCount++;

            for (const match of text.matchAll(/<SourceSnippet\b([\s\S]*?)\/>/g)) {
              const source = /\bsource="([^"]+)"/.exec(match[1])?.[1];
              const region = /\bregion="([^"]+)"/.exec(match[1])?.[1];

              if (!source || !region || !isResourcePath(source) || !/^[\w.-]+$/.test(region)) {
                throw new Error(`Unsupported source snippet reference in ${path}`);
              }

              const sourceBytes = git(['show', `${sha}:${source}`]);
              put(source, classifySource(source), sourceBytes);
              const snippetPath = `snippets/${source}/${region}`;
              put(snippetPath, 'snippet', Buffer.from(extractSnippetRegionFromText(sourceBytes.toString(), source, region)));
              (snippets[id] ??= []).push({ source, region, resource: snippetPath });
            }
          }
        }
      }
    }

    const catalogPath = join(temporary, 'examples/examples.json');

    if (!existsSync(catalogPath) || apiCount === 0 || guideCount === 0) {
      throw new Error('Historical source contract incomplete; recover generated docs and catalog from its release build');
    }

    const catalog = JSON.parse(readFileSync(catalogPath, 'utf8')) as Record<string, ExampleRecord[]>;
    const seen = new Set<string>();

    for (const entries of Object.values(catalog)) {
      for (const example of entries) {
        if (!isResourcePath(example.path) || !example.title || !example.path.endsWith('.js')) {
          throw new Error('Invalid historical example catalog');
        }

        if (seen.has(example.path)) {
          continue;
        }

        seen.add(example.path);
        const source = `examples/${example.language === 'typescript' ? example.path.replace(/\.js$/, '.ts') : example.path}`;

        if (!resources.has(source)) {
          throw new Error(`Missing catalog example source: ${source}`);
        }

        search.push({
          id: `example/${example.path}`,
          kind: 'example',
          title: example.title,
          text: [example.description, ...(example.tags ?? [])].join(' '),
          route: `playground/?example=${encodeURIComponent(example.path)}`,
        });
      }
    }

    put('indexes/api.json', 'catalog', jsonBytes(apiIndex.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))));
    put('indexes/snippets.json', 'catalog', jsonBytes(snippets));
    put('indexes/search.json', 'search', jsonBytes(search.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))));

    return store.manifest(
      { id: kind === 'release' ? `v${version}` : `next-${sha}`, sourceSha: sha, packageVersion: version, applicationBase: null },
      [...resources.values()],
    );
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [output, stable, next, ...history] = process.argv.slice(2);

  if (!output || !stable || !next) {
    throw new Error('Usage: node scripts/pages/versioned/source-snapshot.ts STORE STABLE_TAG NEXT_COMMIT [HISTORICAL_TAG...]');
  }

  const store = new ContentStore(output);
  const versions = [...new Set([stable, ...history])].map(tag => snapshotSource(store, resolve('.'), tag, 'release'));
  const development = snapshotSource(store, resolve('.'), next, 'next');
  versions.push(development);
  store.publish({ schemaVersion: 1, stable, next: development.id, versions });
  const manifests = versions.map(entry => store.loadManifest(entry));
  const refs = manifests.flatMap(manifest => manifest.resources);
  const unique = new Map(refs.map(ref => [ref.sha256, ref.size]));
  const report = {
    versions: manifests.map(manifest => ({
      id: manifest.id,
      sourceSha: manifest.sourceSha,
      files: manifest.resources.length,
      logicalBytes: manifest.resources.reduce((sum, ref) => sum + ref.size, 0),
    })),
    logicalBytes: refs.reduce((sum, ref) => sum + ref.size, 0),
    uniqueBytes: [...unique.values()].reduce((sum, size) => sum + size, 0),
    uniqueBlobs: unique.size,
  };
  writeFileSync(join(output, 'measurement.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(report);
}
