import { existsSync, readdirSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { openGate, replayMove } from '../../examples/guides/network/prediction';
import { getRunnableExamples } from '../../site/src/lib/examples-catalog';
import { GUIDE_CHAPTER_BY_PATH, GUIDE_CHAPTERS, GUIDE_REDIRECTS } from '../../site/src/lib/guide-structure';
import { extractSnippetRegion } from '../../site/src/lib/source-snippets';

describe('guide workshop', () => {
  const paths = new Set(getRunnableExamples().map(example => example.path));

  for (const chapter of GUIDE_CHAPTERS) {
    it(`${chapter.path} embeds real files and named regions`, () => {
      const body = readFileSync(`site/src/content/guide/${chapter.path}.mdx`, 'utf8');

      for (const [tag, component] of body.matchAll(/<(ExamplePreview|SourceSnippet)\b[^>]*\/>/gu)) {
        const props = Object.fromEntries([...tag.matchAll(/(\w+)="([^"]+)"/gu)].map(([, key, value]) => [key, value]));

        if (component === 'SourceSnippet') {
          expect(extractSnippetRegion(props.source, props.region).trim()).not.toBe('');
        } else {
          const path = `${props.chapter}/${props.slug}`;
          expect(paths.has(`${path}.js`)).toBe(true);
          expect(existsSync(`examples/${path}.ts`)).toBe(true);
        }
      }

      expect(body).not.toMatch(/npm (?:i|install) [^\n]*@codexo\/exojs-(?:demo-)?assets\b/u);
    });
  }

  it('uses the same media URLs in the Playground and the standalone lessons', () => {
    for (const [chapter, source, region] of [
      ['recipes/gameplay-collision', 'examples/guides/gameplay-collision/enemy-sensors.ts', 'enemy-sensors'],
      ['rendering/gltf-character', 'examples/guides/gltf/actor.ts', 'actor'],
      ['assets/loading-and-resources', 'examples/guides/model-b-plus/lazy-sprite.ts', 'lazy-sprite'],
      ['getting-started/your-first-scene', 'examples/guides/orbit/main.ts', 'main'],
    ] as const) {
      const body = readFileSync(`site/src/content/guide/${chapter}.mdx`, 'utf8');
      const program = extractSnippetRegion(source, region);
      expect(program).not.toMatch(/@examples\/|@codexo\/exojs-assets/u);
      const prefix = /basePath: '([^']+)'/u.exec(program)?.[1] ?? '';
      const files = [...program.matchAll(/'([^']+\.(?:png|svg|glb))'/gu)].map(match => prefix + match[1]);
      expect(files.length).toBeGreaterThan(0);

      for (const file of files) {
        expect(body).toContain(`](/ExoJS/${file})`);
        expect(body).toContain(`public/${file.slice(0, file.lastIndexOf('/') + 1)}`);
        const path = file.startsWith('guide-art/') ? `site/public/${file}` : file.replace('vendor/exojs-assets/media/', 'examples/assets/');
        expect(existsSync(path)).toBe(true);
      }
    }
  });

  it('keeps the first scene on the starter import and reading path', () => {
    const body = readFileSync('site/src/content/guide/getting-started/your-first-scene.mdx', 'utf8');
    expect(body).not.toContain('import `Sprite` from `@codexo/exojs`');
    const index = GUIDE_CHAPTERS.findIndex(chapter => chapter.path === 'getting-started/your-first-scene');
    expect(body).toContain(`<NextStep href="/ExoJS/guide/${GUIDE_CHAPTERS[index + 1].path}/"`);
  });

  it('keeps fenced API examples separate from prose and preserves line comments', () => {
    const directory = 'site/src/content/api';
    const examples = new Map<string, string[]>();

    for (const file of readdirSync(directory).filter(name => name.endsWith('.json'))) {
      const page = JSON.parse(readFileSync(`${directory}/${file}`, 'utf8')) as {
        description: string;
        sections: Array<{ paragraphs: string[] }>;
      };
      expect(page.description).not.toContain('```');
      const blocks = page.sections.flatMap(section => section.paragraphs.filter(text => text.includes('```')));

      for (const block of blocks) {
        if (block.includes("declare module '@codexo/exojs'")) {
          expect(block).toContain("import '@codexo/exojs';");
        }

        expect(block).toMatch(/^```\w*\n[\s\S]+\n```$/u);
      }

      if (blocks.length) {
        examples.set(file, blocks);
      }
    }

    expect(examples.get('audio-generator.json')?.join('\n')).toMatch(/\/\/ \.\.\.later\nif \('detune' in voice\)/u);
    expect(examples.get('shader-filter.json')?.join('\n')).toContain('#version 300 es\n');
  });

  it('resolves former chapter paths directly and keeps them out of navigation', () => {
    for (const [from, to] of Object.entries(GUIDE_REDIRECTS)) {
      expect(GUIDE_CHAPTER_BY_PATH.has(from)).toBe(false);
      const [path, fragment] = to.split('#');
      expect(GUIDE_CHAPTER_BY_PATH.has(path)).toBe(true);
      const body = readFileSync(`site/src/content/guide/${path}.mdx`, 'utf8');
      const sections = [...body.matchAll(/^## (.+)$/gmu)].map(([, heading]) =>
        heading
          .toLowerCase()
          .replace(/[^a-z0-9 -]/gu, '')
          .replaceAll(' ', '-'),
      );
      expect(sections).toContain(fragment);
    }
  });

  it('keeps intent receipts separate from the replicated gate state', () => {
    expect(openGate(true)).toEqual({ before: false, after: true, results: ['accepted', 'stale'] });
    expect(openGate(false)).toEqual({ before: false, after: true, results: ['accepted'] });
  });

  it('replays the remaining move once, whether the first move succeeded or hit the gate', () => {
    for (const blocked of [true, false]) {
      const [start, sent, replayed, settled] = replayMove(blocked);
      expect(start.local).toBe(4);
      expect(sent.pending).toBe(2);
      expect(replayed).toMatchObject({
        server: blocked ? 4 : 5,
        local: blocked ? 3 : 4,
        pending: 1,
        replayed: 1,
        correction: blocked ? 1 : 0,
      });
      expect(settled).toMatchObject({ local: blocked ? 3 : 4, server: blocked ? 3 : 4, pending: 0, replayed: 0 });
    }
  });
});
