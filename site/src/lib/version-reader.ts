import { apiMemberAnchor } from './api-navigation';
import { missingPageQuery } from './not-found';
import {
  ARCHIVE_GUIDE_TAGS,
  archiveGuideHref,
  type ArchiveGuideNode,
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
}

const code = (parent: HTMLElement, value: string): void => {
  const pre = element('pre');
  pre.append(element('code', value));
  parent.append(pre);
};

/** Render only inert allowlisted nodes, even if a future archive generator is defective. */
const renderGuideNode = (node: ArchiveGuideNode, version: string, locale: 'en' | 'de', route: string): Node => {
  if (typeof node === 'string') {
    return document.createTextNode(node);
  }

  if (!ARCHIVE_GUIDE_TAGS.has(node.tag) || !Array.isArray(node.children)) {
    throw new Error('Invalid rendered guide node');
  }

  const result = document.createElement(node.tag);

  for (const key of ['id', 'colspan', 'rowspan', 'aria-label'] as const) {
    const value = node.attrs?.[key];

    if (typeof value === 'string') {
      result.setAttribute(key, value);
    }
  }

  if (node.tag === 'a' && typeof node.attrs?.href === 'string') {
    const href = archiveGuideHref(node.attrs.href, version, locale, route);

    if (href) {
      result.setAttribute('href', href);
    }
  }

  result.append(...node.children.map(child => renderGuideNode(child, version, locale, route)));

  return result;
};

const render = async (container: HTMLElement): Promise<void> => {
  const id = container.dataset.version!;
  const route = container.dataset.route!;
  const locale = document.documentElement.lang === 'de' ? 'de' : 'en';
  const base = `/ExoJS/${id}/${locale}/`;
  const entry = await client.resolve(id);
  const manifest = await client.manifest(entry);
  const body = element('div');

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
        code(body, section.importLine);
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
        body.append(element('p', paragraph));
      }
    }

    if (record.sourcePath) {
      sourceLink(record.sourcePath);
    }

    sourceLink(`site/src/content/api/${symbol}.json`);
  } else if (route.startsWith('guide/') && route !== 'guide/') {
    const guide = route.slice('guide/'.length).replace(/\/$/, '');
    const path = manifest.resources.find(
      ref => ref.kind === 'guide' && ref.path.replace(/\.(md|mdx)$/, '') === `site/src/content/guide/${guide}`,
    )?.path;

    if (!path) {
      throw new Error('Guide not present in this release');
    }

    const rendered = `rendered-guides/${locale}/${guide}.json`;

    if (manifest.resources.some(ref => ref.path === rendered)) {
      const nodes = await client.json<ArchiveGuideNode[]>(entry, rendered);
      body.append(
        element('p', 'Guide rendered from the exact verified website artifact. Interactive components and media are not executed.'),
      );
      body.append(...nodes.map(node => renderGuideNode(node, id, locale, route)));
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
  } else if (route === 'playground/') {
    const requested = new URLSearchParams(location.search).get('example');

    if (requested) {
      const catalog = await client.json<Record<string, ExampleRecord[]>>(entry, 'examples/examples.json');
      const example = Object.values(catalog)
        .flat()
        .find(item => item.path === requested);

      if (!example) {
        throw new Error('Example not present in this release');
      }

      const path = `examples/${example.language === 'typescript' ? requested.replace(/\.js$/, '.ts') : requested}`;
      body.append(
        element('h1', example.title),
        element('p', example.description),
        element('p', 'Archived source. No qualified runtime is installed in this reader.'),
      );
      code(body, await client.text(entry, path));
      sourceLink(path);
    } else {
      const index = await client.searchIndex(entry);
      body.append(element('h1', 'Example catalog'));

      for (const item of index.filter(row => row.kind === 'example')) {
        const paragraph = element('p');
        appendLink(paragraph, item.title, base + item.route);
        body.append(paragraph);
      }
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
        appendLink(item, `${row.title} (${version})`, `/ExoJS/${version}/${locale}/${row.route}`);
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
        appendLink(item, `${hit.title} (${hit.versions[0]})`, `/ExoJS/${hit.versions[0]}/en/${hit.route}`);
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
