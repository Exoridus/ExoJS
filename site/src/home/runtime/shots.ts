import { place, RING, UNIT } from './level';
import { clamp, mix, V, type Vec3 } from './math';

export interface Shot {
  readonly position: Vec3;
  readonly target: Vec3;
  readonly fov: number;
}

const [E, x, J, S] = [place('E'), place('x'), place('J'), place('S')];

/**
 * One camera position per chapter of the page. In the first one the letters are the headline:
 * the camera stands low, the word runs from edge to edge and the sky above it is free for text.
 */
const WIDE: readonly Shot[] = [
  { position: [-2.4, 1.5, 21.5], target: [-0.5, 5.6, 0], fov: 0.74 },
  { position: [E.centre - 1.2, 2.1, 12.5], target: [E.centre - 2.6, 3.1, 0], fov: 0.72 },
  { position: [x.centre - 1.5, 5.6, 12.5], target: [x.centre + 2.3, 2.2, 0], fov: 0.66 },
  { position: [RING.x + 2.2, 1.9, 8.8], target: [RING.x + 1.9, 2.1, 0], fov: 0.72 },
  { position: [J.centre + 1, 3.4, 13.5], target: [J.centre + 3, 3, 0], fov: 0.72 },
  { position: [S.right + 5.5, 1.7, 13], target: [S.right + 0.4, 3.3, 0], fov: 0.8 },
];
/** Upright screens look along the word from the left, so that it stays whole and grows towards the E. */
const TALL: readonly Shot[] = [
  { position: [-24, 1.5, 23], target: [0, 7.4, 0], fov: 1.1 },
  { position: [E.centre + 0.6, 2.6, 14], target: [E.centre + 0.5, -0.4, 0], fov: 1.05 },
  { position: [x.centre - 3.5, 5.4, 12.5], target: [x.centre + 0.2, -1.2, 0], fov: 1.05 },
  { position: [RING.x + 0.4, 2.2, 10.5], target: [RING.x, -0.65, 0], fov: 1.05 },
  { position: [J.centre - 1.5, 3.2, 15], target: [J.centre + 1.6, -2.7, 0], fov: 1.05 },
  { position: [S.right + 6, 2.4, 13.5], target: [S.centre + 0.4, -2.3, 0], fov: 1.05 },
];

/** Where the figure stands at first: in front of the gap between x and o, clear of the time slider. */
export const START = [x.right - 0.3, 4.8] as const;

/** Where the figure goes while the visitor reads, one path per chapter: x and z. */
type Path = readonly (readonly [number, number])[];
const WIDE_PATHS: readonly Path[] = [
  [START],
  [[E.right - 0.9, 3.1]],
  [
    [x.left - 0.4, 3.2],
    [x.right - 1.5, 3.4],
  ],
  [[RING.x - 2.1, 3.3]],
  [[J.left - 0.6, 3.6]],
  [[S.right + 1.6, 3.4]],
];
const TALL_PATHS: readonly Path[] = [
  [[E.right + 0.2, 7]],
  [[E.right - 0.9, 3.1]],
  [[x.centre + 0.4, 3]],
  [[RING.x + 1.5, 3]],
  [[J.centre + 1.4, 3.2]],
  [[S.centre + 0.6, 3.4]],
];
export const paths = (portrait: boolean) => (portrait ? TALL_PATHS : WIDE_PATHS);

/**
 * Keeps the whole word in the picture: turns the camera to the middle of what it sees of the word
 * and sets the lens so that both ends fit. Works for every window shape, so no letter is ever cut.
 */
const fit = ({ position, target, fov }: Shot, aspect: number, share: number): Shot => {
  const bearing = (at: number, z: number) => Math.atan2(at - position[0], position[2] - z);
  const left = Math.min(bearing(E.left, RING.depth), bearing(E.left, -RING.depth));
  const right = Math.max(bearing(S.right, RING.depth), bearing(S.right, -RING.depth));
  const half = Math.atan(Math.tan((right - left) / 2) / share);
  const seen = 2 * Math.atan(Math.tan(half) / aspect);

  // A wide window has room to spare. An upright one uses its whole width for the word.
  if (seen <= fov && !isPortrait(aspect)) {
    return { position, target, fov };
  }

  const [middle, range] = [(left + right) / 2, Math.hypot(position[0], position[2])];
  // On tablet portrait (aspect 0.6-0.9), `seen` narrows below `fov`; boost vertical lift so the
  // 3D wordmark sits cleanly below the hero headline, lede and CTA without changing phone (9/17) or desktop.
  const scaleY = Math.tan(seen / 2) / Math.tan(fov / 2);
  const liftY = aspect >= 0.6 && aspect < 0.9 ? Math.max(1.92, scaleY) : scaleY;

  return {
    position,
    target: [
      position[0] + Math.sin(middle) * range,
      // The word stays on the same line of the screen while the lens opens.
      position[1] + (target[1] - position[1]) * liftY,
      position[2] - Math.cos(middle) * range,
    ],
    fov: seen,
  };
};

export const isPortrait = (aspect: number) => aspect < 0.9;

/** Camera for a scroll position. Whole numbers are chapters. */
export const shotAt = (progress: number, aspect: number): Shot => {
  const shots = isPortrait(aspect) ? TALL : WIDE;
  const at = clamp(progress, 0, shots.length - 1);
  const i = Math.min(Math.floor(at), shots.length - 2);
  const [first, b] = [shots[i], shots[i + 1]];

  if (!first || !b) {
    throw new Error('Missing camera position.');
  }

  const a = i === 0 ? fit(first, aspect, isPortrait(aspect) ? 0.9 : 0.8) : first;
  const f = at - i;
  const t = f * f * (3 - 2 * f);

  return {
    position: V.mix(a.position, b.position, t),
    target: V.mix(a.target, b.target, t),
    fov: mix(a.fov, b.fov, t),
  };
};

const WORD_MIDDLE = 2.5 * UNIT;
/** Shapes of the still pictures, see capture-stills.mjs. */
const STILL = { wide: 16 / 9, tall: 9 / 17 } as const;

/**
 * The camera that shows what the still picture of a chapter shows in this window. The page lays the
 * picture over the whole stage and cuts what is left at the sides or at the top.
 */
export const stillShot = (chapter: number, aspect: number): Shot => {
  const shape = isPortrait(aspect) ? STILL.tall : STILL.wide;
  const shot = shotAt(chapter, shape);

  if (aspect <= shape) {
    return shot;
  }

  const { position, target } = shot;
  const half = Math.tan(shot.fov / 2);
  const kept = shape / aspect;
  const forward = V.add(target, V.mul(position, -1));
  const flat = Math.hypot(forward[0], forward[2]);
  const level = Math.atan2(forward[1], flat);
  // The lower edge stays, the top is cut. So the camera looks down until the word is in its place again.
  const word = Math.atan2(WORD_MIDDLE - position[1], flat);
  const pitch = word - Math.atan(Math.tan(word - level) + half * (1 - kept));

  return {
    position,
    target: [target[0], position[1] + Math.tan(pitch) * flat, target[2]],
    fov: 2 * Math.atan(half * kept),
  };
};
