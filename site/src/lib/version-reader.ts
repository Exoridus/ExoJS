import { apiMemberAnchor } from './api-navigation';
import { searchVersionRecords, type VersionSearchRecord } from './version-content';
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
      const index = await client.json<VersionSearchRecord[]>(entry, 'indexes/search.json');
      body.append(element('h1', 'Example catalog'));

      for (const item of index.filter(row => row.kind === 'example')) {
        const paragraph = element('p');
        appendLink(paragraph, item.title, base + item.route);
        body.append(paragraph);
      }
    }
  } else {
    const index = await client.json<VersionSearchRecord[]>(entry, 'indexes/search.json');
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
      ['all', 'All archived versions'],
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
        const indexes = new Map<string, readonly VersionSearchRecord[]>([[id, index]]);
        let searchTarget = id;

        if (select.value === 'stable') {
          const stable = await client.resolve('latest');
          searchTarget = stable.id;
          indexes.set(stable.id, await client.json<VersionSearchRecord[]>(stable, 'indexes/search.json'));
        } else if (select.value === 'all') {
          for (const version of (await client.registry()).versions.filter(version => version.id.startsWith('v'))) {
            if (version.id !== id) {
              indexes.set(version.id, await client.json<VersionSearchRecord[]>(version, 'indexes/search.json'));
            }
          }
        }

        if (generation !== request) {
          return;
        }

        list.replaceChildren();
        const hits = searchVersionRecords(indexes, searchTarget, input.value, select.value === 'all' ? 'all' : 'selected');

        for (const hit of hits.slice(0, 100)) {
          show([hit], hit.available ? searchTarget : hit.versions[0]);
        }

        status.textContent = `${hits.length} matching revisions. Results retain their version identity.`;
      })().catch(error => {
        if (generation === request) {
          status.textContent = String(error);
        }
      });
    });
    body.append(form, status, list);
  }

  container.replaceChildren(body);
  const anchor = location.hash.slice(1);

  if (anchor) {
    document.getElementById(decodeURIComponent(anchor))?.scrollIntoView();
  }
};

if (shell) {
  void render(shell).catch(error => {
    shell.replaceChildren(element('p', `The selected archived content is unavailable: ${String(error)}`));
  });
}
