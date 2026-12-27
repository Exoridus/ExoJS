// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import catalog from '../../docs/curation/catalog.json';
import {
  getCuratedExamples,
  getNextPlaygroundHighlight,
  getPlaygroundDefault,
  getPlaygroundHighlights,
  getPlaygroundNavigation,
  PLAYGROUND_HIGHLIGHT_PATHS,
} from '../../site/src/lib/curation-catalog';
import { EXAMPLE_ALIASES, resolveExampleAlias } from '../../site/src/lib/example-aliases';
import { getAllExamples, getRunnableExamples } from '../../site/src/lib/examples-catalog';

describe('runnable curriculum preservation', () => {
  it('orders exactly the featured catalog entries without duplicating or changing them', () => {
    const entries = [...getPlaygroundNavigation().values()].flat();
    const highlights = getPlaygroundHighlights(entries);
    expect(highlights.map(example => example.path)).toEqual([...PLAYGROUND_HIGHLIGHT_PATHS]);
    expect(new Set(PLAYGROUND_HIGHLIGHT_PATHS).size).toBe(PLAYGROUND_HIGHLIGHT_PATHS.length);
    expect(new Set(entries.filter(example => example.featured === true))).toEqual(new Set(highlights));

    for (const example of highlights) {
      expect(entries.find(entry => entry.path === example.path)).toBe(example);
    }

    const first = getPlaygroundDefault(entries)!;
    expect(first.path).toBe('physics/sprite-follows-body.js');
    expect(first.capabilities).toEqual(['pointer', 'keyboard']);
    expect(getPlaygroundDefault(entries.filter(example => example !== first))).toBe(highlights[0]);
    expect(getNextPlaygroundHighlight(entries, highlights[0]!.path)).toBe(highlights[1]);
    expect(getNextPlaygroundHighlight(entries, highlights.at(-1)!.path)).toBe(highlights[0]);
    expect(getNextPlaygroundHighlight(entries, 'getting-started/hello-world.js')).toBe(highlights[0]);
  });

  it('leads with playable scenes, spatial ones among them, and leaves the first lessons to discovery', () => {
    const entries = [...getPlaygroundNavigation().values()].flat();
    const firstPage = getPlaygroundHighlights(entries).slice(0, 12);
    expect(firstPage.filter(example => example.section === 'spatial').length).toBeGreaterThanOrEqual(4);
    expect(firstPage.slice(0, 3).every(example => example.capabilities?.includes('pointer'))).toBe(true);
    expect(getPlaygroundHighlights(entries).filter(example => example.level === 'intro')).toEqual([]);
    // Without a filter the complete catalog opens with them, and the first category holds nothing else.
    expect(entries.slice(0, 4).every(example => example.level === 'intro' && example.section === 'start-here')).toBe(true);
  });

  it('respects explicit featured opt-outs and missing examples in older catalogs', () => {
    const entries = [...getPlaygroundNavigation().values()].flat();
    const physics = entries.find(example => example.path === 'physics/sprite-follows-body.js')!;
    const lesson = entries.find(example => example.path === 'getting-started/hello-world.js')!;
    expect(getPlaygroundHighlights([{ ...physics, featured: false }, lesson])).toEqual([]);
    expect(getPlaygroundDefault([lesson])).toBe(lesson);
    expect(getPlaygroundDefault([])).toBeNull();
    expect(getNextPlaygroundHighlight([], physics.path)).toBeNull();
    expect(getNextPlaygroundHighlight([physics], physics.path)).toBeNull();
  });

  it('resolves every original source and every historical alias without discarding its code', () => {
    const entries = getRunnableExamples();
    const paths = new Set(entries.map(entry => entry.path));
    expect(paths.size).toBe(entries.length);

    for (const entry of entries) {
      // The catalog addresses generated .js, but clean checkouts only track the .ts sources.
      expect(existsSync(`examples/${entry.path.replace(/\.js$/, '.ts')}`)).toBe(true);
    }

    for (const contract of catalog.contracts) {
      const path = contract.source.replace(/^examples\//, '').replace(/\.ts$/, '.js');
      expect(paths.has(path)).toBe(true);
      expect(existsSync(contract.source)).toBe(true);

      for (const destination of contract.destinations) {
        expect(existsSync(destination)).toBe(true);
      }
    }

    for (const alias of Object.keys(EXAMPLE_ALIASES)) {
      expect(paths.has(resolveExampleAlias(alias))).toBe(true);
    }
  });
  it('keeps learning paths runnable and diagnostics out of discovery', () => {
    const curated = getCuratedExamples();
    expect(curated).toHaveLength(48);
    const navigation = getPlaygroundNavigation();
    expect(new Set(curated.map(entry => entry.path)).size).toBe(48);
    const preserved = [...navigation.values()].flat();
    expect(new Set(preserved.map(entry => entry.path))).toEqual(new Set(getAllExamples().map(entry => resolveExampleAlias(entry.path))));
    expect(preserved.some(entry => entry.path === 'tilemap/hexagonal-grid.js')).toBe(true);
    expect(preserved.some(entry => entry.path === 'audio-fx/gpu-pcm-stream.js')).toBe(false);
    expect(preserved.some(entry => entry.path === 'tilemap/worker-streamed-terrain.js')).toBe(false);
    expect(preserved.some(entry => entry.path === 'filters/color-matrix-filter.js')).toBe(false);
    expect(preserved.some(entry => entry.path.startsWith('guide-fixtures/'))).toBe(false);
  });
  it('gives every target a directed, valid prerequisite and next-step path', () => {
    const entries = getCuratedExamples();

    const visit = (id: number, seen = new Set<number>()): void => {
      expect(seen.has(id)).toBe(false);
      const entry = entries.find(target => target.number === id)!;
      expect(entry).toBeDefined();

      for (const dependency of entry.prerequisites) {
        visit(dependency, new Set([...seen, id]));
      }
    };

    for (const entry of entries) {
      visit(entry.number);

      for (const id of entry.next) {
        expect(entries.some(target => target.number === id)).toBe(true);
      }
    }

    expect(entries.find(entry => entry.number === 4)?.optional).toBe(true);
    expect(entries.find(entry => entry.number === 5)?.role).toBe('capstone');
  });
});

it('pins current-source guide links to the current Playground version', () => {
  const source = readFileSync('site/src/components/ExamplePreview.astro', 'utf8');
  expect(source).toContain('${import.meta.env.BASE_URL}playground/?version=current&example=');
});
