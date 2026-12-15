import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import ts from 'typescript';

import { isResourcePath, type VersionSearchRecord } from '../../../site/src/lib/version-content.ts';
import { checkTreeSafety } from '../archive-safety.ts';
import { evaluateSiteSize } from '../site-budget.ts';
import { hashTreeFiles, readSiteBuildManifest, verifySiteTree } from '../site-manifest.ts';
import { ContentStore } from './store.ts';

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

const html = (id: string, locale: string, route: string, title: string, sha: string): string => {
  const base = `/ExoJS/${id}/${locale}/`;

  return (
    `<!doctype html><html lang="${
      locale
    }"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="robots" content="noindex"><title>${escape(
      `${title} - ExoJS ${id}`,
    )}</title><link rel="stylesheet" href="/ExoJS/_versions/reader.css"></head>` +
    `<body><header><nav aria-label="Release navigation"><a href="${base}">ExoJS ${id}</a><a href="${base}guide/">Guides</a>` +
    `<a href="${base}api/">API</a><a href="${base}playground/">Examples</a><a href="/ExoJS/${locale}/">Latest stable</a>` +
    `<a href="/ExoJS/${id}/${locale === 'en' ? 'de' : 'en'}/${escape(route)}">${
      locale === 'en' ? 'Deutsch' : 'English'
    }</a></nav></header>` +
    `<main><p>Read-only source archive · ${escape(id)} · ${escape(sha.slice(0, 12))}. This is not a qualified historical runtime.</p>` +
    `<div data-version-reader data-version="${escape(id)}" data-route="${escape(route)}"><h1>${escape(
      title,
    )}</h1><p role="status">Loading exact version data…</p>` +
    `<noscript>Archived data requires JavaScript. <a href="https://github.com/Exoridus/ExoJS/tree/${
      sha
    }">Browse the original source.</a></noscript></div>` +
    `</main><script type="module" src="/ExoJS/_versions/version-reader.js"></script></body></html>`
  );
};

const STYLE =
  'body{margin:0;font:16px/1.6 system-ui,sans-serif;background:#101114;color:#eee}header{border-bottom:1px solid #444}nav,main{max-width:1000px;margin:auto;padding:16px}nav{display:flex;flex-wrap:wrap;gap:16px}a{color:#7ed9f4}h1,h2{line-height:1.2}pre{max-width:100%;overflow:auto;padding:16px;background:#1e2025;border-radius:6px;white-space:pre-wrap;overflow-wrap:anywhere}input,select,button{font:inherit;margin:4px;padding:8px}article{border-bottom:1px solid #333}li{margin:8px 0}main{overflow-wrap:anywhere}';

/** Dry-run composition. Leave the existing verified Stable/Next bytes untouched.
 * The current privileged composer must not consume this experiment until its
 * retention and deployment policy is explicitly activated by maintainers.
 */
export const composeArchivePlatform = (composed: string, archive: string, out: string): { bytes: number; pages: number } => {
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
    allowExtra: path => path.startsWith('next/') || ['.nojekyll', 'channels.json'].includes(path),
  });
  const nextDir = join(composed, 'next');
  const nextProblems = existsSync(nextDir) ? verifySiteTree(nextDir, readSiteBuildManifest(nextDir)) : [];

  if (safe.length || stableProblems.length || nextProblems.length || stable.localTest || stable.channel !== 'stable') {
    throw new Error('Input channel snapshot failed verification');
  }

  const sourceStore = new ContentStore(archive);
  const registry = sourceStore.readRegistry();

  for (const entry of registry.versions) {
    for (const ref of sourceStore.loadManifest(entry).resources) {
      if (ref.kind === 'application') {
        throw new Error('Executable artifacts must not be copied to the source reader');
      }

      sourceStore.read(ref.sha256, ref.size);
    }
  }

  cpSync(composed, output, { recursive: true, errorOnExist: true });
  const store = new ContentStore(join(output, '_versions'));
  const publishedEntries = registry.versions.map(entry => {
    const manifest = sourceStore.loadManifest(entry);

    if (manifest.profile !== 'source' || manifest.applicationBase !== null) {
      throw new Error('Expected a complete source-only migration snapshot');
    }

    // A reader intentionally does not distribute large authoring media or executable
    // modules. The complete source store remains available for offline recovery.
    const resources = manifest.resources.filter(ref => !['asset', 'media', 'application'].includes(ref.kind));

    for (const ref of resources) {
      store.put(sourceStore.read(ref.sha256, ref.size));
    }

    return store.manifest(
      { id: entry.id, sourceSha: entry.sourceSha, packageVersion: entry.packageVersion, applicationBase: null },
      resources,
      'reader',
    );
  });
  store.publish({ ...registry, versions: publishedEntries });

  // Transpile only trusted reader modules, not versioned content or application code.
  for (const name of ['version-content', 'version-content-client', 'api-navigation', 'version-reader']) {
    const source = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../site/src/lib', `${name}.ts`), 'utf8');
    const transpiled = ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
    }).outputText;
    write(
      output,
      `_versions/${name}.js`,
      transpiled.replace(/from '(\.\/(?:version-content(?:-client)?|api-navigation))'/g, "from '$1.js'"),
    );
  }

  write(output, '_versions/reader.css', STYLE);
  let pages = 0;

  for (const entry of publishedEntries.filter(version => version.id.startsWith('v'))) {
    const manifest = store.loadManifest(entry);
    const ref = manifest.resources.find(item => item.path === 'indexes/search.json');

    if (!ref) {
      throw new Error(`No search index for ${entry.id}`);
    }

    const index = JSON.parse(store.read(ref.sha256, ref.size).toString()) as VersionSearchRecord[];
    const routes = new Map<string, string>([
      ['', 'Release content'],
      ['api/', 'API reference'],
      ['api/all/', 'All symbols'],
      ['guide/', 'Guides'],
      ['playground/', 'Examples'],
    ]);

    for (const item of index) {
      if ((item.kind === 'api' || item.kind === 'guide') && /^[-\w/]+\/$/.test(item.route) && isResourcePath(item.route.slice(0, -1))) {
        routes.set(item.route, item.title);
      }
    }

    write(output, `${entry.id}/index.html`, html(entry.id, 'en', '', 'Release content', entry.sourceSha));

    for (const locale of ['en', 'de']) {
      for (const [route, title] of routes) {
        write(output, `${entry.id}/${locale}/${route}index.html`, html(entry.id, locale, route, title, entry.sourceSha));
        pages++;
      }
    }
  }

  // Each known stable HTML path has an explicit latest alias, preserving query and hash.
  for (const file of stable.files.filter(item => item.path.endsWith('index.html'))) {
    const destination = `/ExoJS/${file.path.slice(0, -'index.html'.length)}`;
    const page = `<!doctype html><meta charset="utf-8"><title>Latest ExoJS</title><link rel="canonical" href="${escape(
      destination,
    )}"><a href="${escape(destination)}">Open latest stable</a><script>location.replace(${JSON.stringify(destination).replaceAll(
      '<',
      '\\u003c',
    )}+location.search+location.hash)</script>`;
    write(output, `latest/${file.path}`, page);
  }

  if (!existsSync(join(output, '404.html'))) {
    write(
      output,
      '404.html',
      '<!doctype html><meta charset="utf-8"><title>ExoJS content unavailable</title><h1>Version or content unavailable</h1><p>The requested version, preview or page is not published. No other version has been selected.</p><a href="/ExoJS/">Go to latest stable</a>',
    );
  }

  const bytes = hashTreeFiles(output).reduce((sum, item) => sum + item.size, 0);

  if (evaluateSiteSize(bytes).level === 'refuse') {
    throw new Error('Archive platform exceeds the existing Pages budget; do not deploy');
  }

  return { bytes, pages };
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [composed, archive, out] = process.argv.slice(2);

  if (!composed || !archive || !out) {
    throw new Error('Usage: node scripts/pages/versioned/static-platform.ts COMPOSED ARCHIVE OUT');
  }

  console.log(composeArchivePlatform(composed, archive, out));
}
