import { globSync, readdirSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { GUIDE_CHAPTER_BY_PATH, GUIDE_CHAPTERS, GUIDE_REDIRECTS } from '../../site/src/lib/guide-structure';
import { describeOrbit } from '../../site/src/lib/orbit-lesson';
import { SERIALIZATION_VERSION } from '../../src/core/serialization/types';
import { Container } from '../../src/rendering/Container';

const readChapter = (path: string): string => readFileSync(`site/src/content/guide/${path}.mdx`, 'utf8');

/** Prose with its line numbers. Fenced code is typechecked separately. */
const proseLines = (body: string): Array<[number, string]> => {
  let fenced = false;

  return body.split('\n').flatMap((line, index): Array<[number, string]> => {
    if (/^\s*```/u.test(line)) {
      fenced = !fenced;

      return [];
    }

    return fenced ? [] : [[index + 1, line]];
  });
};

/** Every public name in the generated reference, with the entries that export it. */
const readPublicEntries = (): Map<string, Set<string>> => {
  const directory = 'site/src/content/api';
  const entries = new Map<string, Set<string>>();
  const add = (name: string, entry: string) => entries.set(name, (entries.get(name) ?? new Set()).add(entry));

  for (const file of readdirSync(directory).filter(name => name.endsWith('.json'))) {
    const page = JSON.parse(readFileSync(`${directory}/${file}`, 'utf8')) as {
      symbol: string;
      kind: string;
      importPath: string;
      sections: Array<{ members: Array<{ name: string }> }>;
    };

    add(page.symbol, page.importPath);

    if (/functions|constants/u.test(page.kind) || file.includes('functions')) {
      page.sections.flatMap(section => section.members).forEach(member => add(member.name, page.importPath));
    }
  }

  return entries;
};

describe('guide accuracy', () => {
  it('names an entry that exports the symbol whenever prose says where to import it', () => {
    const entries = readPublicEntries();
    const wrong: string[] = [];
    let checked = 0;

    for (const { path } of GUIDE_CHAPTERS) {
      for (const [line, text] of proseLines(readChapter(path))) {
        for (const [, name, words, entry] of text.matchAll(
          /`([A-Za-z]\w+)(?:\([^`]*\))?`((?: \w+){0,3}) from `(@codexo\/exojs[\w/-]*)`/gu,
        )) {
          const owners = entries.get(name);

          // Leave names outside the reference, such as shader includes, to the reader.
          if (!owners) {
            continue;
          }

          checked++;

          if (!owners.has(entry)) {
            wrong.push(`${path}:${line} \`${name}\`${words} from ${entry}, exported by ${[...owners].join(', ')}`);
          }
        }
      }
    }

    expect(wrong).toEqual([]);
    expect(checked).toBeGreaterThan(0);
  });

  it('documents declaration merging on the public rendering entry', () => {
    const source = readFileSync('src/rendering/text/TextStyle.ts', 'utf8');
    const api = readFileSync('site/src/content/api/font-registry.json', 'utf8');
    const entry = '@codexo/exojs/rendering';

    expect(source).toContain(`declare module '${entry}'`);
    expect(api).toContain(`declare module '${entry}'`);
  });

  it('refers to chapters by a name that still exists', () => {
    // Titles of the chapters behind GUIDE_REDIRECTS. Their old URLs redirect, but no page has these names.
    const retired =
      /\[(?:Migrating to path-based assets|(?:the )?v0\.20 migration guide|Backend selection|Audio-reactive visualization|Render pipeline debugging|UI patterns|Troubleshooting|Game feel|Split screen)\]/u;
    const stale = GUIDE_CHAPTERS.flatMap(({ path }) =>
      proseLines(readChapter(path)).flatMap(([line, text]) => (retired.test(text) ? [`${path}:${line} ${retired.exec(text)?.[0]}`] : [])),
    );

    expect(stale).toEqual([]);
    expect(Object.keys(GUIDE_REDIRECTS).every(path => !GUIDE_CHAPTER_BY_PATH.has(path))).toBe(true);
  });

  it('dates features by release, not by a development build that later ships', () => {
    // These phrases were true when written and turned false with the next release.
    const expiring = /current development version|\bOn Next,|, Next provides/u;
    const stale = GUIDE_CHAPTERS.flatMap(({ path }) =>
      proseLines(readChapter(path)).flatMap(([line, text]) => (expiring.test(text) ? [`${path}:${line} ${expiring.exec(text)?.[0]}`] : [])),
    );

    expect(stale).toEqual([]);
  });

  it('describes the document version that the serializer writes', () => {
    expect(readChapter('runtime/serialization-and-prefabs')).toContain(`## Document version ${SERIALIZATION_VERSION} `);
    expect(readChapter('runtime/serialization-and-prefabs')).toContain(`Scenes and prefabs write \`version: ${SERIALIZATION_VERSION}\`.`);
  });

  it('agrees with the pager about the neighbouring chapter', () => {
    const wrong: string[] = [];

    GUIDE_CHAPTERS.forEach(({ path }, index) => {
      const body = readChapter(path);
      const neighbour = { next: GUIDE_CHAPTERS[index + 1]?.path, previous: GUIDE_CHAPTERS[index - 1]?.path };

      for (const [line, text] of proseLines(body)) {
        for (const [phrase, direction] of text.matchAll(/\b(next|previous) (?:chapter|section)\b(?=[^.]{0,4}\[|\]\()/giu)) {
          const target = /\]\(\/ExoJS\/guide\/([^/]+\/[^/#)]+)/u.exec(text.slice(text.indexOf(phrase)))?.[1];

          if (target !== neighbour[direction.toLowerCase() as 'next' | 'previous']) {
            wrong.push(`${path}:${line} "${phrase}" links to ${target}`);
          }
        }

        const own = /in their own chapter, \[[^\]]+\]\(\/ExoJS\/guide\/([^/]+\/[^/#)]+)/u.exec(text)?.[1];

        if (own === path) {
          wrong.push(`${path}:${line} calls a section of this page another chapter`);
        }
      }

      const closing = body.split(/^## Where to go next$/mu)[1];
      const target = closing && /^Continue with \[[^\]]+\]\(\/ExoJS\/guide\/([^/]+\/[^/#)]+)/mu.exec(closing)?.[1];

      if (target && target !== neighbour.next) {
        wrong.push(`${path} continues with ${target}, the pager with ${neighbour.next}`);
      }
    });

    expect(wrong).toEqual([]);
  });

  it('keeps the engine tint out of custom mesh examples while its scale differs per backend', () => {
    // WebGL2 supplies `u_tint` as 0..255 and WebGPU as 0..1, so a shader that multiplies by it turns white on WebGL2.
    const readers = globSync('examples/**/*.ts', { exclude: ['**/node_modules/**'] }).filter(file =>
      /\buniform vec4 u_tint\b|\bu_mesh\.tint\b/u.test(readFileSync(file, 'utf8')),
    );

    expect(readers).toEqual([]);
  });

  it('draws the rotated child where the engine puts it', () => {
    const parent = new Container().setPosition(100, 50);
    const child = new Container().setPosition(20, 0);
    parent.addChild(child);
    parent.setRotation(90);
    const { x, y } = child.getWorldTransform();
    const position = `(${Math.round(x)}, ${Math.round(y)})`;
    const [, rotated] = readFileSync('site/src/components/GuideDiagram.astro', 'utf8').split('Parent rotation: 90 degrees');

    expect(/Child world position: <code>([^<]+)<\/code>/u.exec(rotated)?.[1]).toBe(position);
    expect(readChapter('runtime/scene-graph')).toContain(`the same child origin becomes world \`${position}\``);

    // The sketch and its text alternative have to show the same direction.
    const [, parentY] = /class="parent" cx="\d+" cy="(\d+)"/u.exec(rotated)!;
    const [, childY] = /class="child" cx="\d+" cy="(\d+)"/u.exec(rotated)!;
    expect(Math.sign(Number(childY) - Number(parentY))).toBe(Math.sign(y - parent.y));
    expect(/aria-label="([^"]+)"/u.exec(rotated)?.[1]).toContain(`world ${Math.round(x)}, ${Math.round(y)}`);
  });

  it('shows the radius that the orbit exercise asks the reader to watch', () => {
    expect(describeOrbit({ radius: 166, speed: 0 })).toContain('radius 166');
    expect(describeOrbit({ radius: 0, speed: 0 })).toContain('radius 0');
    expect(describeOrbit({ radius: 166, speed: 45 })).toBe('Orbit · radius 166 · 8 s per turn');
    expect(describeOrbit({ radius: 0, speed: 90 })).toBe('Spin · radius 0 · 4 s per turn');
  });
});
