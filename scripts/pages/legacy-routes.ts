import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const PAGE_SECTIONS = new Set(['api', 'benchmarks', 'guide', 'playground', 'tools']);
const isPage = (path: string): boolean =>
  path === 'index.html' || (/^[-\w/]+\/index\.html$/.test(path) && PAGE_SECTIONS.has(path.split('/')[0] ?? ''));

const redirect = (target: string): string =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><link rel="canonical" href="${target}">` +
  `<script>location.replace(${JSON.stringify(target)}+location.search+location.hash)</script><noscript><meta http-equiv="refresh" content="0;url=${target}"></noscript>` +
  `<title>Page moved | ExoJS</title></head><body><a href="${target}">Continue to ExoJS</a></body></html>\n`;

const pathForPage = (file: string): string => file.slice(0, -'index.html'.length);

const writeStub = (root: string, file: string, html: string): void => {
  const destination = join(root, file);
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, html, { flag: 'wx' });
};

const writeRedirect = (root: string, file: string, target: string): void => writeStub(root, file, redirect(target));

/** Keep incoming bookmarks out of the content collection and the Pagefind index. */
export const writePlaygroundRedirects = (root: string, base: string, aliases: Readonly<Record<string, string>>): void => {
  const page = (path: string): string => {
    if (!/^(?:[-\w]+\/)+[-\w]+\.js$/u.test(path)) {
      throw new Error(`Invalid example path: ${path}`);
    }

    return `playground/examples/${path.slice(0, -3)}/`;
  };

  for (const [from, to] of Object.entries(aliases)) {
    if (Object.hasOwn(aliases, to) || !existsSync(join(root, page(to), 'index.html'))) {
      throw new Error(`Missing canonical example for ${from}: ${to}`);
    }

    writeRedirect(root, `${page(from)}index.html`, base + page(to));
  }

  if (existsSync(join(root, 'playground/index.html'))) {
    writeRedirect(root, 'playground/tools/index.html', `${base}playground/`);
  }
};

/** Old localized bookmarks resolve to the equivalent canonical page in the same channel. */
export const writeLocaleRedirects = (root: string, base: string): void => {
  const visit = (directory: string, prefix: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = `${prefix}${entry.name}`;

      if (entry.isDirectory() && (prefix || PAGE_SECTIONS.has(entry.name))) {
        visit(join(directory, entry.name), `${path}/`);
      } else if (entry.isFile() && isPage(path)) {
        // Reuse chapter redirects verbatim so localized bookmarks keep section mapping in one hop.
        const html = readFileSync(join(root, path), 'utf8');
        const moved = html.includes('<meta http-equiv="refresh"') && html.includes(`<link rel="canonical" href="${base}`);
        const stub = moved ? html : redirect(base + pathForPage(path));

        for (const locale of ['en', 'de']) {
          writeStub(root, `${locale}/${path}`, stub);
        }
      }
    }
  };

  visit(root, '');
};

/** A retained pre-canonical Stable site can serve incoming canonical links without changing its manifest. */
export const writeLegacyChannelRoutes = (root: string, files: ReadonlyArray<{ path: string }>, base: string): void => {
  for (const { path } of files) {
    const canonical = path.slice('en/'.length);

    if (path.startsWith('en/') && isPage(canonical) && !existsSync(join(root, canonical))) {
      writeRedirect(root, canonical, `${base}en/${pathForPage(canonical)}`);
    }
  }
};

export const isLegacyChannelRedirect = (root: string, path: string, original: ReadonlySet<string>, base: string): boolean =>
  !original.has(path) &&
  original.has(`en/${path}`) &&
  isPage(path) &&
  readFileSync(join(root, path), 'utf8') === redirect(`${base}en/${pathForPage(path)}`);
