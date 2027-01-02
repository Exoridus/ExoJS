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

  it('records the menu before loading the level and takes the poster after preparation', () => {
    const recipe = GALLERY_CAPTURE_RECIPES.find(entry => entry.path === 'application-scenes/loading-transition.js')!;
    const start = recipe.during?.find(action => action.key === 'Space')?.ms;
    expect(recipe.key).toBeUndefined();
    expect(start).toBeGreaterThan(0);
    expect(recipe.posterMs).toBeGreaterThan(start! + 1200);
  });

  it('delivers timed actions on a recorded frame and releases held inputs', () => {
    for (const recipe of GALLERY_CAPTURE_RECIPES) {
      const keys = new Set<string>();
      let pressed = false;
      let previous = 0;
      const frameMs = 1000 / 30;
      const lastFrame = (Math.round(recipe.durationMs / frameMs) - 1) * frameMs;

      for (const action of recipe.during ?? []) {
        expect(action.ms).toBeGreaterThanOrEqual(previous);
        expect(action.ms).toBeLessThanOrEqual(lastFrame);
        previous = action.ms;

        if (action.hold) {
          expect(keys.has(action.hold)).toBe(false);
          keys.add(action.hold);
        }

        if (action.keyUp) {
          expect(keys.delete(action.keyUp)).toBe(true);
        }

        if (action.press) {
          expect(pressed).toBe(false);
          pressed = true;
        }

        if (action.release) {
          expect(pressed).toBe(true);
          pressed = false;
        }
      }

      expect(keys.size).toBe(0);
      expect(pressed).toBe(false);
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
