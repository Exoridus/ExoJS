<p align="center">
  <a href="https://exoridus.github.io/ExoJS/next/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Exoridus/ExoJS/main/site/public/brand/wordmark-ExoJS.svg">
      <img src="https://raw.githubusercontent.com/Exoridus/ExoJS/main/site/public/brand/wordmark-ExoJS-mono.svg" alt="ExoJS" width="284">
    </picture>
  </a>
</p>

<div align="center">

[![npm version](https://img.shields.io/npm/v/%40codexo%2Fexojs?style=for-the-badge&logo=npm&label=npm&color=44cc11)](https://www.npmjs.com/package/@codexo/exojs) [![CI on next](https://img.shields.io/github/actions/workflow/status/Exoridus/ExoJS/ci.yml?branch=next&style=for-the-badge&logo=githubactions&logoColor=fff&label=CI)](https://github.com/Exoridus/ExoJS/actions/workflows/ci.yml?query=branch%3Anext) [![Coverage on next](https://img.shields.io/codecov/c/github/Exoridus/ExoJS/next?style=for-the-badge&logo=codecov&logoColor=fff&label=Coverage)](https://app.codecov.io/gh/Exoridus/ExoJS/tree/next)

</div>

<picture>
  <img align="right" width="132" src="https://raw.githubusercontent.com/Exoridus/ExoJS/main/site/public/brand/companion-hero.webp" alt="The ExoJS companion robot waving">
</picture>

**Create games and interactive experiences in 2D and 3D with TypeScript.**

ExoJS brings rendering, animation, input, audio and UI together in a unified scene model, powered by WebGPU and WebGL2. Use it for standalone games or interactive worlds embedded in web applications.

[Next Playground](https://exoridus.github.io/ExoJS/next/playground/) · [Guide](https://exoridus.github.io/ExoJS/next/guide/) · [API](https://exoridus.github.io/ExoJS/next/api/) · [Releases](https://github.com/Exoridus/ExoJS/releases)

## Explore playable examples

<div role="presentation"><li type="none" role="presentation"><summary align="center" role="presentation">
<h4><a href="https://raw.githubusercontent.com/Exoridus/ExoJS/main/.github/readme/portal-siege.webp"><img width="260" alt="Portal Siege" src="https://raw.githubusercontent.com/Exoridus/ExoJS/main/.github/readme/portal-siege.webp"></a><br><a href="https://exoridus.github.io/ExoJS/next/playground/#/current/vfx/arcane-portal">Portal Siege</a></h4>&ensp;<wbr>
<h4><a href="https://raw.githubusercontent.com/Exoridus/ExoJS/main/.github/readme/lantern-vale.webp"><img width="260" alt="Lantern Vale" src="https://raw.githubusercontent.com/Exoridus/ExoJS/main/.github/readme/lantern-vale.webp"></a><br><a href="https://exoridus.github.io/ExoJS/next/playground/#/current/spatial/hd2d-adventure">Lantern Vale</a></h4>&ensp;<wbr>
<h4><a href="https://raw.githubusercontent.com/Exoridus/ExoJS/main/.github/readme/meridian.webp"><img width="260" alt="Meridian" src="https://raw.githubusercontent.com/Exoridus/ExoJS/main/.github/readme/meridian.webp"></a><br><a href="https://exoridus.github.io/ExoJS/next/playground/#/current/spatial/meridian">Meridian</a></h4>
</summary></li></div>

## Your first scene

The white square turns once every four seconds. Change `90` to `45` to halve its speed.

[Try it in the Playground](https://exoridus.github.io/ExoJS/next/playground/#/current/getting-started/hello-world) with a sprite that spins at the same speed. To see the square, replace the example with the code below and select **Run**. No installation required.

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

The [first scene guide](https://exoridus.github.io/ExoJS/next/guide/getting-started/your-first-scene/) explains what runs once and what runs each frame.

## Create a local project

With Node.js 24 or newer, use the official `minimal` starter to run the same scene locally. The npm commands below use the [Stable release](https://exoridus.github.io/ExoJS/).

```sh
npm create exo-app@latest my-game -- --template minimal
cd my-game
npm install
npm run dev
```

Open the URL Vite prints. Edit `src/scenes/MainScene.ts` to change the animation. The [setup guide](https://exoridus.github.io/ExoJS/next/guide/getting-started/setup/) covers the other templates.

### Add ExoJS to an existing project

```sh
npm install --save-exact @codexo/exojs
```

If your TypeScript project supports ES modules and top-level `await`, replace `src/main.ts` with the [example above](#your-first-scene). Call `await app.destroy()` when your framework unmounts the canvas.

## Explore the engine

Import `Application` and `Scene` from `@codexo/exojs`. These subpaths follow [Next](https://exoridus.github.io/ExoJS/next/guide/) (v0.24 in development). For published packages, follow the [Stable guide](https://exoridus.github.io/ExoJS/guide/).

- **Draw a world.** Use [sprites](https://exoridus.github.io/ExoJS/next/guide/rendering/sprites/) from `/rendering` or [cameras and meshes](https://exoridus.github.io/ExoJS/next/guide/rendering/native-spatial/) from `/rendering/3d`. Add [lighting](https://exoridus.github.io/ExoJS/next/guide/effects/lighting/) and [particles](https://exoridus.github.io/ExoJS/next/guide/effects/particles/).
- **Move a character.** Map [input actions](https://exoridus.github.io/ExoJS/next/guide/input/keyboard-and-actions/) with `/input`, check [collisions](https://exoridus.github.io/ExoJS/next/guide/physics/physics-basics/) with `/physics/2d` or find a [path through a grid](https://exoridus.github.io/ExoJS/next/guide/pathfinding/grid-pathfinding/) with `/navigation`.
- **Connect your tools.** Import [Aseprite](https://exoridus.github.io/ExoJS/next/guide/assets/aseprite/) from `/aseprite`, [LDtk](https://exoridus.github.io/ExoJS/next/guide/assets/ldtk/) from `/ldtk` and [Tiled](https://exoridus.github.io/ExoJS/next/guide/assets/tiled-maps/) from `/tiled`. For TMX maps or maps with TSX tilesets, use `/tiled/xml`. Install the [React binding](https://exoridus.github.io/ExoJS/next/guide/integrations/react/) separately.

The [Core manifest](https://github.com/Exoridus/ExoJS/blob/next/package.json) lists all entry points.

Before 1.0, minor releases can change public APIs. Pin exact versions, match the React binding to the Core release line and check the [release notes](https://github.com/Exoridus/ExoJS/releases) before upgrading.

## Ship and contribute

The [latest Stable ZIP](https://github.com/Exoridus/ExoJS/releases/latest/download/exojs-full.zip) includes the runtime, examples and documentation. See [Deployment](https://exoridus.github.io/ExoJS/next/guide/shipping/deployment/) for static hosting and module scripts.

To work on ExoJS itself, use Node.js 24 and the pnpm version pinned in `package.json`.

```sh
pnpm bootstrap:dev
pnpm doctor
```

[Contributing](https://github.com/Exoridus/ExoJS/blob/next/CONTRIBUTING.md) · [Benchmarks](https://exoridus.github.io/ExoJS/next/benchmarks/) · [Report an issue](https://github.com/Exoridus/ExoJS/issues) · [MIT license](https://github.com/Exoridus/ExoJS/blob/main/LICENSE) © Codexo
