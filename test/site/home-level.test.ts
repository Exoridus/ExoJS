import { describe, expect, it } from 'vitest';

import forms from '../../site/src/brand/letterforms.json';
import type { Figure } from '../../site/src/home/runtime/figure';
import { LAYER, LETTERS, Level, metres, RING, STEP, UNIT } from '../../site/src/home/runtime/level';
import type { Vec3 } from '../../site/src/home/runtime/math';
import { shotAt, START, stillShot } from '../../site/src/home/runtime/shots';
import { Walker } from '../../site/src/home/runtime/walker';

/** A figure without a picture: the walker only needs somewhere to put its position. */
const figure = () => {
  const position = { x: 0, y: 0, z: 0 };

  return {
    clips: new Map(),
    root: {
      position,
      setPosition: (x: number, y: number, z: number) => Object.assign(position, { x, y, z }),
      setRotationEuler: () => {},
    },
    rate: () => {},
    play: () => {},
    locomote: () => {},
    update: () => {},
  } as unknown as Figure;
};

const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;

  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const setUp = (at: Vec3) => {
  const level = new Level();
  const walker = new Walker(figure(), level, at, 0);

  const walk = (seconds: number, angle: number, gait: 'walk' | 'run' | 'sprint', jump = 0) => {
    for (let t = 0; t < seconds; t += STEP) {
      if (jump && t % jump < STEP) {
        walker.jump();
      }

      walker.update(STEP, { move: [Math.sin(angle), Math.cos(angle)], gait }, null);
      level.advance(STEP, () => walker.step(STEP));
    }
  };

  return { level, walker, walk };
};

type Setup = ReturnType<typeof setUp>;

/** What a person does who hangs somewhere: push in one direction after the other, with a jump. */
const escapes = ({ walker, walk }: Setup) => {
  const [x, , z] = walker.at;

  return Array.from({ length: 16 }, (_, i) => i * Math.PI * 0.625).some((angle, i) => {
    walk(0.9, angle, 'run', i % 2 ? 0.4 : 0);

    return Math.hypot(walker.at[0] - x, walker.at[2] - z) > 1.5;
  });
};

describe('the word as a level', () => {
  it('never traps the visitor, wherever a wild run through the letters ends', () => {
    const trapped: Vec3[] = [];

    for (let seed = 1; seed <= 8; seed++) {
      const next = random(seed);
      const setup = setUp([START[0], 0, START[1]]);
      const { level, walker, walk } = setup;

      for (let leg = 0; leg < 26; leg++) {
        // Mostly towards the letters, because open ground cannot trap anybody.
        const goal = LETTERS[Math.floor(next() * LETTERS.length)];
        const [dx, dz] = [(goal?.left ?? 0) + next() * 4 - 1 - walker.at[0], next() * 3 - 1.5 - walker.at[2]];
        const gait = next() < 0.5 ? 'run' : 'sprint';
        walk(0.6 + next() * 1.6, Math.atan2(dx, dz) + (next() - 0.5), gait, next() < 0.6 ? 0.5 : 0);
        expect(walker.at[1]).toBeGreaterThan(-0.2);
        const at: Vec3 = [...walker.at];

        if (Math.abs(at[2]) < 2.2 && !escapes(setup)) {
          trapped.push(at);
        }
      }

      level.destroy();
    }

    expect(trapped).toEqual([]);
  }, 120_000);

  it('lets the figure pass through the o, which is the way into the 2D world', () => {
    const { level, walker, walk } = setUp([RING.x, 0, 4]);
    walk(0.45, Math.PI, 'run');

    for (let i = 0; i < 4 && walker.at[2] > -1; i++) {
      walk(1.2, Math.PI, 'run', 0.45);
    }

    expect(walker.at[2]).toBeLessThan(0.5);
    expect(Math.abs(walker.at[0] - RING.x)).toBeLessThan(RING.inner);
    level.destroy();
  });

  it('cuts E and S for blocks and closes what is cut for the visitor', () => {
    const { level } = setUp([START[0], 0, START[1]]);
    const hit = (x: number, y: number, layer: number) => level.ray([metres(x), y * UNIT, 6], [0, 0, -1], 12, layer) !== null;
    // The corner that is missing below the foot of the E, and the tips above it.
    const [E, S] = [forms.letters[0], forms.letters[4]];
    const right = E.x + E.width;
    expect(hit(right - 0.3, 0.3, LAYER.letters)).toBe(false);
    expect(hit(right - 0.3, 0.3, LAYER.guards)).toBe(true);

    for (const y of [0.9, 4.9]) {
      expect(hit(right - 0.3, y, LAYER.letters)).toBe(true);
    }

    expect(hit(right - 0.3, 4.3, LAYER.letters)).toBe(false);
    // The S: a foot that thins out towards the J and a tip above.
    expect(hit(S.x + 0.3, 0.1, LAYER.letters)).toBe(true);
    expect(hit(S.x + 0.3, 0.7, LAYER.letters)).toBe(false);
    expect(hit(S.x + S.width - 0.3, 4.9, LAYER.letters)).toBe(true);
    expect(hit(S.x + S.width - 0.3, 4.3, LAYER.letters)).toBe(false);
    level.destroy();
  });

  it('lets the visitor walk along the front and leave again from every letter', () => {
    for (const x of [2.6, 3.1, 3.6, 14.85, 15.3, 15.9, 17]) {
      const setup = setUp([metres(x), 0, 4]);
      const { level, walker, walk } = setup;
      walk(2.5, Math.PI, 'run');
      expect(walker.at[2]).toBeGreaterThan(RING.depth);
      walk(1.5, Math.PI, 'run', 0.5);
      expect(escapes(setup)).toBe(true);
      level.destroy();
    }
  });

  it('builds every letter of the logo out of solid bodies', () => {
    const level = new Level();

    for (const letter of LETTERS) {
      const hit = Array.from({ length: 12 }, (_, i) => 0.2 + i * 0.4).some(y =>
        level.ray([letter.centre, y, 6], [0, 0, -1], 12, LAYER.letters),
      );
      expect({ letter: letter.id, hit }).toEqual({ letter: letter.id, hit: true });
    }

    level.destroy();
  });
});

describe('first frame', () => {
  it('shows what the still picture below it shows, in every window', () => {
    for (const [aspect, shape] of [
      [16 / 9, 16 / 9],
      [1.6, 16 / 9],
      [1.02, 16 / 9],
      [390 / 844, 9 / 17],
    ] as const) {
      expect(stillShot(0, aspect)).toEqual(shotAt(0, shape));
    }

    for (const [aspect, shape] of [
      [2.37, 16 / 9],
      [0.75, 9 / 17],
    ] as const) {
      const [still, seen] = [shotAt(0, shape), stillShot(0, aspect)];
      const across = (fov: number, ratio: number) => Math.tan(fov / 2) * ratio;
      expect(across(seen.fov, aspect)).toBeCloseTo(across(still.fov, shape), 6);

      // Height of the middle of the word above the lower edge of the window, in shares of its width.
      const word = ({ position, target, fov }: typeof still, ratio: number) => {
        const flat = Math.hypot(target[0] - position[0], target[2] - position[2]);
        const angle = (height: number) => Math.atan2(height - position[1], flat);
        const half = Math.tan(fov / 2);

        return (Math.tan(angle(2.5 * UNIT) - angle(target[1])) + half) / (half * ratio);
      };

      expect(word(seen, aspect)).toBeCloseTo(word(still, shape), 6);
    }
  });
});
