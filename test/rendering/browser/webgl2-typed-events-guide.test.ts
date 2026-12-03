import { Skeleton } from '@codexo/exojs/skeleton';

import { AnimationController } from '#animation/AnimationController';
import { Application } from '#core/Application';
import { Time } from '#core/units';
import { BrowserPlatform } from '#platform/BrowserPlatform';
import { Graphics } from '#rendering/primitives/Graphics';
import { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';

vi.mock(import('#core/application/backendSelection'), async importOriginal => ({
  ...(await importOriginal()),
  resolveBackendType: () => 'webgl2' as const,
}));

test('the authored typed-event guide closes its hit window when native playback is cancelled or replaced', async () => {
  const applications: Application[] = [];
  const errors: Error[] = [];
  const start = Application.prototype.start;

  // Keep the real application and renderer, while advancing native animation
  // explicitly so each interruption falls inside the authored hit window.
  vi.spyOn(BrowserPlatform.prototype, 'requestFrame').mockReturnValue(0);
  vi.spyOn(Application.prototype, 'start').mockImplementation(function (this: Application, ...args) {
    applications.push(this);
    this.onError.add(error => errors.push(error));

    return Reflect.apply(start, this, args) as ReturnType<typeof start>;
  });

  try {
    await import('../../../examples/guides/animation/typed-events');
    expect(applications).toHaveLength(1);
    const app = applications[0]!;
    const scene = app.scenes.currentScene!;
    const rig = scene.root.children.find(node => node instanceof Skeleton)!;
    const controller = rig.getComponent(AnimationController)!;
    const hand = rig.sockets.find(socket => socket.bone.name === 'hand')!;
    const hitWindow = hand.children.find(node => node instanceof Graphics)!;
    const canvas = app.canvas as HTMLCanvasElement;
    const markers: string[] = [];

    expect(app.backend).toBeInstanceOf(WebGl2Backend);
    expect(rig).toBeInstanceOf(Skeleton);
    expect(hitWindow).toBeInstanceOf(Graphics);
    controller.onEvent.add(event => markers.push(event.name));
    canvas.focus();

    const press = (code: string): void => {
      canvas.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true }));
      canvas.dispatchEvent(new KeyboardEvent('keyup', { code, bubbles: true, cancelable: true }));
      app.input.preFrame(Time.seconds(0));
    };

    for (const interruption of ['playback', 'replacement', 'control'] as const) {
      markers.length = 0;
      press('Space');
      const attack = controller.play('attack');
      app.animations.fixedUpdate(Time.seconds(0.25));
      expect(hitWindow.visible).toBe(true);
      expect(markers).toContain('hit-open');

      // Lower-priority walk/idle requests do not interrupt this attack.
      press('KeyI');
      press('KeyW');
      expect(controller.state()).toBe('attack');
      expect(attack.outcome).toBeUndefined();

      if (interruption === 'playback') {
        attack.cancel();
      } else if (interruption === 'replacement') {
        controller.play('walk', { force: true });
      } else {
        press('Escape');
      }

      app.animations.fixedUpdate(Time.seconds(0));
      expect(attack.outcome).toEqual({ status: 'cancelled' });
      expect(hitWindow.visible).toBe(false);
      app.animations.fixedUpdate(Time.seconds(0.8));
      expect(markers).not.toContain('hit-close');
    }

    expect(errors).toEqual([]);
  } finally {
    try {
      for (const app of applications) {
        await app.destroy();
      }
    } finally {
      vi.restoreAllMocks();
    }
  }
});
