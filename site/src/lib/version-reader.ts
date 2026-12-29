import { apiImportExample } from './api-import';
import { apiMemberAnchor } from './api-navigation';
import { parseGalleryMediaManifest } from './gallery-media';
import { missingPageQuery } from './not-found';
import {
  ARCHIVE_GUIDE_TAGS,
  archiveGuideHref,
  type ArchiveGuideNode,
  isResourcePath,
  resourceBlobPath,
  SHA256,
  type VersionContentManifest,
  type VersionEntry,
  versionRouteBase,
  type VersionSearchRecord,
  type VersionSearchScope,
} from './version-content';
import { VersionContentClient } from './version-content-client';

const client = new VersionContentClient();
const shell = document.querySelector<HTMLElement>('[data-version-reader]');

const element = <K extends keyof HTMLElementTagNameMap>(tag: K, text = ''): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  node.textContent = text;

  return node;
};

const appendLink = (parent: HTMLElement, label: string, href: string): void => {
  const link = element('a', label);
  link.href = href;
  parent.append(link);
};

interface ApiMember {
  name: string;
  signature: string;
  description: string;
}
interface ApiRecord {
  kind?: string;
  title: string;
  description: string;
  sections: { id: string; title: string; members: ApiMember[]; paragraphs: string[]; importLine: string | null }[];
  sourcePath?: string;
}
interface ExampleRecord {
  path: string;
  title: string;
  description: string;
  language?: string;
  featured?: boolean;
  capabilities?: string[];
}

interface ArchiveRuntime {
  identity: string;
  sourceSha: string;
  packageVersion: string;
  files: { path: string }[];
}

const renderExampleMedia = async (
  parent: HTMLElement,
  entry: VersionEntry,
  manifest: VersionContentManifest,
  example: ExampleRecord,
): Promise<void> => {
  const index = 'site/public/playground-media/manifest.json';

  if (!manifest.resources.some(file => file.path === index)) {
    return;
  }

  const gallery = parseGalleryMediaManifest(await client.json(entry, index));
  const media = gallery?.entries.find(
    row => row.examplePath === example.path && row.sourceSha === entry.sourceSha && row.packageVersion === entry.packageVersion,
  );

  if (!media) {
    return;
  }

  const poster = manifest.resources.find(file => file.path === `site/public/${media.poster}`);

  if (!poster) {
    return;
  }

  const posterUrl = `/ExoJS/_versions/${resourceBlobPath(poster.sha256)}`;
  const { video: videoPath } = media;
  const video = videoPath ? manifest.resources.find(file => file.path === `site/public/${videoPath}`) : undefined;

  if (video) {
    const player = element('video');
    player.controls = true;
    player.preload = 'none';
    player.setAttribute('aria-label', `${example.title} motion preview`);
    player.poster = posterUrl;
    player.src = `/ExoJS/_versions/${resourceBlobPath(video.sha256)}`;
    parent.append(player);
  } else {
    const image = element('img');
    image.alt = `${example.title} preview`;
    image.src = posterUrl;
    image.width = media.width;
    image.height = media.height;
    parent.append(image);
  }
};

const renderExampleRunner = async (parent: HTMLElement, entry: VersionEntry, path: string, title: string): Promise<void> => {
  const runtime = await client.json<ArchiveRuntime>(entry, 'runtime.json');

  if (
    !SHA256.test(runtime.identity) ||
    runtime.sourceSha !== entry.sourceSha ||
    runtime.packageVersion !== entry.packageVersion ||
    !runtime.files.some(file => file.path === path)
  ) {
    throw new Error('No matching executable module in the verified runtime');
  }

  const base = `/ExoJS/_versions/runtimes/${runtime.identity}/`;
  const moduleUrl = base + path.split('/').map(encodeURIComponent).join('/');
  const response = await fetch(moduleUrl);

  if (!response.ok) {
    throw new Error('Executable source is unavailable');
  }

  const compiled = await response.text();
  const field = element('textarea');
  field.setAttribute('aria-label', 'Executable JavaScript');
  field.value = compiled;
  field.rows = 14;
  field.spellcheck = false;
  const run = element('button', 'Run example');
  const status = element('p');
  status.setAttribute('role', 'status');
  const preview = element('iframe');
  preview.title = `${title} running on ExoJS ${entry.packageVersion}`;
  preview.hidden = true;
  run.addEventListener('click', () => {
    try {
      const key = `exo-archive-${crypto.randomUUID()}`;
      const source =
        field.value === compiled
          ? `import(${JSON.stringify(moduleUrl)}).catch(error => { document.body.textContent = String(error); });`
          : field.value;
      sessionStorage.setItem(key, source);
      preview.src = `${base}preview.html?v=current&source-key=${key}`;
      preview.hidden = false;
      status.textContent = '';
    } catch (error) {
      status.textContent = String(error);
    }
  });
  const download = element('a', 'Download original JavaScript');
  download.href = moduleUrl;
  download.download = path.split('/').at(-1) ?? 'example.js';
  parent.append(
    element('p', `Verified runtime v${entry.packageVersion} · commit ${entry.sourceSha.slice(0, 12)}`),
    element('p', 'Edits run as JavaScript. Use package imports or absolute URLs for additional modules.'),
    field,
    run,
    download,
    status,
    preview,
  );
};

const code = (parent: HTMLElement, value: string): void => {
  const pre = element('pre');
  pre.append(element('code', value));
  parent.append(pre);
};

/** Render only inert allowlisted nodes, even if a future archive generator is defective. */
const renderGuideNode = (node: ArchiveGuideNode, entry: VersionEntry, route: string, snippets?: ReadonlyMap<string, string>): Node => {
  if (typeof node === 'string') {
    return document.createTextNode(node);
  }

  if (!ARCHIVE_GUIDE_TAGS.has(node.tag) || !Array.isArray(node.children)) {
    throw new Error('Invalid rendered guide node');
  }

  const result = document.createElement(node.tag);

  if (node.tag === 'pre' && node.attrs?.snippet) {
    const text = snippets?.get(node.attrs.snippet);

    if (text === undefined) {
      throw new Error('Stored guide snippet is unavailable');
    }

    result.append(element('code', text));

    return result;
  }

  for (const key of ['id', 'colspan', 'rowspan', 'aria-label'] as const) {
    const value = node.attrs?.[key];

    if (typeof value === 'string') {
      result.setAttribute(key, value);
    }
  }

  if (node.tag === 'a' && typeof node.attrs?.href === 'string') {
    const source = node.attrs.href.startsWith('exo-source:') ? node.attrs.href.slice('exo-source:'.length) : null;
    const href =
      source && isResourcePath(source)
        ? `https://github.com/Exoridus/ExoJS/blob/${entry.sourceSha}/${source.split('/').map(encodeURIComponent).join('/')}`
        : archiveGuideHref(node.attrs.href, entry.id, route);

    if (href) {
      result.setAttribute('href', href);
    }
  }

  result.append(...node.children.map(child => renderGuideNode(child, entry, route, snippets)));

  return result;
};

const render = async (container: HTMLElement): Promise<void> => {
  const id = container.dataset.version!;
  const route = container.dataset.route!;
  const base = `/ExoJS/${id}/`;
  const entry = await client.resolve(id);
  const manifest = await client.manifest(entry);
  const body = element('div');
  const versions = document.querySelector<HTMLElement>('[data-archive-versions]');

  if (versions) {
    const registry = await client.registry();
    const links = element('ul');
    const choices = [
      [registry.stable ? `Stable · ${registry.stable}` : 'Stable', '/ExoJS/'],
      ...(registry.next ? [['Next', '/ExoJS/next/']] : []),
      ...registry.versions.filter(version => version.id.startsWith('v')).map(version => [version.id, versionRouteBase(version.id)]),
    ];

    for (const [label, target] of choices) {
      const item = element('li');
      appendLink(item, label, target + route + location.search + location.hash);
      links.append(item);
    }

    versions.append(links);
  }

  const sourceLink = (path: string): void => {
    appendLink(
      body,
      'Exact source revision',
      `https://github.com/Exoridus/ExoJS/blob/${entry.sourceSha}/${path.split('/').map(encodeURIComponent).join('/')}`,
    );
  };

  if (route.startsWith('api/') && route !== 'api/' && route !== 'api/all/') {
    const symbol = route.slice('api/'.length).replace(/\/$/, '');
    const record = await client.json<ApiRecord>(entry, `site/src/content/api/${symbol}.json`);
    body.append(element('h1', record.title), element('p', record.description));
    const contents = element('nav');
    contents.setAttribute('aria-label', 'API sections');

    for (const section of record.sections) {
      appendLink(contents, section.title, `#${encodeURIComponent(section.id)}`);
    }

    body.append(contents);

    for (const section of record.sections) {
      const heading = element('h2', section.title);
      heading.id = section.id;
      body.append(heading);

      if (section.importLine) {
        code(body, apiImportExample(section.importLine, record.kind));
      }

      for (const [memberIndex, member] of section.members.entries()) {
        const row = element('article');
        row.id = apiMemberAnchor(
          section.id,
          section.members.map(item => item.name),
          memberIndex,
        );
        code(row, member.signature);
        row.append(element('p', member.description));
        body.append(row);
      }

      for (const paragraph of section.paragraphs) {
        if (paragraph.startsWith('```') && paragraph.includes('\n')) {
          code(body, paragraph.slice(paragraph.indexOf('\n') + 1, -3).trimEnd());
        } else {
          body.append(element('p', paragraph));
        }
      }
    }

    if (record.sourcePath) {
      sourceLink(record.sourcePath);
    }

    const resource = manifest.resources.find(ref => ref.path === `site/src/content/api/${symbol}.json`);

    if (resource) {
      appendLink(body, 'Exact source revision', `/ExoJS/_versions/${resourceBlobPath(resource.sha256)}`);
    }
  } else if (route.startsWith('guide/') && route !== 'guide/') {
    const guide = route.slice('guide/'.length).replace(/\/$/, '');
    const path = manifest.resources.find(
      ref => ref.kind === 'guide' && ref.path.replace(/\.(md|mdx)$/, '') === `site/src/content/guide/${guide}`,
    )?.path;

    if (!path) {
      throw new Error('Guide not present in this release');
    }

    const rendered = `rendered-guides/${guide}.json`;

    if (manifest.resources.some(ref => ref.path === rendered)) {
      const nodes = await client.json<ArchiveGuideNode[]>(entry, rendered);
      const refs = manifest.resources.filter(ref => ref.path.startsWith(`rendered-snippets/guide/${guide}/`));
      const snippets = new Map(await Promise.all(refs.map(async ref => [ref.path, await client.text(entry, ref.path)] as const)));
      body.append(
        element('p', 'Guide rendered from the exact verified website artifact. Interactive components and media are not executed.'),
      );
      body.append(...nodes.map(node => renderGuideNode(node, entry, route, snippets)));
    } else {
      body.append(element('h1', guide), element('p', 'Original MDX source (interactive components are not executed in this archive).'));
      code(body, await client.text(entry, path));
      const snippets = await client.json<Record<string, { source: string; region: string; resource: string }[]>>(
        entry,
        'indexes/snippets.json',
      );

      for (const snippet of snippets[guide] ?? []) {
        body.append(element('h2', snippet.region));
        code(body, await client.text(entry, snippet.resource));
        sourceLink(snippet.source);
      }
    }

    sourceLink(path);
  } else if (route.startsWith('benchmarks/')) {
    const resource = `rendered-${route.slice(0, -1)}.json`;
    body.append(element('h1', route === 'benchmarks/' ? 'Benchmarks' : 'Full benchmark results'));

    if (manifest.resources.some(file => file.path === resource)) {
      const nodes = await client.json<ArchiveGuideNode[]>(entry, resource);
      body.append(...nodes.map(node => renderGuideNode(node, entry, route)));
    } else {
      body.append(element('p', 'Rendered benchmark results are unavailable for this release.'));
    }

    for (const file of manifest.resources.filter(file => file.kind === 'benchmark' && file.path.startsWith('packages/'))) {
      sourceLink(file.path);
    }
  } else if (route.startsWith('playground/')) {
    const detail = /^playground\/examples\/(.+)\/$/.exec(route)?.[1];
    const params = new URLSearchParams(location.search);
    const legacy = /^#\/([^/]+)\/(.+)$/.exec(location.hash);
    const requestedVersion = params.get('version') ?? legacy?.[1];

    if (requestedVersion && !['current', entry.packageVersion, entry.id].includes(requestedVersion)) {
      throw new Error(`The link requests ${requestedVersion}. Select that release to open its Playground.`);
    }

    if (params.has('project')) {
      throw new Error('Saved projects open in the Playground build that owns them.');
    }

    const linked = params.get('example') ?? legacy?.[2];
    const selection = detail ?? linked;

    if (selection) {
      if (!isResourcePath(selection)) {
        throw new Error('Invalid example path');
      }

      const requested = selection.endsWith('.js') ? selection : `${selection}.js`;
      const catalog = await client.json<Record<string, ExampleRecord[]>>(entry, 'examples/examples.json');
      const example = Object.values(catalog)
        .flat()
        .find(item => item.path === requested);

      if (!example) {
        throw new Error('Example not present in this release');
      }

      const path = `examples/${example.language === 'typescript' ? requested.replace(/\.js$/, '.ts') : requested}`;
      body.append(element('h1', example.title), element('p', example.description));

      if (example.capabilities?.length) {
        body.append(element('p', `Capabilities: ${example.capabilities.join(', ')}`));
      }

      await renderExampleMedia(body, entry, manifest, example).catch(() => undefined);

      try {
        await renderExampleRunner(body, entry, `examples/${requested}`, example.title);
      } catch {
        body.append(element('p', 'Executable preview is unavailable for this example and release.'));
      }

      const original = element('details');
      original.append(element('summary', 'Original authoring source'));
      code(original, await client.text(entry, path));
      body.append(original);
      sourceLink(path);
    } else {
      const index = await client.searchIndex(entry);
      const catalog = await client.json<Record<string, ExampleRecord[]>>(entry, 'examples/examples.json');
      const featured = new Set(
        Object.values(catalog)
          .flat()
          .filter(example => example.featured)
          .map(example => `example/${example.path}`),
      );
      body.append(element('h1', 'Example catalog'));

      const list = element('ul');

      for (const item of index
        .filter(row => row.kind === 'example')
        .sort((a, b) => Number(featured.has(b.id)) - Number(featured.has(a.id)))) {
        const row = element('li');
        appendLink(row, item.title, base + item.route);

        if (featured.has(item.id)) {
          row.append(' · Featured');
        }

        list.append(row);
      }

      body.append(list);
    }
  } else {
    const index = await client.searchIndex(entry);
    let kind: 'api' | 'guide' | null = null;
    let title = 'Release content';

    if (route.startsWith('api/')) {
      kind = 'api';
      title = 'API reference';
    } else if (route.startsWith('guide/')) {
      kind = 'guide';
      title = 'Guides';
    }

    body.append(element('h1', title));
    const form = element('form');
    const label = element('label', 'Search this release');
    const input = element('input');
    input.type = 'search';
    input.id = 'archive-search';
    label.htmlFor = input.id;
    const select = element('select');
    select.setAttribute('aria-label', 'Search version scope');

    for (const [value, title] of [
      ['selected', 'This release'],
      ['stable', 'Latest stable'],
      ['all', 'All release archives and Next'],
    ]) {
      const option = element('option', title);
      option.value = value;
      select.append(option);
    }

    const button = element('button', 'Search');
    button.type = 'submit';
    form.append(label, input, select, button);
    const list = element('ul');
    const status = element('p');
    status.setAttribute('role', 'status');
    let generation = 0;

    const show = (rows: readonly VersionSearchRecord[], version: string): void => {
      for (const row of rows.filter(item => !kind || item.kind === kind)) {
        const item = element('li');
        appendLink(item, `${row.title} (${version})`, versionRouteBase(version) + row.route);
        list.append(item);
      }
    };

    show(index, id);
    form.addEventListener('submit', event => {
      event.preventDefault();
      const request = ++generation;
      void (async () => {
        const hits = await client.searchArchives(id, input.value, select.value as VersionSearchScope);

        if (generation !== request) {
          return;
        }

        list.replaceChildren();

        for (const hit of hits.slice(0, 100)) {
          show([hit], hit.versions.includes(id) ? id : hit.versions[0]);
        }

        status.textContent = `${hits.length} matching revisions. Results retain their version identity.`;
      })().catch(error => {
        if (generation === request) {
          list.replaceChildren();
          status.textContent = String(error);
        }
      });
    });
    body.append(form, status, list);
  }

  container.replaceChildren(body);
  const anchor = location.hash.slice(1);

  if (anchor) {
    try {
      document.getElementById(decodeURIComponent(anchor))?.scrollIntoView();
    } catch {
      // Malformed URL fragments must not hide otherwise valid documentation.
    }
  }
};

if (shell) {
  void render(shell).catch(error => {
    shell.replaceChildren(element('p', `The selected archived content is unavailable: ${String(error)}`));
  });
}

const recovery = document.querySelector<HTMLElement>('[data-archive-recovery]');

if (recovery) {
  const form = recovery.querySelector('form')!;
  const input = form.querySelector('input')!;
  const scope = form.querySelector('select')!;
  const status = recovery.querySelector<HTMLElement>('[role="status"]')!;
  const list = recovery.querySelector('ul')!;
  input.value = missingPageQuery(location.pathname);
  let generation = 0;

  const search = async (): Promise<void> => {
    const request = ++generation;
    list.replaceChildren();

    if (!input.value.trim()) {
      status.textContent = '';

      return;
    }

    status.textContent = 'Searching available archives…';

    try {
      const hits = await client.searchArchives(null, input.value, scope.value as VersionSearchScope);

      if (request !== generation) {
        return;
      }

      for (const hit of hits.slice(0, 12)) {
        const item = element('li');
        appendLink(item, `${hit.title} (${hit.versions[0]})`, versionRouteBase(hit.versions[0]) + hit.route);
        list.append(item);
      }

      status.textContent = hits.length
        ? `${hits.length} matching revisions; showing up to 12.`
        : 'No matching content in the selected archive scope.';
    } catch {
      if (request === generation) {
        status.textContent = 'Archive search is unavailable. Use the navigation links instead.';
      }
    }
  };

  form.addEventListener('submit', event => {
    event.preventDefault();
    void search();
  });
  scope.addEventListener('change', () => void search());

  if (input.value) {
    void search();
  }
}
