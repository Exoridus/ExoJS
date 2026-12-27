import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { SHEETS } from '../../site/src/home/runtime/gardenFrames';
import { GardenWalker, ROWS, TILE, tiles, WIDTH } from '../../site/src/home/runtime/gardenLevel';

const STEP = 1 / 60;

interface Atlas {
  frames: Record<string, { frame: { x: number; y: number; w: number; h: number } }>;
}

describe('the 2D world behind the o', () => {
  it('can be finished: every star is within reach, and then the door is', () => {
    const walker = new GardenWalker();
    let seconds = 0;

    while (!walker.atDoor && seconds < 40) {
      walker.step(STEP, walker.stroll());
      seconds += STEP;
    }

    expect(walker.collected.size).toBe(tiles('*').length);
    expect(walker.atDoor).toBe(true);
  });

  it('stays closed until the last star is found', () => {
    const walker = new GardenWalker();
    walker.x = walker.door;
    walker.step(STEP, 0);
    expect(walker.grounded).toBe(true);
    expect(walker.atDoor).toBe(false);
  });

  it('puts the visitor back on the ground after a fall', () => {
    const walker = new GardenWalker();

    for (let i = 0; i < 60 * 6; i++) {
      walker.step(STEP, 1);
      expect(walker.y).toBeLessThanOrEqual((ROWS + 2) * TILE);
      expect(walker.x).toBeLessThan(WIDTH);
    }

    for (let i = 0; i < 120; i++) {
      walker.step(STEP, 0);
    }

    expect(walker.grounded).toBe(true);
  });

  it('cuts its pictures where the atlases of the library say', () => {
    for (const [sheet, frames] of Object.entries(SHEETS)) {
      const file = resolve(import.meta.dirname, `../../examples/assets/images/platformer-${sheet}-atlas.json`);
      const atlas = JSON.parse(readFileSync(file, 'utf8')) as Atlas;

      for (const [name, [x, y, size]] of Object.entries(frames)) {
        const found = Object.entries(atlas.frames).find(([key]) => key.replace(/\.png$/, '') === name)?.[1].frame;
        expect({ name, ...found }).toEqual({ name, x, y, w: size, h: size });
      }
    }
  });
});
