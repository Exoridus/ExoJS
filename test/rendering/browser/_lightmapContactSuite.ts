/**
 * Contact-shadow expectations for the lightmap renderer, run by the WebGL2 and
 * WebGPU lanes alike: the clearance that keeps a lit face lit must not open a
 * gap behind a wall, whatever the light's reach or the camera's scale.
 */

import { LightmapLighting, PointLight, PolygonOccluder } from '@codexo/exojs/lighting/2d';
import { describe, expect, test } from 'vitest';

import { Color } from '#core/Color';
import { View } from '#rendering/View';

import type { LightmapBackend } from '../../../packages/exojs-lighting/src/backends/LightmapBackend';
import {
  type ContactBackend,
  type ContactLight,
  type ContactProfile,
  type ContactScene,
  createContactHost,
  measureContact,
} from './_lightmapContact';

/** A sixteen-unit view at 256 pixels, with a wall six units from the light. */
const contact = (light: ContactLight): ContactScene => ({ light, pixelsPerUnit: 16, distance: 6, radius: 16 });

/**
 * Lit in front of the wall, dark from `maxEdge` pixels behind it on. The edge
 * of a hard shadow lands inside the fragment the wall crosses, so the term at
 * one and a half fragments behind is already the shadow itself.
 */
const expectContact = (profile: ContactProfile, maxEdge = 1.5): void => {
  expect(profile.front).toBeGreaterThan(0.95);
  expect(profile.near).toBeGreaterThan(0.9);
  expect(profile.edge).toBeLessThanOrEqual(maxEdge);
  expect(profile.behind).toBeLessThan(0.05);
};

export const describeLightmapContact = (backend: ContactBackend): void => {
  /** A dropped device returns `null`; every case requires a real pixel result. */
  const measure = async (scene: ContactScene): Promise<ContactProfile | null> => measureContact(backend, scene);

  describe('lightmap contact shadows', () => {
    test.each<ContactLight>(['point', 'spot', 'line', 'sun'])('a %s light leaves no gap behind the wall it touches', async light => {
      const profile = await measure(contact(light));

      expect(profile).not.toBeNull();

      if (profile === null) {
        return;
      }

      expectContact(profile);
      // Half a world unit behind the wall is eight pixels at this scale.
      expect(profile.contact).toBeLessThan(0.1);
    });

    test('a thin closed wall still casts from its lit face', async () => {
      const profile = await measure({ ...contact('point'), thickness: 1 / 64 });

      expect(profile).not.toBeNull();

      if (profile !== null) {
        expectContact(profile);
      }
    });

    test('the clearance follows the fragment rather than the light reach', async () => {
      // A reach of 2048 seen up close: a tolerance in radii would light eight
      // world units, 32 pixels, of the shadow behind the wall.
      const close = await measure({ light: 'point', pixelsPerUnit: 4, distance: 24, radius: 2048 });
      // A small light seen from far out: one world unit is half a pixel.
      const far = await measure({ light: 'point', pixelsPerUnit: 0.5, distance: 24, radius: 64 });

      expect(close).not.toBeNull();
      expect(far).not.toBeNull();

      if (close === null || far === null) {
        return;
      }

      expectContact(close);
      expectContact(far);
    });

    test('a turned camera, a coarser light target and a soft edge keep the contact', async () => {
      const turned = await measure({ ...contact('point'), rotation: 30 });
      // One light texel is two output pixels here, and the composite filters
      // across it.
      const coarse = await measure({ ...contact('spot'), lightResolution: 0.5 });
      const soft = await measure({ ...contact('line'), softness: 0.5, shadowResolution: 64 });

      expect(turned).not.toBeNull();
      expect(coarse).not.toBeNull();
      expect(soft).not.toBeNull();

      if (turned === null || coarse === null || soft === null) {
        return;
      }

      expectContact(turned);
      expectContact(coarse, 2.5);
      expectContact(soft);
    });

    test('the marched rows keep the lit face lit where their half floats round', async () => {
      // Far enough along a reach that is no power of two from the step that
      // the stored distance rounds by close to a whole mask texel, with the
      // wall through pixel centres so that the rounding lands on the face.
      const deep = await measure({
        light: 'point',
        filler: 'gpu',
        pixelsPerUnit: 1.7,
        distance: 1150,
        radius: 1300,
        intensity: 60,
        offset: 0.5,
      });
      const near = await measure({ ...contact('point'), filler: 'gpu' });

      expect(deep).not.toBeNull();
      expect(near).not.toBeNull();
      expect(deep?.filler).toBe('gpu');
      expect(near?.filler).toBe('gpu');

      if (deep === null || near === null || deep.filler !== 'gpu') {
        return;
      }

      expectContact(deep, 2.5);
      expectContact(near);
    });

    test.each<ContactLight>(['point', 'spot'])('an offscreen %s light still casts from a wall inside the GPU mask', async light => {
      // The wall is 4096 mask texels from the light and is inside the view.
      // Its plane separates the unblocked pixels in front from the shadow behind it.
      const profile = await measure({
        light,
        filler: 'gpu',
        pixelsPerUnit: 1,
        distance: 4096,
        radius: 5000,
        intensity: 30,
        shadowResolution: 1024,
        capture: `offscreen-${light}`,
      });

      expect(profile).not.toBeNull();
      expect(profile?.filler).toBe('gpu');

      if (profile !== null && profile.filler === 'gpu') {
        expect(profile.front).toBeGreaterThan(0.95);
        expect(profile.behind).toBeLessThan(0.05);
        expect(profile.edge).toBeLessThanOrEqual(2.5);
      }
    });

    test('a wall on the GPU mask border blocks a ray entering on a march sample', async () => {
      const size = 300;
      const host = await createContactHost(backend, size);

      host.context.view = new View(size / 2, size / 2, size, size);
      const lighting = new LightmapLighting(host.app, {
        ambient: Color.black,
        fieldMargin: 0,
        lightResolution: 1,
        shadowResolution: 255,
      });
      const renderer = lighting.backend as LightmapBackend;

      renderer.shadowFiller = 'gpu';
      lighting.add(new PointLight({ radius: 180, softness: 0 })).setPosition(-10, size / 2);

      try {
        const open = await host.render(lighting);

        lighting.occludeFrom(
          new PolygonOccluder(
            [
              { x: 0, y: 0 },
              { x: 0, y: size },
            ],
            { closed: false },
          ),
        );
        const walled = await host.render(lighting);

        expect(open).not.toBeNull();
        expect(walled).not.toBeNull();
        expect(renderer.shadowFiller).toBe('gpu');

        if (open !== null && walled !== null && renderer.shadowFiller === 'gpu') {
          const pixel = ((size / 2) * size + 64) * 4;

          expect(open[pixel]).toBeGreaterThan(60);
          expect(walled[pixel]).toBeLessThan(5);
        }
      } finally {
        lighting.destroy();
        host.destroy();
      }
    });
  });
};
