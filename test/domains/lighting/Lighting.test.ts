import { Color, Signal, SystemRegistry } from '@codexo/exojs';
import { Matrix, Rectangle } from '@codexo/exojs/math';
import {
  ColorMatrixFilter,
  Container,
  type Filter,
  RenderPipeline,
  RenderTexture,
  Sprite,
  Texture,
  TextureFormat,
} from '@codexo/exojs/rendering';
import { describe, expect, test } from 'vitest';

import type { ForwardBackend } from '../../../src/lighting/2d/backends/ForwardBackend';
import type { FrameLightingBackend } from '../../../src/lighting/2d/backends/FrameLightingBackend';
import { ForwardLighting } from '../../../src/lighting/2d/ForwardLighting';
import type { Lighting } from '../../../src/lighting/2d/Lighting';
import type { LightingHost } from '../../../src/lighting/2d/LightingHost';
import { LightmapLighting } from '../../../src/lighting/2d/LightmapLighting';
import { DirectionalLight } from '../../../src/lighting/2d/lights/DirectionalLight';
import { LineLight } from '../../../src/lighting/2d/lights/LineLight';
import { PointLight } from '../../../src/lighting/2d/lights/PointLight';
import { SpotLight } from '../../../src/lighting/2d/lights/SpotLight';
import { LitMaterial } from '../../../src/lighting/2d/LitMaterial';
import { NormalMap } from '../../../src/lighting/2d/normals/NormalMap';
import { PolygonOccluder } from '../../../src/lighting/2d/occluders/PolygonOccluder';
import { RadianceLighting } from '../../../src/lighting/2d/RadianceLighting';
import { captureLightingPass } from './framePassProbe';

const channels = 4;

/** The packed texture the forward renderer publishes into. */
const textureOf = (lighting: Lighting): (typeof ForwardBackend.prototype)['lightTexture'] =>
  (lighting.backend as ForwardBackend).lightTexture;

/**
 * Enough of an application for a renderer that never draws here: a frame slot,
 * a frame to multiply, a surface size, and an answer about float targets.
 */
const fakeApp = (floatTargets = true): LightingHost =>
  ({
    framePasses: new RenderPipeline(),
    frameTexture: new RenderTexture(64, 64),
    onResize: new Signal(),
    rendering: {
      supportsColorFormat: (format: TextureFormat): boolean => format === TextureFormat.Rgba8 || floatTargets,
      // The world view the light field and the occluder mask are drawn through.
      view: {
        center: { x: 32, y: 32 },
        width: 64,
        height: 64,
        rotation: 0,
        getBounds: (): Rectangle => new Rectangle(0, 0, 64, 64),
        getTransform: (): Matrix => new Matrix(),
        getInverseTransform: (): Matrix => new Matrix(),
      },
    },
    width: 64,
    height: 64,
  }) as unknown as LightingHost;

/** A lighting system on the renderer that reads occluders. */
const lightmapLighting = (floatTargets = true): Lighting => new LightmapLighting(fakeApp(floatTargets), { ambient: Color.black });

/** Byte offset of light `index`'s slot in row `row`. */
const slot = (lighting: Lighting, row: number, index: number): number => (textureOf(lighting).width * row + index + 1) * channels;

describe('Lighting', () => {
  test('publishes the initial frame before a subclass can access the renderer', () => {
    class RoomLighting extends ForwardLighting {
      private readonly ready = true;

      protected override get _backend() {
        if (!this.ready) {
          throw new Error('Renderer accessed during super()');
        }

        return super._backend;
      }
    }

    const lighting = new RoomLighting({ maxLights: 4 });
    expect(lighting.quality).toBe('forward');
    lighting.destroy();
  });

  test('allocates one header column plus one column per light slot, three rows deep', () => {
    const lighting = new ForwardLighting({ maxLights: 8 });
    const texture = textureOf(lighting);

    expect(texture.format).toBe(TextureFormat.Rgba32F);
    expect(texture.width).toBe(9);
    expect(texture.height).toBe(3);
  });

  test('publishes the light count and the ambient term in the header column', () => {
    const lighting = new ForwardLighting({ maxLights: 4, ambient: new Color(51, 102, 153) });

    lighting.add(new PointLight());
    lighting.add(new PointLight());
    lighting.update();

    const buffer = textureOf(lighting).buffer;

    expect(buffer[0]).toBe(2);
    expect(lighting.activeLightCount).toBe(2);
    // The accumulation is linear light, so the ambient reaches the shader
    // decoded from its authoring byte (srgbToLinear(51/255)), not normalized as
    // one.
    expect(buffer[textureOf(lighting).width * channels]).toBeCloseTo(0.03310476616024971, 6);
  });

  test('a light publishes the world position its transform gives it', () => {
    const lighting = new ForwardLighting({ maxLights: 2 });
    const carrier = new Container().setPosition(300, 120);
    const light = lighting.add(new PointLight({ radius: 90 }));

    carrier.addChild(light.setPosition(20, 5));
    lighting.update();

    const buffer = textureOf(lighting).buffer;
    const offset = slot(lighting, 0, 0);

    expect(buffer[offset]).toBeCloseTo(320, 5);
    expect(buffer[offset + 1]).toBeCloseTo(125, 5);
    expect(buffer[offset + 2]).toBe(90);
  });

  test('a disabled light and one without intensity are skipped, and the rest close the gap', () => {
    const lighting = new ForwardLighting({ maxLights: 4 });

    lighting.add(new PointLight({ enabled: false, radius: 10 }));
    lighting.add(new PointLight({ intensity: 0, radius: 20 }));
    lighting.add(new PointLight({ radius: 30 }));
    lighting.update();

    const buffer = textureOf(lighting).buffer;

    expect(lighting.activeLightCount).toBe(1);
    expect(buffer[0]).toBe(1);
    expect(buffer[slot(lighting, 0, 0) + 2]).toBe(30);
  });

  test.each([
    { label: 'a sun', create: () => new DirectionalLight() },
    { label: 'a zero-radius point light', create: () => new PointLight({ radius: 0 }) },
    { label: 'a negative-radius spot light', create: () => new SpotLight({ radius: -1 }) },
  ])('$label does not consume the only forward slot ahead of a usable point light', ({ create }) => {
    const lighting = new ForwardLighting({ maxLights: 1 });

    lighting.add(create());
    lighting.add(new PointLight({ radius: 45 }).setPosition(12, 34));
    lighting.update();

    const buffer = textureOf(lighting).buffer;
    const offset = slot(lighting, 0, 0);

    expect(lighting.activeLightCount).toBe(1);
    expect(buffer[0]).toBe(1);
    expect(Array.from(buffer.subarray(offset, offset + 3))).toEqual([12, 34, 45]);

    lighting.destroy();
  });

  test('lights beyond the renderer capacity are dropped rather than overwriting the last slot', () => {
    const lighting = new ForwardLighting({ maxLights: 2 });

    lighting.add(new PointLight({ radius: 1 }));
    lighting.add(new PointLight({ radius: 2 }));
    lighting.add(new PointLight({ radius: 3 }));
    lighting.update();

    const buffer = textureOf(lighting).buffer;

    expect(lighting.activeLightCount).toBe(2);
    expect(buffer[slot(lighting, 0, 1) + 2]).toBe(2);
  });

  test('a point light writes a cone no direction can fail', () => {
    const lighting = new ForwardLighting({ maxLights: 1 });

    lighting.add(new PointLight());
    lighting.update();

    const buffer = textureOf(lighting).buffer;
    const cone = slot(lighting, 2, 0);

    expect(buffer[cone + 2]).toBe(-1);
    expect(buffer[cone + 3]).toBe(-1);
  });

  test('forward packs a line as a rotated capsule, not a point with the whole reach', () => {
    const lighting = new ForwardLighting({ maxLights: 1 });
    const line = lighting.add(new LineLight({ length: 40, radius: 12, height: 16 }));

    line.setPosition(32, 24);
    lighting.update();

    const buffer = textureOf(lighting).buffer;
    const position = slot(lighting, 0, 0);
    const shape = slot(lighting, 2, 0);

    // The row-0 radius is measured from the segment. Its total bounding
    // radius would have been 12 + 20 = 32, which is wrong for a fragment.
    expect(buffer[position]).toBe(32);
    expect(buffer[position + 1]).toBe(24);
    expect(buffer[position + 2]).toBe(12);
    expect(buffer[shape]).toBeCloseTo(1, 5);
    expect(buffer[shape + 1]).toBeCloseTo(0, 5);
    expect(buffer[shape + 2]).toBe(-2);
    expect(buffer[shape + 3]).toBe(20);

    line.rotation = 90;
    lighting.update();
    expect(buffer[shape]).toBeCloseTo(0, 5);
    expect(buffer[shape + 1]).toBeCloseTo(-1, 5);
    expect(buffer[shape + 2]).toBe(-2);
    expect(buffer[shape + 3]).toBe(20);

    line.length = 0;
    lighting.update();
    expect(buffer[shape + 3]).toBe(0);
    expect(textureOf(lighting).height).toBe(3);

    lighting.destroy();
  });

  test('a spot light aims along its own rotation and fades across its cone softness', () => {
    const lighting = new ForwardLighting({ maxLights: 1 });
    const spot = lighting.add(new SpotLight({ angle: 60, coneSoftness: 0.5 }));

    // Unrotated, the cone points along the node's local +x.
    lighting.update();
    expect(textureOf(lighting).buffer[slot(lighting, 2, 0)]).toBeCloseTo(1, 5);

    // Rotation is in degrees, and the cone turns with the node - a quarter turn
    // lands the axis on the engine's -y, which is up the screen.
    spot.rotation = 90;
    lighting.update();

    const buffer = textureOf(lighting).buffer;
    const cone = slot(lighting, 2, 0);

    expect(buffer[cone]).toBeCloseTo(0, 5);
    expect(buffer[cone + 1]).toBeCloseTo(-1, 5);
    // Outer edge at 60 degrees, inner edge at 30 - the fade starts halfway in.
    expect(buffer[cone + 2]).toBeCloseTo(Math.cos((60 * Math.PI) / 180), 5);
    expect(buffer[cone + 3]).toBeCloseTo(Math.cos((30 * Math.PI) / 180), 5);
  });

  test('a hard-edged spot collapses both cone cosines onto one value', () => {
    const lighting = new ForwardLighting({ maxLights: 1 });

    lighting.add(new SpotLight({ angle: 45, coneSoftness: 0 }));
    lighting.update();

    const buffer = textureOf(lighting).buffer;
    const cone = slot(lighting, 2, 0);

    expect(buffer[cone + 2]).toBeCloseTo(buffer[cone + 3]!, 6);
  });

  test('registering a light twice shades it once', () => {
    const lighting = new ForwardLighting({ maxLights: 4 });
    const light = new PointLight();

    lighting.add(light);
    lighting.add(light);
    lighting.update();

    expect(lighting.lights).toHaveLength(1);
    expect(lighting.activeLightCount).toBe(1);
  });

  test('registering with a second system moves the light rather than shading it twice', () => {
    const first = new ForwardLighting({ maxLights: 4 });
    const second = new ForwardLighting({ maxLights: 4 });
    const light = new PointLight();

    first.add(light);
    second.add(light);

    expect(first.lights).toHaveLength(0);
    expect(second.lights).toHaveLength(1);
  });

  test('destroying a registered light unregisters it', () => {
    const lighting = new ForwardLighting({ maxLights: 4 });
    const light = lighting.add(new PointLight());

    light.destroy();

    expect(lighting.lights).toHaveLength(0);
  });

  test('destroying the system unregisters its lights without destroying them', () => {
    const lighting = new ForwardLighting({ maxLights: 4 });
    const light = lighting.add(new PointLight());

    lighting.destroy();

    expect(lighting.lights).toHaveLength(0);
    expect(light.destroyed).toBe(false);
  });
  test('registering an occluder source twice collects it once', () => {
    const lighting = new ForwardLighting({ maxLights: 4 });
    const source = { collect: (): void => {} };

    lighting.occludeFrom(source);
    lighting.occludeFrom(source);

    expect(lighting.occluders).toHaveLength(1);
    expect(lighting.stopOccluding(source)).toBe(true);
    expect(lighting.stopOccluding(source)).toBe(false);
  });

  test('retains the occluder list until membership changes and preserves registration order', () => {
    const lighting = new ForwardLighting({ maxLights: 4 });
    const first = { collect: (): void => {} };
    const second = { collect: (): void => {} };

    try {
      const empty = lighting.occluders;
      expect(lighting.stopOccluding(first)).toBe(false);
      expect(lighting.occluders).toBe(empty);

      lighting.occludeFrom(first);
      const one = lighting.occluders;
      expect(one).toEqual([first]);
      lighting.occludeFrom(first);
      expect(lighting.occluders).toBe(one);

      lighting.occludeFrom(second);
      const two = lighting.occluders;
      expect(two).toEqual([first, second]);
      expect(lighting.stopOccluding(first)).toBe(true);
      expect(lighting.occluders).toEqual([second]);
      expect(two).toEqual([first, second]);

      lighting.occludeFrom(first);
      expect(lighting.occluders).toEqual([second, first]);
      lighting.clearOccluders();
      expect(lighting.occluders).toEqual([]);
    } finally {
      lighting.destroy();
    }
  });

  test('sources are asked for the region the enabled lights jointly reach', () => {
    const lighting = lightmapLighting();
    const regions: string[] = [];

    lighting.occludeFrom({
      collect: (bounds): void => {
        regions.push(`${bounds.left},${bounds.top},${bounds.right},${bounds.bottom}`);
      },
    });
    lighting.add(new PointLight({ radius: 100 })).setPosition(0, 0);
    lighting.add(new PointLight({ radius: 50 })).setPosition(300, 0);
    lighting.add(new PointLight({ radius: 400, enabled: false })).setPosition(0, 0);
    lighting.update();

    expect(regions).toEqual(['-100,-100,350,100']);
  });

  test('a line light reaches its falloff past both ends of its own segment', () => {
    const lighting = lightmapLighting();
    const regions: string[] = [];

    lighting.occludeFrom({
      collect: (bounds): void => {
        regions.push(`${bounds.left},${bounds.top},${bounds.right},${bounds.bottom}`);
      },
    });
    // 32 long and 20 of falloff: 16 + 20 from the centre, in every direction,
    // because the region is a box around the reach rather than the capsule.
    lighting.add(new LineLight({ length: 32, radius: 20 })).setPosition(0, 0);
    lighting.update();

    expect(regions).toEqual(['-36,-36,36,36']);
  });

  test('a finite line builds four independent CPU shadow rows and caches their origins', () => {
    const lighting = new LightmapLighting(fakeApp(false), { ambient: Color.black });
    const backend = lighting.backend as FrameLightingBackend;

    backend.shadowFiller = 'cpu';
    lighting.occludeFrom(
      new PolygonOccluder([
        { x: 38, y: 25 },
        { x: 40, y: 25 },
        { x: 40, y: 45 },
        { x: 38, y: 45 },
      ]),
    );
    const line = lighting.add(new LineLight({ length: 32, radius: 24, softness: 0 })).setPosition(32, 32);

    try {
      lighting.update();
      expect(backend.activeLightCount).toBe(1);
      expect(backend.shadowRowsRebuilt).toBe(4);
      expect(backend.shadowBytesUploaded).toBeGreaterThan(0);

      // Neither geometry nor emitter moved; no upload or shadow-row rebuild.
      lighting.update();
      expect(backend.shadowRowsRebuilt).toBe(0);
      expect(backend.shadowBytesUploaded).toBe(0);

      line.rotation = 90;
      lighting.update();
      expect(backend.shadowRowsRebuilt).toBe(4);

      // A point-degenerate line must not read four rows past its allocation.
      line.length = 0;
      lighting.update();
      expect(backend.shadowRowsRebuilt).toBe(1);
      expect(backend.activeLightCount).toBe(1);
    } finally {
      lighting.destroy();
    }
  });

  test('a line that shrinks to a point and regrows rebuilds the rows another light reused meanwhile', () => {
    const lighting = new LightmapLighting(fakeApp(false), { ambient: Color.black });
    const backend = lighting.backend as FrameLightingBackend;

    backend.shadowFiller = 'cpu';
    lighting.occludeFrom(
      new PolygonOccluder([
        { x: 38, y: 25 },
        { x: 40, y: 25 },
        { x: 40, y: 45 },
        { x: 38, y: 45 },
      ]),
    );
    const line = lighting.add(new LineLight({ length: 32, radius: 24, softness: 0 })).setPosition(32, 32);

    lighting.add(new PointLight({ radius: 24 })).setPosition(44, 32);

    try {
      lighting.update();
      expect(backend.shadowRowsRebuilt).toBe(5);

      // The point light moves up into the line's second row.
      line.length = 0;
      lighting.update();
      expect(backend.shadowRowsRebuilt).toBe(2);

      // Every line sample is rebuilt: rows 1-3 no longer hold what it traced there.
      line.length = 32;
      lighting.update();
      expect(backend.shadowRowsRebuilt).toBe(5);
    } finally {
      lighting.destroy();
    }
  });

  test('the GPU shadow marcher reserves four rows per finite line', () => {
    const lighting = new LightmapLighting(fakeApp(true), { ambient: Color.black });
    const backend = lighting.backend as FrameLightingBackend;

    backend.shadowFiller = 'gpu';
    lighting.occludeFrom(
      new PolygonOccluder([
        { x: 38, y: 25 },
        { x: 40, y: 25 },
        { x: 40, y: 45 },
        { x: 38, y: 45 },
      ]),
    );
    lighting.add(new LineLight({ length: 32, radius: 24 })).setPosition(32, 32);

    try {
      lighting.update();
      expect(backend.activeLightCount).toBe(1);
      expect(backend.shadowRowsRebuilt).toBe(4);
      expect(backend.shadowFiller).toBe('gpu');
    } finally {
      lighting.destroy();
    }
  });

  test('radiance asks for the field it traces rather than for the lights own reach', () => {
    const lighting = new RadianceLighting(fakeApp(), { ambient: Color.black });
    const regions: number[][] = [];

    lighting.occludeFrom({
      collect: (bounds): void => {
        regions.push([bounds.left, bounds.top, bounds.right, bounds.bottom]);
      },
    });
    // A lamp with almost no reach at all. Radiance carries its light across
    // the whole field regardless, so a wall anywhere in that field still
    // casts and the region has to hold it: the 64x64 view with a quarter of
    // it as margin on each side.
    lighting.add(new PointLight({ radius: 4 })).setPosition(32, 32);
    lighting.update();

    expect(regions).toHaveLength(1);
    expect(regions[0]![0]).toBeCloseTo(-16, 6);
    expect(regions[0]![1]).toBeCloseTo(-16, 6);
    expect(regions[0]![2]).toBeCloseTo(80, 6);
    expect(regions[0]![3]).toBeCloseTo(80, 6);

    lighting.destroy();
  });

  test('the lightmap quads keep asking for the reach, which is where their shadows end', () => {
    const lighting = lightmapLighting();
    const regions: string[] = [];

    lighting.occludeFrom({
      collect: (bounds): void => {
        regions.push(`${bounds.left},${bounds.top},${bounds.right},${bounds.bottom}`);
      },
    });
    lighting.add(new PointLight({ radius: 4 })).setPosition(32, 32);
    lighting.update();

    expect(regions).toEqual(['28,28,36,36']);
  });

  test('no light means no region, so a source is never walked for nothing', () => {
    const lighting = lightmapLighting();

    let walks = 0;

    lighting.occludeFrom({ collect: (): void => void walks++ });
    lighting.update();

    expect(walks).toBe(0);
  });

  test('a renderer without shadows never walks a source at all', () => {
    const lighting = new ForwardLighting({ maxLights: 4 });

    let walks = 0;

    lighting.occludeFrom({ collect: (): void => void walks++ });
    lighting.add(new PointLight({ radius: 100 }));
    lighting.update();

    expect(walks).toBe(0);
  });

  test('destroying the system forgets its occluder sources', () => {
    const lighting = new ForwardLighting({ maxLights: 4 });

    lighting.occludeFrom({ collect: (): void => {} });
    lighting.destroy();

    expect(lighting.occluders).toHaveLength(0);
  });
  test('light accumulates in half float where one can be rendered into', () => {
    const lighting = lightmapLighting();

    expect(lighting.hdr).toBe(true);
    expect((lighting.backend as FrameLightingBackend).lightTexture.format).toBe(TextureFormat.Rgba16F);
  });

  test('a context without renderable floats falls back to rgba8 and reports it', () => {
    const lighting = lightmapLighting(false);

    expect(lighting.hdr).toBe(false);
    expect((lighting.backend as FrameLightingBackend).lightTexture.format).toBe(TextureFormat.Rgba8);
  });

  test('the forward renderer shades into the frame, so it never has headroom', () => {
    expect(new ForwardLighting({ maxLights: 4 }).hdr).toBe(false);
  });

  test('each system reports the renderer it is', () => {
    expect(new LightmapLighting(fakeApp()).quality).toBe('lightmap');
    expect(new ForwardLighting().quality).toBe('forward');
    expect(new ForwardLighting(fakeApp()).quality).toBe('forward');
    expect(new RadianceLighting(fakeApp()).quality).toBe('radiance');
  });

  test('a plain options record is not mistaken for a host', () => {
    // The overload taking a host and the one taking options both accept a
    // single object, so the distinction has to be made on what the object is
    // rather than on how many arguments arrived.
    const lighting = new ForwardLighting({ maxLights: 7 });

    expect((lighting.backend as ForwardBackend).maxLights).toBe(7);
  });

  test('a filter chain without a host gets its renderer from the registry it is added to', () => {
    const post: readonly Filter[] = [new ColorMatrixFilter()];
    const lighting = new ForwardLighting({ post });
    const app = fakeApp();

    expect(() => lighting.backend).toThrow(/not registered with app\.systems/);
    expect(() => lighting.backend).toThrow("Lighting is not registered with app.systems or a scene's systems.");

    new SystemRegistry({ app, scene: null, reportError: () => {} } as never).add(lighting);

    expect(app.framePasses.size).toBe(1);
  });

  test('a filter chain installs one pass, in either renderer, and takes it out again', () => {
    const forwardApp = fakeApp();
    const lightmapApp = fakeApp();
    const grade = new ColorMatrixFilter();

    const forward = new ForwardLighting(forwardApp, { post: [grade] });
    const lightmap = new LightmapLighting(lightmapApp, { post: [grade] });

    expect(forwardApp.framePasses.size).toBe(1);
    expect(lightmap.post).toEqual([grade]);
    // The lightmap renderer's own six, plus the chain. The mask block level
    // and the cascades are not among them: they arrive with the renderer whose
    // class was imported.
    expect(lightmapApp.framePasses.size).toBe(7);

    forward.destroy();
    lightmap.destroy();

    expect(forwardApp.framePasses.size).toBe(0);
    expect(lightmapApp.framePasses.size).toBe(0);
  });

  test('the shaded frame a filter chain reads carries the frame density in its view', () => {
    const app = fakeApp();

    // A frame rasterized at twice the logical 64x64 view.
    app.frameTexture.setSize(128, 128);
    app.frameTexture.view.resize(64, 64).setCenter(32, 32);

    const lighting = new LightmapLighting(app, { post: [new ColorMatrixFilter()] });

    (app.onResize as unknown as Signal<[number, number]>).dispatch(64, 64);

    const { target: shaded } = captureLightingPass(app.framePasses, 'composite');

    if (!(shaded instanceof RenderTexture)) {
      throw new Error('The composite did not render into a filter input');
    }

    expect([shaded.width, shaded.height]).toEqual([128, 128]);
    expect([shaded.view.width, shaded.view.height]).toEqual([64, 64]);

    lighting.destroy();
  });

  test('a source may hand a drawable over only while the renderer rasterises occluders', () => {
    const lighting = lightmapLighting();
    const backend = lighting.backend as FrameLightingBackend;
    const sprite = new Sprite(new Texture(null));

    let taken: boolean | null = null;

    lighting.add(new PointLight({ radius: 50 })).setPosition(32, 32);
    lighting.occludeFrom({
      collect(_bounds, out) {
        taken = out.addDrawable(sprite);
      },
    });

    lighting.update();

    // The segment walk is the shipped filler and has nothing to do with a
    // drawable, so the offer is refused and the source keeps its geometry path.
    expect(taken).toBe(false);

    backend.shadowFiller = 'gpu';
    lighting.update();

    expect(taken).toBe(true);

    lighting.destroy();
  });

  test('radiance is a renderer of its own, and only ever had by asking for it', () => {
    const app = fakeApp();
    const lighting = new RadianceLighting(app);

    expect(lighting.quality).toBe('radiance');
    // The occluder mask, the reduction of it the walk skips blocks with, the
    // shadow march, the cascade chain, the normal prepass, the quad
    // accumulation, the composite and the occluder debug view. The quad pass
    // stays registered and switched off, because the chain fills the light
    // target itself.
    expect(app.framePasses.size).toBe(8);
    // Auto never picks it: it is the renderer with an unbounded tuning surface.
    expect(new LightmapLighting(fakeApp()).quality).toBe('lightmap');

    lighting.destroy();
  });

  test('radiance is refused where its float targets cannot be rendered into', () => {
    expect(() => new RadianceLighting(fakeApp(false))).toThrow(/float/);
    // Nothing was installed on the way out: the refusal happens before the
    // renderer takes its place in the frame slot.
    expect(fakeApp(false).framePasses.size).toBe(0);
  });

  test('the shadow march is installed only where its float atlas can be rendered into', () => {
    const app = fakeApp(false);
    const lighting = new LightmapLighting(app);
    const backend = lighting.backend as FrameLightingBackend;

    // One pass fewer than the float-capable renderer - no march - and the
    // request for the marching filler resolves back to the segment walk rather
    // than failing.
    expect(app.framePasses.size).toBe(5);

    backend.shadowFiller = 'gpu';

    expect(backend.shadowFiller).toBe('cpu');

    lighting.destroy();
  });

  test('no filters means no pass at all, which is what keeps forward free of them', () => {
    const app = fakeApp();

    new ForwardLighting(app);

    expect(app.framePasses.size).toBe(0);
  });

  test('a drawable registered twice replaces its normals instead of describing the surface twice', () => {
    const lighting = lightmapLighting();
    const drawable = {
      texture: null,
      textureFrame: new Rectangle(),
      visible: true,
      getLocalBounds: () => new Rectangle(),
      getWorldTransform: () => new Matrix(),
    };
    const first = new NormalMap(Texture.fromColor(Color.white, 1, { colorSpace: 'none' }));
    const second = new NormalMap(Texture.fromColor(Color.black, 1, { colorSpace: 'none' }));

    expect(lighting.normalsFrom(drawable, first)).toBe(drawable);
    lighting.normalsFrom(drawable, second);

    expect(lighting.surfaces).toHaveLength(1);
    expect(lighting.surfaces[0]?.normals).toBe(second);
    expect(lighting.stopNormals(drawable)).toBe(true);
    expect(lighting.stopNormals(drawable)).toBe(false);
  });

  test('radiance takes normals from a registered surface and draws the prepass ahead of the cascades', () => {
    const app = fakeApp();
    const lighting = new RadianceLighting(app, { ambient: Color.black });
    const drawable = {
      texture: Texture.fromColor(Color.white, 1),
      textureFrame: new Rectangle(0, 0, 1, 1),
      visible: true,
      getLocalBounds: () => new Rectangle(0, 0, 16, 16),
      getWorldTransform: () => new Matrix(),
    };

    lighting.normalsFrom(drawable, new NormalMap(Texture.fromColor(Color.white, 1, { colorSpace: 'none' })));
    lighting.update();

    expect(lighting.surfaces).toHaveLength(1);
    expect(lighting.activeSurfaceCount).toBe(1);

    // The gather reads the normals while it builds the light field.
    const labels = [...app.framePasses].map(pass => pass.label);

    expect(labels.indexOf('lighting:normals')).toBeGreaterThanOrEqual(0);
    expect(labels.indexOf('lighting:normals')).toBeLessThan(labels.indexOf('lighting:cascades'));

    lighting.destroy();
  });

  test('destroying the system forgets its normal surfaces', () => {
    const lighting = lightmapLighting();
    const drawable = {
      texture: null,
      textureFrame: new Rectangle(),
      visible: true,
      getLocalBounds: () => new Rectangle(),
      getWorldTransform: () => new Matrix(),
    };

    lighting.normalsFrom(drawable, new NormalMap(Texture.fromColor(Color.white, 1, { colorSpace: 'none' })));
    lighting.destroy();

    expect(lighting.surfaces).toHaveLength(0);
  });

  test('a lit material accepts only representable receiver elevations', () => {
    const lighting = new ForwardLighting();
    const material = new LitMaterial({ lighting, receiverElevation: -16 });

    try {
      expect(material.receiverElevation).toBe(-16);
      expect(() => {
        material.receiverElevation = Number.NaN;
      }).toThrow(RangeError);
      expect(material.receiverElevation).toBe(-16);
      expect(() => new LitMaterial({ lighting, receiverElevation: 2 ** 25 })).toThrow(RangeError);
    } finally {
      material.destroy();
      lighting.destroy();
    }
  });

  test('a lit material refuses a renderer whose light texture it cannot read', () => {
    const lighting = lightmapLighting();

    // Both renderers expose a `lightTexture` and they hold different things:
    // binding the wrong one shades garbage instead of failing.
    // @ts-expect-error The native guard also protects JavaScript callers.
    expect(() => new LitMaterial({ lighting })).toThrow(/lightmap/);
  });
});
