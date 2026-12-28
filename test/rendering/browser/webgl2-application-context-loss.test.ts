/**
 * Application-level WebGL2 context loss with scene-owned lighting.
 *
 * Drives real `WEBGL_lose_context` cycles against a real Application whose
 * active scene owns a lightmap lighting system, and checks that the frame
 * slot, the scene and the presented colour survive a loss, that a scene change
 * while the context is lost lands correctly after restore, and that destroying
 * the application while a restore is pending is quiet.
 *
 * Run via:  pnpm test:browser:webgl
 */

import { LightmapLighting } from '@codexo/exojs/lighting/2d';

import { Application } from '#core/Application';
import { Color } from '#core/Color';
import { Scene } from '#core/scene/Scene';
import { Matrix } from '#math/Matrix';
import { MeshMaterial } from '#rendering/material/MeshMaterial';
import { Mesh } from '#rendering/mesh/Mesh';
import { Shader } from '#rendering/shader/Shader';
import { Sprite } from '#rendering/sprite/Sprite';
import { Texture } from '#rendering/texture/Texture';
import type { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';

import { PIXEL_TOLERANCE, type RgbaTuple } from './_pixels';

const size = 64;
const lightmapPasses = 6;

const nextFrames = async (count: number): Promise<void> => {
  for (let i = 0; i < count; i++) {
    await new Promise(resolve => requestAnimationFrame(resolve));
  }
};

const readCenter = (app: Application): RgbaTuple => {
  const gl = (app.backend as WebGl2Backend).context;
  const pixel = new Uint8Array(4);

  gl.readPixels(size / 2, gl.drawingBufferHeight - size / 2 - 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);

  return [pixel[0]!, pixel[1]!, pixel[2]!, pixel[3]!];
};

const expectColor = (actual: RgbaTuple, expected: RgbaTuple, label: string): void => {
  for (let i = 0; i < 4; i++) {
    expect(Math.abs(actual[i]! - expected[i]!), `${label}: channel ${i} of [${actual.join(', ')}]`).toBeLessThanOrEqual(PIXEL_TOLERANCE);
  }
};

abstract class LitScene extends Scene {
  protected abstract readonly ambient: Color;

  public override init(): void {
    const sprite = new Sprite(Texture.fromColor(Color.white, 1));

    sprite.width = size;
    sprite.height = size;
    this.addChild(sprite);
    this.systems.add(new LightmapLighting(this.app, { ambient: this.ambient, scene: this }));
  }
}

class RedScene extends LitScene {
  protected readonly ambient = new Color(255, 0, 0);
}

class BlueScene extends LitScene {
  protected readonly ambient = new Color(0, 0, 255);
}

const createApp = (): Application => {
  const container = document.createElement('div');

  document.body.appendChild(container);

  return new Application({
    hello: false,
    scenes: { RedScene, BlueScene },
    canvas: { width: size, height: size, pixelRatio: 1, mount: container },
    clearColor: Color.black,
    backend: { type: 'webgl2' },
    rendering: { webglAttributes: { antialias: false, preserveDrawingBuffer: true, stencil: false, depth: false } },
  } as ConstructorParameters<typeof Application>[0]);
};

const loseContext = (app: Application): WEBGL_lose_context => {
  const extension = (app.backend as WebGl2Backend).context.getExtension('WEBGL_lose_context');

  expect(extension, 'WEBGL_lose_context must be available to drive this test').not.toBeNull();
  extension!.loseContext();

  return extension!;
};

const restored = (app: Application): Promise<void> =>
  new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('onBackendRestored not delivered within 5s')), 5000);

    app.onBackendRestored.add(() => {
      clearTimeout(timeout);
      resolve();
    });
  });

describe('WebGL2 Application context loss', () => {
  test('manual draws do not compile shaders before the browser delivers the loss event', async () => {
    const app = createApp();
    const lost = vi.fn();
    const material = new MeshMaterial({
      shader: new Shader({
        glsl: {
          vertex: '#version 300 es\nin vec2 a_position;\nvoid main() { gl_Position = vec4(a_position, 0.0, 1.0); }',
          fragment: '#version 300 es\nprecision mediump float;\nout vec4 color;\nvoid main() { color = vec4(1.0); }',
        },
      }),
    });
    const mesh = new Mesh({ vertices: new Float32Array([0, 0, 16, 0, 0, 16]), material });
    const transform = new Matrix();

    try {
      await app.start(RedScene);
      const backend = app.backend as WebGl2Backend;
      const compile = vi.spyOn(backend.context, 'compileShader');
      app.onBackendLost.add(lost);
      loseContext(app);

      expect(lost).not.toHaveBeenCalled();
      expect(backend.contextLost).toBe(true);
      expect(() => backend.draw(mesh).flush()).not.toThrow();
      expect(() => backend.drawInstanced(mesh, [transform], [Color.white], 1)).not.toThrow();
      expect(compile).not.toHaveBeenCalled();
      compile.mockRestore();
    } finally {
      await app.destroy();
      mesh.destroy();
      material.destroy();
      transform.destroy();
    }
  });

  test('scene-owned lighting renders the same frame after a real loss and restore', async () => {
    const app = createApp();
    const lost = vi.fn();
    const errors = vi.fn();

    try {
      await app.start(RedScene);
      await nextFrames(3);
      expectColor(readCenter(app), [255, 0, 0, 255], 'before loss');

      app.onBackendLost.add(lost);
      app.onError.add(errors);
      const back = restored(app);
      loseContext(app);
      await back;
      await nextFrames(3);

      expect(lost).toHaveBeenCalledOnce();
      expect(errors).not.toHaveBeenCalled();
      expect(app.framePasses.size).toBe(lightmapPasses);
      expectColor(readCenter(app), [255, 0, 0, 255], 'after restore');
    } finally {
      await app.destroy();
    }
  });

  test('a scene change while the context is lost presents the new scene after restore', async () => {
    const app = createApp();

    try {
      await app.start(RedScene);
      await nextFrames(2);

      const errors = vi.fn();
      app.onError.add(errors);
      const lost = new Promise<void>(resolve => app.onBackendLost.once(resolve));
      const back = restored(app);
      loseContext(app);
      await lost;
      await app.scenes.change(BlueScene);
      expect((app.backend as WebGl2Backend).contextLost).toBe(true);

      // The first update collects the incoming retained root and the next can record its draw instructions.
      app.update();
      app.update();

      await back;
      await new Promise<void>(resolve => app.onFrame.once(() => resolve()));

      expect(errors).not.toHaveBeenCalled();
      expect(app.framePasses.size).toBe(lightmapPasses);
      expectColor(readCenter(app), [0, 0, 255, 255], 'changed while lost');
    } finally {
      await app.destroy();
    }
  });

  test('destroying the application while a restore is pending is quiet and final', async () => {
    const app = createApp();
    const restoredAfterDestroy = vi.fn();

    await app.start(RedScene);
    await nextFrames(2);
    const gl = (app.backend as WebGl2Backend).context;
    app.onBackendRestored.add(restoredAfterDestroy);
    loseContext(app);

    await expect(app.destroy()).resolves.toBeUndefined();
    await new Promise(resolve => setTimeout(resolve, 250));

    expect(restoredAfterDestroy).not.toHaveBeenCalled();
    expect(gl.isContextLost()).toBe(true);
  });
});
