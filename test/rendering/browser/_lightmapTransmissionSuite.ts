import { LightmapLighting, PointLight, PolygonOccluder, SpotLight } from '@codexo/exojs/lighting/2d';
import { expect, test } from 'vitest';

import { Color } from '#core/Color';
import { Rectangle } from '#math/Rectangle';
import { Container } from '#rendering/Container';
import { TextureFormat } from '#rendering/types';

import type { LightmapBackend } from '../../../packages/exojs-lighting/src/backends/LightmapBackend';
import { captureLightmapReadback, type ContactBackend, createContactHost } from './_lightmapContact';

export const testTransmission = (kind: ContactBackend): void => {
  test('world-space sheets attenuate only the light rays crossing them', async () => {
    const host = await createContactHost(kind);
    const lighting = new LightmapLighting(host.app, { ambient: Color.black, lightResolution: 1 });
    const light = lighting.add(new PointLight({ color: new Color(0xffffff), radius: 220, softness: 0 }).setPosition(36, 105));
    const carrier = new Container().setPosition(72, 0);
    const points = [
      { x: 0, y: 85 },
      { x: 0, y: 125 },
    ];
    const red = new PolygonOccluder(points, { closed: false, node: carrier, transmission: [1, 0.25, 0.125] });
    const second = new PolygonOccluder(
      [
        { x: 98, y: 85 },
        { x: 98, y: 125 },
      ],
      { closed: false, transmission: [0.5, 1, 0.5] },
    );
    const opaque = new PolygonOccluder(
      [
        { x: 108, y: 85 },
        { x: 108, y: 125 },
      ],
      { closed: false },
    );
    const texture = (lighting.backend as LightmapBackend).lightTexture;

    const read = async (x: number, y: number, capture?: string) => {
      const rendered = await host.render(lighting);
      expect(rendered).not.toBeNull();

      if (capture !== undefined && rendered !== null) {
        await captureLightmapReadback(capture, kind, rendered);
      }

      const hdr = texture.format === TextureFormat.Rgba16F;
      const { data } = await host.context.readPixels(texture, {
        region: new Rectangle(x, y, 1, 1),
        dataType: hdr ? 'float32' : 'uint8',
      });

      return [...data.slice(0, 3)].map(value => value / (hdr ? 1 : 255));
    };

    const check = (rgb: number[], x: number, y: number, expected: readonly number[]) => {
      const distance = Math.hypot(x + 0.5 - light.x, y + 0.5 - light.y);
      const attenuation = (1 - distance / light.radius) ** 2;

      for (let channel = 0; channel < 3; channel++) {
        expect(rgb[channel]).toBeCloseTo(expected[channel]! * attenuation, 2);
      }
    };

    try {
      lighting.occludeFrom(red);
      check(await read(55, 105), 55, 105, [1, 1, 1]);
      check(await read(120, 105, 'transmission-red-sheet'), 120, 105, [1, 0.25, 0.125]);
      check(await read(120, 158), 120, 158, [1, 1, 1]);
      lighting.occludeFrom(second);
      check(await read(120, 105, 'transmission-stacked'), 120, 105, [0.5, 0.25, 0.0625]);
      // A receiver between the sheets takes only the sheet between it and the light.
      check(await read(85, 105), 85, 105, [1, 0.25, 0.125]);

      // The opposite-facing spot reaches the probe from the right without crossing either pane.
      const spot = lighting.add(
        new SpotLight({
          color: new Color(0x00ffff),
          radius: 150,
          angle: 45,
          coneSoftness: 0,
          intensity: 0.2,
          softness: 0,
        })
          .setPosition(152, 105)
          .setRotation(180),
      );
      const stacked = await read(120, 105, 'transmission-independent-spot');
      const incident = (1 - Math.hypot(120.5 - light.x, 105.5 - light.y) / light.radius) ** 2;
      const other = spot.intensity * (1 - Math.hypot(120.5 - spot.x, 105.5 - spot.y) / spot.radius) ** 2;
      expect(stacked[0]).toBeCloseTo(0.5 * incident, 2);
      expect(stacked[1]).toBeCloseTo(0.25 * incident + other, 2);
      expect(stacked[2]).toBeCloseTo(0.0625 * incident + other, 2);
      lighting.remove(spot);
      spot.destroy();
      light.color = new Color(0x00ffff);
      check(await read(120, 105), 120, 105, [0, 0.25, 0.0625]);
      light.color = new Color(0xffffff);
      lighting.occludeFrom(opaque);
      check(await read(120, 105), 120, 105, [0, 0, 0]);
      lighting.stopOccluding(opaque);
      lighting.stopOccluding(second);
      carrier.y = 80;
      check(await read(120, 105), 120, 105, [1, 1, 1]);
      carrier.y = 0;
      light.y = 165;
      check(await read(120, 105), 120, 105, [1, 1, 1]);
      light.y = 105;
      lighting.stopOccluding(red);
      check(await read(120, 105), 120, 105, [1, 1, 1]);
    } finally {
      lighting.destroy();
      carrier.destroy();
      host.destroy();
    }
  });
};
