import { AlphaOccluder, LightmapLighting, PolygonOccluder, DirectionalLight } from '@codexo/exojs/lighting/2d';
import { describe, expect, test } from 'vitest';

import { Color } from '#core/Color';
import { Rectangle } from '#math/Rectangle';
import { Container } from '#rendering/Container';
import { Sprite } from '#rendering/sprite/Sprite';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { Texture } from '#rendering/texture/Texture';
import { ScaleModes } from '#rendering/types';
import { View } from '#rendering/View';
import { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';
import { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';

import type { LightmapBackend } from '../../../src/lighting/2d/backends/LightmapBackend';
import { readWebGl2Frame, readWebGpuFrame } from './_backendSetup';
import { captureLightmapReadback, type ContactBackend, contactCanvasSize, createContactHost } from './_lightmapContact';

const red = (frame: Uint8Array | Uint8ClampedArray, x: number, y: number): number => frame[(y * contactCanvasSize + x) * 4]!;

const coveredPixels = (pixels: Uint8ClampedArray, start = 0): number => {
  let count = 0;

  for (let index = start + 3; index < pixels.length; index += 4) {
    if (pixels[index]! > 0) {
      count++;
    }
  }

  return count;
};

export const describeLightmapSun = (kind: ContactBackend): void => {
  describe('directional lightmap shadows', () => {
    test.each(['cpu', 'gpu'] as const)(
      'an upstream wall in the field margin shadows the view while the camera moves (%s)',
      async filler => {
        const host = await createContactHost(kind);
        const lighting = new LightmapLighting(host.app, { ambient: Color.black, lightResolution: 1, fieldMargin: 0.25 });
        const backend = lighting.backend as LightmapBackend;

        backend.shadowFiller = filler;
        lighting.add(new DirectionalLight({ softness: 0 }));
        lighting.occludeFrom(
          new PolygonOccluder(
            [
              { x: -16, y: 64 },
              { x: -16, y: 192 },
            ],
            { closed: false },
          ),
        );

        try {
          expect(backend.shadowFiller).toBe(filler);

          for (const centerX of [128, 152]) {
            host.context.view = new View(centerX, 128, 256, 256);
            const frame = await host.render(lighting);

            expect(frame).not.toBeNull();

            if (frame !== null) {
              expect(red(frame, 128, 128)).toBeLessThan(5);
              expect(red(frame, 128, 24)).toBeGreaterThan(240);
              await captureLightmapReadback(`sun-upstream-${filler}-${centerX}`, kind, frame);
            }
          }
        } finally {
          lighting.destroy();
          host.destroy();
        }
      },
    );

    test.each(['cpu', 'gpu'] as const)('a moving alpha caster shadows the sun through its parent transform (%s)', async filler => {
      const host = await createContactHost(kind);
      const lighting = new LightmapLighting(host.app, { ambient: Color.black, lightResolution: 1 });
      const backend = lighting.backend as LightmapBackend;
      const albedo = Texture.fromColor(Color.white, 8);
      const parent = new Container().setPosition(72, 64);
      const wall = new Sprite(albedo);

      wall.width = 24;
      wall.height = 64;
      parent.addChild(wall);
      backend.shadowFiller = filler;
      const sun = lighting.add(new DirectionalLight({ softness: 0 }));
      lighting.occludeFrom(new AlphaOccluder(wall, { simplify: 0 }));

      try {
        expect(backend.shadowFiller).toBe(filler);

        const first = await host.render(lighting);

        expect(first).not.toBeNull();

        if (first !== null) {
          expect(red(first, 160, 96)).toBeLessThan(5);
          expect(red(first, 40, 96)).toBeGreaterThan(240);
          expect(red(first, 160, 176)).toBeGreaterThan(240);
        }

        parent.y = 144;
        const moved = await host.render(lighting);

        expect(moved).not.toBeNull();

        if (moved !== null) {
          expect(red(moved, 160, 96)).toBeGreaterThan(240);
          expect(red(moved, 160, 176)).toBeLessThan(5);
          await captureLightmapReadback(`sun-alpha-moved-${filler}`, kind, moved);
        }

        sun.setRotation(-45);
        const view = new View(128, 128, 256, 256).setZoom(1.08).setRotation(17);

        host.context.view = view;
        const turned = await host.render(lighting);

        expect(turned).not.toBeNull();

        if (turned !== null) {
          const behind = view.worldToScreen(148, 224, 256, 256);
          const front = view.worldToScreen(48, 120, 256, 256);
          const beside = view.worldToScreen(160, 176, 256, 256);

          expect(red(turned, Math.floor(behind.x), Math.floor(behind.y))).toBeLessThan(5);
          expect(red(turned, Math.floor(front.x), Math.floor(front.y))).toBeGreaterThan(240);
          expect(red(turned, Math.floor(beside.x), Math.floor(beside.y))).toBeGreaterThan(240);
          await captureLightmapReadback(`sun-alpha-turned-${filler}`, kind, turned);
        }

        if (filler === 'gpu') {
          wall.visible = false;
          const hidden = await host.render(lighting);

          expect(hidden).not.toBeNull();

          if (hidden !== null) {
            const behind = view.worldToScreen(148, 224, 256, 256);

            expect(red(hidden, Math.floor(behind.x), Math.floor(behind.y))).toBeGreaterThan(240);
          }
        }
      } finally {
        lighting.destroy();
        parent.destroy();
        albedo.destroy();
        host.destroy();
      }
    });

    test('a GPU-only alpha caster shadows the sun after its pixels change', async () => {
      const host = await createContactHost(kind);
      const lighting = new LightmapLighting(host.app, { ambient: Color.black, lightResolution: 1 });
      const backend = lighting.backend as LightmapBackend;
      const live = new RenderTexture(8, 8);
      const albedo = Texture.fromColor(Color.white, 1);
      const fill = new Sprite(albedo);
      const wall = new Sprite(live);

      fill.width = 8;
      fill.height = 8;
      wall.width = 24;
      wall.height = 128;
      wall.setPosition(72, 64);
      backend.shadowFiller = 'gpu';
      lighting.add(new DirectionalLight({ softness: 0 }));
      lighting.occludeFrom(new AlphaOccluder(wall));

      try {
        expect(backend.shadowFiller).toBe('gpu');

        host.context.renderTo(fill, { target: live, clear: Color.transparentBlack });
        const first = await host.render(lighting);

        expect(first).not.toBeNull();

        if (first !== null) {
          expect(red(first, 160, 128)).toBeLessThan(5);
          expect(red(first, 40, 128)).toBeGreaterThan(240);
          await captureLightmapReadback('sun-render-texture', kind, first);
        }

        fill.visible = false;
        host.context.renderTo(fill, { target: live, clear: Color.transparentBlack });
        const cleared = await host.render(lighting);

        expect(cleared).not.toBeNull();

        if (cleared !== null) {
          expect(red(cleared, 160, 128)).toBeGreaterThan(240);
        }
      } finally {
        lighting.destroy();
        wall.destroy();
        fill.destroy();
        live.destroy();
        albedo.destroy();
        host.destroy();
      }
    });

    test.each(['cpu', 'gpu'] as const)('an alpha caster honors its configured threshold (%s)', async filler => {
      const host = await createContactHost(kind);
      const lighting = new LightmapLighting(host.app, { ambient: Color.black, lightResolution: 1 });
      const backend = lighting.backend as LightmapBackend;
      const albedo = Texture.fromColor(new Color(255, 255, 255, 0.55), 8);
      const wall = new Sprite(albedo);

      wall.width = 24;
      wall.height = 128;
      wall.setPosition(72, 64);
      backend.shadowFiller = filler;
      lighting.add(new DirectionalLight({ softness: 0 }));

      try {
        expect(backend.shadowFiller).toBe(filler);

        for (const threshold of [0.4, 0.6]) {
          lighting.clearOccluders();
          lighting.occludeFrom(new AlphaOccluder(wall, { threshold, simplify: 0 }));

          const frame = await host.render(lighting);

          expect(frame).not.toBeNull();

          if (frame !== null) {
            if (threshold < 0.5) {
              expect(red(frame, 160, 128)).toBeLessThan(5);
            } else {
              expect(red(frame, 160, 128)).toBeGreaterThan(240);
            }
          }
        }
      } finally {
        lighting.destroy();
        wall.destroy();
        albedo.destroy();
        host.destroy();
      }
    });

    test.each(['cpu', 'gpu'] as const)('alpha thresholds are inclusive and zero stays inside the caster quad (%s)', async filler => {
      const host = await createContactHost(kind);
      const lighting = new LightmapLighting(host.app, { ambient: Color.black, lightResolution: 1 });
      const backend = lighting.backend as LightmapBackend;
      const transparent = Texture.fromColor(Color.transparentBlack, 8);
      const opaque = Texture.fromColor(Color.white, 8);
      const wall = new Sprite(transparent);

      wall.width = 24;
      wall.height = 128;
      wall.setPosition(72, 64);
      backend.shadowFiller = filler;
      lighting.add(new DirectionalLight({ softness: 0 }));

      try {
        expect(backend.shadowFiller).toBe(filler);

        for (const [texture, threshold, blocked] of [
          [transparent, 0, true],
          [transparent, 0.1, false],
          [opaque, 1, true],
        ] as const) {
          wall.texture = texture;
          wall.width = 24;
          wall.height = 128;
          lighting.clearOccluders();
          lighting.occludeFrom(new AlphaOccluder(wall, { threshold, simplify: 0 }));

          const frame = await host.render(lighting);

          expect(frame).not.toBeNull();

          if (frame !== null) {
            expect(red(frame, 160, 128), `threshold ${threshold}`).toBe(blocked ? 0 : 255);
            expect(red(frame, 40, 128)).toBeGreaterThan(240);
            expect(red(frame, 160, 24)).toBeGreaterThan(240);
          }
        }
      } finally {
        lighting.destroy();
        wall.destroy();
        transparent.destroy();
        opaque.destroy();
        host.destroy();
      }
    });

    test.each(['cpu', 'gpu'] as const)('cropped flipped alpha casters keep separate thresholds before overlap (%s)', async filler => {
      const host = await createContactHost(kind);
      const lighting = new LightmapLighting(host.app, { ambient: Color.black, lightResolution: 1 });
      const backend = lighting.backend as LightmapBackend;
      const canvas = document.createElement('canvas');

      canvas.width = 16;
      canvas.height = 8;
      const context = canvas.getContext('2d')!;

      context.fillStyle = 'white';
      context.fillRect(0, 0, 8, 8);
      context.fillStyle = 'rgba(255,255,255,0.55)';
      context.fillRect(8, 0, 8, 2);

      const texture = new Texture(canvas, { flipY: true });
      const parent = new Container().setPosition(72, 24);
      const low = new Sprite(texture);
      const high = new Sprite(texture);

      for (const wall of [low, high]) {
        wall.setTextureFrame(new Rectangle(8, 0, 8, 8));
        wall.width = 24;
        wall.height = 64;
        parent.addChild(wall);
      }

      high.y = 120;
      low.tint.a = 0.1;
      backend.shadowFiller = filler;
      lighting.add(new DirectionalLight({ softness: 0 }));
      lighting.occludeFrom(new AlphaOccluder(low, { threshold: 0.4, simplify: 0 }));
      lighting.occludeFrom(new AlphaOccluder(high, { threshold: 0.6, simplify: 0 }));
      lighting.occludeFrom(new AlphaOccluder(high, { threshold: 0.6, simplify: 0 }));

      try {
        expect(backend.shadowFiller).toBe(filler);

        const frame = await host.render(lighting);

        expect(frame).not.toBeNull();

        if (frame !== null) {
          expect(red(frame, 160, 80)).toBeLessThan(5);
          expect(red(frame, 160, 32)).toBeGreaterThan(240);
          expect(red(frame, 160, 200)).toBeGreaterThan(240);
        }

        if (filler === 'gpu') {
          const mask = await host.context.readPixels(backend.maskTexture);

          // Only the rejected caster lies below the view center. Inspect the
          // mask itself because a march can miss a one-pixel atlas leak.
          expect(coveredPixels(mask.data, Math.floor(mask.height / 2) * mask.width * 4)).toBe(0);
        }

        expect(low.tint.a).toBe(0.1);
        expect(low.material).toBeNull();
        expect(low.texture).toBe(texture);
      } finally {
        lighting.destroy();
        parent.destroy();
        texture.destroy();
        host.destroy();
      }
    });

    test.each([
      ['one-texel frame', 1, 24],
      ['minified frame', 8, 4],
    ] as const)('a GPU alpha %s excludes neighboring atlas pixels and mipmaps', async (_name, frameSize, width) => {
      const host = await createContactHost(kind);
      const lighting = new LightmapLighting(host.app, { ambient: Color.black, lightResolution: 1 });
      const backend = lighting.backend as LightmapBackend;
      const canvas = document.createElement('canvas');

      canvas.width = 32;
      canvas.height = 32;
      const context = canvas.getContext('2d')!;

      context.fillStyle = 'white';
      context.fillRect(0, 0, 32, 32);
      context.clearRect(9, 9, frameSize, frameSize);
      context.fillStyle = 'rgba(255,255,255,0.55)';
      context.fillRect(9, 9, frameSize, frameSize);

      const texture = new Texture(canvas, { scaleMode: ScaleModes.LinearMipmapLinear });
      const wall = new Sprite(texture);

      wall.setTextureFrame(new Rectangle(9, 9, frameSize, frameSize));
      wall.width = width;
      wall.height = 64;
      wall.setPosition(72, 96);
      backend.shadowFiller = 'gpu';
      lighting.add(new DirectionalLight({ softness: 0 }));

      try {
        expect(backend.shadowFiller).toBe('gpu');

        for (const [threshold, blocked] of [
          [0.6, false],
          [0.4, true],
        ] as const) {
          lighting.clearOccluders();
          lighting.occludeFrom(new AlphaOccluder(wall, { threshold, simplify: 0 }));
          const frame = await host.render(lighting);
          const mask = await host.context.readPixels(backend.maskTexture);

          expect(frame).not.toBeNull();

          if (frame !== null) {
            expect(red(frame, 160, 128)).toBe(blocked ? 0 : 255);
          }

          if (blocked) {
            expect(coveredPixels(mask.data)).toBeGreaterThan(0);
          } else {
            expect(coveredPixels(mask.data)).toBe(0);
          }
        }

        expect(texture.scaleMode).toBe(ScaleModes.LinearMipmapLinear);
        expect(texture.generateMipMap).toBe(true);
      } finally {
        lighting.destroy();
        wall.destroy();
        texture.destroy();
        host.destroy();
      }
    });

    test('a GPU-only asymmetric alpha caster preserves its drawn orientation and threshold after pixel updates', async () => {
      const host = await createContactHost(kind);
      const lighting = new LightmapLighting(host.app, { ambient: Color.black, lightResolution: 1 });
      const backend = lighting.backend as LightmapBackend;
      const live = new RenderTexture(8, 8);
      const low = Texture.fromColor(new Color(255, 255, 255, 0.55), 1);
      const high = Texture.fromColor(new Color(255, 255, 255, 0.75), 1);
      const fill = new Sprite(low);
      const parent = new Container().setPosition(72, 64);
      const wall = new Sprite(live);

      fill.width = 8;
      fill.height = 2;
      wall.width = 24;
      wall.height = 128;
      parent.addChild(wall);
      backend.shadowFiller = 'gpu';
      lighting.add(new DirectionalLight({ softness: 0 }));

      try {
        expect(backend.shadowFiller).toBe('gpu');

        for (const [texture, threshold, blocked] of [
          [low, 0.4, true],
          [low, 0.6, false],
          [high, 0.6, true],
        ] as const) {
          fill.texture = texture;
          fill.width = 8;
          fill.height = 2;
          host.context.renderTo(fill, { target: live, clear: Color.transparentBlack });
          host.context.clear(Color.black);
          host.context.render(wall);

          const native = host.context.backend;

          native.flush();

          if (native instanceof WebGpuBackend) {
            await native.device.queue.onSubmittedWorkDone();
          }

          const drawn = native instanceof WebGl2Backend ? readWebGl2Frame(native, 256) : readWebGpuFrame(native as WebGpuBackend, 256);

          expect(red(drawn, 84, 80)).toBeGreaterThan(100);
          expect(red(drawn, 84, 176)).toBeLessThan(5);

          lighting.clearOccluders();
          lighting.occludeFrom(new AlphaOccluder(wall, { threshold }));

          const frame = await host.render(lighting);

          expect(frame).not.toBeNull();

          if (frame !== null) {
            expect(red(frame, 160, 80), `threshold ${threshold}, source alpha ${texture === low ? 0.55 : 0.75}`).toBe(blocked ? 0 : 255);
            expect(red(frame, 160, 176)).toBeGreaterThan(240);
          }
        }
      } finally {
        lighting.destroy();
        parent.destroy();
        fill.destroy();
        live.destroy();
        low.destroy();
        high.destroy();
        host.destroy();
      }
    });

    test('GPU directional rows stay distinct as suns are added and disabled', async () => {
      const host = await createContactHost(kind);
      const lighting = new LightmapLighting(host.app, { ambient: Color.black, lightResolution: 1 });
      const backend = lighting.backend as LightmapBackend;
      const horizontal = lighting.add(new DirectionalLight({ color: new Color(255, 0, 0), softness: 0 }));

      backend.shadowFiller = 'gpu';
      lighting.occludeFrom(
        new PolygonOccluder([
          { x: 72, y: 64 },
          { x: 96, y: 64 },
          { x: 96, y: 192 },
          { x: 72, y: 192 },
        ]),
      );

      const blue = (frame: Uint8Array | Uint8ClampedArray, x: number, y: number): number => frame[(y * contactCanvasSize + x) * 4 + 2]!;

      try {
        expect(backend.shadowFiller).toBe('gpu');

        const first = await host.render(lighting);

        expect(first).not.toBeNull();

        if (first !== null) {
          expect(red(first, 160, 128)).toBeLessThan(5);
          expect(red(first, 84, 224)).toBeGreaterThan(240);
        }

        lighting.add(new DirectionalLight({ color: new Color(0, 0, 255), softness: 0 })).setRotation(-90);

        const both = await host.render(lighting);

        expect(both).not.toBeNull();

        if (both !== null) {
          expect(red(both, 160, 128)).toBeLessThan(5);
          expect(blue(both, 160, 128)).toBeGreaterThan(240);
          expect(red(both, 84, 224)).toBeGreaterThan(240);
          expect(blue(both, 84, 224)).toBeLessThan(5);
        }

        horizontal.enabled = false;
        const vertical = await host.render(lighting);

        expect(vertical).not.toBeNull();

        if (vertical !== null) {
          expect(red(vertical, 160, 128)).toBeLessThan(5);
          expect(blue(vertical, 160, 128)).toBeGreaterThan(240);
          expect(blue(vertical, 84, 224)).toBeLessThan(5);
        }
      } finally {
        lighting.destroy();
        host.destroy();
      }
    });
  });
};
