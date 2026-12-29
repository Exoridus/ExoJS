import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import ts from 'typescript';

import { parseGalleryMediaManifest } from '../../../site/src/lib/gallery-media.ts';
import { isResourcePath, parseVersionSearchIndex, resolveVersion } from '../../../site/src/lib/version-content.ts';
import { archiveVersionNotice } from '../../../site/src/lib/version-notice.ts';
import { checkTreeSafety } from '../archive-safety.ts';
import { verifyChannelTree } from '../channel-artifact.ts';
import { writeLegacyChannelRoutes } from '../legacy-routes.ts';
import { verifyPublication } from '../publication.ts';
import { sharedModels } from '../shared-models.ts';
import { shareDocumentScripts } from '../shared-scripts.ts';
import { evaluateSiteSize } from '../site-budget.ts';
import { hashTreeFiles, readSiteBuildManifest, type SiteBuildManifest, verifySiteTree } from '../site-manifest.ts';
import { projectRenderedGuide } from './rendered-guide.ts';
import { liveMediaIndex, publishArchiveRuntime } from './runtime.ts';
import { ContentStore, jsonBytes } from './store.ts';

const escape = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');

const write = (root: string, path: string, content: string): void => {
  if (!isResourcePath(path)) {
    throw new Error('Unsafe archive route');
  }

  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content, { flag: 'wx' });
};

const html = (
  id: string,
  route: string,
  title: string,
  sha: string,
  stableId: string,
  runtime: boolean,
  hasBlog: boolean,
  summary?: string,
): string => {
  const base = `/ExoJS/${id}/`;
  const notice = archiveVersionNotice(id, stableId, sha, runtime);
  const blogLink = hasBlog ? '<a href="/ExoJS/blog/">Blog</a>' : '';

  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<title>${escape(
      `${title} - ExoJS ${id}`,
    )}</title><meta name="description" content="${escape(summary ?? `${title} for ExoJS ${id}`)}"><link rel="stylesheet" href="/ExoJS/_versions/reader.css"></head>` +
    `<body><header><nav aria-label="Release navigation"><a href="${base}">ExoJS ${id}</a><a href="${base}guide/">Guides</a>` +
    `<a href="${base}api/">API</a><a href="${base}playground/">Examples</a><a href="${base}benchmarks/">Benchmarks</a>` +
    `${blogLink}<details data-archive-versions><summary>Version · ${id}</summary></details></nav></header>` +
    `<main><aside class="version-notice" data-tone="${notice.tone}" role="note" aria-label="Version status"><div><strong>${escape(notice.title)}</strong><p>${escape(notice.message)}</p></div><a href="${notice.stableHref}">Open stable</a></aside>` +
    `<div data-version-reader data-version="${escape(id)}" data-route="${escape(route)}"><h1>${escape(
      title,
    )}</h1>${summary ? `<p>${escape(summary)}</p>` : ''}<p role="status">Loading version content…</p>` +
    `<noscript>Archived data requires JavaScript. <a href="https://github.com/Exoridus/ExoJS/tree/${
      sha
    }">Browse the original source.</a></noscript></div>` +
    `</main><script type="module" src="/ExoJS/_versions/version-reader.js"></script></body></html>`
  );
};

const STYLE =
  'body{margin:0;font:16px/1.6 system-ui,sans-serif;background:#101114;color:#eee}header{border-bottom:1px solid #444}nav,main{max-width:1000px;margin:auto;padding:16px}nav{display:flex;flex-wrap:wrap;gap:16px}a{color:#7ed9f4}h1,h2{line-height:1.2}pre{max-width:100%;overflow:auto;padding:16px;background:#1e2025;border-radius:6px;white-space:pre-wrap;overflow-wrap:anywhere}input,select,button{font:inherit;margin:4px;padding:8px}article{border-bottom:1px solid #333}li{margin:8px 0}main{overflow-wrap:anywhere}.version-notice{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px 20px;padding:12px 16px;border:1px solid #536274;border-inline-start:3px solid #aebacc;background:#202733;border-radius:8px;margin-bottom:24px}.version-notice p{margin:2px 0;color:#d4d7de}.version-notice[data-tone="historical"]{border-color:#a17c35;border-inline-start-color:#f5bc63;background:#29241b}.version-notice[data-tone="development"]{border-color:#33778b;border-inline-start-color:#7ed9f4;background:#192a32}.recovery{max-width:760px;text-align:center;padding-top:48px}.recovery img{object-fit:contain;max-width:100%;margin:auto}.recovery h1{font-size:clamp(32px,5vw,52px)}.recovery nav{justify-content:center}.recovery ul{text-align:left}.recovery section{border:1px solid #444;border-radius:8px;padding:12px}';

/** Project the archive alongside reversible representations of the verified channels. */
export const composeArchivePlatform = (
  composed: string,
  archive: string,
  out: string,
  historicalTrees: ReadonlyMap<string, string> = new Map(),
): { bytes: number; pages: number; renderedGuides: number; sharedScriptBytes: number } => {
  const output = resolve(out);

  if (existsSync(output) && readdirSync(output).length) {
    throw new Error('Output must be empty');
  }

  if (relative(resolve(composed), output).startsWith('..') === false || relative(resolve(archive), output).startsWith('..') === false) {
    throw new Error('Output must be separate from input');
  }

  const stable = readSiteBuildManifest(composed);
  const safe = checkTreeSafety(composed);
  const stableProblems = verifySiteTree(composed, stable, {
    allowExtra: path => path.startsWith('next/') || path.startsWith('blog/') || ['.nojekyll', 'channels.json'].includes(path),
  });
  const nextDir = join(composed, 'next');
  const next = existsSync(nextDir) ? readSiteBuildManifest(nextDir) : null;
  const models = next && !safe.length && !stableProblems.length ? sharedModels(composed, stable, next) : null;
  const nextProblems = next ? verifySiteTree(nextDir, models?.manifest ?? next) : [];

  if (
    safe.length ||
    stableProblems.length ||
    nextProblems.length ||
    !verifyPublication(composed, stable, next) ||
    stable.localTest ||
    stable.channel !== 'stable' ||
    stable.basePath !== '/ExoJS/' ||
    (next && (next.localTest || next.channel !== 'next' || next.basePath !== '/ExoJS/next/'))
  ) {
    throw new Error('Input channel snapshot failed verification');
  }

  const sourceStore = new ContentStore(archive);
  const registry = sourceStore.readRegistry();
  const stableEntry = resolveVersion(registry, 'stable');
  const nextEntry = resolveVersion(registry, 'next');

  if (
    !stableEntry ||
    stableEntry.packageVersion !== stable.packageVersion ||
    (stableEntry.sourceSha !== stable.sourceSha && !historicalTrees.has(stableEntry.id)) ||
    (nextEntry && (!next || nextEntry.sourceSha !== next.sourceSha || nextEntry.packageVersion !== next.packageVersion))
  ) {
    throw new Error('Archive aliases do not match qualified channel identities');
  }

  const guideTrees = new Map<string, { root: string; manifest: SiteBuildManifest }>();

  if (stableEntry.sourceSha === stable.sourceSha) {
    guideTrees.set(stableEntry.id, { root: composed, manifest: stable });
  }

  if (nextEntry && next) {
    guideTrees.set(nextEntry.id, { root: nextDir, manifest: next });
  }

  for (const [id, root] of historicalTrees) {
    const entry = resolveVersion(registry, id);

    if (!entry || !id.startsWith('v') || !relative(resolve(root), output).startsWith('..')) {
      throw new Error('Invalid historical guide artifact identity or output path');
    }

    const verified = verifyChannelTree(root, { channel: 'stable', sourceSha: entry.sourceSha });

    if (verified.problems.length || !verified.manifest || verified.manifest.packageVersion !== entry.packageVersion) {
      throw new Error(`Historical guide artifact verification failed: ${id}`);
    }

    guideTrees.set(id, { root, manifest: verified.manifest });
  }

  let renderedGuides = 0;

  for (const entry of registry.versions) {
    for (const ref of sourceStore.loadManifest(entry).resources) {
      if (ref.kind === 'application') {
        throw new Error('Executable artifacts must not be copied to the source reader');
      }

      sourceStore.read(ref.sha256, ref.size);
    }
  }

  cpSync(composed, output, { recursive: true, errorOnExist: true });
  writeLegacyChannelRoutes(output, stable.files, stable.basePath);
  const store = new ContentStore(join(output, '_versions'));
  const liveMedia = liveMediaIndex(next ? [stable, next] : [stable]);
  const publishedEntries = registry.versions.map(entry => {
    const manifest = sourceStore.loadManifest(entry);

    if (manifest.profile !== 'source' || manifest.applicationBase !== null) {
      throw new Error('Expected a complete source-only migration snapshot');
    }

    // The verified runtime carries its own relative asset tree. Authoring-only assets stay in the source store.
    const resources = manifest.resources
      .filter(ref => !['asset', 'media', 'application'].includes(ref.kind))
      .map(ref => store.readerResource(ref.path, ref.kind, sourceStore.readResource(ref)));

    const tree = guideTrees.get(entry.id);

    if (tree) {
      const mediaTree = entry.id === stableEntry.id && entry.sourceSha === stable.sourceSha ? { root: composed, manifest: stable } : tree;
      const mediaPath = 'playground-media/manifest.json';
      const mediaInventory = new Set(mediaTree.manifest.files.map(file => file.path));

      if (entry.id.startsWith('v') && mediaInventory.has(mediaPath)) {
        const media = parseGalleryMediaManifest(JSON.parse(readFileSync(join(mediaTree.root, mediaPath), 'utf8')));
        const entries =
          media?.entries.filter(row => row.sourceSha === entry.sourceSha && row.packageVersion === entry.packageVersion) ?? [];
        const mediaFiles = new Set(entries.flatMap(row => (row.video ? [row.poster, row.video] : [row.poster])));

        for (const path of mediaFiles) {
          if (!mediaInventory.has(path)) {
            throw new Error(`Missing verified archive capture: ${path}`);
          }

          resources.push(store.readerResource(`site/public/${path}`, 'media', readFileSync(join(mediaTree.root, path))));
        }

        resources.push(store.readerResource(`site/public/${mediaPath}`, 'media', jsonBytes({ schemaVersion: 1, entries })));
      }

      if (entry.id.startsWith('v')) {
        const runtime = publishArchiveRuntime(output, tree.root, tree.manifest, liveMedia);

        if (runtime) {
          resources.push(store.readerResource('runtime.json', 'catalog', jsonBytes(runtime)));
        }
      }

      const indexRef = resources.find(ref => ref.path === 'indexes/search.json');

      if (!indexRef) {
        throw new Error(`No guide index for ${entry.id}`);
      }

      const indexed = parseVersionSearchIndex(JSON.parse(store.readResource(indexRef).toString()));
      const files = new Map(tree.manifest.files.map(file => [file.path, file]));
      const provenance: Array<{ resource: string; file: string; sha256: string }> = [];

      for (const route of ['benchmarks', 'benchmarks/full']) {
        const path = `${route}/index.html`;
        const original = files.get(path) ?? files.get(`en/${path}`);

        if (original) {
          const rendered = projectRenderedGuide(readFileSync(join(tree.root, original.path), 'utf8'), '.bench-prose');
          const resource = `rendered-${route}.json`;
          resources.push(store.readerResource(resource, 'benchmark', jsonBytes(rendered)));
          provenance.push({ resource, file: original.path, sha256: original.sha256 });
        }
      }

      for (const guide of indexed.filter(row => row.kind === 'guide')) {
        const canonical = `${guide.route}index.html`;
        const original = files.get(canonical) ?? files.get(`en/${canonical}`);

        if (!original) {
          throw new Error(`Guide not found in matching artifact: ${entry.id}/${canonical}`);
        }

        const resource = `rendered-guides/${guide.id.slice('guide/'.length)}.json`;
        let snippet = 0;
        const rendered = projectRenderedGuide(readFileSync(join(tree.root, original.path), 'utf8'), undefined, code => {
          const path = `rendered-snippets/${guide.id}/${++snippet}.txt`;
          resources.push(store.readerResource(path, 'snippet', Buffer.from(code)));

          return path;
        });
        resources.push(store.readerResource(resource, 'guide', jsonBytes(rendered)));
        provenance.push({ resource, file: original.path, sha256: original.sha256 });
        renderedGuides++;
      }

      resources.push(
        store.readerResource(
          'provenance/rendered-guides.json',
          'catalog',
          jsonBytes({
            sourceSha: entry.sourceSha,
            contentHash: tree.manifest.contentHash,
            pages: provenance,
          }),
        ),
      );
    }

    return store.manifest(
      { id: entry.id, sourceSha: entry.sourceSha, packageVersion: entry.packageVersion, applicationBase: null },
      resources,
      'reader',
    );
  });
  store.publish({ ...registry, versions: publishedEntries });

  // Transpile only trusted reader modules, not versioned content or application code.
  for (const name of [
    'version-content',
    'version-content-client',
    'api-navigation',
    'api-import',
    'gallery-media',
    'not-found',
    'version-reader',
  ]) {
    const source = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../site/src/lib', `${name}.ts`), 'utf8');
    const transpiled = ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
    }).outputText;
    write(
      output,
      `_versions/${name}.js`,
      transpiled.replace(/from '(\.\/(?:version-content(?:-client)?|api-navigation|api-import|gallery-media|not-found))'/g, "from '$1.js'"),
    );
  }

  write(
    output,
    '_versions/reader.css',
    `${
      STYLE
    }textarea,iframe{display:block;box-sizing:border-box;width:100%;margin-block:12px;border:1px solid #536274;border-radius:6px}textarea{padding:10px;font:14px/1.5 monospace}iframe{height:min(60vh,480px)}iframe[hidden]{display:none}img,video{max-width:100%;height:auto}`,
  );
  let pages = 0;

  const hasBlog = existsSync(join(output, 'blog/index.html'));

  for (const entry of publishedEntries.filter(version => version.id.startsWith('v'))) {
    const manifest = store.loadManifest(entry);
    const ref = manifest.resources.find(item => item.path === 'indexes/search.json');

    if (!ref) {
      throw new Error(`No search index for ${entry.id}`);
    }

    const index = parseVersionSearchIndex(JSON.parse(store.readResource(ref).toString()));
    const runtime = manifest.resources.some(file => file.path === 'runtime.json');
    const routes = new Map<string, string>([
      ['', 'Release content'],
      ['api/', 'API reference'],
      ['api/all/', 'All symbols'],
      ['guide/', 'Guides'],
      ['playground/', 'Examples'],
      ['benchmarks/', 'Benchmarks'],
      ['benchmarks/full/', 'Full benchmark results'],
    ]);

    for (const item of index) {
      if ((item.kind === 'api' || item.kind === 'guide') && /^[-\w/]+\/$/.test(item.route) && isResourcePath(item.route.slice(0, -1))) {
        routes.set(item.route, item.title);
      } else if (item.kind === 'example') {
        const path = item.id.slice('example/'.length, -'.js'.length);

        if (/^[-\w/]+$/.test(path) && isResourcePath(path)) {
          routes.set(`playground/examples/${path}/`, item.title);
        }
      }
    }

    for (const [route, title] of routes) {
      const summary = index
        .find(item => item.route === route)
        ?.text.replace(/\s+/g, ' ')
        .slice(0, 220);
      write(
        output,
        `${entry.id}/${route}index.html`,
        html(entry.id, route, title, entry.sourceSha, stableEntry.id, runtime, hasBlog, summary),
      );
      pages++;
    }
  }

  if (!existsSync(join(output, '404.html'))) {
    write(
      output,
      '404.html',
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Page not found | ExoJS</title><link rel="stylesheet" href="/ExoJS/_versions/reader.css"></head><body><main class="recovery"><img src="/ExoJS/brand/companion/debug.webp" alt="ExoJS companion searching with a magnifying glass" width="188" height="170"><h1>Page not found</h1><p>The requested page, engine version or preview is not published. No other version has been selected.</p><section data-archive-recovery><p>Search available release and Next archives.</p><form><label for="recovery-query">Search</label><input id="recovery-query" type="search" placeholder="Guide, API, Example"><select aria-label="Search version scope"><option value="all">All available archives</option><option value="stable">Latest stable archive</option></select><button type="submit">Search</button></form><p role="status"></p><ul></ul></section><nav aria-label="Recovery links"><a href="/ExoJS/">Home (latest stable)</a><a href="/ExoJS/guide/">Guides</a><a href="/ExoJS/next/">Next</a></nav></main><script type="module" src="/ExoJS/_versions/version-reader.js"></script></body></html>',
    );
  }

  const sharedScriptBytes = shareDocumentScripts(output, stable) + (next ? shareDocumentScripts(output, next) : 0);
  const bytes = hashTreeFiles(output).reduce((sum, item) => sum + item.size, 0);

  if (evaluateSiteSize(bytes).level === 'refuse') {
    throw new Error('Archive platform exceeds the existing Pages budget; do not deploy');
  }

  return { bytes, pages, renderedGuides, sharedScriptBytes };
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [composed, archive, out, ...historical] = process.argv.slice(2);

  if (!composed || !archive || !out) {
    throw new Error('Usage: node scripts/pages/versioned/static-platform.ts COMPOSED ARCHIVE OUT [VERSION=VERIFIED_SITE_TREE ...]');
  }

  const trees = new Map<string, string>();

  for (const spec of historical) {
    const separator = spec.indexOf('=');

    if (separator <= 0 || trees.has(spec.slice(0, separator))) {
      throw new Error('Invalid historical tree argument');
    }

    trees.set(spec.slice(0, separator), spec.slice(separator + 1));
  }

  console.log(composeArchivePlatform(composed, archive, out, trees));
}
