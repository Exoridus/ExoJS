import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { exampleSourceTabs, findExampleCompanions } from '../../site/src/lib/example-companions';
import { getRunnableExamples } from '../../site/src/lib/examples-catalog';

const examplesDir = join(process.cwd(), 'examples');

describe('playground example companions', () => {
  it('lists the worker entry and shared helpers of the worker-streamed terrain example', () => {
    const source = readFileSync(join(examplesDir, 'tilemap/worker-streamed-terrain.ts'), 'utf8');

    expect(findExampleCompanions(source, 'tilemap/worker-streamed-terrain.ts').sort()).toEqual([
      'shared/runtime.ts',
      'shared/terrain-noise.ts',
      'tilemap/worker-streamed-terrain.worker.ts',
    ]);
  });

  it('ignores package imports and resolves extensionless sibling modules', () => {
    const source = [
      "import { Scene } from '@codexo/exojs';",
      "import { helper } from './helper';",
      "import shader from './glow.frag?raw';",
    ].join('\n');

    expect(findExampleCompanions(source, 'filters/glow.ts')).toEqual(['filters/helper.ts', 'filters/glow.frag']);
  });

  it('follows a TypeScript file to the source behind its emitted .js specifier', () => {
    const source = "import { Cast } from './meridian/cast.js';";

    expect(findExampleCompanions(source, 'shared/meridian.ts')).toEqual(['shared/meridian/cast.ts']);
    expect(findExampleCompanions(source, 'shared/meridian.js')).toEqual(['shared/meridian/cast.js']);
  });

  it('copies the Asset Browser sibling-group modules and their transitive filter into the Playground project', () => {
    const entry = 'debug-layer/asset-browser.ts';
    const previews = 'shared/asset-browser/previews.ts';
    const style = 'shared/asset-browser/style.ts';
    const source = (path: string) => readFileSync(join(examplesDir, path), 'utf8');

    expect(findExampleCompanions(source(entry), entry)).toEqual(expect.arrayContaining([previews, style]));
    expect(findExampleCompanions(source(previews), previews)).toEqual(
      expect.arrayContaining([entry, 'shared/asset-browser/GateFilter.ts']),
    );
    expect(findExampleCompanions("import { x } from '../../outside.js';", entry)).toEqual([]);
    expect(findExampleCompanions("import { x } from '../%2e%2e/outside.js';", entry)).toEqual([]);
    expect(findExampleCompanions("import { x } from '../..\\outside.js';", entry)).toEqual([]);
  });

  it('opens the actual implementation for launchers and keeps scene entries first', () => {
    const tabs = (path: string) => exampleSourceTabs(path, readFileSync(join(examplesDir, path), 'utf8'));

    expect(tabs('spatial/dynamic-interior-lighting.ts')).toEqual(['shared/advanced-lighting.ts', 'spatial/dynamic-interior-lighting.ts']);
    expect(tabs('spatial/ragdoll-lab.ts')).toEqual(['spatial/ragdoll-lab.ts', 'shared/ragdoll.ts', 'shared/spatial-showcase.ts']);
    expect(tabs('tilemap/worker-streamed-terrain.ts')).toContain('tilemap/worker-streamed-terrain.worker.ts');
  });

  it('resolves every editable tab and transitive local dependency, including direct links', () => {
    const files = new Set(getRunnableExamples().map(entry => entry.path.replace(/\.js$/, '.ts')));
    const missing: string[] = [];

    for (const path of files) {
      if (!existsSync(join(examplesDir, path))) {
        missing.push(path);
        continue;
      }

      const source = readFileSync(join(examplesDir, path), 'utf8');
      const companions = findExampleCompanions(source, path);

      for (const file of companions) {
        files.add(file);
      }

      const tabs = exampleSourceTabs(path, source);
      expect(tabs).toContain(path);
      expect(new Set(tabs).size).toEqual(tabs.length);
      expect(tabs.every(tab => tab === path || companions.includes(tab))).toBe(true);
    }

    expect(missing).toEqual([]);
  });
});
