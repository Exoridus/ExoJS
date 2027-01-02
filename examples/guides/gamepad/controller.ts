import { Application, Color, Scene } from '@codexo/exojs';
import { GamepadAxis, GamepadButton } from '@codexo/exojs/input';
import { Graphics, Text } from '@codexo/exojs/rendering';

class ControllerScene extends Scene {
  override init(): void {
    const marker = new Graphics().setPosition(320, 180);
    marker.fillColor = Color.white;
    marker.drawCircle(0, 0, 20);
    const caption = new Text('Connect a controller and press a button').setPosition(20, 20);
    this.root.addChild(marker, caption);
    // #region guide:slots
    const pad = this.inputs.getGamepad(0);

    if (pad.connected && pad.info) {
      caption.text = pad.info.name;
    }

    // #endregion guide:slots
    // #region guide:label
    const prompt = (): void => {
      caption.text = `Press ${pad.getLabel('ButtonSouth')} to dim the marker`;
    };

    // #endregion guide:label
    // #region guide:connection
    if (pad.connected) {
      prompt();
    }

    this.track(pad.onConnect.subscribe(prompt));
    this.track(
      pad.onDisconnect.subscribe(() => {
        caption.text = 'Controller disconnected';
        marker.setPosition(320, 180);
      }),
    );
    // #endregion guide:connection
    // #region guide:buttons
    const onTriggerSouth = pad.onTrigger(GamepadButton.South, () => {
      marker.alpha = marker.alpha === 1 ? 0.4 : 1;
    });
    this.track({ destroy: () => onTriggerSouth.unbind() });
    // #endregion guide:buttons
    // #region guide:axes
    const onActiveLeftStickX = pad.onActive(GamepadAxis.LeftStickX, value => {
      marker.x = 320 + 120 * value;
    });
    this.track({ destroy: () => onActiveLeftStickX.unbind() });
    const onActiveLeftStickY = pad.onActive(GamepadAxis.LeftStickY, value => {
      marker.y = 180 + 120 * value;
    });
    this.track({ destroy: () => onActiveLeftStickY.unbind() });
    const onStopLeftStickX = pad.onStop(GamepadAxis.LeftStickX, () => {
      marker.x = 320;
    });
    this.track({ destroy: () => onStopLeftStickX.unbind() });
    const onStopLeftStickY = pad.onStop(GamepadAxis.LeftStickY, () => {
      marker.y = 180;
    });
    this.track({ destroy: () => onStopLeftStickY.unbind() });
    // #endregion guide:axes
  }
}
const app = new Application({
  scenes: { ControllerScene },
  canvas: { mount: document.body, width: 640, height: 360 },
  clearColor: new Color(24, 28, 40),
});
await app.start(ControllerScene);
