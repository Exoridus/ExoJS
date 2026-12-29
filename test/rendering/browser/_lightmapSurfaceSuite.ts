import { LightmapLighting, LineLight, NormalMap, PointLight, PolygonOccluder } from '@codexo/exojs/lighting/2d';
import { describe, expect, test } from 'vitest';

import { Color } from '#core/Color';
import { Container } from '#rendering/Container';
import { Sprite } from '#rendering/sprite/Sprite';
import { Texture } from '#rendering/texture/Texture';

import { captureLightmapReadback, type ContactBackend, contactCanvasSize, createContactHost } from './_lightmapContact';

export const describeLightmapSurfaces = (backend: ContactBackend): void => {
  describe('lightmap surfaces', () => {
    test('a wall face receives light and a moving caster can shadow it', async () => {
      const host = await createContactHost(backend);
      const lighting = new LightmapLighting(host.app, { ambient: Color.black, lightResolution: 1 });
      const albedo = Texture.fromColor(Color.white, 1);
      const towards = Texture.fromColor(new Color(0, 128, 128), 1, { colorSpace: 'none' });
      const face = new Sprite(albedo);
      const blocker = new Container();

      try {
        face.setPosition(112, 80);
        face.width = 16;
        face.height = 96;
        lighting.normalsFrom(face, new NormalMap(towards));
        lighting.add(new PointLight({ radius: 220, height: 32, softness: 0 })).setPosition(40, 128);
        lighting.occludeFrom(
          new PolygonOccluder([
            { x: 128, y: 80 },
            { x: 144, y: 80 },
            { x: 144, y: 176 },
            { x: 128, y: 176 },
          ]),
        );
        blocker.setPosition(240, 0);
        lighting.occludeFrom(
          new PolygonOccluder(
            [
              { x: 0, y: 64 },
              { x: 0, y: 192 },
            ],
            { closed: false, node: blocker },
          ),
        );

        const open = (await host.render(lighting))?.slice() ?? null;

        blocker.setPosition(80, 0);
        const shadowed = await host.render(lighting);

        expect(open).not.toBeNull();
        expect(shadowed).not.toBeNull();

        if (open !== null && shadowed !== null) {
          const row = 128 * contactCanvasSize;

          expect(open[(row + 120) * 4]).toBeGreaterThan(70);
          expect(open[(row + 168) * 4]).toBeLessThan(5);
          expect(shadowed[(row + 120) * 4]).toBeLessThan(5);
          await captureLightmapReadback('lit-wall-face', backend, open);
          await captureLightmapReadback('shadowed-wall-face', backend, shadowed);
        }
      } finally {
        lighting.destroy();
        face.destroy();
        blocker.destroy();
        albedo.destroy();
        towards.destroy();
        host.destroy();
      }
    });

    test('a line lights a flat strip uniformly along the segment', async () => {
      const host = await createContactHost(backend);
      const lighting = new LightmapLighting(host.app, { ambient: Color.black, lightResolution: 1 });
      const albedo = Texture.fromColor(Color.white, 1);
      const flat = Texture.fromColor(new Color(128, 128, 255), 1, { colorSpace: 'none' });
      const strip = new Sprite(albedo);

      try {
        strip.setPosition(32, 96);
        strip.width = 192;
        strip.height = 32;
        lighting.normalsFrom(strip, new NormalMap(flat));
        const line = lighting.add(new LineLight({ length: 160, radius: 96, height: 32 })).setPosition(128, 64);

        const frame = await host.render(lighting);

        expect(frame).not.toBeNull();

        if (frame !== null) {
          await captureLightmapReadback('line-flat-strip', backend, frame);
          const sample = (x: number): number => frame[(112 * contactCanvasSize + x) * 4]!;
          const center = sample(128);

          expect(center).toBeGreaterThan(30);
          expect(Math.abs(sample(64) - center)).toBeLessThanOrEqual(1);
          expect(Math.abs(sample(192) - center)).toBeLessThanOrEqual(1);
        }

        line.height = 0;
        line.setPosition(128, 112.5);
        const coincident = await host.render(lighting);

        expect(coincident).not.toBeNull();

        if (coincident !== null) {
          expect(coincident[(112 * contactCanvasSize + 64) * 4]).toBeLessThanOrEqual(1);
        }
      } finally {
        lighting.destroy();
        strip.destroy();
        albedo.destroy();
        flat.destroy();
        host.destroy();
      }
    });

    test('an interleaved texture pair cannot cover a later surface registration', async () => {
      const host = await createContactHost(backend);
      const lighting = new LightmapLighting(host.app, { ambient: Color.black, lightResolution: 1 });
      const albedo = Texture.fromColor(Color.white, 1);
      const towards = Texture.fromColor(new Color(0, 128, 128), 1, { colorSpace: 'none' });
      const away = Texture.fromColor(new Color(255, 128, 128), 1, { colorSpace: 'none' });
      const sprites = [new Sprite(albedo), new Sprite(albedo), new Sprite(albedo)] as const;
      const [bottom, middle, top] = sprites;

      try {
        for (const sprite of sprites) {
          sprite.setPosition(96, 96);
          sprite.width = 64;
          sprite.height = 64;
        }

        lighting.add(new PointLight({ radius: 200, height: 32 })).setPosition(32, 128);
        const facingLight = new NormalMap(towards);

        lighting.normalsFrom(bottom, facingLight);
        lighting.normalsFrom(middle, new NormalMap(away));
        lighting.normalsFrom(top, facingLight);

        const full = (await host.render(lighting))?.slice() ?? null;

        lighting.stopNormals(top);
        const uncovered = await host.render(lighting);

        expect(full).not.toBeNull();
        expect(uncovered).not.toBeNull();

        if (full === null || uncovered === null) {
          return;
        }

        await captureLightmapReadback('surface-registration-top', backend, full);
        const center = (128 * contactCanvasSize + 128) * 4;

        expect(full[center]).toBeGreaterThan(60);
        expect(uncovered[center]).toBeLessThan(5);
      } finally {
        lighting.destroy();

        for (const sprite of sprites) {
          sprite.destroy();
        }

        albedo.destroy();
        towards.destroy();
        away.destroy();
        host.destroy();
      }
    });
  });
};
