/**
 * Draws everything that follows from `src/brand/letterforms.json`: the logo files in `public/brand/`
 * and `public/favicon.svg`, the paths the header uses, and the convex solids of the homepage scene.
 *
 * Usage: pnpm brand:build [--outlines <file>]
 *
 * `--outlines` also writes the closed outlines `scripts/home/build-plaza.py` extrudes in Blender.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

type Point = readonly [number, number];
type Range = readonly [number, number];
type Box = readonly [number, number, number, number];

interface Bar {
  readonly foot: number;
  readonly head: number;
  readonly thickness: number;
  readonly side: 'front' | 'back';
}

/** A straight piece to a point, or a turn in degrees around one. */
type Step = { readonly to: Point } | { readonly around: Point; readonly turn: number };

interface CentreLine {
  readonly start: Point;
  readonly steps: readonly Step[];
}

interface Letter {
  readonly id: string;
  readonly x: number;
  readonly width: number;
  readonly cut?: number;
  readonly boxes?: readonly Box[];
  readonly bars?: readonly [Bar, Bar];
  readonly ring?: { readonly cx: number; readonly cy: number; readonly outer: number; readonly inner: number };
  readonly path?: CentreLine;
}

const MARK = ['back', 'upper', 'middle'] as const;

interface Letterforms {
  readonly capHeight: number;
  readonly depth: number;
  readonly stroke: number;
  readonly width: number;
  readonly letters: readonly Letter[];
  readonly mark: { readonly width: number; readonly height: number } & Readonly<Record<(typeof MARK)[number], readonly Point[]>>;
  readonly wordmark: { readonly width: number; readonly seam: number; readonly places: Readonly<Record<string, number>> };
}

interface Built {
  readonly svg: string;
  readonly parts: ReadonlyArray<{ readonly rings: readonly Point[][]; readonly z: Range }>;
  readonly solids: ReadonlyArray<{ readonly points: readonly Point[]; readonly z: Range }>;
}

const { values } = parseArgs({ options: { outlines: { type: 'string' } } });
const SITE = resolve(import.meta.dirname, '..');
const BRAND = resolve(SITE, 'src/brand');
const forms = JSON.parse(readFileSync(resolve(BRAND, 'letterforms.json'), 'utf8')) as Letterforms;

/** The brand colours of `src/styles/tokens.scss`, for files that stand on their own. */
const SUN = '#ffc21c';
const INK = '#241a3d';
const DUSK = '#2b1c42';
const PALE = '#f8f6fa';

// The line the letters stand on, from the top of the drawing. Above the capitals is room for the tip
// of the mark, below the line for the o.
const LINE = 6.15;
const TALL = 6.3;
const HALF = forms.stroke / 2;
const WHOLE: Range = [-forms.depth / 2, forms.depth / 2];

const round = (value: number): number => Number(value.toFixed(4)) + 0;
const at = ([x, y]: Point): string => `${round(x)} ${round(LINE - y)}`;
const polygon = (points: readonly Point[]): string => `M${points.map(at).join('L')}Z`;
const shift = (points: readonly Point[], x: number): Point[] => points.map(([px, py]) => [round(px + x), round(py)]);

/** Outline of stacked boxes that share edges, as one ring without seams. */
const boxOutline = (boxes: readonly Box[]): Point[] => {
  const xs = [...new Set(boxes.flatMap(([a, , b]) => [a, b]))].sort((a, b) => a - b);
  const filled = (x: number, y: number): boolean => boxes.some(([a, b, c, d]) => x > a && x < c && y > b && y < d);
  const edges = new Map<string, Point>();
  const add = (ax: number, ay: number, bx: number, by: number): void => void edges.set(`${ax},${ay}`, [bx, by]);

  for (let row = 0; row < forms.capHeight; row++) {
    for (let i = 0; i < xs.length - 1; i++) {
      const [l, r] = [xs[i], xs[i + 1]];
      const [mx, my] = [(l + r) / 2, row + 0.5];

      if (!filled(mx, my)) {
        continue;
      }

      if (!filled(mx, my - 1)) {
        add(l, row, r, row);
      }

      if (!filled(r + 1e-3, my)) {
        add(r, row, r, row + 1);
      }

      if (!filled(mx, my + 1)) {
        add(r, row + 1, l, row + 1);
      }

      if (!filled(l - 1e-3, my)) {
        add(l, row + 1, l, row);
      }
    }
  }

  const points: Point[] = [];
  const [start] = edges.keys();
  let key = start;

  do {
    const next = edges.get(key);

    if (!next) {
      throw new Error('The boxes of a letter do not form one closed outline.');
    }

    const [x = 0, y = 0] = key.split(',').map(Number);
    points.push([x, y]);
    key = next.join(',');
  } while (key !== start);

  return points.filter((point, i) => {
    const a = points[(i + points.length - 1) % points.length];
    const b = points[(i + 1) % points.length];

    return (point[0] - a[0]) * (b[1] - point[1]) !== (point[1] - a[1]) * (b[0] - point[0]);
  });
};

/** Where a line meets an arc the same point comes twice. */
const tidy = (d: string): string => d.replace(/(-?[\d.]+ -?[\d.]+)(?:L\1)+(?=[LAZ])/g, '$1');

interface Stroke {
  readonly left: Point[];
  readonly right: Point[];
  readonly solids: Point[][];
  readonly there: string;
  readonly back: string;
  readonly end: Point;
}

const straight = (from: Point, to: Point, cutStart: boolean, cutEnd: boolean): Stroke => {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const length = Math.hypot(dx, dy);
  const [ux, uy] = [(dx / length) * HALF, (dy / length) * HALF];

  // `side` 1 is left of the direction. A cut end goes further on the left than on the right.
  const corner = ([x, y]: Point, side: 1 | -1, cut: boolean): Point => {
    const along = cut ? side : 0;

    return [x - uy * side + ux * along, y + ux * side + uy * along];
  };

  const [la, ra] = [corner(from, 1, cutStart), corner(from, -1, cutStart)];
  const [lb, rb] = [corner(to, 1, cutEnd), corner(to, -1, cutEnd)];

  return {
    left: [la, lb],
    right: [ra, rb],
    solids: [[ra, rb, lb, la]],
    there: `L${at(la)}L${at(lb)}`,
    back: `L${at(rb)}L${at(ra)}`,
    end: to,
  };
};

const turned = (from: Point, [cx, cy]: Point, degrees: number): Stroke => {
  const turn = (degrees * Math.PI) / 180;
  const radius = Math.hypot(from[0] - cx, from[1] - cy);
  const angle = Math.atan2(from[1] - cy, from[0] - cx);
  const inward = Math.sign(turn);
  const [rl, rr] = [radius - HALF * inward, radius + HALF * inward];
  const point = (r: number, k: number): Point => [cx + r * Math.cos(angle + turn * k), cy + r * Math.sin(angle + turn * k)];
  const along = (r: number, count: number): Point[] => Array.from({ length: count + 1 }, (_, i) => point(r, i / count));
  const fine = Math.round(Math.abs(degrees) / 7.5);
  const coarse = Math.round(Math.abs(degrees) / 15);
  const solids = Array.from({ length: coarse }, (_, i): Point[] => {
    const [a, b] = [i / coarse, (i + 1) / coarse];

    return [point(rr, a), point(rr, b), point(rl, b), point(rl, a)];
  });
  const sweep = turn > 0 ? 0 : 1;

  return {
    left: along(rl, fine),
    right: along(rr, fine),
    solids,
    there: `L${at(point(rl, 0))}A${round(rl)} ${round(rl)} 0 0 ${sweep} ${at(point(rl, 1))}`,
    back: `L${at(point(rr, 1))}A${round(rr)} ${round(rr)} 0 0 ${1 - sweep} ${at(point(rr, 0))}`,
    end: point(radius, 1),
  };
};

/** Offsets a centre line of straight and circular pieces to both sides. With `cut`, both ends are cut at 45 degrees. */
const strokeOutline = ({ start, steps }: CentreLine, cut: boolean): { ring: Point[]; solids: Point[][]; svg: string } => {
  const strokes: Stroke[] = [];
  let here = start;

  for (const [i, step] of steps.entries()) {
    const stroke =
      'to' in step ? straight(here, step.to, cut && i === 0, cut && i === steps.length - 1) : turned(here, step.around, step.turn);
    strokes.push(stroke);
    here = stroke.end;
  }

  const outline = [...strokes.flatMap(({ left }) => left), ...strokes.flatMap(({ right }) => right).reverse()];
  const there = strokes.map(stroke => stroke.there).join('');
  const back = strokes
    .map(stroke => stroke.back)
    .reverse()
    .join('');

  return {
    ring: outline.filter((point, i) => {
      const next = outline[(i + 1) % outline.length];

      return Math.hypot(point[0] - next[0], point[1] - next[1]) > 1e-6;
    }),
    solids: strokes.flatMap(({ solids }) => solids),
    svg: tidy(`M${there.slice(1)}${back}Z`),
  };
};

const buildBoxes = (boxes: readonly Box[], cut: number, ox: number): Built => {
  // Every arm loses its lower corner on the right: an edge at 45 degrees, along the leg of the x.
  const spine = Math.min(...boxes.map(([, , right]) => right));
  const arms = boxes.filter(([, , right]) => right > spine);
  const slant = ([x, y]: Point): Point => [arms.some(([, bottom, right]) => x === right && y === bottom) ? x - cut : x, y];
  const ring = shift(boxOutline(boxes).map(slant), ox);
  const corners = ([a, b, c, d]: Box): Point[] => [
    [a, b],
    [c, b],
    [c, d],
    [a, d],
  ];

  return {
    svg: polygon(ring),
    parts: [{ rings: [ring], z: WHOLE }],
    solids: boxes.map(box => ({ points: shift(corners(box).map(slant), ox), z: WHOLE })),
  };
};

const buildBars = (bars: readonly [Bar, Bar], width: number, ox: number): Built => {
  const parts = bars.map(({ foot, head, thickness, side }) => {
    const ring: Point[] = [
      [foot, 0],
      [foot + thickness, 0],
      [head + thickness, 3],
      [head, 3],
    ];

    return { rings: [shift(ring, ox)], z: (side === 'front' ? [0, WHOLE[1]] : [WHOLE[0], 0]) as Range };
  });
  // Two bars that mirror each other. Drawn as one outline, so the crossing is filled by every program.
  const [{ head, thickness }] = bars;
  const middle = width / 2;
  const notch = ((middle - thickness) * 3) / head;
  const outline: Point[] = [
    [0, 0],
    [thickness, 0],
    [middle, notch],
    [head, 0],
    [width, 0],
    [middle + thickness / 2, 1.5],
    [width, 3],
    [head, 3],
    [middle, 3 - notch],
    [thickness, 3],
    [0, 3],
    [middle - thickness / 2, 1.5],
  ];

  return { svg: polygon(shift(outline, ox)), parts, solids: parts.map(({ rings: [points], z }) => ({ points, z })) };
};

const buildRing = ({ cx, cy, outer, inner }: NonNullable<Letter['ring']>, ox: number): Built => {
  const circle = (r: number, count: number): Point[] =>
    Array.from({ length: count }, (_, i): Point => {
      const angle = (i / count) * Math.PI * 2;

      return [cx + ox + Math.cos(angle) * r, cy + Math.sin(angle) * r];
    });

  const arc = (r: number, sweep: 0 | 1): string => {
    const [left, right] = [at([ox + cx - r, cy]), at([ox + cx + r, cy])];

    return `M${left}A${r} ${r} 0 1 ${sweep} ${right}A${r} ${r} 0 1 ${sweep} ${left}Z`;
  };

  const [big, small] = [circle(outer, 32), circle(inner, 32)];

  return {
    svg: arc(outer, 1) + arc(inner, 0),
    parts: [{ rings: [shift(circle(outer, 96), 0), shift(circle(inner, 96), 0)], z: WHOLE }],
    solids: big.map((point, i) => ({ points: shift([small[i], point, big[(i + 1) % 32], small[(i + 1) % 32]], 0), z: WHOLE })),
  };
};

const buildPath = (path: CentreLine, cut: boolean, ox: number): Built => {
  const { ring, solids } = strokeOutline(path, cut);
  const move = ([x, y]: Point): Point => [x + ox, y];
  // The logo path is written from the shifted centre line, so its arcs stay arcs.
  const moved: CentreLine = {
    start: move(path.start),
    steps: path.steps.map(step => ('to' in step ? { to: move(step.to) } : { around: move(step.around), turn: step.turn })),
  };

  return {
    svg: strokeOutline(moved, cut).svg,
    parts: [{ rings: [shift(ring, ox)], z: WHOLE }],
    solids: solids.map(points => ({ points: shift(points, ox), z: WHOLE })),
  };
};

/** One letter: closed outlines with their depth range, convex solids and the logo path. */
const build = (letter: Letter, ox = letter.x): Built => {
  const { boxes, bars, ring, path, cut = 0, width } = letter;

  if (boxes) {
    return buildBoxes(boxes, cut, ox);
  }

  if (bars) {
    return buildBars(bars, width, ox);
  }

  if (ring) {
    return buildRing(ring, ox);
  }

  if (path) {
    return buildPath(path, cut > 0, ox);
  }

  throw new Error(`The letter ${letter.id} has no shape.`);
};

const { mark, wordmark } = forms;

/** Drawn from the top, so its corners keep whole units. */
const down = (points: readonly Point[], dy = 0): string => `M${points.map(([x, y]) => `${x} ${round(y + dy)}`).join('L')}Z`;

/** The x of the flat word: the bar in front is whole, the one behind stops before it. */
const seamed = ({ head, thickness }: Bar, width: number, ox: number): string => {
  const run = head / 3;
  const gap = wordmark.seam * Math.hypot(1, run);
  // Where the edges of the bar behind, which start at `x` below, meet the seam left or right.
  const left = (x: number): Point => [(x - gap) / 2, (x + gap) / 2 / run];
  const right = (x: number): Point => [(x + thickness + gap) / 2, (x - thickness - gap) / 2 / run];
  const rings: Point[][] = [
    [
      [0, 0],
      [thickness, 0],
      [width, 3],
      [head, 3],
    ],
    [[0, 3], left(head), left(width), [thickness, 3]],
    [[head, 0], [width, 0], right(width), right(head)],
  ];

  return rings.map(ring => polygon(shift(ring, ox))).join('');
};

const flat = (letter: Letter): string => {
  // The mark is the first letter of the word, drawn from the same numbers.
  if (letter.id === 'E') {
    return MARK.map(id => down(mark[id], LINE - mark.height)).join('');
  }

  const ox = wordmark.places[letter.id];

  return letter.bars ? seamed(letter.bars[0], letter.width, ox) : build(letter, ox).svg;
};

const built = forms.letters.map(letter => [letter.id, build(letter)] as const);
const word = Object.fromEntries(forms.letters.map(letter => [letter.id, flat(letter)]));
const markPaths = Object.fromEntries(MARK.map(id => [id, down(mark[id])]));

const path = (id: string, d: string, fill: string): string => `  <path id="${id}" fill="${fill}" d="${d}"/>\n`;
const paths = (drawing: Record<string, string>, fill: string): string =>
  Object.entries(drawing)
    .map(([id, d]) => path(id, d, fill))
    .join('');
const svg = (viewBox: string, body: string, more = ''): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}"${more}>\n${body}</svg>\n`;
const NAMED = ' role="img" aria-label="ExoJS"';
const wordBox = `0 0 ${wordmark.width} ${TALL}`;
const markBox = `0 0 ${mark.width} ${mark.height}`;

/**
 * The mark on a tile. With a margin of one unit the tile is eight units wide, so at 16, 32 and 48 pixels
 * every straight edge falls between two pixels. Two units leave the room app icons need.
 */
const tile = (ground: string, fill: string, margin: number): string => {
  const size = mark.height + margin * 2;
  const [x, y] = [(mark.width - size) / 2, -margin];

  return svg(`${x} ${y} ${size} ${size}`, path('ground', `M${x} ${y}h${size}v${size}h-${size}z`, ground) + paths(markPaths, fill));
};

const save = (file: string, content: string): void => writeFileSync(resolve(SITE, file), content);

save('public/brand/wordmark.svg', svg(wordBox, paths(word, 'currentColor'), NAMED));
// The README and other pages already link to these two names.
save('public/brand/wordmark-ExoJS.svg', svg(wordBox, paths(word, PALE), NAMED));
save('public/brand/wordmark-ExoJS-mono.svg', svg(wordBox, paths(word, 'currentColor'), NAMED));
save('public/brand/mark.svg', svg(markBox, paths(markPaths, 'currentColor'), NAMED));
save('public/favicon.svg', tile(SUN, INK, 1));
save('public/brand/icon.svg', tile(SUN, INK, 2));
save('public/brand/icon-dusk.svg', tile(DUSK, SUN, 2));
save('public/brand/icon-mono.svg', tile('#000000', '#ffffff', 2));
save(
  'src/brand/paths.json',
  `${JSON.stringify(
    {
      word: { viewBox: wordBox, letters: word },
      mark: { viewBox: markBox, ...markPaths },
      // The standing letters, seen from the front.
      scene: { viewBox: `0 ${LINE - 5.15} ${forms.width} 5.3`, letters: Object.fromEntries(built.map(([id, { svg: d }]) => [id, d])) },
    },
    null,
    2,
  )}\n`,
);
save('src/brand/solids.json', `${JSON.stringify(Object.fromEntries(built.map(([id, { solids }]) => [id, solids])))}\n`);

if (values.outlines) {
  writeFileSync(resolve(values.outlines), `${JSON.stringify(Object.fromEntries(built.map(([id, { parts }]) => [id, parts])))}\n`);
}

console.log('Logo files, paths and solids written.');
