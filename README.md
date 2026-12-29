<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Exoridus/ExoJS/2c0fe79405e2d435dbb037e88f1d9ec00c8a36fe/site/public/brand/wordmark-ExoJS.svg">
    <img src="https://raw.githubusercontent.com/Exoridus/ExoJS/2c0fe79405e2d435dbb037e88f1d9ec00c8a36fe/site/public/brand/wordmark-ExoJS-mono.svg" alt="ExoJS" width="180">
  </picture>
  <img src="https://raw.githubusercontent.com/Exoridus/ExoJS/2c0fe79405e2d435dbb037e88f1d9ec00c8a36fe/site/public/brand/companion-hero.webp" alt="The ExoJS companion waving" width="64" height="64">
</p>

<p align="center">
  <strong>Build 2D and 3D games and interactive applications in TypeScript.</strong><br>
  <a href="https://exoridus.github.io/ExoJS/playground/">Playground</a> · <a href="https://exoridus.github.io/ExoJS/guide/">Guides</a> · <a href="https://exoridus.github.io/ExoJS/api/">API</a> · <a href="https://github.com/Exoridus/ExoJS/releases">Releases</a>
</p>

ExoJS runs in the browser on WebGPU or WebGL2. A scene can draw a tile map, put a sprite in a 3D world or layer a settings screen over both. Keep your game loop, input and assets in the scene while the rest of the page stays in your web framework.

## Run your first scene

With Node.js 24 or newer, create a Vite project from the published starter.

```sh
npm create exo-app@latest my-game -- --template minimal
cd my-game
npm install
npm run dev
```

Open the URL Vite prints. The white square turns once every four seconds. Change `90` to `45` in `src/scenes/MainScene.ts` to halve its speed. The [setup guide](https://exoridus.github.io/ExoJS/guide/getting-started/setup/) covers the other starters.

## Try three scenes

These examples open in the Next Playground with their matching runtime and source.

<p>
  <a href="https://exoridus.github.io/ExoJS/next/playground/examples/geometry-graphics/graphics-quality-lab/"><img src="https://raw.githubusercontent.com/Exoridus/ExoJS/2c0fe79405e2d435dbb037e88f1d9ec00c8a36fe/site/public/home/examples/graphics-quality-lab.webp" width="32%" alt="A compass drawn as vectors and magnified pixels"></a>
  <a href="https://exoridus.github.io/ExoJS/next/playground/examples/spatial/hd2d-adventure/"><img src="https://raw.githubusercontent.com/Exoridus/ExoJS/2c0fe79405e2d435dbb037e88f1d9ec00c8a36fe/site/public/home/examples/hd2d-adventure.webp" width="32%" alt="A lit village with a stone bridge across a river"></a>
  <a href="https://exoridus.github.io/ExoJS/next/playground/examples/spatial/ragdoll-lab/"><img src="https://raw.githubusercontent.com/Exoridus/ExoJS/2c0fe79405e2d435dbb037e88f1d9ec00c8a36fe/site/public/home/examples/ragdoll-lab.webp" width="32%" alt="Two jointed robots in a physics test room"></a>
</p>

- **[2D · Vector graphics](https://exoridus.github.io/ExoJS/next/playground/examples/geometry-graphics/graphics-quality-lab/)** — Press Space to compare the same compass drawn live and enlarged from a texture.
- **[2.5D · Village walk](https://exoridus.github.io/ExoJS/next/playground/examples/spatial/hd2d-adventure/)** — Use the arrow keys to walk a pixel character between houses in a lit 3D village.
- **[3D · Ragdoll lab](https://exoridus.github.io/ExoJS/next/playground/examples/spatial/ragdoll-lab/)** — Drag and throw either robot. Compare the passive joints with the powered ones.

## Add ExoJS to a web project

Run `npm install --save-exact @codexo/exojs` in a TypeScript project with ES modules and top-level `await`. The example replaces `src/main.ts` and needs no external files.

**Check your version.** The imports below use the 0.23 layout. On 0.22, include `Graphics` in the first import and omit the second. For other releases, follow the [Guide for your version](https://exoridus.github.io/ExoJS/guide/getting-started/your-first-scene/).

```ts
import { Application, Color, Scene, type Seconds } from '@codexo/exojs';
import { Graphics } from '@codexo/exojs/rendering';

class MainScene extends Scene {
  private readonly box = new Graphics();

  override init(): void {
    this.box.fillColor = Color.white;
    this.box.drawRectangle(-40, -40, 80, 80);
    this.box.setPosition(this.app.width / 2, this.app.height / 2);
    this.root.addChild(this.box);
  }

  override update(delta: Seconds): void {
    this.box.rotate(90 * delta);
  }
}

const app = new Application({
  scenes: { MainScene },
  canvas: { width: 800, height: 600, mount: 'body' },
  clearColor: new Color(0x6495ed),
});

await app.start(MainScene);
```

[Your first scene](https://exoridus.github.io/ExoJS/guide/getting-started/your-first-scene/) explains what runs once and what runs each frame. A scene owns its [loader scope](https://exoridus.github.io/ExoJS/guide/assets/loading-and-resources/) and [systems](https://exoridus.github.io/ExoJS/guide/runtime/scenes-and-lifecycle/). If a page mounts the application temporarily, call `await app.destroy()` when it leaves.

## Choose a starting point

Core 0.23 includes the runtime modules in one install. Use named imports from `@codexo/exojs` for application and scene types, then choose a subpath for the work at hand.

- **Draw a world.** Start with [sprites](https://exoridus.github.io/ExoJS/guide/rendering/sprites/) from `/rendering` or a [camera and meshes](https://exoridus.github.io/ExoJS/guide/rendering/native-spatial/) from `/spatial`. Add a [character rig](https://exoridus.github.io/ExoJS/next/guide/rendering/character-rigs/) or [lighting](https://exoridus.github.io/ExoJS/guide/effects/lighting/).
- **Make it move.** Use `/input` for [actions](https://exoridus.github.io/ExoJS/guide/input/keyboard-and-actions/), `/physics/2d` for [collisions](https://exoridus.github.io/ExoJS/guide/physics/physics-basics/) and `/navigation/2d` for [routes](https://exoridus.github.io/ExoJS/guide/pathfinding/grid-pathfinding/). Spatial worlds have separate `/physics/3d` and `/navigation/3d` entries.
- **Build a tool.** Combine [widgets](https://exoridus.github.io/ExoJS/guide/runtime/ui-and-widgets/) from `/ui`, [musical timelines](https://exoridus.github.io/ExoJS/guide/audio/audio-composition/) from `/audio/music` and [particles](https://exoridus.github.io/ExoJS/guide/effects/particles/) from `/vfx`.

Install adapters separately for [Aseprite](https://exoridus.github.io/ExoJS/guide/assets/aseprite/), [Tiled](https://exoridus.github.io/ExoJS/guide/assets/tiled-maps/), [LDtk](https://exoridus.github.io/ExoJS/guide/assets/ldtk/) or [React](https://exoridus.github.io/ExoJS/guide/integrations/react/). Use the [build plugins](https://www.npmjs.com/package/@codexo/exojs-build) for typed shaders and workers, the [CLI](https://www.npmjs.com/package/@codexo/exojs-cli) for project checks and the [ESLint plugin](https://www.npmjs.com/package/@codexo/eslint-plugin-exojs) for lifecycle mistakes. See the [Core manifest](https://github.com/Exoridus/ExoJS/blob/next/package.json) for all development entry points.

## Ship and contribute

Before 1.0, minor releases can change public APIs. Match adapter and Core release lines. Use [Stable](https://exoridus.github.io/ExoJS/) for the published packages and [Next](https://exoridus.github.io/ExoJS/next/) for development builds. Check the [release notes](https://github.com/Exoridus/ExoJS/releases) before upgrading.

[Deploy a build](https://exoridus.github.io/ExoJS/guide/shipping/deployment/) · [Read benchmark results](https://exoridus.github.io/ExoJS/benchmarks/) · [Report an issue](https://github.com/Exoridus/ExoJS/issues) · [Contribute](https://github.com/Exoridus/ExoJS/blob/next/CONTRIBUTING.md) · [MIT license](https://github.com/Exoridus/ExoJS/blob/main/LICENSE) © Codexo
