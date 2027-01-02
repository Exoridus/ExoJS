import { Application, Color, FixedResolutionCanvasSizing, Scene } from '@codexo/exojs';
import { type Gamepad, GamepadAxis, GamepadButton } from '@codexo/exojs/input';
import { Graphics, type RenderingContext, Text } from '@codexo/exojs/rendering';

const AXES = [
  { name: 'Left X', channel: GamepadAxis.LeftStickX },
  { name: 'Left Y', channel: GamepadAxis.LeftStickY },
  { name: 'Right X', channel: GamepadAxis.RightStickX },
  { name: 'Right Y', channel: GamepadAxis.RightStickY },
];

const BUTTONS = [
  { name: 'South', channel: GamepadButton.South },
  { name: 'East', channel: GamepadButton.East },
  { name: 'West', channel: GamepadButton.West },
  { name: 'North', channel: GamepadButton.North },
  { name: 'Left shoulder', channel: GamepadButton.LeftShoulder },
  { name: 'Right shoulder', channel: GamepadButton.RightShoulder },
  { name: 'Left trigger', channel: GamepadButton.LeftTrigger },
  { name: 'Right trigger', channel: GamepadButton.RightTrigger },
  { name: 'Start', channel: GamepadButton.Start },
  { name: 'Select', channel: GamepadButton.Select },
];

class GamepadScene extends Scene {
  private pad!: Gamepad;
  private axes: Array<{ name: string; binding: ReturnType<Gamepad['onActive']> }> = [];
  private buttons: Array<{ name: string; binding: ReturnType<Gamepad['onActive']> }> = [];
  private status!: Text;
  private graphics = new Graphics();

  override init(): void {
    this.pad = this.app.input.getGamepad(0);
    this.axes = AXES.map(({ name, channel }) => ({ name, binding: this.pad.onActive(channel) }));
    this.buttons = BUTTONS.map(({ name, channel }) => ({ name, binding: this.pad.onActive(channel) }));
    this.status = new Text('', { fillColor: Color.white, fontSize: 36, align: 'center' }).setAnchor(0.5).setPosition(640, 645);
  }

  override update(): void {
    const pressed = this.buttons.filter(button => button.binding.value > 0).map(button => button.name);
    this.status.text = this.pad.connected
      ? pressed.join(' + ').slice(0, 50) || 'Move either stick or press a button'
      : 'Connect a controller and press a button';
  }

  override draw(context: RenderingContext): void {
    const pad = this.graphics;
    pad.clear();
    pad.fillColor = new Color(61, 79, 104);
    pad.drawRoundedRectangle(230, 150, 820, 310, 128);

    for (const x of [360, 920]) {
      pad.drawCircle(x, 456, 137);
      pad.drawCircle(x, 291, 137);
    }

    const dark = new Color(15, 26, 44);
    pad.fillColor = dark;
    pad.drawRectangle(328, 212, 64, 200);
    pad.drawRectangle(260, 280, 200, 64);
    const points = [
      [920, 384],
      [992, 312],
      [848, 312],
      [920, 240],
      [360, 137],
      [920, 137],
      [360, 68],
      [920, 68],
      [702, 293],
      [578, 293],
    ];

    for (const [i, button] of this.buttons.entries()) {
      const [x, y] = points[i];
      pad.fillColor = button.binding.value > 0 ? new Color(255, 199, 89) : new Color(143, 174, 203);

      if (i >= 4 && i < 8) {
        pad.drawRoundedRectangle(x - 80, y - 24, 160, 48, 18);
      } else {
        pad.drawCircle(x, y, i < 4 ? 30 : 20);
      }
    }

    for (const [i, x] of [508, 772].entries()) {
      pad.fillColor = dark;
      pad.drawCircle(x, 425, 81);
      pad.fillColor = new Color(102, 215, 224);
      pad.drawCircle(x + this.axes[2 * i].binding.value * 44, 425 + this.axes[2 * i + 1].binding.value * 44, 36);
    }

    context.render(pad);
    context.render(this.status);
  }

  override destroy(): void {
    for (const entry of [...this.axes, ...this.buttons]) {
      entry.binding.unbind();
    }

    this.status?.destroy();
    this.graphics.destroy();
    super.destroy();
  }
}

const app = new Application({
  scenes: { GamepadScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: new Color(12, 18, 28),
});

await app.start(GamepadScene);
