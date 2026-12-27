// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import catalog from '../../docs/curation/catalog.json';
import {
  getCuratedExamples,
  getPlaygroundDefault,
  getPlaygroundNavigation,
  orderGalleryExamples,
  PLAYGROUND_LEADING_PATHS,
} from '../../site/src/lib/curation-catalog';
import { EXAMPLE_ALIASES, resolveExampleAlias } from '../../site/src/lib/example-aliases';
import { getAllExamples, getRunnableExamples } from '../../site/src/lib/examples-catalog';
import { getExampleTopics, PLAYGROUND_TOPICS } from '../../site/src/lib/playground-topics';

describe('runnable curriculum preservation', () => {
  it('opens the gallery with the leading examples and keeps every other one behind them', () => {
    const entries = [...getPlaygroundNavigation().values()].flat();
    const ordered = orderGalleryExamples(entries);
    expect(ordered.slice(0, PLAYGROUND_LEADING_PATHS.length).map(example => example.path)).toEqual([...PLAYGROUND_LEADING_PATHS]);
    expect(ordered).toHaveLength(entries.length);
    expect(new Set(ordered)).toEqual(new Set(entries));
    const featured = entries.filter(example => example.featured === true);
    expect(new Set(ordered.slice(0, featured.length))).toEqual(new Set(featured));
    // The rest starts with the first steps.
    expect(ordered[PLAYGROUND_LEADING_PATHS.length]!.section).toBe('start-here');
  });

  it('leads with playable scenes of every kind and never repeats a kind next to itself', () => {
    const ordered = orderGalleryExamples([...getPlaygroundNavigation().values()].flat());
    const first = ordered.slice(0, 12);
    expect(first.every(example => example.capabilities?.includes('pointer') && example.level !== 'intro')).toBe(true);
    expect(first.filter(example => example.section === 'spatial').length).toBeGreaterThanOrEqual(4);
    expect(new Set(ordered.slice(0, 6).flatMap(example => getExampleTopics(example).map(topic => topic.id)))).toEqual(
      new Set(['2d', '3d', 'physics', 'effects', 'audio']),
    );

    const repeated = PLAYGROUND_LEADING_PATHS.filter((_, index) => ordered[index + 1]!.section === ordered[index]!.section);
    expect(repeated).toEqual([]);
  });

  it('puts every example into a topic and gives every topic a useful size', () => {
    const entries = [...getPlaygroundNavigation().values()].flat();
    expect(entries.filter(example => getExampleTopics(example).length === 0)).toEqual([]);

    const sizes = PLAYGROUND_TOPICS.map(topic => ({
      topic: topic.title,
      size: entries.filter(example => getExampleTopics(example).includes(topic)).length,
    }));
    expect(sizes.filter(({ size }) => size < 6 || size >= entries.length / 2)).toEqual([]);
  });

  it('starts an empty workspace with a small example and copes with other catalogs', () => {
    const entries = [...getPlaygroundNavigation().values()].flat();
    const physics = entries.find(example => example.path === 'physics/sprite-follows-body.js')!;
    const lesson = entries.find(example => example.path === 'getting-started/hello-world.js')!;
    expect(getPlaygroundDefault(entries)).toBe(physics);
    expect(getPlaygroundDefault(entries.filter(example => example !== physics))!.path).toBe(PLAYGROUND_LEADING_PATHS[0]);
    expect(getPlaygroundDefault([lesson])).toBe(lesson);
    expect(getPlaygroundDefault([])).toBeNull();
    expect(orderGalleryExamples([lesson, physics])).toEqual([physics, lesson]);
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
