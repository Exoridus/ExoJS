# @codexo/exojs-react

Mount an [ExoJS](https://exoridus.github.io/ExoJS/) application in React 18 or 19, control the active scene and render React overlays above the canvas. The binding creates an application on mount and destroys it on unmount. Match the minor versions of the binding and Core.

## Install

```sh
npm install --save-exact @codexo/exojs @codexo/exojs-react
```

Use an existing React 18 or 19 project. React is required and `react-dom` is an optional peer used by browser hosts. Keep React's JSX transform for these components. See the [React guide](https://exoridus.github.io/ExoJS/next/guide/integrations/react/) for mixed JSX projects.

Choose `<ExoCanvas>` for React overlays and scene selection, or `useExoApplication` if you already render your own canvas. Both handle the application lifetime.

## Switch scenes with React

Render `<Game />` from a React component. Switch between a blue circle and an amber square with the two buttons. Each engine scene is registered once in `options.scenes`. The React `<SceneDeclaration>` components give them names.

```tsx
import { Color, FadeSceneTransition, FixedResolutionCanvasSizing, Scene as EngineScene, Time } from '@codexo/exojs';
import { Graphics } from '@codexo/exojs/rendering';
import { ExoCanvas, SceneDeclaration, Scenes } from '@codexo/exojs-react';
import { useState } from 'react';

class TitleScene extends EngineScene {
  override init(): void {
    const badge = new Graphics();

    badge.fillColor = new Color(0x3d7d9e);
    badge.drawCircle(640, 360, 100);
    this.addChild(badge);
  }
}

class GameScene extends EngineScene {
  override init(): void {
    const badge = new Graphics();

    badge.fillColor = new Color(0xffba60);
    badge.drawRectangle(540, 260, 200, 200);
    this.addChild(badge);
  }
}

const options = {
  scenes: { TitleScene, GameScene },
  canvas: { width: 1280, height: 720, sizing: new FixedResolutionCanvasSizing() },
  clearColor: Color.black,
};
const transition = new FadeSceneTransition({ duration: Time.seconds(0.3) });

export function Game() {
  const [active, setActive] = useState('title');

  return (
    <ExoCanvas options={options} style={{ width: '100%', height: 480 }} onError={console.error}>
      <Scenes active={active} transition={transition}>
        <SceneDeclaration name="title" component={TitleScene} />
        <SceneDeclaration name="game" component={GameScene} />
      </Scenes>
      <nav aria-label="Game screens" style={{ position: 'absolute', top: 8, left: 8 }}>
        <button type="button" onClick={() => setActive('title')}>
          Title
        </button>
        <button type="button" onClick={() => setActive('game')}>
          Play
        </button>
      </nav>
    </ExoCanvas>
  );
}
```

The first activation starts the engine; the transition applies to subsequent scene switches. Scene-load failures reach `onError`. For a production application, replace the console handler with the error presentation your interface needs.

Layout props (`style`, `className`, and other div attributes) apply to the **wrapper**. Give it a non-zero size and let the `FixedResolutionCanvasSizing` policy fit the logical canvas inside it. Use `canvasProps` for canvas attributes, but do not override the dimensions or styles owned by a sizing policy.

### Headless hook: your own canvas

The hook owns the application and its teardown, but does not choose a scene. Reuse the `GameScene` class above in place of the wrapper example. Start the scene in `onReady`.

```tsx
import { useExoApplication } from '@codexo/exojs-react';

const options = { scenes: { GameScene }, canvas: { width: 800, height: 600 } };

export function Game() {
  const { canvasRef } = useExoApplication(
    options,
    app => {
      void app.start(GameScene).catch(console.error);
    },
    console.error,
  );
  return <canvas ref={canvasRef} className="game-canvas" />;
}
```

These are alternative hosting patterns, not two components to mount for one application. Use `<ExoCanvas>` for context and React overlays; use the hook for direct control over the canvas element.

## API

| Export                                            | Kind       | Purpose                                                                                                  |
| ------------------------------------------------- | ---------- | -------------------------------------------------------------------------------------------------------- |
| `ExoCanvas`                                       | component  | Batteries-included canvas host (wrapper div + canvas + context). Accepts `onReady`/`onError`.            |
| `useExoApplication(options?, onReady?, onError?)` | hook       | Headless: owns the `Application`, returns `{ app, canvasRef }`. `onError` mirrors `Application.onError`. |
| `useExoApp()`                                     | hook       | The `Application` from the nearest `<ExoCanvas>`/provider. Throws if absent.                             |
| `useExoContext()`                                 | hook       | Like `useExoApp` but returns `Application \| null` (no throw).                                           |
| `ExoContext`                                      | context    | The underlying context (advanced / testing).                                                             |
| `useScene(SceneClass, deps?)`                     | hook       | Instantiate + activate a single scene; returns it once live. Load failures route to `app.onError`.       |
| `Scenes` / `SceneDeclaration`                     | components | Declarative scene switch over the one-active-scene model. Load failures route to `app.onError`.          |
| `useActiveScene(SceneClass?)`                     | hook       | The active scene from the nearest `<Scenes>`; with `SceneClass`, only an instance of it, else `null`.    |
| `useSignal(signal, getSnapshot)`                  | hook       | Subscribes to an engine `Signal` and re-renders on every dispatch (e.g. `app.onFrame`).                  |

### Reactivity model

The `Application` is created when the canvas attaches and recreated when that element or the render `backend` changes (WebGL2 and WebGPU cannot be hot-swapped). Detaching the canvas destroys the application. Other supported options are applied **live**:

- `canvas.width` / `canvas.height` → `app.resize(...)`
- `clearColor` → `app.clearColor`

Options without a live setter (`canvas.pixelRatio`, `seed`, `extensions`, …) are captured at creation; change the `backend` or remount to apply them.

`canvas.sizing` is captured at creation as well: a sizing policy is an object, so a fresh instance on every render would detach and re-attach the previous one each time. Assign `app.sizing` yourself to switch strategies at runtime.

### Native JSX and reactive node ownership

React TSX and native ExoJS TSX are separate compiler contexts. Keep React's `jsxImportSource` for the host, and place native JSX in a separate file with `/** @jsxImportSource @codexo/exojs */` or a separate TypeScript project. One file cannot choose a runtime by tag name. Native scenes and nodes continue to use this package's existing Application/Scene hosting APIs; there is no second React renderer for engine nodes.

Native reactive bindings belong to their nodes. If a React effect owns a native node or `DestroyScope`, create it inside setup and destroy it in cleanup. A later setup, including React StrictMode's setup/cleanup replay, creates a fresh owner; a destroyed node cannot be reused. Native source changes do not cause React reconciliation automatically. `useSignal` retains its existing `useSyncExternalStore` contract, and model reactions remain independent of native rendering.

## Learn more

- [React integration guide](https://exoridus.github.io/ExoJS/next/guide/integrations/react/)
- [Scene lifetimes and navigation](https://exoridus.github.io/ExoJS/next/guide/runtime/scenes-and-lifecycle/)

## License

MIT © Codexo
