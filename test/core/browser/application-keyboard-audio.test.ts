import { expect, test, vi } from 'vitest';
import { userEvent } from 'vitest/browser';

import { getAudioContext, isAudioContextReady } from '#audio/audioContext';
import { Application } from '#core/Application';
import { Time } from '#core/units';
import { Keyboard } from '#input/types';

// Core browser surfaces have no GPU requirement. Keep the actual application,
// platform, input and native audio implementations, with only rendering doubled.
vi.mock('#rendering/webgl2/WebGl2Backend', async () => {
  const { createRenderBackendDouble } = await import('../../support/render-backend-double');
  const { Signal } = await import('#core/Signal');

  return {
    WebGl2Backend: vi.fn(function () {
      const backend = createRenderBackendDouble();
      const onContextLost = new Signal();
      const onContextRestored = new Signal();

      return {
        ...backend,
        onContextLost,
        onContextRestored,
        destroy(): void {
          backend.rendererRegistry.destroy();
          backend.renderTarget.destroy();
          backend.onRenderError.destroy();
          onContextLost.destroy();
          onContextRestored.destroy();
        },
      };
    }),
  };
});

test('trusted captured keys unlock and re-unlock native audio while preserving input consumption', async () => {
  const canvas = document.createElement('canvas');
  canvas.tabIndex = 0;
  document.body.append(canvas);
  const deliveredKeys: KeyboardEvent[] = [];

  const beforeInput = (event: KeyboardEvent): void => {
    if (event.code === 'KeyD') {
      deliveredKeys.push(event);
    }
  };

  const afterInput = vi.fn();
  window.addEventListener('keydown', beforeInput, { capture: true });
  let app: Application | undefined;
  let context: AudioContext | undefined;

  try {
    app = new Application({ hello: false, backend: { type: 'webgl2' }, canvas: { element: canvas } });
    const activeApp = app;
    const firstUnlock = vi.fn();
    const laterUnlock = vi.fn();
    const input = vi.fn();
    const binding = app.input.onStart(Keyboard.D, input);
    app.audio.onUnlock.add(firstUnlock);
    window.addEventListener('keydown', afterInput, { capture: true });
    canvas.focus();

    expect(isAudioContextReady()).toBe(false);
    expect(app.audio.locked).toBe(true);
    await userEvent.keyboard('[KeyD>][/KeyD]');
    await expect.poll(() => activeApp.audio.locked).toBe(false);
    app.input.preFrame(Time.seconds(1 / 60));
    expect(input).toHaveBeenCalledTimes(1);
    expect(firstUnlock).toHaveBeenCalledTimes(1);
    expect(afterInput).not.toHaveBeenCalled();
    expect(deliveredKeys).toHaveLength(1);
    expect(deliveredKeys[0]).toMatchObject({ isTrusted: true, repeat: false, defaultPrevented: true });

    // Public context access happens only after the first trusted gesture has unlocked it.
    context = getAudioContext();
    expect(context).toBeInstanceOf(AudioContext);
    expect(context.state).toBe('running');
    await context.suspend();
    app.audio.preFrame(Time.seconds(1 / 60));
    expect(app.audio.locked).toBe(true);
    app.audio.onUnlock.add(laterUnlock);

    await userEvent.keyboard('[KeyD>][/KeyD]');
    await expect.poll(() => activeApp.audio.locked).toBe(false);
    app.input.preFrame(Time.seconds(1 / 60));
    expect(getAudioContext()).toBe(context);
    expect(context.state).toBe('running');
    expect(firstUnlock).toHaveBeenCalledTimes(1);
    expect(laterUnlock).toHaveBeenCalledTimes(1);
    expect(input).toHaveBeenCalledTimes(2);
    expect(afterInput).not.toHaveBeenCalled();
    expect(deliveredKeys).toHaveLength(2);
    expect(deliveredKeys.every(event => event.isTrusted && !event.repeat && event.defaultPrevented)).toBe(true);

    await app.destroy();
    expect(app.destroyOutcome?.status).toBe('completed');
    expect(binding.onStart.count).toBe(0);
    expect(app.audio.onUnlock.count).toBe(0);
    await userEvent.keyboard('[KeyD>][/KeyD]');
    expect(afterInput).toHaveBeenCalledTimes(1);
    expect(input).toHaveBeenCalledTimes(2);
    expect(deliveredKeys).toHaveLength(3);
    expect(deliveredKeys[2]).toMatchObject({ isTrusted: true, repeat: false, defaultPrevented: false });
  } finally {
    await app?.destroy();
    window.removeEventListener('keydown', beforeInput, { capture: true });
    window.removeEventListener('keydown', afterInput, { capture: true });
    canvas.remove();

    // The shared context is not Application-owned; this isolated browser test closes its native context.
    if (context !== undefined && context.state !== 'closed') {
      await context.close();
    }
  }
}, 10_000);
