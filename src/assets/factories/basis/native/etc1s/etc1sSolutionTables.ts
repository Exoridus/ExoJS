// Adapted from the Apache-2.0 Basis Universal ETC1S reference; see README.md.
import { checkedValue } from './checkedValue';
import { endpointColor } from './etc1sBlock';
import { selectorMappings } from './targetHelpers';

/** Selector ranges in table order; see `selectorRange`. */
const rangeBounds = new Uint8Array([0, 3, 1, 3, 0, 2, 1, 2, 2, 3, 0, 1]);

/** Writes the four target colors of one endpoint pair. */
export type SolutionPalette = (low: number, high: number, colors: Int32Array) => void;

export const bc1Palette5: SolutionPalette = (low, high, colors) => {
  const first = (low << 3) | (low >>> 2);
  const last = (high << 3) | (high >>> 2);
  colors[0] = first;
  colors[1] = Math.floor((first * 2 + last) / 3);
  colors[2] = Math.floor((last * 2 + first) / 3);
  colors[3] = last;
};

export const bc1Palette6: SolutionPalette = (low, high, colors) => {
  const first = (low << 2) | (low >>> 4);
  const last = (high << 2) | (high >>> 4);
  colors[0] = first;
  colors[1] = Math.floor((first * 2 + last) / 3);
  colors[2] = Math.floor((last * 2 + first) / 3);
  colors[3] = last;
};

export const bc7Palette: SolutionPalette = (low, high, colors) => {
  const first = (low << 1) | (low >>> 6);
  const last = (high << 1) | (high >>> 6);
  colors[0] = first;
  colors[1] = (first * 43 + last * 21 + 32) >>> 6;
  colors[2] = (first * 21 + last * 43 + 32) >>> 6;
  colors[3] = last;
};

/** ASTC 4x4 interpolation of two 48-level endpoints with weights 0, 21, 43 and 64. */
export const astcPalette =
  (unquantized: Uint8Array): SolutionPalette =>
  (low, high, colors) => {
    const first = checkedValue(unquantized[low]) * 257;
    const last = checkedValue(unquantized[high]) * 257;
    colors[0] = (first * 64 + 32) >>> 14;
    colors[1] = (first * 43 + last * 21 + 32) >>> 14;
    colors[2] = (first * 21 + last * 43 + 32) >>> 14;
    colors[3] = (last * 64 + 32) >>> 14;
  };

/**
 * Rebuilds packed ETC1S solution entries `low | high << 8 | error << 16` from
 * the generated endpoint pairs. The entry index is
 * `((intensity * 32 + color5) * 6 + selectorRange) * 10 + selectorMapping`.
 *
 * The error is the reference generator's metric: the squared distance between
 * each used ETC1S selector color and its mapped target color, summed over the
 * selector range and clamped to 16 bits. With intensity 7 and the full
 * selector range, the outer selectors are weighted by `extremeScale`. The
 * generator verifies every rebuilt entry against the pinned upstream table;
 * `exceptions` holds stored errors for that intensity-7 full-range group,
 * indexed by `color5 * 10 + selectorMapping`, where the upstream table differs.
 */
export const buildSolutionTable = (
  low: Uint8Array,
  high: Uint8Array,
  palette: SolutionPalette,
  extremeScale: number,
  exceptions?: Uint16Array,
): Uint32Array => {
  const table = new Uint32Array(15360);
  const colors = new Int32Array(4);
  const targets = new Int32Array(4);
  let index = 0;

  for (let intensity = 0; intensity < 8; intensity++) {
    for (let color = 0; color < 32; color++) {
      for (let selector = 0; selector < 4; selector++) {
        targets[selector] = endpointColor(color, intensity, selector);
      }

      for (let range = 0; range < 6; range++) {
        const first = checkedValue(rangeBounds[range * 2]);
        const last = checkedValue(rangeBounds[range * 2 + 1]);
        const extreme = intensity === 7 && first === 0 && last === 3;

        for (let mapping = 0; mapping < 10; mapping++) {
          const lowValue = checkedValue(low[index]);
          const highValue = checkedValue(high[index]);
          palette(lowValue, highValue, colors);
          let error = 0;

          for (let selector = first; selector <= last; selector++) {
            const difference =
              checkedValue(targets[selector]) - checkedValue(colors[checkedValue(selectorMappings[mapping * 4 + selector])]);
            error += difference * difference * (extreme && (selector === 0 || selector === 3) ? extremeScale : 1);
          }

          if (extreme && exceptions !== undefined) {
            error = checkedValue(exceptions[color * 10 + mapping]);
          }

          table[index++] = (lowValue | (highValue << 8) | (Math.min(error, 0xffff) << 16)) >>> 0;
        }
      }
    }
  }

  return table;
};
