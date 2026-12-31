import { Color, SystemRegistry } from '@codexo/exojs';
import {
  ForwardLighting,
  type Light,
  Lighting,
  type LightingRenderer,
  LightmapLighting,
  LitMaterial,
  type OccluderView,
  PointLight,
} from '@codexo/exojs/lighting/2d';
import { describe, expect, test, vi } from 'vitest';

const registry = (reportError = vi.fn()) => new SystemRegistry({ app: {}, scene: null, reportError } as never);

const renderer = () => ({
  attach: vi.fn(),
  detach: vi.fn(),
  destroy: vi.fn(),
  publish: vi.fn<LightingRenderer['publish']>(),
});

describe('custom lighting', () => {
  test('publishes the borrowed inputs and scopes renderer ownership to registration', () => {
    const systems = registry();
    const ambient = new Color(120, 20, 30);
    const make = vi.fn(renderer);
    const lighting = new Lighting(make, { ambient });
    const first = lighting.add(new PointLight());
    const collect = vi.fn();
    lighting.occludeFrom({ collect });
    expect(make).not.toHaveBeenCalled();
    systems.add(lighting);
    const model = make.mock.results[0]!.value;
    expect(lighting.quality).toBe('custom');
    expect(model.publish).toHaveBeenCalledTimes(1);
    expect(model.attach).toHaveBeenCalledTimes(1);
    lighting.update();
    const [lights, color, view, surfaces] = model.publish.mock.calls[1]!;
    expect(lights).toBe(lighting.lights);
    expect(color).toBe(ambient);
    expect(view.count).toBe(0);
    expect(collect).not.toHaveBeenCalled();
    expect(surfaces).toBe(lighting.surfaces);
    systems._setLive(false);
    systems._setLive(true);
    expect(model.attach).toHaveBeenCalledTimes(2);
    expect(model.detach).toHaveBeenCalledTimes(1);
    systems.remove(lighting);
    expect(model.detach).toHaveBeenCalledTimes(2);
    expect(model.destroy).toHaveBeenCalledTimes(1);
    systems.add(lighting);
    expect(make).toHaveBeenCalledTimes(2);
    expect(lighting.lights[0]).toBe(first);
    systems.remove(lighting);
    expect(make.mock.results[1]!.value.destroy).toHaveBeenCalledTimes(1);
  });

  test('a stock subclass selects once on update and can change focus without changing membership', () => {
    class RoomLighting extends ForwardLighting {
      public readonly visible: Light[] = [];
      public calls = 0;

      protected override _selectLights(): readonly Light[] {
        this.calls++;

        return this.visible;
      }
    }

    const lighting = new RoomLighting();
    const near = lighting.add(new PointLight());
    const far = lighting.add(new PointLight());
    expect(lighting.calls).toBe(0);
    lighting.visible.push(near);
    lighting.update();
    expect(lighting.calls).toBe(1);
    expect(lighting.activeLightCount).toBe(1);
    expect(lighting.lightTexture.buffer[0]).toBe(1);
    lighting.visible.push(far);
    lighting.update();
    expect(lighting.calls).toBe(2);
    expect(lighting.activeLightCount).toBe(2);
    expect(lighting.lights).toHaveLength(2);
    lighting.destroy();
  });

  test('uses the same selected lights for shadow bounds and publication, unless the model supplies bounds', () => {
    const systems = registry();
    let bounded = false;
    let extent = 0;
    let published: readonly Light[] = [];
    let segments: number[] = [];
    const select = vi.fn((all: readonly Light[]) => all.slice(0, 1));
    class Focus extends Lighting {
      protected override _selectLights(all: readonly Light[]): readonly Light[] {
        return select(all);
      }
    }
    const lighting = new Focus(() => ({
      ...renderer(),
      castsShadows: true,
      collectRegion(out) {
        if (bounded) {
          out.set(1, 2, 3, 4);
        }

        return bounded;
      },
      publish(lights, _ambient, view: OccluderView) {
        published = lights;
        segments = Array.from(view.segments.subarray(0, view.count * 4));
      },
    }));
    lighting.add(new PointLight({ radius: 5 }));
    lighting.add(new PointLight({ radius: 60 }));
    lighting.occludeFrom({
      collect(bounds, out) {
        extent = bounds.width;
        out.addSegment(bounds.left, bounds.top, bounds.right, bounds.bottom);
      },
    });
    systems.add(lighting);
    expect(select).not.toHaveBeenCalled();
    lighting.update();
    expect(select).toHaveBeenCalledTimes(1);
    expect(published).toBe(select.mock.results[0]!.value);
    expect(extent).toBe(10);
    expect(segments).toEqual([-5, -5, 5, 5]);
    bounded = true;
    lighting.update();
    expect(extent).toBe(3);
    expect(segments).toEqual([1, 2, 4, 6]);
    systems.remove(lighting);
  });

  test('rolls back failed initial publication and can register again', () => {
    const systems = registry();
    const bad = renderer();
    bad.publish.mockImplementation(() => {
      throw new Error('publish failed');
    });
    const lighting = new Lighting(vi.fn(renderer).mockReturnValueOnce(bad));
    expect(() => systems.add(lighting)).toThrow('publish failed');
    expect(bad.destroy).toHaveBeenCalledTimes(1);
    expect(bad.attach).not.toHaveBeenCalled();
    systems.add(lighting);
    expect(lighting.quality).toBe('custom');
    systems.remove(lighting);
  });

  test('unwinds a partially failed attach exactly once', () => {
    const report = vi.fn();
    const systems = registry(report);
    const bad = renderer();
    bad.attach.mockImplementation(() => {
      throw new Error('attach failed');
    });
    const lighting = systems.add(new Lighting(() => bad));
    expect(report).toHaveBeenCalled();
    expect(bad.detach).toHaveBeenCalledTimes(1);
    systems.remove(lighting);
    expect(bad.detach).toHaveBeenCalledTimes(1);
    expect(bad.destroy).toHaveBeenCalledTimes(1);
  });

  test('a public renderer cannot claim forward material compatibility', () => {
    const systems = registry();
    const lighting = systems.add(new Lighting(() => ({ ...renderer(), quality: 'forward' })));
    expect(lighting.quality).toBe('custom');
    // @ts-expect-error A custom renderer cannot supply the forward texture.
    expect(() => new LitMaterial({ lighting })).toThrow(/custom/);
    systems.remove(lighting);
    const map = new LightmapLighting();
    // @ts-expect-error ForwardLighting alone has the required borrowed texture.
    expect(() => new LitMaterial({ lighting: map })).toThrow(/not registered/);
  });
});
