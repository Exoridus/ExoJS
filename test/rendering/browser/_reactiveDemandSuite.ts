import { expect, test, vi } from 'vitest';

import { bindProperty } from '#core/bindProperty';
import { Color } from '#core/Color';
import { Observable } from '#core/Observable';
import { Container } from '#rendering/Container';
import { Graphics } from '#rendering/primitives/Graphics';
import { RenderingContext } from '#rendering/RenderingContext';
import { RetainedContainer } from '#rendering/RetainedContainer';
import { Sprite } from '#rendering/sprite/Sprite';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { Texture } from '#rendering/texture/Texture';
import { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';
import { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';
import { ProgressBar } from '#ui/ProgressBar';

import { expectPixelNear, pixelAt } from './_pixels';

type Backend = WebGl2Backend | WebGpuBackend;

const size = 16;

/** Both browser projects exercise the same demand contract through their real GPU backend. */
export const reactiveDemandSuite = (kind: 'webgl2' | 'webgpu', createBackend: (size: number) => Promise<Backend>): void => {
  test('retains a rounded progress fill across render captures and bound value changes', async () => {
    const backend = await createBackend(size);
    const context = new RenderingContext(backend);
    const root = new RetainedContainer();
    const bar = new ProgressBar({ width: 16, height: 8, fillColor: Color.white, trackBackground: { kind: 'none' } });
    const source = new Observable(1);
    const release = bindProperty(bar, 'value', source);
    const target = new RenderTexture(size, size);
    root.addChild(bar);

    try {
      const fill = bar.barNode;
      expect(fill).toBeInstanceOf(Graphics);
      const mesh = (fill as Graphics).children[0];
      expect(mesh).toBeDefined();
      context.renderTo(root, { target, clear: Color.transparentBlack });
      const before = await context.readPixels(target);
      expectPixelNear(pixelAt(before.data, size, 10, 4), [255, 255, 255, 255]);

      source.value = 0.5;
      context.renderTo(root, { target, clear: Color.transparentBlack });
      const after = await context.readPixels(target);
      expectPixelNear(pixelAt(after.data, size, 4, 4), [255, 255, 255, 255]);
      expectPixelNear(pixelAt(after.data, size, 10, 4), [0, 0, 0, 0]);
      expect(bar.barNode).toBe(fill);
      expect((fill as Graphics).children[0] === mesh).toBe(true);
    } finally {
      release();
      backend.setRenderTarget(null);
      root.destroy();
      target.destroy();
      context.destroy();
      backend.destroy();
    }
  });

  test('reveals a hidden subtree and preserves two render states inside one batch', async () => {
    const backend = await createBackend(size);
    const context = new RenderingContext(backend);
    const root = new Container();
    const texture = Texture.fromPixels({
      colorSpace: 'linear-srgb',
      alphaMode: 'straight',
      levels: [{ data: new Uint8Array([255, 255, 255, 255]), width: 1, height: 1 }],
    });
    const sprite = new Sprite(texture);
    const rendered = new RenderTexture(size, size);
    const repeated = new RenderTexture(size, size);
    const targets = [rendered, repeated];
    const state = new Observable({ visible: false, x: 0 });
    const readVisibility = vi.fn(() => state.value.visible);
    const readPosition = vi.fn(() => state.value.x);
    const notified = vi.fn();
    const unsubscribe = state.subscribe(notified);
    const device = backend instanceof WebGpuBackend ? backend.device : null;
    let validationOpen = device !== null;
    device?.pushErrorScope('validation');

    try {
      // These fixtures instantiate the requested backend directly; a fallback must fail the test.
      expect(backend).toBeInstanceOf(kind === 'webgpu' ? WebGpuBackend : WebGl2Backend);

      if (backend instanceof WebGl2Backend) {
        expect(backend.context).toBeInstanceOf(WebGL2RenderingContext);
      }

      sprite.width = 4;
      sprite.height = 4;
      sprite.y = 4;
      root.addChild(sprite);
      bindProperty(root, 'visible', readVisibility);
      bindProperty(sprite, 'x', readPosition);

      const capture = (): RenderTexture => {
        const target = context.capture(root, { width: size, height: size, clearColor: Color.transparentBlack });
        targets.push(target);

        return target;
      };

      const hidden = capture();
      expect(readVisibility).toHaveBeenCalledTimes(1);
      expect(readPosition).toHaveBeenCalledTimes(1);

      let captured!: RenderTexture;
      Observable.batch(() => {
        state.value = { visible: true, x: 1 };
        state.value = { visible: true, x: 4 };
        state.value = { visible: true, x: 8 };

        expect(readVisibility).toHaveBeenCalledTimes(1);
        expect(readPosition).toHaveBeenCalledTimes(1);
        expect(notified).not.toHaveBeenCalled();

        backend.setRenderTarget(rendered).clear(Color.transparentBlack);
        context.render(root, { view: rendered.view });
        backend.flush();

        expect(readVisibility).toHaveBeenCalledTimes(2);
        expect(readPosition).toHaveBeenCalledTimes(2);

        // A second pass with valid inputs must reuse the readers' cached results.
        context.renderTo(root, { target: repeated, clear: Color.transparentBlack });
        backend.flush();
        expect(readVisibility).toHaveBeenCalledTimes(2);
        expect(readPosition).toHaveBeenCalledTimes(2);

        state.value = { visible: true, x: 0 };
        state.value = { visible: true, x: 2 };
        expect(readPosition).toHaveBeenCalledTimes(2);

        captured = capture();
        backend.flush();
        expect(readVisibility).toHaveBeenCalledTimes(3);
        expect(readPosition).toHaveBeenCalledTimes(3);
        expect(notified).not.toHaveBeenCalled();
      });

      expect(notified).toHaveBeenCalledExactlyOnceWith({ visible: true, x: 2 });

      // Readback may await the GPU only after the synchronous batch has closed.
      const hiddenPixels = await context.readPixels(hidden);
      const renderedPixels = await context.readPixels(rendered);
      const repeatedPixels = await context.readPixels(repeated);
      const capturedPixels = await context.readPixels(captured);

      expect(hiddenPixels.data.every(value => value === 0)).toBe(true);
      expect(repeatedPixels.data).toEqual(renderedPixels.data);
      expectPixelNear(pixelAt(renderedPixels.data, size, 10, 6), [255, 255, 255, 255]);
      expectPixelNear(pixelAt(renderedPixels.data, size, 4, 6), [0, 0, 0, 0]);
      expectPixelNear(pixelAt(capturedPixels.data, size, 4, 6), [255, 255, 255, 255]);
      expectPixelNear(pixelAt(capturedPixels.data, size, 10, 6), [0, 0, 0, 0]);
      expect(readVisibility).toHaveBeenCalledTimes(3);
      expect(readPosition).toHaveBeenCalledTimes(3);

      if (device !== null) {
        validationOpen = false;
        expect(await device.popErrorScope()).toBeNull();
      } else if (backend instanceof WebGl2Backend) {
        expect(backend.context.getError()).toBe(backend.context.NO_ERROR);
      }
    } finally {
      try {
        if (validationOpen) {
          await device!.popErrorScope();
        }
      } finally {
        unsubscribe();
        backend.setRenderTarget(null);
        root.destroy();
        context.destroy();

        for (const target of targets) {
          target.destroy();
        }

        texture.destroy();
        backend.destroy();
      }
    }
  });
};
