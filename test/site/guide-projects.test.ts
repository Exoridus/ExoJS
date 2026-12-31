import { existsSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { getRunnableExamples } from '../../site/src/lib/examples-catalog';
import { GUIDE_PROJECTS } from '../../site/src/lib/guide-projects';
import {
  GUIDE_CHAPTER_BY_PATH,
  GUIDE_CHAPTERS,
  GUIDE_LEARNING_PATHS,
  GUIDE_PART_DESTINATIONS,
  GUIDE_TERMS,
} from '../../site/src/lib/guide-structure';
import { extractSnippetRegion } from '../../site/src/lib/source-snippets';

describe('Guide itineraries', () => {
  it('orders every direct prerequisite before its consumer', () => {
    const seen = new Set<string>();

    for (const chapter of GUIDE_CHAPTERS) {
      for (const prerequisite of chapter.prerequisites) {
        expect(seen.has(prerequisite), `${chapter.path} requires ${prerequisite}`).toBe(true);
      }

      seen.add(chapter.path);
    }

    for (const path of [...Object.values(GUIDE_PART_DESTINATIONS), ...Object.keys(GUIDE_TERMS)]) {
      expect(seen.has(path), path).toBe(true);
    }
  });

  it('keeps the first game connected to the same runnable project', () => {
    const game = GUIDE_PROJECTS.find(project => project.id === 'first-2d-game');
    expect(game?.finish).toBe('showcase/collect-survive');
    expect(GUIDE_CHAPTER_BY_PATH.get('recipes/build-orb-dodge')?.examples[0]).toBe(game?.finish);
    expect(
      GUIDE_LEARNING_PATHS.flatMap(list => list.steps)
        .filter(step => step.path === 'recipes/build-orb-dodge')
        .map(step => step.example),
    ).toContain(game?.finish);
  });

  it('keeps list positions and project URLs unambiguous', () => {
    expect(GUIDE_PROJECTS.map(project => project.id)).toEqual(['foundations', 'first-2d-game', 'first-3d-game']);

    for (const list of GUIDE_LEARNING_PATHS) {
      expect(new Set(list.steps.map(step => step.path)).size).toBe(list.steps.length);
    }
  });

  const catalog = new Set(getRunnableExamples().map(entry => entry.path));

  for (const project of GUIDE_PROJECTS) {
    it(`resolves all ${project.title} tasks against canonical chapters, source and posters`, () => {
      expect(new Set(project.tasks.map(task => task.id)).size).toBe(project.tasks.length);

      if (project.finish) {
        expect(project.tasks.map(task => task.example)).toContain(project.finish);
      }

      for (const task of project.tasks) {
        expect(task.id).toMatch(/^[a-z][a-z0-9-]*$/u);
        expect(task.check.trim()).not.toBe('');

        for (const chapter of task.chapters) {
          expect(GUIDE_CHAPTER_BY_PATH.has(chapter), chapter).toBe(true);
        }

        if (task.snippet) {
          expect(extractSnippetRegion(task.snippet.source, task.snippet.region).trim()).not.toBe('');
        }

        if (task.reuse) {
          expect(project.tasks.slice(0, project.tasks.indexOf(task)).find(step => step.id === task.reuse)?.example).toBeTruthy();
        }

        if (task.example) {
          expect(catalog.has(`${task.example}.js`), task.example).toBe(true);
          expect(existsSync(`examples/${task.example}.ts`)).toBe(true);
          expect(existsSync(`site/public/guide-posters/${task.example}.webp`), task.example).toBe(true);
        }
      }
    });
  }
});
