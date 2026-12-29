import { DataTexture, ScaleModes, TextureFormat } from '@codexo/exojs/rendering';
import { Skeleton, SkeletonData } from '@codexo/exojs/skeleton';
import { convertSpineSkeleton, parseSpineAtlas, spineAtlasRegions } from '@codexo/exojs/skeleton/spine';
import { expect } from 'vitest';

import { expectPixelNear, type RgbaTuple } from './_pixels';

type PixelReader = (x: number, y: number) => RgbaTuple;

const pageTexture = (width: number, frameX: number, upper: RgbaTuple, lower: RgbaTuple): DataTexture => {
  const data = new Uint8Array(width * 8 * 4);

  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < width; x++) {
      const inside = x >= frameX && x < frameX + 4 && y >= 2 && y < 6;

      data.set(inside ? (y < 4 ? upper : lower) : [255, 0, 255, 255], (y * width + x) * 4);
    }
  }

  return new DataTexture({ width, height: 8, format: TextureFormat.Rgba8, data, textureOptions: { scaleMode: ScaleModes.Nearest } });
};

const attachments = (regionPage: string, meshPage: string, weightedPage: string) => ({
  region: { panel: { path: regionPage, x: 16, y: -16, width: 16, height: 16 } },
  rigid: {
    panel: {
      type: 'mesh',
      path: meshPage,
      vertices: [32, -8, 48, -8, 48, -24, 32, -24],
      uvs: [0, 0, 1, 0, 1, 1, 0, 1],
      triangles: [0, 1, 2, 0, 2, 3],
    },
  },
  weighted: {
    panel: {
      type: 'mesh',
      path: weightedPage,
      // Left corners follow root; right corners blend root and tip equally.
      vertices: [1, 0, 16, -40, 1, 2, 0, 48, -40, 0.5, 1, 48, -40, 0.5, 2, 0, 48, -56, 0.5, 1, 48, -56, 0.5, 1, 0, 16, -56, 1],
      uvs: [0, 0, 1, 0, 1, 1, 0, 1],
      triangles: [0, 1, 2, 0, 2, 3],
    },
  },
});

const expectPanels = (read: PixelReader, alternate: boolean): void => {
  const samples: ReadonlyArray<readonly [number, number, RgbaTuple]> = alternate
    ? [
        [12, 12, [0, 0, 255, 255]],
        [12, 20, [0, 255, 255, 255]],
        [36, 12, [255, 0, 0, 255]],
        [36, 20, [255, 255, 0, 255]],
        [18, 44, [0, 0, 255, 255]],
        [18, 52, [0, 255, 255, 255]],
      ]
    : [
        [12, 12, [255, 0, 0, 255]],
        [12, 20, [255, 255, 0, 255]],
        [36, 12, [0, 0, 255, 255]],
        [36, 20, [0, 255, 255, 255]],
        [18, 44, [255, 0, 0, 255]],
        [18, 52, [255, 255, 0, 255]],
      ];

  for (const [x, y, color] of samples) {
    expectPixelNear(read(x, y), color);
  }

  expectPixelNear(read(0, 0), [0, 0, 0, 255]);
  expectPixelNear(read(14, 44), [0, 0, 0, 255]);
  expectPixelNear(read(54, 44), [0, 0, 0, 255]);
};

/** Authored pixels and literal probes distinguish page selection from backend agreement. */
export const checkSpineMultipage = async (render: (skeleton: Skeleton) => Promise<PixelReader>): Promise<void> => {
  const first = pageTexture(8, 2, [255, 0, 0, 255], [255, 255, 0, 255]);
  const second = pageTexture(16, 8, [0, 0, 255, 255], [0, 255, 255, 255]);
  let skeleton: Skeleton | undefined;

  try {
    const atlas = parseSpineAtlas(
      ['first.png', 'size:8,8', 'first', 'bounds:2,2,4,4', '', 'second.png', 'size:16,8', 'second', 'bounds:8,2,4,4'].join('\n'),
    );
    const converted = convertSpineSkeleton({
      skeleton: { spine: '4.2.22' },
      bones: [{ name: 'root' }, { name: 'tip', parent: 'root' }],
      slots: ['region', 'rigid', 'weighted'].map(name => ({ name, bone: 'root', attachment: 'panel' })),
      skins: [
        { name: 'default', attachments: attachments('first', 'second', 'first') },
        { name: 'alternate', attachments: attachments('second', 'first', 'second') },
      ],
      animations: { stretch: { bones: { tip: { translate: [{ x: 0 }, { time: 1, x: 8 }] } } } },
    });

    expect(converted.warnings).toEqual([]);

    const data = new SkeletonData(converted.definition, {
      regions: spineAtlasRegions(atlas, { 'first.png': first, 'second.png': second }),
    });

    skeleton = new Skeleton(data);

    const setup = await render(skeleton);

    expectPanels(setup, false);
    expectPixelNear(setup(50, 44), [0, 0, 0, 255]);

    const controller = skeleton.animate({ states: { stretch: { clip: data.animation('stretch'), loop: false } } });

    controller.play('stretch');
    controller.update(1);

    const stretched = await render(skeleton);

    expectPanels(stretched, false);
    // An 8-pixel tip translation moves the half-weighted right edge from 48 to 52.
    expectPixelNear(stretched(50, 44), [255, 0, 0, 255]);
    expectPixelNear(stretched(50, 52), [255, 255, 0, 255]);

    skeleton.skin = 'alternate';
    skeleton.updatePose();

    const alternate = await render(skeleton);

    expectPanels(alternate, true);
    expectPixelNear(alternate(50, 44), [0, 0, 255, 255]);
    expectPixelNear(alternate(50, 52), [0, 255, 255, 255]);
  } finally {
    skeleton?.destroy();
    first.destroy();
    second.destroy();
  }
};
