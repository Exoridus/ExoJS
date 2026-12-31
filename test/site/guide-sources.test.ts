import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { chapterSources, collectChapterSources } from '../../site/src/lib/guide-sources';
import { GUIDE_CHAPTERS } from '../../site/src/lib/guide-structure';

describe('chapter source downloads', () => {
  it.each(GUIDE_CHAPTERS)('preserves the full source of every region in $path', ({ path }) => {
    const body = readFileSync(`site/src/content/guide/${path}.mdx`, 'utf8');
    const inputs = chapterSources(body);
    expect(inputs.length > 0).toBe(body.includes('<SourceSnippet'));
    const files = collectChapterSources(inputs);

    for (const file of inputs) {
      expect(files.get(file)).toEqual(readFileSync(file, 'utf8'));
    }
  });

  it('resolves local TSX, worklet and nested module dependencies', () => {
    const files = collectChapterSources([
      'packages/exojs-react/examples/guides/end-to-end.tsx',
      'examples/guides/typed-worklets-and-workers/add-saturator.ts',
      'examples/guides/render-targets/local-scenery-scene.ts',
    ]);
    expect([...files.keys()]).toEqual(
      expect.arrayContaining([
        'packages/exojs-react/examples/guides/active-scene-hud.tsx',
        'examples/guides/typed-worklets-and-workers/saturator.worklet.ts',
        'examples/guides/typed-worklets-and-workers/dsp.ts',
        'examples/guides/render-targets/local-layer-capture.ts',
      ]),
    );
    expect(() => collectChapterSources(['examples/../private.ts'])).toThrow('Invalid chapter source');
  });
});
