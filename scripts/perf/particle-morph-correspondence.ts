/**
 * Offline evaluation of two-capture particle morph correspondences on procedural scenes.
 * node --import tsx scripts/perf/particle-morph-correspondence.ts [--columns 128 --rows 64]
 * Compares the shipped seeded random permutation with luminance-rank and spatial-within-luminance
 * correspondences: mean travel distance (fraction of the diagonal) and mean color difference
 * between a cell and its partner (0..1 per channel, averaged). No browser, no GPU.
 */
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { columns: { type: 'string', default: '128' }, rows: { type: 'string', default: '64' } } });
const columns = Number(values.columns);
const rows = Number(values.rows);
const count = columns * rows;
type Rgb = readonly [number, number, number];
type Scene = (u: number, v: number) => Rgb;

const day: Scene = (u, v) => (v < 0.6 ? [0.45 + 0.3 * v, 0.65 + 0.2 * v, 0.95] : [0.25 + 0.2 * u, 0.55, 0.2]);

const night: Scene = (u, v) => {
  const moon = Math.hypot(u - 0.75, v - 0.25) < 0.08;
  const star = (Math.sin(u * 913.1 + v * 431.7) * 43758.5453) % 1 > 0.985;

  if (moon || star) {
    return [0.95, 0.95, 0.85];
  }

  return v < 0.6 ? [0.03, 0.05, 0.15 + 0.1 * (1 - v)] : [0.04, 0.08, 0.05];
};

const menu: Scene = (u, v) => (Math.abs(u - 0.5) < 0.2 && Math.abs(v - 0.5) < 0.3 ? [0.9, 0.8, 0.3] : [0.1, 0.1, 0.12]);

const sample = (scene: Scene): Rgb[] =>
  Array.from({ length: count }, (_, cell) => scene(((cell % columns) + 0.5) / columns, (Math.floor(cell / columns) + 0.5) / rows));
const luminance = ([r, g, b]: Rgb): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;

const xorshift = (seed: number): (() => number) => {
  let state = seed >>> 0 || 1;

  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;

    return (state >>> 0) / 4294967296;
  };
};

const random = (): number[] => {
  const next = xorshift(0x5eed);
  const permutation = Array.from({ length: count }, (_, index) => index);

  for (let index = count - 1; index > 0; index--) {
    const swap = Math.floor(next() * (index + 1));
    [permutation[index], permutation[swap]] = [permutation[swap]!, permutation[index]!];
  }

  return permutation;
};

const morton = (cell: number): number => {
  let key = 0;
  const x = cell % columns;
  const y = Math.floor(cell / columns);

  for (let bit = 0; bit < 16; bit++) {
    key |= (((x >> bit) & 1) << (2 * bit)) | (((y >> bit) & 1) << (2 * bit + 1));
  }

  return key;
};

/** Partner of source rank i is destination rank i under the same ordering key. */
const ranked = (source: Rgb[], target: Rgb[], buckets: number): number[] => {
  const order = (colors: Rgb[]): number[] =>
    Array.from({ length: count }, (_, cell) => cell).sort((a, b) => {
      const la = Math.floor(luminance(colors[a]!) * buckets);
      const lb = Math.floor(luminance(colors[b]!) * buckets);

      return la - lb || morton(a) - morton(b) || a - b;
    });
  const from = order(source);
  const to = order(target);
  const partner = new Array<number>(count);
  from.forEach((cell, rank) => (partner[cell] = to[rank]!));

  return partner;
};

const evaluate = (source: Rgb[], target: Rgb[], partner: number[]): { travel: number; color: number } => {
  let travel = 0;
  let color = 0;

  for (let cell = 0; cell < count; cell++) {
    const other = partner[cell]!;
    travel +=
      Math.hypot(((cell % columns) - (other % columns)) / columns, (Math.floor(cell / columns) - Math.floor(other / columns)) / rows) /
      Math.SQRT2;
    color += source[cell]!.reduce((sum, value, channel) => sum + Math.abs(value - target[other]![channel]!), 0) / 3;
  }

  return { travel: travel / count, color: color / count };
};

for (const [name, from, to] of [
  ['day -> night', day, night],
  ['night -> menu', night, menu],
  ['menu -> day', menu, day],
] as const) {
  const source = sample(from);
  const target = sample(to);
  const rows2 = [
    ['random (shipped)', random()],
    ['luminance rank', ranked(source, target, 1 << 16)],
    ['spatial within 8 luminance bands', ranked(source, target, 8)],
  ] as const;

  for (const [label, partner] of rows2) {
    const { travel, color } = evaluate(source, target, [...partner]);
    process.stdout.write(`${name} | ${label} | travel ${travel.toFixed(3)} | color ${color.toFixed(3)}\n`);
  }
}
