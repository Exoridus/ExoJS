# create-exo-app

Use Node.js 24 or newer to start a Vite and TypeScript project. The command writes the project files. Run the install and development server from the new directory.

```sh
npm create exo-app@latest my-game -- --template minimal
cd my-game
npm install
npm run dev
```

Open the URL Vite prints. A white square should rotate on blue. Change `90` in `src/scenes/MainScene.ts` to adjust its speed.

Omit `--template` to choose interactively. The generated project belongs to you: edit its source, commit its lockfile, and keep compatible ExoJS package versions pinned.

## Engine version

The generator writes a `major.minor.x` range for Core and its matching adapters. To reproduce a project, pin the scaffolder version and commit the generated project's lockfile. `@latest` selects the published line, which can differ from `next`.

Only ExoJS packages move together. Vite, TypeScript and the rest of the build toolchain keep ordinary semver ranges in the template and are not tied to the engine's release line.

## Templates

| Template         | Starting point                                                                  |
| ---------------- | ------------------------------------------------------------------------------- |
| `minimal`        | One visible animated object in one scene.                                       |
| `game-starter`   | Keyboard-controlled gameplay and a game-over scene.                             |
| `platformer`     | Side-scrolling physics, camera follow, and jump handling.                       |
| `top-down`       | A Tiled map whose walls and door drive collision and click-to-move pathfinding. |
| `ui-app`         | A settings interface built from Core UI widgets.                                |
| `audio-reactive` | Shapes driven by live audio analysis.                                           |

Availability follows the scaffolder version you run. The repository's `next` branch can contain a template that is not yet in an older npm release. A specialized template includes more systems; it is not a prerequisite for using the engine.

After `minimal`, try [sprite animation](https://exoridus.github.io/ExoJS/guide/rendering/animation/) or learn when to [load and release scene assets](https://exoridus.github.io/ExoJS/guide/assets/loading-and-resources/).

## Locate the application code

`src/main.ts` creates the application, registers scene classes, mounts the canvas, and awaits startup. Scene behavior lives in `src/scenes/`. Files under `public/assets/` are served unchanged; `public/` is not part of their request URL.

```sh
npm run build
npm run preview
```

The build writes the static application to `dist/`. Preview checks that output locally; verify the actual hosted output as well, especially loader base paths and optional browser capabilities.

## Documentation

[Setup and project layout](https://exoridus.github.io/ExoJS/guide/getting-started/setup/) · [Your first scene](https://exoridus.github.io/ExoJS/guide/getting-started/your-first-scene/) · [Build and deploy](https://exoridus.github.io/ExoJS/guide/shipping/deployment/)

## License

MIT
