/** Native texture synchronization for retained transport, independently compared with a fresh owner. */
import { expect } from 'vitest';

import { Color } from '#core/Color';
import { Rectangle } from '#math/Rectangle';
import { Container } from '#rendering/Container';
import { ShaderFilter } from '#rendering/filters/ShaderFilter';
import { Shader } from '#rendering/shader/Shader';
import { Sprite } from '#rendering/sprite/Sprite';
import { Texture } from '#rendering/texture/Texture';

import { TransportTextures } from '../../../packages/exojs-lighting/src/backends/transportTextures';
import { PointLight } from '../../../packages/exojs-lighting/src/lights/PointLight';
import { PROBE_RADIANCE, PROBE_SIZE, probeFragmentSource, probeMask, probeUniforms, probeWgslSource } from './_transportProbe';

const shader = new Shader({ glsl: { fragment: probeFragmentSource }, wgsl: probeWgslSource, uniformSchema: probeUniforms });

/** Includes fresh-device reuse after the current device has consumed all dirty regions. */
export const runTransportRetention = async (
  draw: (root: Container) => Promise<readonly number[] | null>,
  replaceBackend: () => Promise<void>,
): Promise<void> => {
  const retained = new TransportTextures();
  const mask = probeMask(undefined);
  const texture = Texture.fromColor(Color.white, PROBE_SIZE);
  const root = new Container();
  const sprite = new Sprite(texture);
  const light = new PointLight({ color: new Color(255, 0, 0), radius: 200, softness: 1 });
  const segments = new Float32Array([120, -128, 120, 128]);
  const bounds = new Rectangle(-128, -128, 256, 256);
  const filter = new ShaderFilter({
    shader,
    textures: {
      uSegments: retained.segments,
      uEmitters: retained.emitters,
      uCells: retained.cells,
      uIndices: retained.indices,
      uMask: mask.texture,
      uMaskCoarse: mask.coarse,
      uMaskSuper: mask.super,
    },
  });

  sprite.filters = [filter];
  root.addChild(sprite);
  filter.uniforms.uTableWidth.set(256);
  filter.uniforms.uMaskCells.set(0, 0);
  filter.uniforms.uMaskBlocks.set(0, 0);
  filter.uniforms.uMaskSuperblocks.set(0, 0);
  filter.uniforms.uA.set(-100, 0);
  filter.uniforms.uB.set(100, 0);
  filter.uniforms.uScale.set(0.02);
  filter.uniforms.uMode.set(PROBE_RADIANCE);

  const bind = (owner: TransportTextures): void => {
    filter._setTexture('uSegments', owner.segments);
    filter._setTexture('uEmitters', owner.emitters);
    filter._setTexture('uCells', owner.cells);
    filter._setTexture('uIndices', owner.indices);
    filter.uniforms.uGridOrigin.set(owner.grid.originX, owner.grid.originY);
    filter.uniforms.uGridCells.set(owner.grid.width, owner.grid.height);
    filter.uniforms.uCellSize.set(owner.grid.cellSize);
  };

  const mutations = [
    (): void => {
      light.intensity = 1;
    },
    (): void => {
      light.intensity = 2;
    },
    (): void => {
      light.color.set(0, 0, 255);
    },
    (): void => {
      light.y = 30;
    },
    (): void => {
      light.y = 0;
    },
    (): void => {
      segments[0] = -30;
      segments[2] = -30;
    },
    (): void => {
      segments[0] = 120;
      segments[2] = 120;
    },
    (): void => {
      bounds.x -= 7;
      bounds.width += 128;
    },
    (): void => {
      light.enabled = false;
    },
    (): void => {
      light.enabled = true;
    },
  ];
  const pixels: Array<readonly number[]> = [];

  try {
    for (const mutate of mutations) {
      mutate();
      retained.build(segments, 1, [light], bounds, 16);
      bind(retained);

      const actual = await draw(root);

      if (actual === null) {
        return;
      }

      const fresh = new TransportTextures();

      try {
        fresh.build(segments, 1, [light], bounds, 16);
        bind(fresh);

        const expected = await draw(root);

        if (expected === null) {
          return;
        }

        expect(actual).toEqual(expected);
        pixels.push(actual);
      } finally {
        fresh.destroy();
      }
    }

    expect(pixels[0]![0]).toBeGreaterThan(20);
    expect(pixels[1]![0]).toBeGreaterThan(pixels[0]![0]!);
    expect(pixels[2]![2]).toBeGreaterThan(20);
    expect(pixels[2]![0]).toBe(0);

    for (const index of [3, 5, 8]) {
      expect(pixels[index]!.slice(0, 3)).toEqual([0, 0, 0]);
    }

    for (const index of [4, 6, 7, 9]) {
      expect(pixels[index]).toEqual(pixels[2]);
    }

    bind(retained);
    await replaceBackend();
    retained.build(segments, 1, [light], bounds, 16);
    expect(retained.bytesCommitted).toBe(0);
    expect(retained.indexRebuilt).toBe(false);

    const restored = await draw(root);

    if (restored !== null) {
      expect(restored).toEqual(pixels[9]);
    }
  } finally {
    root.destroy();
    filter.destroy();
    texture.destroy();
    light.destroy();
    mask.destroy();
    retained.destroy();
  }
};
