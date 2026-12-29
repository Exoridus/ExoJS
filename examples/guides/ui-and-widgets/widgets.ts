import { Color, Scene } from '@codexo/exojs';
import { GamepadButton, Keyboard } from '@codexo/exojs/input';
import {
  Button,
  Checkbox,
  DockContainer,
  Dropdown,
  Label,
  Panel,
  ProgressBar,
  ScrollContainer,
  Slider,
  Stack,
  TextArea,
  TextInput,
  Toggle,
  Tooltip,
  UIRoot,
} from '@codexo/exojs/ui';

// #region guide:anchoring
class HudScene extends Scene {
  override init(): void {
    const score = new Label('Score: 0', { fontSize: 24 });
    score.anchorIn(this.ui, 'top-left', 24, 20); // top-left, 24x20 px margin
    this.ui.addChild(score);

    const health = new ProgressBar({ width: 240, height: 14, value: 1 });
    health.anchorIn(this.ui, 'bottom-right', -24, -24); // 24 px from the bottom-right
    this.ui.addChild(health);
  }
}
// #endregion guide:anchoring

// #region guide:stack
class MenuScene extends Scene {
  override init(): void {
    const menu = new Stack({ direction: 'column', spacing: 10, padding: 14 });
    menu.addItem(new Button({ label: 'Resume' }));
    menu.addItem(new Button({ label: 'Restart' }));
    menu.addItem(new Button({ label: 'Quit' }));

    const panel = new Panel();
    panel.setSize(menu.uiWidth, menu.uiHeight);
    panel.addChild(menu);
    panel.anchorIn(this.ui, 'center');
    this.ui.addChild(panel);
  }
}
// #endregion guide:stack

// #region guide:dock
class DockedHudScene extends Scene {
  override init(): void {
    const hud = new DockContainer({ width: this.ui.screenWidth, height: this.ui.screenHeight });

    const topBar = new Stack({ direction: 'row', spacing: 12, padding: 8, align: 'center' });
    topBar.addChild(new Label('Score: 0', { fontSize: 20 }), new ProgressBar({ width: 180, height: 12, value: 1 }));

    const sidebar = new Stack({ direction: 'column', spacing: 8, padding: 8 });
    sidebar.setSize(200, 0);
    sidebar.addChild(new Button({ label: 'Map' }), new Button({ label: 'Quests' }));

    hud.dock(topBar, 'top');
    hud.dock(sidebar, 'right');
    hud.dock(new Panel(), 'center');

    this.ui.addChild(hud);
    this.ui.onResize.add((width, height) => hud.setSize(width, height));
  }
}
// #endregion guide:dock

// #region guide:scrolling
class InventoryScene extends Scene {
  override init(): void {
    const scroll = new ScrollContainer({
      width: 280,
      height: 320,
      direction: 'vertical',
      background: new Color(20, 24, 32, 0.9),
      scrollbars: 'auto',
    });
    scroll.anchorIn(this.ui, 'center');

    for (let i = 0; i < 20; i++) {
      const item = new Label(`Item ${i}`, { fontSize: 16 });
      item.setPosition(12, i * 28);
      scroll.content.addChild(item);
    }

    this.ui.addChild(scroll);
  }
}
// #endregion guide:scrolling

// #region guide:focus
class FormScene extends Scene {
  override init(): void {
    const field = new Button({ label: 'Name' });
    field.focusable = true;
    field.tabIndex = 1; // lower values are visited first
    field.onFocus.add(() => {
      /* highlight */
    });
    field.onKeyDown.add(event => {
      if (event.channel === Keyboard.Enter) {
        /* submit */
      }
    });

    this.ui.addChild(field);
  }
}
// #endregion guide:focus

// #region guide:ui-scale
class SettingsScene extends Scene {
  override init(): void {
    // Snap the factor so nine-slice corners resample predictably.
    this.ui.uiScaleStep = 0.25;

    // A user-facing "UI scale" setting.
    this.ui.uiScale = 1.5;

    // Or start from how large a 24-pixel control ends up physically, and grow
    // the layer until it reaches a 9mm touch target.
    this.ui.uiScale = UIRoot.scaleForTouchTarget(24, 9);

    const quit = new Button({ label: 'Quit', width: 160, height: 44 });
    // Anchoring works against the scaled box, so this stays in the corner.
    quit.anchorIn(this.ui, 'bottom-right', -24, -24);
    this.ui.addChild(quit);
  }
}
// #endregion guide:ui-scale

// #region guide:tooltip
class ShopScene extends Scene {
  private tooltip!: Tooltip;

  override init(): void {
    const upgrade = new Button({ label: 'Upgrade', width: 160, height: 44 });
    upgrade.interactive = true;
    upgrade.anchorIn(this.ui, 'top-left', 24, 20);
    this.ui.addChild(upgrade);

    this.tooltip = new Tooltip(upgrade, { text: 'Costs 50 gold', delay: 0.3 });
  }
}
// #endregion guide:tooltip

// #region guide:controls
class OptionsScene extends Scene {
  override init(): void {
    const options = new Stack({ direction: 'column', spacing: 12, padding: 16 });

    const fullscreen = new Checkbox({ label: 'Fullscreen' });
    fullscreen.onChange.add(checked => console.log('fullscreen', checked));

    const vsync = new Toggle({ label: 'V-Sync', checked: true });

    const volume = new Slider({ width: 240, min: 0, max: 1, value: 0.8, step: 0.05 });
    volume.onChange.add(value => console.log('volume', value));

    const quality = new Dropdown({
      width: 240,
      items: [
        { label: 'Low', value: 'low' },
        { label: 'Medium', value: 'medium' },
        { label: 'High', value: 'high' },
      ],
      selectedIndex: 1,
    });
    quality.onChange.add(value => console.log('quality', value));

    options.addChild(fullscreen).addChild(vsync).addChild(volume).addChild(quality);
    options.anchorIn(this.ui, 'center');
    this.ui.addChild(options);
  }
}
// #endregion guide:controls

// #region guide:text-input
class LoginScene extends Scene {
  override init(): void {
    const form = new Stack({ direction: 'column', spacing: 12, padding: 16 });

    const name = new TextInput({
      width: 260,
      placeholder: 'Player name',
      maxLength: 24,
      enterKeyHint: 'next',
    });

    const password = new TextInput({
      width: 260,
      placeholder: 'Password',
      maskChar: '•',
      enterKeyHint: 'go',
    });

    // The value the gate sees is the value the edit would produce, so a paste
    // that would break the rule is dropped whole rather than truncated.
    const code = new TextInput({
      width: 260,
      inputMode: 'numeric',
      filter: candidate => /^\d*$/.test(candidate),
    });

    const notes = new TextArea({
      width: 260,
      height: 120,
      placeholder: 'Notes',
      maxLength: 500,
    });

    notes.onChange.add(value => console.log(value.split('\n').length, 'lines'));

    name.onSubmit.add(() => password.focus());
    password.onSubmit.add(value => console.log('sign in', name.value, value.length));
    code.onChange.add(value => console.log('code', value));

    form.addChild(name).addChild(password).addChild(code).addChild(notes);
    form.anchorIn(this.ui, 'center');
    this.ui.addChild(form);
  }
}
// #endregion guide:text-input

// #region guide:focus-navigation
class GamepadMenuScene extends Scene {
  override init(): void {
    const interaction = this.app.interaction;

    // The default: the arrow keys and a D-pad walk the UI layer, and the game
    // keeps the arrow keys for everything else.
    interaction.focusNavigation = 'ui';

    // Enter the menu with something already focused, so the first D-pad press
    // moves rather than picks a starting point.
    const first = new Button({ label: 'Continue', width: 200, height: 44 });
    this.ui.addChild(first);
    interaction.focus(first);

    // Any other trigger can navigate too - a shoulder button, a stick tilt.
    this.app.input.onAnyGamepadButtonDown.add((_pad, button) => {
      if (button.channel === GamepadButton.RightShoulder) {
        interaction.focusInDirection('down');
      }
    });
  }
}
// #endregion guide:focus-navigation

export {
  DockedHudScene,
  FormScene,
  GamepadMenuScene,
  HudScene,
  InventoryScene,
  LoginScene,
  MenuScene,
  OptionsScene,
  SettingsScene,
  ShopScene,
};
