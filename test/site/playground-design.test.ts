// @vitest-environment node
import { readFileSync } from 'node:fs';

import { expect, it } from 'vitest';

import { GALLERY_CAPTURE_RECIPES } from '../../site/scripts/gallery-capture-recipes';
import { findExampleCompanions } from '../../site/src/lib/example-companions';
import { getAllExamples, getRunnableExamples } from '../../site/src/lib/examples-catalog';
import { buildPlaygroundLaunchHref } from '../../site/src/lib/playground-nav';

// Widgets are the lesson in the first group. The second group edits a document or instrument.
const widgets = new Set([
  'ui/settings-menu.js',
  'ui/text-entry-and-scrolling.js',
  'ui/observable-counter.js',
  'showcase/dialog-system.js',
  'audio-fx/musical-timeline-studio.js',
  'audio-fx/sample-instruments.js',
]);

const sourcesFor = (path: string): string[] => {
  const paths = new Set([path.replace(/\.js$/, '.ts')]);
  const sources: string[] = [];

  for (const name of paths) {
    const source = readFileSync(`examples/${name}`, 'utf8');
    sources.push(source);

    for (const child of findExampleCompanions(source, name)) {
      // Only calls from a scene count. Shared libraries also define the tools used by diagnostics.
      if (child !== 'shared/runtime.ts' && child !== 'shared/spatial-showcase.ts') {
        paths.add(child);
      }
    }
  }

  return sources;
};

// The Asset Browser launches its own authoring page outside the canvas.
const assetTool = 'debug-layer/asset-browser.js';
it('keeps the standalone tool out of the example renderer', () => {
  expect(getAllExamples().some(entry => entry.path === assetTool)).toBe(true);
  expect(buildPlaygroundLaunchHref(assetTool, '/')).toBe('/tools/asset-browser/');
});

it.each(getAllExamples().filter(entry => entry.path !== assetTool))('keeps $path focused on its subject', ({ path }) => {
  for (const source of sourcesFor(path)) {
    expect(source).not.toMatch(
      /\bdemoPanel\b|\bthis\.(?:command|action)\s*\(|\bmountControls\(\s*\{[^}]*\b(?:buttons|controls|sliders|actions)\s*:/,
    );

    if (!widgets.has(path)) {
      expect(source).not.toMatch(
        /\bnew\s+(?:Slider|Dropdown|Toggle|Select|Button)\s*\(|createElement\(['"](?:select|aside)['"]\)|\.type\s*=\s*['"]range['"]/,
      );
    }

    if (source.includes('extends SpatialShowcaseScene')) {
      expect(source).not.toMatch(/\bheading\s*=/);
    }
  }
});

it('keeps gallery recipes public and every direct route independently runnable', () => {
  const visible = new Set(getAllExamples().map(entry => entry.path));

  for (const recipe of GALLERY_CAPTURE_RECIPES) {
    expect(visible).toContain(recipe.path);
  }

  for (const path of widgets) {
    expect(visible).toContain(path);
  }

  const routes = getRunnableExamples().map(entry => entry.path);
  expect(new Set(routes).size).toBe(routes.length);

  for (const name of [
    'geometry-graphics/vector-zoom-dpi.js',
    'performance/backend-comparison.js',
    'lighting/radiance-rooms-next.js',
    'vfx/shockwave-impact-lab.js',
  ]) {
    expect(routes).toContain(name);
    expect(visible.has(name)).toBe(false);
  }
});
