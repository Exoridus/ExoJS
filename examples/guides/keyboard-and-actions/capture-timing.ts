import { type Application, DestroyScope } from '@codexo/exojs';
import { GamepadButton, type InputCapture, Keyboard } from '@codexo/exojs/input';

// #region guide:capture-timing
export class TimingControls {
  private readonly subscriptions = new DestroyScope();
  private readonly heldKeys = new Set<number>();

  public constructor(
    app: Application,
    canScore: () => boolean,
    onKeyboardPress: (capture: InputCapture) => void,
    onGamepadPress: (observedAt: number) => void,
  ) {
    this.subscriptions.track(
      app.input.onCapture.subscribe(capture => {
        if (capture.device !== 'keyboard') {
          return;
        }

        for (const change of capture.channels) {
          const wasDown = this.heldKeys.has(change.channel);

          if (change.value > 0) {
            this.heldKeys.add(change.channel);
          } else {
            // Includes synthetic releases when application focus is lost.
            this.heldKeys.delete(change.channel);
          }

          if (change.channel === Keyboard.Space && change.value > 0 && !wasDown && !app.platform.textInputFocused && canScore()) {
            onKeyboardPress(capture);
          }
        }
      }),
    );

    // Keep one native gamepad press route. Raw 0.4 -> 0.7 is still held.
    this.subscriptions.track(
      app.input.gamepads[0].onButtonDown.subscribe(button => {
        if (button.channel === GamepadButton.South && canScore()) {
          onGamepadPress(app.platform.now());
        }
      }),
    );
  }

  public destroy(): void {
    this.subscriptions.destroy();
    this.heldKeys.clear();
  }
}
// #endregion guide:capture-timing
