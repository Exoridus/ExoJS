import { PointLight3D } from '@codexo/exojs/lighting/3d';

import type { LightingSettings } from './contracts.ts';

const lampColors: ReadonlyArray<[number, number, number]> = [
  [1, 0.14, 0.05],
  [0.03, 0.6, 1],
  [1, 0.6, 0.18],
];

/**
 * Deterministic point lights over the interior floor (x -6..6, z -4.7..4.7). uniform spreads them on a grid with
 * radii reaching about two neighbours; hotspot packs them into a 1.6 m cube near the room centre; overlap uses the
 * uniform grid with radii covering the whole visible room, the clustered-assignment worst case; mixed-N gives every
 * covering-share light the overlap radius; pulse starts uniform and is animated by the browser fixture.
 */
export const createLights = (count: number, layout: LightingSettings['lightLayout']): PointLight3D[] => {
  let seed = 0x2f6b1d;

  const next = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;

    return seed / 4294967296;
  };

  const columns = Math.ceil(Math.sqrt((count * 12) / 9.4));
  const rows = Math.ceil(count / columns);
  const spacing = Math.sqrt((12 * 9.4) / count);
  const share = layout.startsWith('mixed-') ? Number(layout.slice(6)) / 100 : layout === 'overlap' ? 1 : 0;
  const covering = (index: number): boolean => Math.floor((index + 1) * share) > Math.floor(index * share);

  return Array.from({ length: count }, (_, index) => {
    const color = lampColors[index % lampColors.length]!;

    if (layout === 'hotspot') {
      return new PointLight3D({
        position: { x: (next() - 0.5) * 1.6, y: 0.8 + next() * 1.6, z: (next() - 0.5) * 1.6 },
        color: [...color],
        radius: 3,
        intensity: Math.max(0.01, 5.4 / count),
      });
    }

    return new PointLight3D({
      position: {
        x: -6 + ((index % columns) + 0.5) * (12 / columns),
        y: 0.6 + (index % 4) * 0.9,
        z: -4.7 + (Math.floor(index / columns) + 0.5) * (9.4 / rows),
      },
      color: [...color],
      radius: covering(index) ? 40 : Math.min(6, Math.max(0.6, spacing * 1.5)),
      intensity: covering(index) ? Math.max(0.01, 5.4 / count) : 0.6,
    });
  });
};
