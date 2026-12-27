import { clamp, mix, smooth, toHex, toLinear, V, type Vec3 } from './math';
import { PALETTE } from './palette';

/** First and last hour of the clock, the hour at which the page turns dark, and two calm nights. */
export const DAWN = 6;
export const MIDNIGHT = 24;
export const DUSK = 18.9;
export const TWILIGHT = 20;
export const NIGHT_HOUR = 21.5;
/** Where the sun rises (mirrored) and sets: behind the letters, inside the picture. */
export const SUNSET: Vec3 = V.unit([0.43, 0, -0.9]);

export interface Daylight {
  /** Direction from the ground to the sun, after sunset to the bright part of the sky. */
  readonly direction: Vec3;
  readonly colour: Vec3;
  readonly intensity: number;
  readonly sky: Vec3;
  /** Colour of the page and of the lit ground, linear light. */
  readonly page: Vec3;
  readonly zenith: Vec3;
  readonly horizon: Vec3;
  /** Strength of the glow over the place where the sun went down, 0 to 1. */
  readonly glow: number;
  readonly stars: number;
  /** Share of the page colour that is left in a cast shadow. */
  readonly shade: Vec3;
  /** 0 by day, 1 when the lamps are the brightest thing around. */
  readonly night: number;
  readonly dark: boolean;
}

/** hour, zenith, horizon, page, ambient light, glow, stars */
type Key = readonly [number, string, string, string, string, number, number];
const KEYS: readonly Key[] = [
  [6, '#a9a2d6', '#f7c4ab', '#dccbd9', '#d3bccb', 0.55, 0],
  [7.6, '#c3c2ea', '#f4e2df', '#e3dce8', '#dcc9d4', 0.16, 0],
  [9.6, '#ccd0f0', '#f1ecf3', PALETTE.ground, '#d9c8d2', 0, 0],
  [13, '#c4cff2', '#eff1f9', '#e8e4ee', '#dbcdd6', 0, 0],
  [16.6, '#cdc4e6', '#f7dcb9', '#ebd9cf', '#dcc3c0', 0.2, 0],
  [18.1, '#b3a0d2', '#ffbe78', '#e3bba6', '#cda3a4', 0.6, 0],
  [18.75, '#9a8ac6', '#ffa15c', '#b98a92', '#a5809a', 0.9, 0],
  [19.05, '#3a2d6c', '#f0824c', '#58395f', '#6d5688', 1, 0.05],
  [20, '#1b1440', '#8e3f6d', PALETTE.dusk, '#3f3466', 0.72, 0.55],
  [21.5, '#0e0a22', '#33215a', PALETTE.night, '#282148', 0.12, 1],
  [24, '#0a0719', '#1b1236', '#120c20', '#1e1838', 0, 1],
];
const SKIES = KEYS.map(([hour, zenith, horizon, page, sky, glow, stars]) => ({
  hour,
  zenith: toLinear(zenith),
  horizon: toLinear(horizon),
  page: toLinear(page),
  sky: toLinear(sky),
  glow,
  stars,
}));

/** Everything the time of day decides, for the 3D scene and for the page around it. */
export const daylight = (hour: number): Daylight => {
  const time = clamp(hour, DAWN, MIDNIGHT);
  const next = Math.max(
    1,
    SKIES.findIndex(key => key.hour >= time),
  );
  const [a, b] = [SKIES[next - 1], SKIES[next]];

  if (!a || !b) {
    throw new Error('The clock has no such hour.');
  }

  const k = (time - a.hour) / (b.hour - a.hour);
  const colour = (name: 'zenith' | 'horizon' | 'page' | 'sky') => V.mix(a[name], b[name], k);
  const t = clamp((time - DAWN) / (DUSK + 0.1 - DAWN), 0, 1);
  // The sun rises behind the letters on the left, crosses in front of them and sets behind them on the right.
  const turn = mix(-2.7, 2.7, t);
  const height = 0.03 + 0.86 * Math.sin(Math.PI * t) ** 0.9;
  const set = time >= DUSK + 0.1;
  const warm = smooth(0.35, 0.97, 1 - Math.sin(Math.PI * t));
  const night = smooth(18.6, 19.4, time);

  return {
    direction: set ? V.unit([-0.62, 0.72, 0.62]) : [Math.sin(turn) * Math.cos(height), Math.sin(height), Math.cos(turn) * Math.cos(height)],
    colour: set ? [0.6, 0.64, 1] : [1, mix(0.965, 0.66, warm), mix(0.9, 0.36, warm)],
    intensity: set ? mix(0.42, 0.24, smooth(TWILIGHT, NIGHT_HOUR, time)) * smooth(19, 19.6, time) : 1 - smooth(DUSK - 0.35, DUSK, time),
    sky: colour('sky'),
    page: colour('page'),
    zenith: colour('zenith'),
    horizon: colour('horizon'),
    glow: mix(a.glow, b.glow, k),
    stars: mix(a.stars, b.stars, k),
    shade: V.mix([0.38, 0.33, 0.5], [0.52, 0.5, 0.62], night),
    night,
    dark: time >= DUSK,
  };
};

/** The sky at that hour in one colour: the zenith, warmed by the horizon. */
export const skyColour = (hour: number) => {
  const { zenith, horizon, glow } = daylight(hour);

  return toHex(V.mix(zenith, horizon, 0.3 + 0.45 * glow));
};

/** The sky over the whole clock as a CSS gradient. */
export const skyGradient = (steps = 90) =>
  `linear-gradient(90deg, ${Array.from({ length: steps + 1 }, (_, i) => skyColour(mix(DAWN, MIDNIGHT, i / steps))).join(', ')})`;

const PARTS = [
  [8, 'Dawn'],
  [17, 'Day'],
  [DUSK, 'Evening'],
  [21, 'Dusk'],
] as const;

/** What people call this hour. */
export const partOfDay = (hour: number): string => PARTS.find(([end]) => hour < end)?.[1] ?? 'Night';

/** Hour as shown on the page, for example 9:05. */
export const clock = (hour: number) => {
  const minutes = Math.round((hour * 60) / 5) * 5;

  return `${Math.floor(minutes / 60) % 24}:${String(minutes % 60).padStart(2, '0')}`;
};
