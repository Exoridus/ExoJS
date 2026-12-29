import type { Application, SignalSubscription } from '@codexo/exojs';
import { DestroyScope, type Scene } from '@codexo/exojs';
import type { CapturedChannelChange } from '@codexo/exojs/input';
import { InputCapture } from '@codexo/exojs/input';
import type {
  PlatformAdapter,
  PlatformEventData,
  PlatformInputEvent,
  PlatformKeyboardEvent,
  PlatformPointerEvent,
} from '@codexo/exojs/platform';
import { type OffscreenPlatform } from '@codexo/exojs/platform';

export const captureConstructionBelongsToTheInputSystem = (): void => {
  // @ts-expect-error -- consumers receive captures; they do not construct engine snapshots
  new InputCapture(1, [], 'keyboard', 10, 20, 'platform');
};

export const captureUsesNativeSubscriptionOwnership = (app: Application, scene: Scene<{ score: number }>): void => {
  const scope = new DestroyScope();
  const subscription: SignalSubscription = app.input.onCapture.subscribe((capture: InputCapture) => {
    const change: CapturedChannelChange | undefined = capture.channels[0];
    const device: 'keyboard' | 'pointer' | 'gamepad' = capture.device;
    const source: 'platform' | 'observed' = capture.timestampSource;
    const timing: readonly number[] = [capture.sequence, capture.capturedAt, capture.receivedAt];
    const synthetic: boolean = capture.synthetic;

    void [change, device, source, timing, synthetic];

    // @ts-expect-error -- metadata is an owned readonly value
    capture.capturedAt = 0;
    // @ts-expect-error -- retained channels cannot be edited through the public type
    capture.channels.push({ channel: 0, value: 1 });

    if (change) {
      // @ts-expect-error -- channel entries are readonly too
      change.value = 0;
    }

    // @ts-expect-error -- no DOM event survives capture
    capture.event.preventDefault();
    // @ts-expect-error -- a frame or fixed-step delivery time is not a capture timestamp
    void capture.deliveredAt;
  });

  scope.track(subscription);
  scene.track(app.input.onCapture.subscribe(() => {}));
  scope.destroy();
};

export const platformTimestampMetadataIsAdditive = (
  adapter: PlatformAdapter,
  keyboard: KeyboardEvent,
  pointer: PointerEvent,
  worker: OffscreenPlatform,
): void => {
  const oldEvent: PlatformEventData<PlatformKeyboardEvent> = { code: 'Space', repeat: false };
  const fromAnotherRealm: PlatformEventData<PlatformKeyboardEvent> = {
    ...oldEvent,
    timeStamp: 24.5,
    timeOrigin: 1_700_000_000_000,
  };
  const key: PlatformKeyboardEvent = keyboard;
  const contact: PlatformPointerEvent = pointer;
  const timed: PlatformInputEvent = key;
  const epochOrigin: number | undefined = adapter.timeOrigin;

  worker.emitWindowEvent('keydown', oldEvent);
  worker.emitWindowEvent('keyup', fromAnotherRealm);
  void [contact, timed, epochOrigin];

  // @ts-expect-error -- timestamp metadata is numeric
  worker.emitWindowEvent('keydown', { ...oldEvent, timeStamp: 'now' });
};
