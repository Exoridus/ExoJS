import { type Gamepad, GamepadAxis, GamepadButton, Scene } from '@codexo/exojs';

// #region guide:capability-probe
const controlsFor = (pad: Gamepad): string[] => {
  const controls: string[] = [];

  if (pad.hasChannel(GamepadAxis.RightStickX)) {
    controls.push('Aim with the right stick');
  }

  if (pad.hasChannel(GamepadButton.Paddle1)) {
    controls.push('Dash with paddle 1');
  }

  return controls;
};
// #endregion guide:capability-probe

class VibrationScene extends Scene {
  // #region guide:vibration
  private onImpact(): void {
    const pad = this.inputs.getGamepad(0);

    if (pad.canVibrate) {
      void pad.vibrate({ duration: 200, weakMagnitude: 0.5, strongMagnitude: 0.8 });
    }
  }

  override destroy(): void {
    this.inputs.getGamepad(0).stopVibration();
  }
  // #endregion guide:vibration
}

class HotplugScene extends Scene {
  private _activePad: Gamepad | null = null;

  // #region guide:hotplug
  override init(): void {
    const input = this.app.input;

    const refresh = (): void => {
      this._activePad = input.firstConnectedGamepad;
    };

    refresh();
    input.onGamepadConnected.add(refresh);
    input.onGamepadDisconnected.add(refresh);
    this.track({
      destroy: () => {
        input.onGamepadConnected.remove(refresh);
        input.onGamepadDisconnected.remove(refresh);
      },
    });
  }
  // #endregion guide:hotplug
}

export { controlsFor, HotplugScene, VibrationScene };
