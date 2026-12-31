# create-exo-app

Create an ExoJS application with Vite and TypeScript. With Node.js 24 or newer, start with the `minimal` template to run a spinning square.

```sh
npm create exo-app@latest my-game -- --template minimal
cd my-game
npm install
npm run dev
```

Open the URL Vite prints. A white square should rotate on blue. Change `90` in `src/scenes/MainScene.ts` to adjust its speed.

Omit `--template` to choose interactively. The generated project belongs to you: edit its source, commit its lockfile, and keep compatible ExoJS package versions pinned.

## Engine version

The generator writes a `major.minor.x` range for `@codexo/exojs`. To reproduce a project, pin the scaffolder version and commit the generated project's lockfile. `@latest` selects the published line, which can differ from `next`.

Core, the React binding and the starter share a release line. Vite, TypeScript and the build tools have their own version ranges.

## Templates

| Template         | Starting point                                                                  |
| ---------------- | ------------------------------------------------------------------------------- |
| `minimal`        | One visible animated object in one scene.                                       |
| `game-starter`   | Keyboard-controlled gameplay and a game-over scene.                             |
| `platformer`     | Side-scrolling physics, camera follow, and jump handling.                       |
| `top-down`       | A Tiled map whose walls and door drive collision and click-to-move pathfinding. |
| `ui-app`         | A settings interface built from Core UI widgets.                                |
| `audio-reactive` | Shapes driven by live audio analysis.                                           |

Available templates depend on the starter version.

After `minimal`, try [sprite animation](https://exoridus.github.io/ExoJS/next/guide/rendering/animation/) or learn when to [load and release scene assets](https://exoridus.github.io/ExoJS/next/guide/assets/loading-and-resources/).

## Locate the application code

`src/main.ts` creates the application, registers scene classes, mounts the canvas, and awaits startup. Scene behavior lives in `src/scenes/`. Files under `public/assets/` are served unchanged; `public/` is not part of their request URL.

```sh
npm run build
npm run preview
```

The build writes the static application to `dist/`. Preview checks that output locally; verify the actual hosted output as well, especially loader base paths and optional browser capabilities.

## Documentation

[Setup and project layout](https://exoridus.github.io/ExoJS/next/guide/getting-started/setup/) · [Your first scene](https://exoridus.github.io/ExoJS/next/guide/getting-started/your-first-scene/) · [Build and deploy](https://exoridus.github.io/ExoJS/next/guide/shipping/deployment/)

## License

MIT
