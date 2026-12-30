// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { GALLERY_CAPTURE_RECIPES, selectGalleryRecipes } from '../../site/scripts/gallery-capture-recipes';
import { EXAMPLES_CATALOG, getAllExamples } from '../../site/src/lib/examples-catalog';

describe('gallery capture recipes', () => {
  it('directs one capture of every public example and of nothing else', () => {
    const recipes = GALLERY_CAPTURE_RECIPES.map(recipe => recipe.path);
    expect(new Set(recipes).size).toBe(recipes.length);
    expect([...recipes].sort()).toEqual(
      getAllExamples()
        .map(example => example.path)
        .sort(),
    );
    expect(new Set(selectGalleryRecipes(EXAMPLES_CATALOG))).toEqual(new Set(GALLERY_CAPTURE_RECIPES));
  });

  it('gives an example that needs WebGPU no other renderer to be recorded with', () => {
    const webgpu = getAllExamples().filter(example => example.capabilities?.includes('webgpu'));
    expect(GALLERY_CAPTURE_RECIPES.filter(recipe => recipe.renderer === 'webgpu').map(recipe => recipe.path)).toEqual(
      webgpu.map(example => example.path),
    );
  });

  it('keeps prepared input and the still within the time that is recorded', () => {
    for (const recipe of GALLERY_CAPTURE_RECIPES) {
      const times = (recipe.prepare ?? []).map(step => step.ms);
      expect({ path: recipe.path, times }).toEqual({ path: recipe.path, times: [...times].sort((left, right) => left - right) });
      expect({ path: recipe.path, late: times.filter(ms => ms >= recipe.settleMs) }).toEqual({ path: recipe.path, late: [] });
      expect(recipe.posterMs ?? 0).toBeLessThanOrEqual(recipe.durationMs);
    }
  });

  it('follows the catalog of an older release and stills what has no recipe', () => {
    expect(
      selectGalleryRecipes({ lighting: [{ path: 'lighting/shadow-casters.js' }], retired: [{ path: 'retired/example.js' }] }).map(
        ({ path, durationMs }) => ({ path, durationMs }),
      ),
    ).toEqual([
      { path: 'lighting/shadow-casters.js', durationMs: 3000 },
      { path: 'retired/example.js', durationMs: 0 },
    ]);
  });
});
