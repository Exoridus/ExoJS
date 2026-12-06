import { Color } from '#core/Color';
import type { TextGradient, TextStyleOptions } from '#rendering/text/TextStyle';

const scalarDefaults = {
  font: undefined,
  fontFamily: 'Arial',
  fontWeight: 'normal',
  fontStyle: 'normal',
  fontVariant: 'normal',
  fontSize: 20,
  outlineWidth: 0,
  align: 'left',
  textTransform: 'none',
  lineHeight: 1.2,
  leading: 0,
  shadowOffsetX: 0,
  shadowOffsetY: 0,
  shadowAlpha: 0,
  shadowBlur: 0,
  underline: false,
  strikethrough: false,
  decorationThickness: 0,
  decorationOffset: 0,
} as const;

const scalarKeys = Object.keys(scalarDefaults) as Array<keyof typeof scalarDefaults>;
const colorDefaults = { fillColor: Color.white, outlineColor: Color.black, shadowColor: Color.black, decorationColor: null } as const;
const colorKeys = Object.keys(colorDefaults) as Array<keyof typeof colorDefaults>;

const option = <K extends keyof TextStyleOptions>(
  skin: TextStyleOptions,
  overrides: TextStyleOptions | null,
  key: K,
): TextStyleOptions[K] => (overrides !== null && Object.hasOwn(overrides, key) ? overrides[key] : skin[key]);

const sameGradient = (previous: TextGradient | null | undefined, current: TextGradient | null | undefined): boolean => {
  if (previous == null || current == null) {
    return previous == null && current == null;
  }

  if ((previous.angle ?? 180) !== (current.angle ?? 180) || previous.stops.length !== current.stops.length) {
    return false;
  }

  return previous.stops.every((stop, index) => {
    const other = current.stops[index];

    return stop.offset === other?.offset && stop.color.equals(other.color);
  });
};

/** Compare effective values, including mutable color and gradient inputs, without constructing another TextStyle. @internal */
export const sameTextStyleInputs = (
  previous: TextStyleOptions | null,
  skin: TextStyleOptions,
  overrides: TextStyleOptions | null = null,
): boolean => {
  if (previous === null) {
    return false;
  }

  for (const key of scalarKeys) {
    if ((previous[key] ?? scalarDefaults[key]) !== (option(skin, overrides, key) ?? scalarDefaults[key])) {
      return false;
    }
  }

  for (const key of colorKeys) {
    const before = previous[key] ?? colorDefaults[key];
    const after = option(skin, overrides, key) ?? colorDefaults[key];

    if (before === null ? after !== null : after === null || !before.equals(after)) {
      return false;
    }
  }

  return sameGradient(previous.gradient, option(skin, overrides, 'gradient'));
};

/** Keep an owned snapshot; the original descriptor may be changed in place before the next explicit invalidation. @internal */
export const snapshotTextStyleInputs = (skin: TextStyleOptions, overrides: TextStyleOptions | null = null): TextStyleOptions => {
  const snapshot = { ...skin, ...overrides };

  for (const key of colorKeys) {
    const color = snapshot[key];

    if (color != null) {
      snapshot[key] = color.clone();
    }
  }

  if (snapshot.gradient != null) {
    snapshot.gradient = {
      ...snapshot.gradient,
      stops: snapshot.gradient.stops.map(stop => ({ offset: stop.offset, color: stop.color.clone() })),
    };
  }

  return snapshot;
};
