/**
 * Native Multi-Application isolation, shared resource lifetime, scene lifecycle
 * and context-loss qualification for WebGL2.
 *
 * Exercises simultaneously living `Application` instances on independent
 * canvases and independent `WebGL2RenderingContext`s inside one document.
 *
 * Run via:  pnpm test:browser:webgl
 */

import { Application } from '#core/Application';
import { Color } from '#core/Color';
import { Scene } from '#core/scene/Scene';
import { Container } from '#rendering/Container';
import { ColorMatrixFilter } from '#rendering/filters/ColorMatrixFilter';
import { Geometry } from '#rendering/geometry/Geometry';
import { Mesh } from '#rendering/mesh/Mesh';
import { RenderBackendType } from '#rendering/RenderBackendType';
import { RetainedContainer } from '#rendering/RetainedContainer';
import { Sprite } from '#rendering/sprite/Sprite';
import { DataTexture } from '#rendering/texture/DataTexture';
import { Texture } from '#rendering/texture/Texture';
import { ScaleModes, TextureFormat } from '#rendering/types';
import type { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';

import { readWebGl2Pixel } from './_backendSetup';
import { expectPixelNear } from './_pixels';

const canvasSize = 64;

const createSolidCanvasTexture = (cssColor: string, size = 16): Texture => {
  const source = document.createElement('canvas');

  source.width = size;
  source.height = size;

  const ctx = source.getContext('2d')!;

  ctx.fillStyle = cssColor;
  ctx.fillRect(0, 0, size, size);

  return new Texture(source);
};

const createWebGl2App = async (
  scenes?: Record<string, new () => Scene>,
): Promise<{ readonly app: Application; readonly errors: Error[] }> => {
  const errors: Error[] = [];
  const app = new Application({
    backend: { type: 'webgl2' },
    clearColor: Color.black,
    hello: false,
    ...(scenes !== undefined && { scenes }),
    canvas: { width: canvasSize, height: canvasSize, pixelRatio: 1 },
    rendering: {
      webglAttributes: {
        antialias: false,
        preserveDrawingBuffer: true,
        depth: false,
      },
    },
  });

  app.onError.add(error => {
    errors.push(error);
  });

  await app.start();
  app.stop();

  return { app, errors };
};

const renderNode = (app: Application, root: Container): void => {
  app.backend.resetStats();
  app.backend.clear(Color.black);
  app.rendering.render(root);
  app.backend.flush();
};

describe('Multi-Application WebGL2 isolation and lifecycle', () => {
  test('two simultaneous WebGL2 Applications keep distinct contexts, independent rendering and safe destruction', async () => {
    const first = await createWebGl2App();
    const second = await createWebGl2App();
    const redTexture = createSolidCanvasTexture('#ff0000');
    const blueTexture = createSolidCanvasTexture('#0000ff');
    const rootA = new Container();
    const rootB = new Container();
    const spriteA = new Sprite(redTexture);
    const spriteB = new Sprite(blueTexture);

    try {
      expect(first.app.backend.backendType).toBe(RenderBackendType.WebGl2);
      expect(second.app.backend.backendType).toBe(RenderBackendType.WebGl2);

      const glA = (first.app.backend as WebGl2Backend).context;
      const glB = (second.app.backend as WebGl2Backend).context;

      expect(glA).not.toBe(glB);
      expect(first.app.canvas).not.toBe(second.app.canvas);

      spriteA.setPosition(8, 8);
      spriteB.setPosition(32, 32);
      rootA.addChild(spriteA);
      rootB.addChild(spriteB);

      renderNode(first.app, rootA);
      renderNode(second.app, rootB);

      expectPixelNear(readWebGl2Pixel(first.app.backend as WebGl2Backend, 16, 16), [255, 0, 0, 255]);
      expectPixelNear(readWebGl2Pixel(first.app.backend as WebGl2Backend, 40, 40), [0, 0, 0, 255]);
      expectPixelNear(readWebGl2Pixel(second.app.backend as WebGl2Backend, 40, 40), [0, 0, 255, 255]);
      expectPixelNear(readWebGl2Pixel(second.app.backend as WebGl2Backend, 16, 16), [0, 0, 0, 255]);

      // Mutate Application A only and re-render both.
      spriteA.setPosition(32, 8);
      renderNode(first.app, rootA);
      renderNode(second.app, rootB);

      expectPixelNear(readWebGl2Pixel(first.app.backend as WebGl2Backend, 40, 16), [255, 0, 0, 255]);
      expectPixelNear(readWebGl2Pixel(first.app.backend as WebGl2Backend, 16, 16), [0, 0, 0, 255]);
      expectPixelNear(readWebGl2Pixel(second.app.backend as WebGl2Backend, 40, 40), [0, 0, 255, 255]);

      // Destroy Application A while Application B continues rendering.
      await first.app.destroy();
      spriteB.setPosition(8, 32);
      renderNode(second.app, rootB);

      expectPixelNear(readWebGl2Pixel(second.app.backend as WebGl2Backend, 16, 40), [0, 0, 255, 255]);
      expectPixelNear(readWebGl2Pixel(second.app.backend as WebGl2Backend, 40, 40), [0, 0, 0, 255]);
      expect(first.errors).toEqual([]);
      expect(second.errors).toEqual([]);
    } finally {
      await first.app.destroy();
      await second.app.destroy();
      rootA.destroy();
      rootB.destroy();
      redTexture.destroy();
      blueTexture.destroy();
    }
  });

  test('shared CPU Texture and Geometry remain usable in App B after App A is destroyed', async () => {
    const first = await createWebGl2App();
    const second = await createWebGl2App();
    const sharedTexture = createSolidCanvasTexture('#00ff00');
    const sharedGeometry = new Geometry({
      attributes: [
        { name: 'a_position', size: 2, type: 'f32', offset: 0, normalized: false },
        { name: 'a_texCoord', size: 2, type: 'f32', offset: 8, normalized: false },
      ],
      stride: 16,
      vertexData: new Float32Array([8, 8, 0, 0, 40, 8, 1, 0, 40, 40, 1, 1, 8, 40, 0, 1]),
      indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
    });
    const meshA = new Mesh({ geometry: sharedGeometry, texture: sharedTexture });
    const meshB = new Mesh({ geometry: sharedGeometry, texture: sharedTexture });
    const rootA = new Container();
    const rootB = new Container();

    try {
      rootA.addChild(meshA);
      rootB.addChild(meshB);

      renderNode(first.app, rootA);
      renderNode(second.app, rootB);

      expectPixelNear(readWebGl2Pixel(first.app.backend as WebGl2Backend, 24, 24), [0, 255, 0, 255]);
      expectPixelNear(readWebGl2Pixel(second.app.backend as WebGl2Backend, 24, 24), [0, 255, 0, 255]);

      await first.app.destroy();
      expect(sharedTexture.destroyed).toBe(false);

      // Update shared CPU texture after App A teardown and verify App B sees the new pixels.
      const ctx = (sharedTexture.source as HTMLCanvasElement).getContext('2d')!;

      ctx.fillStyle = '#ffff00';
      ctx.fillRect(0, 0, 16, 16);
      sharedTexture.updateSource();

      renderNode(second.app, rootB);

      expectPixelNear(readWebGl2Pixel(second.app.backend as WebGl2Backend, 24, 24), [255, 255, 0, 255]);
      expect(first.errors).toEqual([]);
      expect(second.errors).toEqual([]);
    } finally {
      await first.app.destroy();
      await second.app.destroy();
      rootA.destroy();
      rootB.destroy();
      sharedGeometry.destroy();
      sharedTexture.destroy();
    }
  });

  test('WebGL2 context loss and restore on App A does not disturb App B', async () => {
    const first = await createWebGl2App();
    const second = await createWebGl2App();
    const redTexture = createSolidCanvasTexture('#ff0000');
    const cyanTexture = createSolidCanvasTexture('#00ffff');
    const rootA = new Container();
    const rootB = new Container();

    try {
      const spriteA = new Sprite(redTexture);
      const spriteB = new Sprite(cyanTexture);

      spriteA.setPosition(8, 8);
      spriteB.setPosition(8, 8);
      rootA.addChild(spriteA);
      rootB.addChild(spriteB);

      renderNode(first.app, rootA);
      renderNode(second.app, rootB);

      const backendA = first.app.backend as WebGl2Backend;
      const backendB = second.app.backend as WebGl2Backend;
      const ext = backendA.context.getExtension('WEBGL_lose_context');

      expect(ext).not.toBeNull();

      const lostA = new Promise<void>(resolve => {
        first.app.onBackendLost.once(() => resolve());
      });
      const restoredA = new Promise<void>(resolve => {
        first.app.onBackendRestored.once(() => resolve());
      });
      const lostB = vi.fn();

      second.app.onBackendLost.add(lostB);

      ext!.loseContext();
      await lostA;

      expect(backendA.contextLost).toBe(true);
      expect(backendB.contextLost).toBe(false);
      expect(lostB).not.toHaveBeenCalled();

      // App B renders cleanly while App A is lost.
      spriteB.setPosition(24, 24);
      renderNode(second.app, rootB);
      expectPixelNear(readWebGl2Pixel(backendB, 32, 32), [0, 255, 255, 255]);

      ext!.restoreContext();
      await restoredA;

      expect(backendA.contextLost).toBe(false);
      renderNode(first.app, rootA);
      expectPixelNear(readWebGl2Pixel(backendA, 16, 16), [255, 0, 0, 255]);
      expect(first.errors).toEqual([]);
      expect(second.errors).toEqual([]);
    } finally {
      await first.app.destroy();
      await second.app.destroy();
      rootA.destroy();
      rootB.destroy();
      redTexture.destroy();
      cyanTexture.destroy();
    }
  });

  test('scene lifecycle (retain, pause, resume, replace, destroy) stays isolated across two WebGL2 Apps', async () => {
    const eventsA: string[] = [];
    const eventsB: string[] = [];

    class SceneA1 extends Scene {
      public override init(): void {
        eventsA.push('A1:init');
        this.onSuspend.add(() => eventsA.push('A1:suspend'));
        this.onActivate.add(() => eventsA.push('A1:activate'));
        this.onPause.add(() => eventsA.push('A1:pause'));
        this.onResume.add(() => eventsA.push('A1:resume'));
        const sprite = new Sprite(Texture.fromColor(new Color(255, 0, 0), 32));

        sprite.setPosition(8, 8);
        this.addChild(sprite);
      }

      public override destroy(): void {
        eventsA.push('A1:destroy');
        super.destroy();
      }
    }

    class SceneA2 extends Scene {
      public override init(): void {
        eventsA.push('A2:init');
        const sprite = new Sprite(Texture.fromColor(new Color(0, 255, 0), 32));

        sprite.setPosition(8, 8);
        this.addChild(sprite);
      }
    }

    class SceneB1 extends Scene {
      public override init(): void {
        eventsB.push('B1:init');
        this.onPause.add(() => eventsB.push('B1:pause'));
        this.onSuspend.add(() => eventsB.push('B1:suspend'));
        const sprite = new Sprite(Texture.fromColor(new Color(0, 0, 255), 32));

        sprite.setPosition(8, 8);
        this.addChild(sprite);
      }
    }

    const appA = new Application({
      backend: { type: 'webgl2' },
      clearColor: Color.black,
      hello: false,
      scenes: { SceneA1, SceneA2 },
      canvas: { width: canvasSize, height: canvasSize, pixelRatio: 1 },
      rendering: { webglAttributes: { antialias: false, preserveDrawingBuffer: true, depth: false } },
    });
    const appB = new Application({
      backend: { type: 'webgl2' },
      clearColor: Color.black,
      hello: false,
      scenes: { SceneB1 },
      canvas: { width: canvasSize, height: canvasSize, pixelRatio: 1 },
      rendering: { webglAttributes: { antialias: false, preserveDrawingBuffer: true, depth: false } },
    });

    try {
      await appA.start(SceneA1);
      await appB.start(SceneB1);

      appA.update();
      appB.update();

      expectPixelNear(readWebGl2Pixel(appA.backend as WebGl2Backend, 24, 24), [255, 0, 0, 255]);
      expectPixelNear(readWebGl2Pixel(appB.backend as WebGl2Backend, 24, 24), [0, 0, 255, 255]);

      // Pause and resume App A without affecting App B.
      appA.scenes.pause();
      expect(appA.scenes.currentScene?.paused).toBe(true);
      expect(appB.scenes.currentScene?.paused).toBe(false);
      appA.scenes.resume();
      expect(appA.scenes.currentScene?.paused).toBe(false);

      // Suspend SceneA1 with suspendCurrent: true while replacing with SceneA2; App B must not pause or suspend.
      await appA.scenes.change(SceneA2, { suspendCurrent: true });
      appA.update();
      appB.update();

      expectPixelNear(readWebGl2Pixel(appA.backend as WebGl2Backend, 24, 24), [0, 255, 0, 255]);
      expectPixelNear(readWebGl2Pixel(appB.backend as WebGl2Backend, 24, 24), [0, 0, 255, 255]);
      expect(eventsB).toEqual(['B1:init']);

      // Restore retained SceneA1.
      await appA.scenes.restore(SceneA1);
      appA.update();
      expectPixelNear(readWebGl2Pixel(appA.backend as WebGl2Backend, 24, 24), [255, 0, 0, 255]);
      expect(eventsA).toContain('A1:pause');
      expect(eventsA).toContain('A1:resume');
      expect(eventsA).toContain('A1:suspend');
      expect(eventsA).toContain('A1:activate');

      await appA.destroy();
      expect(eventsA).toContain('A1:destroy');

      appB.update();
      expectPixelNear(readWebGl2Pixel(appB.backend as WebGl2Backend, 24, 24), [0, 0, 255, 255]);
    } finally {
      await appA.destroy();
      await appB.destroy();
    }
  });

  test('shared DataTexture interleaved partial commitRect updates reach both WebGL2 Applications without dropping regions', async () => {
    const first = await createWebGl2App();
    const second = await createWebGl2App();
    const dataTexture = new DataTexture({
      width: 4,
      height: 4,
      format: TextureFormat.Rgba8,
      textureOptions: { scaleMode: ScaleModes.Nearest },
    });
    const rootA = new Container();
    const rootB = new Container();

    try {
      // Seed black initial image and sync both backends.
      dataTexture.buffer.fill(0);

      for (let i = 3; i < dataTexture.buffer.length; i += 4) {
        dataTexture.buffer[i] = 255;
      }

      dataTexture.commit();

      const spriteA = new Sprite(dataTexture);
      const spriteB = new Sprite(dataTexture);

      spriteA.width = 64;
      spriteA.height = 64;
      spriteB.width = 64;
      spriteB.height = 64;
      rootA.addChild(spriteA);
      rootB.addChild(spriteB);

      renderNode(first.app, rootA);
      renderNode(second.app, rootB);

      // Update top-left texel (0,0) to red, sync ONLY App A.
      dataTexture.buffer[0] = 255;
      dataTexture.buffer[1] = 0;
      dataTexture.buffer[2] = 0;
      dataTexture.buffer[3] = 255;
      dataTexture.commitRect(0, 0, 1, 1);

      renderNode(first.app, rootA);
      expectPixelNear(readWebGl2Pixel(first.app.backend as WebGl2Backend, 8, 8), [255, 0, 0, 255]);

      // Before App B syncs, update bottom-right texel (3,3) to blue.
      const brOffset = (3 * 4 + 3) * 4;

      dataTexture.buffer[brOffset] = 0;
      dataTexture.buffer[brOffset + 1] = 0;
      dataTexture.buffer[brOffset + 2] = 255;
      dataTexture.buffer[brOffset + 3] = 255;
      dataTexture.commitRect(3, 3, 1, 1);

      // App B must see BOTH the red (0,0) and blue (3,3) texels.
      renderNode(second.app, rootB);
      expectPixelNear(readWebGl2Pixel(second.app.backend as WebGl2Backend, 56, 56), [0, 0, 255, 255]);
      expectPixelNear(readWebGl2Pixel(second.app.backend as WebGl2Backend, 8, 8), [255, 0, 0, 255]);
    } finally {
      await first.app.destroy();
      await second.app.destroy();
      rootA.destroy();
      rootB.destroy();
      dataTexture.destroy();
    }
  });

  test('reparenting a retained Container across two WebGL2 Applications renders cleanly on the target App', async () => {
    const first = await createWebGl2App();
    const second = await createWebGl2App();
    const redTexture = createSolidCanvasTexture('#ff0000', 32);
    const rootA = new Container();
    const rootB = new Container();
    const retainedGroup = new RetainedContainer();

    try {
      const sprite = new Sprite(redTexture);

      sprite.setPosition(8, 8);
      retainedGroup.addChild(sprite);
      rootA.addChild(retainedGroup);

      // Render several frames on App A so retained instructions are recorded and cached.
      for (let frame = 0; frame < 3; frame++) {
        renderNode(first.app, rootA);
      }

      expectPixelNear(readWebGl2Pixel(first.app.backend as WebGl2Backend, 24, 24), [255, 0, 0, 255]);

      // Reparent the retained subtree from App A into App B (documented in Application JSDoc).
      rootA.removeChild(retainedGroup);
      rootB.addChild(retainedGroup);

      for (let frame = 0; frame < 3; frame++) {
        renderNode(second.app, rootB);
      }

      expectPixelNear(readWebGl2Pixel(second.app.backend as WebGl2Backend, 24, 24), [255, 0, 0, 255]);
      expect(first.errors).toEqual([]);
      expect(second.errors).toEqual([]);
    } finally {
      await first.app.destroy();
      await second.app.destroy();
      rootA.destroy();
      rootB.destroy();
      redTexture.destroy();
    }
  });

  test('shared ShaderFilter works across two simultaneous WebGL2 Applications without GL context errors', async () => {
    const first = await createWebGl2App();
    const second = await createWebGl2App();
    const whiteTexture = createSolidCanvasTexture('#ffffff', 32);
    const filter = new ColorMatrixFilter();

    filter.setMatrix([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0]);

    const rootA = new Container();
    const rootB = new Container();

    try {
      const spriteA = new Sprite(whiteTexture);
      const spriteB = new Sprite(whiteTexture);

      spriteA.setPosition(8, 8);
      spriteB.setPosition(8, 8);
      spriteA.filters = [filter];
      spriteB.filters = [filter];
      rootA.addChild(spriteA);
      rootB.addChild(spriteB);

      renderNode(first.app, rootA);
      renderNode(second.app, rootB);

      const glA = (first.app.backend as WebGl2Backend).context;
      const glB = (second.app.backend as WebGl2Backend).context;

      expect(glA.getError()).toBe(glA.NO_ERROR);
      expect(glB.getError()).toBe(glB.NO_ERROR);
      expectPixelNear(readWebGl2Pixel(first.app.backend as WebGl2Backend, 24, 24), [255, 0, 0, 255]);
      expectPixelNear(readWebGl2Pixel(second.app.backend as WebGl2Backend, 24, 24), [255, 0, 0, 255]);
    } finally {
      await first.app.destroy();
      await second.app.destroy();
      rootA.destroy();
      rootB.destroy();
      filter.destroy();
      whiteTexture.destroy();
    }
  });
});
