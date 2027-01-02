import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { GUIDE_CHAPTER_BY_PATH, GUIDE_CHAPTERS, GUIDE_MOVED_SECTIONS } from '../../site/src/lib/guide-structure';
import { describeListing, describeSnippet, describeSnippetText, requiresPlayground } from '../../site/src/lib/snippet-context';

const bodyOf = (path: string): string => readFileSync(`site/src/content/guide/${path}.mdx`, 'utf8');
const proseOf = (path: string): string => bodyOf(path).replaceAll(/^```[\s\S]*?^```/gmu, '');
const headingIds = (path: string): Set<string> =>
  new Set([
    ...[...proseOf(path).matchAll(/^#{2,4} (.+)$/gmu)].map(([, heading]) =>
      heading
        .toLowerCase()
        .replaceAll(/[^a-z0-9 -]/gu, '')
        .replaceAll(' ', '-'),
    ),
    ...[...bodyOf(path).matchAll(/<a id="([^"]+)"/gu)].map(([, id]) => id),
  ]);

describe('snippet context', () => {
  it('distinguishes Playground dependencies from public imports', () => {
    expect(requiresPlayground("import { startExample } from '@examples/runtime';")).toBe(true);
    expect(requiresPlayground('import { assets } from "@codexo/exojs-assets";')).toBe(true);
    expect(requiresPlayground("import './scene';")).toBe(true);
    expect(requiresPlayground("import { Sprite } from '@codexo/exojs/rendering';")).toBe(false);
  });

  const source = [
    "import { Application, Scene } from '@codexo/exojs';",
    "import type { Texture } from '@codexo/exojs';",
    'const SPEED = 4;',
    'class Play extends Scene {',
    '  private x = 0;',
    '  private art!: Texture;',
    '  override update(delta: number): void {',
    '    // #region guide:body',
    '    const step = SPEED * delta;',
    '    this.x += step;',
    '    // #endregion guide:body',
    '  }',
    '}',
    '// #region guide:start',
    'const app = new Application({ scenes: { Play } });',
    'await app.start(Play);',
    '// #endregion guide:start',
  ].join('\n');

  it('names the method, constants and fields an excerpt relies on, but not its own locals', () => {
    expect(describeSnippetText(source, 'play.ts', 'body')).toEqual({
      kind: 'excerpt',
      imports: [],
      declaredElsewhere: ['SPEED', 'delta', 'this.x'],
      enclosing: 'Play.update()',
      needsExampleProject: false,
    });
  });

  it('lists only the imports the excerpt uses', () => {
    const context = describeSnippetText(source, 'play.ts', 'start');

    expect(context.kind).toBe('excerpt');
    expect(context.imports).toEqual(["import { Application } from '@codexo/exojs';"]);
    expect(context.declaredElsewhere).toEqual(['Play']);
  });

  it('keeps type-only imports type-only', () => {
    const text = ["import type { Texture } from '@codexo/exojs';", '// #region guide:a', 'let art: Texture;', '// #endregion guide:a'].join(
      '\n',
    );

    expect(describeSnippetText(text, 'a.ts', 'a').imports).toEqual(["import type { Texture } from '@codexo/exojs';"]);
  });

  it('distinguishes asset inputs, project entries and isolated declarations', () => {
    const context = describeSnippet('examples/guide-fixtures/first-movement.ts', 'first-movement');
    expect(describeListing("import { Main } from './main';", context).label).toBe('Project file');

    for (const path of ['coin.ogg', 'font.woff2', 'map.json', 'hero.svg', 'shader.wgsl']) {
      expect(describeListing(`await load('${path}');`, context).label).toBe('Needs assets');
    }

    expect(describeListing('const data = await response.json();', context).assets).toBe(false);
    expect(describeSnippet('examples/showcase/collect-survive.ts', 'constants').kind).toBe('excerpt');
    expect(describeListing('', describeSnippetText(source, 'play.ts', 'start')).packages).toEqual(['@codexo/exojs']);
  });

  it('separates complete programs, modules and excerpts in the maintained sources', () => {
    expect(describeSnippet('examples/guide-fixtures/first-movement.ts', 'first-movement').kind).toBe('program');
    expect(describeSnippet('examples/guides/orbit/orbit.ts', 'orbit').kind).toBe('module');
    expect(describeSnippet('examples/guides/audio-basics/audio-scene.ts', 'audio-scene').kind).toBe('excerpt');
    expect(describeSnippet('examples/guides/character-movement/animated-character.ts', 'animated-character')).toMatchObject({
      kind: 'program',
      needsExampleProject: true,
    });
  });
});

describe('guide excerpts and previews', () => {
  it.each(GUIDE_CHAPTERS.map(chapter => chapter.path))('%s does not present the private demo library as installable', path => {
    expect(proseOf(path)).not.toMatch(/workspace `@codexo\/exojs-assets`/u);
  });

  it.each(GUIDE_CHAPTERS.map(chapter => chapter.path))('%s names only keys its previews listen to', path => {
    const digits = ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'];
    const key = String.raw`(Space|Escape|Esc|Tab|[A-Z]|\d)\b`;
    const press = new RegExp(String.raw`\b[Pp]ress ${key}(?: (?:and|or) ${key})?`, 'gu');

    for (const [, chapter, slug, caption] of bodyOf(path).matchAll(
      /<ExamplePreview chapter="([^"]+)" slug="([^"]+)" \/>\s*\n([^\n<#`][^\n]*)/gu,
    )) {
      const source = readFileSync(`examples/${chapter}/${slug}.ts`, 'utf8');

      for (const [, ...names] of caption.matchAll(press)) {
        for (const name of names.filter(Boolean)) {
          expect(source).toContain(`Keyboard.${name === 'Esc' ? 'Escape' : (digits[Number(name)] ?? name)}`);
        }
      }
    }
  });

  it('forwards sections that moved to another chapter', () => {
    for (const [from, { to, sections }] of Object.entries(GUIDE_MOVED_SECTIONS)) {
      expect(GUIDE_CHAPTER_BY_PATH.has(from)).toBe(true);
      const source = headingIds(from);
      const target = headingIds(to);

      for (const section of sections) {
        expect(target).toContain(section);
        expect(source).not.toContain(section);
      }
    }
  });
});

describe('published guide material', () => {
  it.each(GUIDE_CHAPTERS)('ships a poster for each scene and uses real inputs in $path', ({ path }) => {
    const body = bodyOf(path);
    expect(body).not.toMatch(/\bdeclare const\b/u);

    for (const [, file] of body.matchAll(/<SourceSnippet\b[^>]*source="([^"]+)"/gu)) {
      expect(readFileSync(file, 'utf8')).not.toMatch(/\bdeclare const\b/u);
    }

    for (const [, chapter, slug] of body.matchAll(/<ExamplePreview\s+chapter="([\w-]+)"\s+slug="([\w-]+)"/gu)) {
      const poster = readFileSync(`site/public/guide-posters/${chapter}/${slug}.webp`);
      expect(poster.toString('ascii', 8, 12)).toBe('WEBP');
    }
  });
});
