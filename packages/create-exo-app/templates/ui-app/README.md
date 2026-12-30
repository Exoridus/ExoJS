# UI app template

In the generated project, run `npm install` and `npm run dev` with Node.js 24 or newer. Open the URL Vite prints. Resize the browser and tab between controls. Edit `src/scenes/SettingsScene.ts` to change the layout.

## Where things are

`src/scenes/SettingsScene.ts` is the whole app. Widgets live on `scene.ui`, a screen-fixed layer the engine renders above the world without being asked to, and anchor to the screen edges rather than to absolute positions, so the layout survives a resize.

## The pattern worth copying

Nothing reads a value back out of a widget. Each control writes into a draft object on change, `Apply` copies the draft into the applied state, and the summary panel renders from the applied state alone.

That separation is what lets you add a control without touching anything that consumes the settings, and it is what makes `Revert` a two-line method instead of a walk over every widget on screen.

For a smaller form with Button, TextInput, shared validation, keyboard focus and explicit gamepad Confirm, see the [name-form recipe](https://exoridus.github.io/ExoJS/guide/runtime/ui-and-widgets/#a-name-form-with-one-submit-rule). The [font recipe](https://exoridus.github.io/ExoJS/guide/rendering/text/#system-web-and-bitmap-fonts-in-one-scene) compares system, web and bitmap fonts with their supported effects.

## Theming

Every widget resolves its colours from the inherited `UITheme` and its own interaction state. `createUITheme` and `defaultUITheme` come from `@codexo/exojs/ui`. Patch the roles you need and pass the theme down to the widgets.
