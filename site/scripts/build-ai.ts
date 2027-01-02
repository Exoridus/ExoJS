import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { strToU8, unzipSync, zipSync } from 'fflate';

import { assertSiteBuildIdentity, SITE_BUILD_FILE, type SiteBuildIdentity } from '../../scripts/pages/site-manifest';
import { API_SNAPSHOT, decodeApiSnapshot } from '../../scripts/pages/versioned/api-snapshot.ts';
import routing from '../ai/skills.json';
import { type ApiSymbolData } from '../src/lib/api-schema';
import { getRunnableExamples } from '../src/lib/examples-catalog';
import { GUIDE_CHAPTERS } from '../src/lib/guide-structure';
import { guideText } from './ai/guide-text';
import { readPublicApi } from './ai/public-api';

const site = resolve(import.meta.dirname, '..');
const repo = resolve(site, '..');
const project = 'https://github.com/Exoridus/ExoJS';
const json = (value: unknown): string => `${JSON.stringify(value)}\n`;
const read = (file: string): string => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const digest = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const order = (a: string, b: string): number => (a < b ? -1 : a === b ? 0 : 1);

const archive = (files: Record<string, string>): Uint8Array => {
  const paths = Object.keys(files).sort(order);
  const bytes = zipSync(Object.fromEntries(paths.map(path => [path, strToU8(files[path])])), { mtime: new Date(2000, 0, 1) });
  const extracted = unzipSync(bytes);

  if (Object.keys(extracted).length !== paths.length || paths.some(path => digest(extracted[path]) !== digest(strToU8(files[path])))) {
    throw new Error('Skill ZIP failed its round-trip integrity check.');
  }

  return bytes;
};

const loadSkills = () => {
  const location = join(site, 'ai', 'skills');
  const descriptions = new Set<string>();
  const entries = readdirSync(location).sort(order);

  if (entries.length !== Object.keys(routing).length) {
    throw new Error('Every Skill needs one resource map.');
  }

  return entries.map(name => {
    const resources = routing[name as keyof typeof routing];
    const path = join(location, name, 'SKILL.md');

    if (!resources || !/^exojs-[a-z]+(?:-[a-z]+)*$/.test(name) || !lstatSync(path).isFile()) {
      throw new Error(`Invalid Skill directory: ${name}`);
    }

    const text = read(path);
    const metadata = /^---\nname: ([a-z-]+)\ndescription: ([^\n]+)\n---\n\n([\s\S]+)$/.exec(text);
    const description = metadata?.[2];

    if (
      metadata?.[1] !== name ||
      !description ||
      description.length > 1024 ||
      descriptions.has(description) ||
      metadata[3].length > 5000 ||
      !text.includes('](references/resources.md)')
    ) {
      throw new Error(`Invalid or duplicated metadata or resource reference in ${name}`);
    }

    descriptions.add(description);

    return { name, description, text, resources };
  });
};

export const buildAiResources = (dist: string, identity: SiteBuildIdentity): Map<string, Uint8Array> => {
  const { channel, packageVersion, sourceSha } = identity;
  const snapshot = { channel, packageVersion, sourceSha };
  const displayVersion = `${channel === 'next' ? 'Next snapshot' : 'Stable build'} · ${packageVersion} · ${sourceSha}`;
  const source = `${project}/blob/${sourceSha}/`;
  const builtPage = (route: string): string | undefined => [route, `en/${route}`].find(path => existsSync(join(dist, path, 'index.html')));

  const page = (route: string): string => {
    const path = builtPage(route);

    if (!path) {
      throw new Error(`Missing built page: ${route}`);
    }

    return path;
  };

  const apiRoutes = new Map<string, string>();
  const noPublicConstructor = new Set<string>();
  const pages = decodeApiSnapshot(readFileSync(join(dist, API_SNAPSHOT)), identity) as Record<string, ApiSymbolData>;

  for (const [slug, metadata] of Object.entries(pages)) {
    const url = page(`api/${slug}/`);

    if (metadata.kind === 'class' && metadata.counts.constructors === 0) {
      noPublicConstructor.add(`${metadata.importPath}#${metadata.symbol}`);
    }

    const exported = metadata.sections.some(section => section.id === 'import' && section.importLine);
    const names = exported
      ? [metadata.symbol]
      : metadata.sections
          .filter(section => section.id === 'functions' || section.id === 'constants')
          .flatMap(section => section.members.map(member => member.name));

    for (const name of names) {
      apiRoutes.set(`${metadata.importPath}#${name}`, url);
    }
  }

  // Both compiler entry points re-export these authoring declarations.
  for (const runtime of ['jsx-runtime', 'jsx-dev-runtime']) {
    for (const name of ['Fragment', 'JSX']) {
      const canonical = apiRoutes.get(`@codexo/exojs/jsx#${name}`);

      if (canonical) {
        apiRoutes.set(`@codexo/exojs/${runtime}#${name}`, canonical);
      }
    }
  }

  const packages = readPublicApi(repo);

  if (packages[0]?.version !== packageVersion) {
    throw new Error('Core declarations and site version disagree.');
  }

  const output = new Map<string, Uint8Array>();

  const add = (path: string, value: string | Uint8Array): void => {
    if (output.has(path)) {
      throw new Error(`Duplicate AI resource path: ${path}`);
    }

    output.set(path, typeof value === 'string' ? strToU8(value) : value);
  };

  const entryPoints = packages.flatMap(pkg =>
    pkg.entryPoints.map(entry => {
      const detail = `ai/api/${entry.importPath.replace(/^@/, '')}.json`;
      const symbols = entry.symbols.map(symbol => {
        const id = `${entry.importPath}#${symbol.name}`;
        const reference = apiRoutes.get(id);

        if (!reference && (pkg.name === '@codexo/exojs' || pkg.name === '@codexo/exojs-react')) {
          throw new Error(`Missing reference page for ${id}`);
        }

        apiRoutes.delete(id);

        // Removing an @internal constructor from a declaration can cause
        // TypeScript to infer a zero-argument constructor that does not exist.
        const contract = noPublicConstructor.has(id) && 'signatures' in symbol ? { ...symbol, signatures: [] } : symbol;

        return { id, ...contract, ...(reference ? { reference } : {}) };
      });
      add(detail, json({ schemaVersion: 1, snapshot, package: pkg.name, packageVersion: pkg.version, ...entry, symbols }));

      return {
        package: pkg.name,
        packageVersion: pkg.version,
        importPath: entry.importPath,
        runtime: entry.runtime,
        detail,
        symbols: symbols.map(({ id, name, kind, value, reference }) => ({ id, name, kind, value, reference })),
      };
    }),
  );

  if (apiRoutes.size) {
    throw new Error(`Reference imports absent from declarations: ${[...apiRoutes.keys()].join(', ')}`);
  }

  add('ai/api.json', json({ schemaVersion: 1, snapshot, entryPoints }));

  const routeLink = (url: string): string => {
    const path = url.replace(/^en\//, '');
    const address = path.split(/[?#]/, 1)[0]!;

    if (address.startsWith('ai/') || address.endsWith('.txt')) {
      return url;
    }

    const canonical = builtPage(address);

    return canonical ? `${canonical}${path.slice(address.length)}` : url;
  };

  const guideFiles = new Map<string, string>();
  const guides = GUIDE_CHAPTERS.map(chapter => {
    const id = chapter.path;
    const path = [`site/src/content/guide/${id}.mdx`, `site/src/content/guide/${id}.md`].find(file => existsSync(join(repo, file)));

    if (!path) {
      throw new Error(`Guide source is missing: ${id}`);
    }

    const url = page(`guide/${id}/`);
    const body = guideText(read(join(repo, path)), link => `./${routeLink(link)}`);
    const title = /^# (.+)$/m.exec(body)?.[1] ?? id;
    const text = `ai/guides/${id}.md`;
    const relativeRoot = relative(dirname(text), '.').replaceAll('\\', '/');
    guideFiles.set(id, body);
    add(
      text,
      `> ${displayVersion}\n\n[Rendered guide](${relativeRoot}/${url})\n\n${guideText(read(join(repo, path)), link => `${relativeRoot}/${routeLink(link)}`)}\n`,
    );

    return { id, title, url, text, source: source + path, goals: chapter.learningGoals };
  });
  const examples = getRunnableExamples().map(example => {
    const id = example.path.replace(/\.js$/, '');
    const file = [`examples/${id}.ts`, `examples/${id}.tsx`, `examples/${id}.js`].find(path => existsSync(join(repo, path)));

    return {
      id,
      title: example.title,
      description: example.description,
      url: page(`playground/examples/${id}/`),
      capabilities: example.capabilities ?? [],
      backend: example.backend,
      ...(file ? { source: source + file } : {}),
    };
  });
  const guideById = new Map(guides.map(guide => [guide.id, guide]));
  const exampleById = new Map(examples.map(example => [example.id, example]));
  const entryByPath = new Map(entryPoints.map(entry => [entry.importPath, entry]));
  const combined: Record<string, string> = {};
  const skills = loadSkills().map(skill => {
    const guides = skill.resources.guides.map(id => {
      const guide = guideById.get(id);

      if (!guide) {
        throw new Error(`${skill.name} references an unknown guide: ${id}`);
      }

      return guide;
    });
    const examples = skill.resources.examples.map(id => {
      const example = exampleById.get(id);

      if (!example?.source) {
        throw new Error(`${skill.name} references an example without public source: ${id}`);
      }

      return example;
    });
    const starter =
      skill.name === 'exojs-core'
        ? ['src/main.ts', 'src/scenes/MainScene.ts'].map(path => {
            const file = `packages/create-exo-app/templates/minimal/${path}`;

            return { path: `${skill.name}/references/minimal/${path}`, text: read(join(repo, file)) };
          })
        : [];
    const imports = Object.entries(skill.resources.imports).map(([path, names]) => {
      const entry = entryByPath.get(path);

      if (!entry || names.some(name => !entry.symbols.some(symbol => symbol.name === name))) {
        throw new Error(`${skill.name} references unavailable exports from ${path}: ${names.join(', ')}`);
      }

      return `- \`${path}\`${names.length > 0 ? `: ${names.map(name => `\`${name}\``).join(', ')}` : ''}`;
    });

    for (const match of skill.text.matchAll(/`(@codexo\/[^ `]+)`/g)) {
      if (!Object.hasOwn(skill.resources.imports, match[1]!)) {
        throw new Error(`${skill.name} lacks an export check for ${match[1]}`);
      }
    }

    const verifiedSymbols = new Set<string>(Object.values(skill.resources.imports).flat());

    for (const [, name] of skill.text.matchAll(/`([A-Z][A-Za-z0-9]+)`/g)) {
      if (!verifiedSymbols.has(name!)) {
        throw new Error(`${skill.name} lacks an export check for ${name}`);
      }
    }

    const references = [
      '# Version and resources',
      '',
      displayVersion,
      '',
      'Use the matching installed declarations for complete signatures.',
      '',
      '## Public imports',
      '',
      ...imports,
      '',
      '## Guides at this revision',
      '',
      ...guides.map(guide => `- [${guide.title}](${guide.source})`),
      '',
      ...(starter.length > 0
        ? [
            '## Minimal app starter',
            '',
            ...starter.map(file => {
              const path = file.path.split('/references/')[1]!;

              return `- [${path}](${path})`;
            }),
            '',
          ]
        : []),
      '## Playground source at this revision',
      '',
      'These examples run in the matching Playground. Adapt their application code to a standalone starter to replace Playground helpers and demo assets.',
      '',
      ...examples.map(example => `- [${example.title}](${example.source})`),
      '',
    ].join('\n');
    const files = { [`${skill.name}/SKILL.md`]: skill.text, [`${skill.name}/references/resources.md`]: references };

    for (const file of starter) {
      files[file.path] = file.text;
    }

    Object.assign(combined, files);

    for (const [file, text] of Object.entries(files)) {
      add(`ai/skills/${file}`, text);
    }

    const zip = archive(files);
    const path = `ai/skills/${skill.name}.zip`;
    add(path, zip);

    return {
      name: skill.name,
      description: skill.description,
      path,
      sha256: digest(zip),
      guides: skill.resources.guides,
      examples: skill.resources.examples,
    };
  });

  const bundle = archive(combined);
  add('ai/skills.zip', bundle);
  add(
    'ai/index.json',
    json({
      schemaVersion: 1,
      snapshot,
      packages: packages.map(({ name, version }) => ({ name, version })),
      api: 'ai/api.json',
      bundle: { path: 'ai/skills.zip', sha256: digest(bundle) },
      guides,
      examples,
      skills,
    }),
  );
  add(
    'llms.txt',
    [
      '# ExoJS',
      '',
      `> TypeScript-first browser runtime for games and interactive apps. ${displayVersion}.`,
      '',
      'Check the installed package version before using this documentation. A Next snapshot also requires a matching revision.',
      '',
      '## Documentation',
      '',
      `- [AI-assisted development](./${page('guide/getting-started/setup/')})`,
      '- [Version, guides, examples and Skill downloads](./ai/index.json)',
      '- [Public API index](./ai/api.json)',
      ...skills.map(skill => `- [${skill.name}](./ai/skills/${skill.name}/SKILL.md): ${skill.description}`),
      '',
      '## Optional',
      '',
      '- [Full Guide text](./llms-full.txt): All maintained Guide chapters with source-backed snippets.',
      '',
    ].join('\n'),
  );
  add('llms-full.txt', `# ExoJS Guide\n\n> ${displayVersion}\n\n${[...guideFiles.values()].join('\n\n---\n\n')}\n`);

  return output;
};

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [flag] = process.argv.slice(2);

  if (flag && flag !== '--check') {
    throw new Error(`Unknown option: ${flag}`);
  }

  const dist = join(site, 'dist');
  const identity = JSON.parse(read(join(dist, SITE_BUILD_FILE))) as SiteBuildIdentity;
  assertSiteBuildIdentity(identity);

  const resources = buildAiResources(dist, identity);

  for (const [file, bytes] of resources) {
    const path = join(dist, file);

    if (flag === '--check') {
      if (!existsSync(path) || !readFileSync(path).equals(bytes)) {
        throw new Error(`AI resource is missing or stale: ${file}`);
      }
    } else {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, bytes);
    }
  }

  console.log(
    `[build:ai] ${flag === '--check' ? 'Verified' : 'Built'} ${resources.size} versioned resources for ${identity.channel} ${identity.packageVersion}`,
  );
}
