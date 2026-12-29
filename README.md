<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Exoridus/ExoJS/main/site/public/brand/wordmark-ExoJS.svg">
  <img src="https://raw.githubusercontent.com/Exoridus/ExoJS/main/site/public/brand/wordmark-ExoJS-mono.svg" alt="ExoJS" width="284" height="88">
</picture>

[![Latest release](https://img.shields.io/github/v/release/Exoridus/ExoJS?style=for-the-badge&label=Latest&logo=github&color=44cc11)](https://github.com/Exoridus/ExoJS/releases/latest)
[![npm version](https://img.shields.io/npm/v/%40codexo%2Fexojs?style=for-the-badge&logo=npm&label=npm&color=44cc11)](https://www.npmjs.com/package/@codexo/exojs)
[![CI on main](https://img.shields.io/github/actions/workflow/status/Exoridus/ExoJS/ci.yml?branch=main&style=for-the-badge&logo=githubactions&logoColor=fff&label=CI)](https://github.com/Exoridus/ExoJS/actions/workflows/ci.yml?query=branch%3Amain)
[![Coverage on main](https://img.shields.io/codecov/c/github/Exoridus/ExoJS/main?style=for-the-badge&logo=codecov&logoColor=fff&label=Coverage)](https://app.codecov.io/gh/Exoridus/ExoJS/tree/main)
[![MIT license](https://img.shields.io/github/license/Exoridus/ExoJS?style=for-the-badge&color=44cc11)](https://github.com/Exoridus/ExoJS/blob/main/LICENSE)

**The TypeScript engine for 2D and 3D games and interactive applications, on WebGPU and WebGL2.**

**[Try the Playground](https://exoridus.github.io/ExoJS/playground/)** · **[Read the Guide](https://exoridus.github.io/ExoJS/guide/)** · **[Browse the API](https://exoridus.github.io/ExoJS/api/)**

[Benchmarks](https://exoridus.github.io/ExoJS/benchmarks/) · [Release notes](https://github.com/Exoridus/ExoJS/releases) · [Download the Full ZIP](https://github.com/Exoridus/ExoJS/releases/latest/download/exojs-full.zip)

</div>

<img src="https://raw.githubusercontent.com/Exoridus/ExoJS/main/site/public/brand/companion-hero.webp" alt="The ExoJS companion, a small waving robot" width="150" align="right">

ExoJS brings scenes, rendering, input, audio, UI, and asset lifetimes into one application model. Build a game, a visualization, or an interactive canvas inside an existing web application. Keep the surrounding page in your web framework; use ExoJS for the canvas.

> **Pre-1.0:** minor releases may change public APIs. Pin exact package versions, keep integrations compatible with the Core release line, and read the release notes before upgrading. `main` tracks the latest release; `next` can contain work that is not yet published on npm. The CI and coverage badges above describe `main`.

## Start a project

```sh
npm create exo-app@latest my-game -- --template minimal
cd my-game
npm install
npm run dev
```

The starter is a Vite + TypeScript project with a visible, animated scene. Choose `minimal`, `game-starter`, `platformer`, `top-down`, `ui-app`, or `audio-reactive`. The [Setup guide](https://exoridus.github.io/ExoJS/guide/getting-started/setup/) explains the templates, project layout, and installation into an existing application.

A scene contains ordinary TypeScript state and renders whatever is attached to its root; override `draw` when it should render something else. This example needs no external assets:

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

Follow [Your first scene](https://exoridus.github.io/ExoJS/guide/getting-started/your-first-scene/) for the walkthrough. Use the [Playground](https://exoridus.github.io/ExoJS/playground/) to experiment and the [API reference](https://exoridus.github.io/ExoJS/api/) to check exact contracts.

## Why ExoJS

| Capability                               | What it means for your project                                                                                                                                 |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **One runtime, explicit lifetimes**      | Scene-scoped assets, input, systems, animation, and audio follow scene teardown. Application-level resources can outlive an individual scene.                  |
| **WebGPU and WebGL2**                    | Choose a backend or use automatic selection. Share the high-level scene API and check capability-specific features on target devices.                          |
| **Rendering beyond sprites**             | Compose text, geometry, masks, filters, render targets, multiple views, and custom materials. Reach for the renderer SDK when the high-level paths do not fit. |
| **Optional gameplay and visual systems** | Add physics, tilemaps, pathfinding, particles, lighting, or editor-format adapters without making them mandatory Core dependencies.                            |
| **TypeScript throughout**                | Typed scene navigation, asset loading, extension contracts, and declarations fit an ordinary editor and build pipeline.                                        |
| **Measured performance**                 | Structural gates and browser benchmark profiles describe specific workloads, with provenance and limitations alongside the results.                            |

ExoJS is a code-first runtime, not a visual game editor. Its benchmarks describe particular workloads, not a guarantee that every application will be faster than one built with another engine.

## Packages

Install `@codexo/exojs` once. Import `Application`, `Scene`, `Component`, `Color` and time primitives from the root. Use named imports from the following domains. Add each optional system explicitly to your application or scene.

| Domain                                                            | Imports under `@codexo/exojs`                                                                                |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Input and host environment                                        | `/input`, `/platform`                                                                                        |
| Vectors, matrices, transforms and geometry in both dimensions     | `/math`                                                                                                      |
| Drawing, textures, widgets and backend integrations               | `/rendering`, `/ui`, `/renderer-sdk`                                                                         |
| Spatial scenes, meshes, LOD, visibility and PBR                   | `/spatial`, `/spatial/pbr`                                                                                   |
| Lights and shadows, including clustered and screen-space lighting | `/lighting/2d`, `/lighting/3d`                                                                               |
| Animation, skeletal rigs and importers                            | `/animation`, `/animation/3d`, `/skeleton`, `/skeleton/spine`, `/skeleton/formats`                           |
| Physics, navigation and maps                                      | `/physics`, `/physics/2d`, `/physics/3d`, `/navigation/2d`, `/navigation/3d`, `/tilemap`, `/tilemap/physics` |
| Loading, manifests, streaming and glTF                            | `/assets`, `/assets/formats`, `/exopack`, `/assets/streaming`, `/gltf`, `/gltf/formats`                      |
| Sound, effects and musical tools                                  | `/audio`, `/audio/dsp`, `/audio/music`, `/audio/formats`                                                     |
| Particles and visual effects                                      | `/vfx`, `/vfx/formats`, `/vfx/lighting`                                                                      |
| Networking and extension contracts                                | `/network`, `/extensions`                                                                                    |
| Debug overlays                                                    | `/debug`, `/debug/physics/2d`, `/debug/physics/3d`                                                           |
| JSX types and compiler entries                                    | `/jsx`, `/jsx-runtime`, `/jsx-dev-runtime`                                                                   |

### Runtime and integrations

| Package                                                                          | Purpose                                                              | Documentation                                                                                  |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| [`@codexo/exojs`](https://www.npmjs.com/package/@codexo/exojs)                   | Application, scenes, composition and shared primitives               | [Guide](https://exoridus.github.io/ExoJS/guide/)                                               |
| `@codexo/exojs/spatial`                                                          | 3D scenes, meshes, materials, LOD and visibility                     | [Guide](https://exoridus.github.io/ExoJS/guide/rendering/native-spatial/)                      |
| `@codexo/exojs/physics/2d`                                                       | 2D rigid bodies, colliders, joints, and queries                      | [README](https://github.com/Exoridus/ExoJS/blob/main/packages/exojs-physics/README.md)         |
| `@codexo/exojs/vfx`                                                              | Particle emitters, CPU simulation, and eligible WebGPU compute paths | [README](https://github.com/Exoridus/ExoJS/blob/main/packages/exojs-particles/README.md)       |
| `@codexo/exojs/tilemap`                                                          | Format-neutral tilemaps, chunk rendering, and world loading          | [README](https://github.com/Exoridus/ExoJS/blob/main/packages/exojs-tilemap/README.md)         |
| [`@codexo/exojs-tiled`](https://www.npmjs.com/package/@codexo/exojs-tiled)       | Tiled JSON maps, tilesets, and authored objects                      | [README](https://github.com/Exoridus/ExoJS/blob/main/packages/exojs-tiled/README.md)           |
| [`@codexo/exojs-ldtk`](https://www.npmjs.com/package/@codexo/exojs-ldtk)         | LDtk worlds, levels, IntGrid data, and level streaming               | [README](https://github.com/Exoridus/ExoJS/blob/main/packages/exojs-ldtk/README.md)            |
| [`@codexo/exojs-aseprite`](https://www.npmjs.com/package/@codexo/exojs-aseprite) | Aseprite sprite sheets and tagged animations                         | [README](https://github.com/Exoridus/ExoJS/blob/main/packages/exojs-aseprite/README.md)        |
| `@codexo/exojs/tilemap/physics`                                                  | Static physics colliders from tilemap geometry                       | [README](https://github.com/Exoridus/ExoJS/blob/main/packages/exojs-tilemap-physics/README.md) |
| `@codexo/exojs/lighting/2d`                                                      | Forward, shadowed lightmap, and radiance-cascade lighting            | [README](https://github.com/Exoridus/ExoJS/blob/main/packages/exojs-lighting/README.md)        |
| `@codexo/exojs/navigation/2d`                                                    | A* search over weighted grids and waypoint graphs                    | [README](https://github.com/Exoridus/ExoJS/blob/main/packages/exojs-pathfinding/README.md)     |
| `@codexo/exojs/skeleton`                                                         | Skeletal and cutout animation, bone sockets, IK and weighted meshes  | [README](https://github.com/Exoridus/ExoJS/blob/main/packages/exojs-skeleton/README.md)        |
| `@codexo/exojs/audio/dsp`                                                        | Audio effects, analysis and worklets                                 | [README](https://github.com/Exoridus/ExoJS/blob/main/packages/exojs-audio-fx/README.md)        |
| [`@codexo/exojs-react`](https://www.npmjs.com/package/@codexo/exojs-react)       | React canvas hosting, declarative scenes, and hooks                  | [README](https://github.com/Exoridus/ExoJS/blob/main/packages/exojs-react/README.md)           |

### Project tooling

| Package                                                                                    | Purpose                                                        | Documentation                                                                                |
| ------------------------------------------------------------------------------------------ | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| [`create-exo-app`](https://www.npmjs.com/package/create-exo-app)                           | Project scaffolding and maintained starters                    | [README](https://github.com/Exoridus/ExoJS/blob/main/packages/create-exo-app/README.md)      |
| [`@codexo/exojs-cli`](https://www.npmjs.com/package/@codexo/exojs-cli)                     | Static serving, project checks, scaffolding, and asset packs   | [README](https://github.com/Exoridus/ExoJS/blob/main/packages/exojs-cli/README.md)           |
| [`@codexo/exojs-build`](https://www.npmjs.com/package/@codexo/exojs-build)                 | Vite/Rollup transforms for shaders, workers, and AudioWorklets | [README](https://github.com/Exoridus/ExoJS/blob/main/packages/exojs-build/README.md)         |
| [`@codexo/eslint-plugin-exojs`](https://www.npmjs.com/package/@codexo/eslint-plugin-exojs) | Lifecycle and engine-specific correctness checks               | [README](https://github.com/Exoridus/ExoJS/blob/main/packages/eslint-plugin-exojs/README.md) |

Use `/physics` for shared body and fracture contracts. Choose `/2d` or `/3d` for independent physics, lighting and navigation implementations. Animation clips and controllers stay in `/animation`, with spatial rig support in `/animation/3d`. For HD-2D, combine display objects from `/rendering` with the scene, camera and geometry from `/spatial`. Both use `/math`.

Use `/assets/formats` for Node-safe format analysis and `/assets/streaming` for resource budgets. Import glTF format registration from `/gltf/formats` and model instantiation from `/gltf`. Pack access stays independent at `/exopack`.

In the Playground, start typing a name such as `StreamingBudg` and accept the suggestion to add its import. Inside an import string, type `@codexo/exojs/` to browse the selected version's entries.

The runtime subpaths need only the Core installation. `@codexo/exojs/debug` provides diagnostics, `/renderer-sdk` serves renderer authors, and `/extensions` is types-only. The old `@codexo/exojs-<module>` names remain compatibility shims on the 0.20 line; new code should use the subpaths. See the [migration guide](https://exoridus.github.io/ExoJS/guide/getting-started/migration-v020/) for imports and dependency changes. Integration package links open npm. In a checkout of `next`, read the matching local README for unreleased changes. Physics and pathfinding are constructed directly; renderer and asset extensions use explicit application descriptors.

## Installation and distribution

For a bundler-based application:

```sh
npm install --save-exact @codexo/exojs
```

The package provides ESM and TypeScript declarations. TypeScript projects resolve the declarations with `"moduleResolution": "bundler"` or `node16`/`nodenext`; no consumer `paths` mapping or `skipLibCheck` is needed. Since v0.20 the distribution is ESM-only; the prebuilt IIFE script-tag bundles of earlier lines (`exo.iife.js`, `exo.full.iife.js`) are gone. A script-tag consumer uses a module script with an import map against `dist/esm`; see the [v0.20 migration guide](https://exoridus.github.io/ExoJS/guide/getting-started/migration-v020/).

The [Full Release ZIP](https://github.com/Exoridus/ExoJS/releases/latest/download/exojs-full.zip) includes a built runtime, examples, and documentation. See [Deployment](https://exoridus.github.io/ExoJS/guide/shipping/deployment/) for static hosting and module-script setup.

## Performance evidence

The [benchmark pages](https://exoridus.github.io/ExoJS/benchmarks/) show measured scenarios and their limitations. The [versioned profiles](https://github.com/Exoridus/ExoJS/tree/main/packages/exojs-bench/results) preserve provenance, and the [harness documentation](https://github.com/Exoridus/ExoJS/blob/main/packages/exojs-bench/docs/harness.md) explains reproduction. Structural counters and browser timings answer different questions; neither produces an overall engine winner.

## Contributing

Repository development requires Node 24 and the pnpm version pinned in `package.json`:

```sh
pnpm bootstrap:dev
pnpm doctor
```

Read [CONTRIBUTING.md](https://github.com/Exoridus/ExoJS/blob/main/CONTRIBUTING.md) for package boundaries, code conventions, and change-specific validation. Product changes belong in the relevant Guide, package README, or source JSDoc; development history belongs in pull requests, [releases](https://github.com/Exoridus/ExoJS/releases), [CHANGELOG.md](https://github.com/Exoridus/ExoJS/blob/main/CHANGELOG.md), and Git.

Report a reproducible problem in [GitHub Issues](https://github.com/Exoridus/ExoJS/issues).

## License

[MIT](https://github.com/Exoridus/ExoJS/blob/main/LICENSE) © Codexo
