import { Application, Color, Scene } from '@codexo/exojs';
import {
  type Light,
  Lighting,
  type LightingRenderer,
  LitMaterial,
  OccluderComponent,
  type OccluderView,
  PointLight,
} from '@codexo/exojs/lighting/2d';
import { Container, Sprite, Texture } from '@codexo/exojs/rendering';

import { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';
import type { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';

import { readWebGl2Pixel, readWebGpuPixels, renderWebGl2Encoded, renderWebGpuEncoded } from './_backendSetup';

const size = 64;

class Room extends Scene {
  public readonly lamp = new PointLight({ radius: 32 });
  public readonly wall = new OccluderComponent({
    points: [
      { x: 8, y: -4 },
      { x: 8, y: 4 },
    ],
    closed: false,
  });

  public override init(): void {
    const node = new Container();
    node.addComponent(this.wall);
    this.addChild(node);
    this.addChild(this.lamp);
  }
}

// March one horizontal ray through the distance field of vertical wall segments.
const reachesReceiver = (view: OccluderView): boolean => {
  let x = 0;

  while (x < 16) {
    let distance = 16;

    for (let i = 0; i < view.count * 4; i += 4) {
      const wall = view.segments;
      distance = Math.min(distance, Math.hypot(wall[i]! - x, Math.max(wall[i + 1]!, -wall[i + 3]!, 0)));
    }

    if (distance < 0.001) {
      return false;
    }

    x += distance;
  }

  return true;
};

export const testCustomLighting = async (type: 'webgl2' | 'webgpu'): Promise<void> => {
  const app = new Application({
    backend: { type },
    scenes: { Room },
    canvas: { width: size, height: size, pixelRatio: 1 },
    hello: false,
    rendering: { webglAttributes: { antialias: false, preserveDrawingBuffer: true } },
  });
  const receiver = new Sprite(Texture.fromColor(Color.white, 1));
  receiver.width = receiver.height = size;
  let created = 0;
  let destroyed = 0;
  class SdfRenderer implements LightingRenderer {
    public readonly castsShadows = true;

    public attach(): void {}

    public detach(): void {}

    public destroy(): void {
      destroyed++;
    }

    public publish(lights: readonly Light[], _ambient: Color, edges: OccluderView): void {
      const sample = lights.length && reachesReceiver(edges) ? 160 : 32;
      receiver.tint = new Color(sample, sample, sample);
    }
  }

  try {
    await app.start(Room);
    const room = app.scenes.currentScene as Room;
    const sdf = room.systems.add(
      new Lighting(host => {
        expect(host).toBe(app);
        created++;

        return new SdfRenderer();
      }),
    );

    const sample = async (system: Lighting): Promise<number> => {
      system.update();

      if (app.backend instanceof WebGl2Backend) {
        renderWebGl2Encoded(app.backend, receiver);

        return readWebGl2Pixel(app.backend, 32, 32)[0];
      }

      const backend = app.backend as WebGpuBackend;
      await renderWebGpuEncoded(
        {
          skip: reason => {
            throw new Error(reason);
          },
        },
        backend,
        receiver,
      );

      return readWebGpuPixels(backend, size)(32, 32)[0];
    };

    expect(sdf.lights).toHaveLength(1);
    expect(sdf.occluders).toHaveLength(1);
    const shaded = await sample(sdf);
    room.wall.enabled = false;
    expect(sdf.occluders).toHaveLength(0);
    expect(await sample(sdf)).toBeGreaterThan(shaded + 40);
    room.wall.enabled = true;
    room.removeChild(room.lamp);
    expect(sdf.lights).toHaveLength(0);
    room.addChild(room.lamp);
    expect(sdf.lights).toHaveLength(1);

    let open = true;
    const portal = room.systems.add(
      new Lighting(() => ({
        attach() {},
        detach() {},
        destroy() {},
        publish(lights) {
          const value = open && lights.length ? 180 : 40;
          receiver.tint = new Color(value, value, value);
        },
      })),
    );
    expect(sdf.lights).toHaveLength(0);
    expect(portal.lights).toHaveLength(0);
    expect(portal.occluders).toHaveLength(0);
    room.systems.remove(sdf);
    expect(portal.occluders).toHaveLength(1);
    const bright = await sample(portal);
    open = false;
    expect(await sample(portal)).toBeLessThan(bright - 40);
    // @ts-expect-error The JavaScript guard must reject a custom renderer as well.
    expect(() => new LitMaterial({ lighting: portal })).toThrow(/custom/);
    room.systems.remove(portal);
    room.systems.add(sdf);
    expect(await sample(sdf)).toBe(shaded);
    room.systems.remove(sdf);
    expect(created).toBe(2);
    expect(destroyed).toBe(created);
  } finally {
    receiver.destroy();
    await app.destroy();
  }
};
