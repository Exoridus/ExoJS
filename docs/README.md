# ExoJS developer documentation

Building an application? Start with [setup](https://exoridus.github.io/ExoJS/guide/getting-started/setup/), open the [Playground](https://exoridus.github.io/ExoJS/playground/) or look up a symbol in the [API](https://exoridus.github.io/ExoJS/api/). For a checkout of this repository, follow [Contributing](../CONTRIBUTING.md) and the [validation guide](../scripts/ci/VALIDATION.md).

[Packages](#packages) · [Assets](#assets-and-exopack) · [Spatial](#spatial-rendering) · [Audio](#audio) · [Effects](#effects) · [Evidence](#research-and-qualification)

## Packages

Install `@codexo/exojs` once. When working from an earlier release, follow its version of the Guide. The [Core manifest](../package.json) defines the public imports. For example, `/rendering` below means `@codexo/exojs/rendering`. All engine domains live in `src/`. The [release matrix](../scripts/release/lockstep-packages.ts) records what ships independently.

- **Scenes and input** — [Application](https://exoridus.github.io/ExoJS/guide/runtime/application/) and [scenes](https://exoridus.github.io/ExoJS/guide/runtime/scenes-and-lifecycle/) at the root, [actions](https://exoridus.github.io/ExoJS/guide/input/keyboard-and-actions/) under `/input`, host interfaces under `/platform` and shared geometry under `/math`.
- **Drawing** — [Graphics](https://exoridus.github.io/ExoJS/guide/rendering/graphics/) under `/rendering`, [widgets](https://exoridus.github.io/ExoJS/guide/runtime/ui-and-widgets/) under `/ui`, [JSX](https://exoridus.github.io/ExoJS/guide/runtime/jsx-construction/) under `/jsx` and [custom renderers](https://exoridus.github.io/ExoJS/guide/debugging/custom-renderers/) under `/rendering/sdk`.
- **Motion** — [clips](https://exoridus.github.io/ExoJS/guide/rendering/animation/) under `/animation`, [2D rigs](domains/skeleton.md) under `/skeleton`, [physics worlds](domains/physics.md) under `/physics/2d` and `/physics/3d`, [navigation](domains/pathfinding.md) under `/navigation`.
- **Maps** — [tile layers and worlds](domains/tilemap.md) under `/tilemap`, [static colliders](domains/tilemap-physics.md) under `/tilemap/physics`.
- **Integration** — [network prediction](https://exoridus.github.io/ExoJS/next/guide/runtime/prediction/) under `/network`, [diagnostics](https://exoridus.github.io/ExoJS/guide/debugging/debugging-and-inspection/) under `/debug` and [extension types](https://exoridus.github.io/ExoJS/guide/debugging/authoring-extensions/) at the root.

- **Importers** — [Aseprite](domains/aseprite.md) under `/aseprite`, [LDtk](domains/ldtk.md) under `/ldtk`, glTF under `/gltf` and Spine under `/spine`.

### Separate installs

Use the adapter's own README for its peer range, inputs and first scene.

- [Tiled](../packages/exojs-tiled/README.md) for JSON or XML maps and [React](../packages/exojs-react/README.md) for a component-owned canvas.
- [create-exo-app](../packages/create-exo-app/README.md) for a starter, [CLI](../packages/exojs-cli/README.md) for project checks and serving, [build plugins](../packages/exojs-build/README.md) for Vite or Rollup, [ESLint rules](../packages/eslint-plugin-exojs/README.md) for lifecycle mistakes.

### Inside the repository

The [example catalog and media](../packages/exojs-assets/README.md), [shared configuration](../packages/exojs-config/README.md), [benchmark harness](../packages/exojs-bench/README.md) and [site](../site/README.md) are private workspaces. Files under `packages/legacy/` are generated for Core 0.20.x. Their import tables describe that release only. Use the public entries above for current applications.

## Assets and ExoPack

Start with [the loader](https://exoridus.github.io/ExoJS/guide/assets/loading-and-resources/) and [typed content](https://exoridus.github.io/ExoJS/guide/assets/typed-asset-contents/). Use `/assets` for loading, `/assets/formats` for format analysis, `/exopack` for pack access and `/assets/streaming` for optional resource budgets.

- **Produce content** — [Build plugin guide](../packages/exojs-build/GUIDE.md) and [discovery, cooking and packaging](architecture/exopack-pipeline.md).
- **Implement a reader** — [binary format](architecture/exopack-format.md) and [streaming budgets](architecture/exopack-streaming-budget.md). [Architecture decisions](architecture/exopack-architecture.md) explain the design.
- **Plan an integration** — [integration notes](architecture/exopack-integration-contracts.md) separate existing boundaries from proposed services.

## Spatial rendering

Start with [the spatial module](domains/spatial.md) and [a complete scene](https://exoridus.github.io/ExoJS/guide/rendering/native-spatial/). Use [the renderer architecture](architecture/native-spatial.md) for ownership across cameras and views.

- [Content contracts](architecture/spatial-content-contracts.md) connect [glTF loading](architecture/gltf-assets.md), [animation and deformation](architecture/spatial-animation.md) and [PBR materials](architecture/spatial-pbr.md).
- [Spatial illumination](architecture/advanced-lighting-integration.md) covers `/lighting/3d`. Use [2D lighting](domains/lighting.md) for `/lighting/2d`.
- [Native desktop hosts](../native/runtime/README.md) package a built application. [Consumers](../native/runtime/consumers/README.md), [tooling](../native/runtime/tools/README.md) and [host contracts](../native/runtime/typescript/README.md) have separate ownership and validation requirements.

## Audio

Use [the audio overview](domains/audio-fx.md) to choose between `/audio`, `/audio/dsp`, `/audio/music` and `/assets/formats`.

- **Capture and stream** — [live input](domains/audio-fx/live-input.md), [planar capture](domains/audio-fx/pcm-capture.md), [PCM queues](domains/audio-fx/pcm-streaming.md) and [GPU stereo output](domains/audio-fx/gpu-pcm.md).
- **Analyze** — [pitch](domains/audio-fx/pitch-analysis.md), [beat maps](domains/audio-fx/beat-maps.md), [meter](domains/audio-fx/meter-estimation.md) and [musical interaction](domains/audio-fx/musical-interaction.md). [Live audio design](domains/audio-fx/audio-evolution.md) connects the individual contracts.
- **Play and import** — [timelines](domains/audio-fx/musical-sequence.md), [sample instruments](domains/audio-fx/sample-instruments.md), [musical assets](domains/audio-fx/musical-assets.md), [MIDI input](domains/audio-fx/midi-instrument-input.md) and [SFZ mappings](domains/audio-fx/sfz-import.md).

## Effects

Use `/vfx` for both [emitters](domains/particles.md) and [composed effects](domains/vfx.md). The [asset format](domains/vfx/asset-format.md) defines what can be stored. [Playback](domains/vfx/composition.md) defines who owns each instance.

- **Particles** — [GPU populations](domains/particles/gpu-populations.md), [morphing](domains/particles/morphing.md) and [trails](domains/particles/trails.md).
- **Fields** — [resources](domains/vfx/fields.md), [feedback](domains/vfx/feedback.md), [fluid solver](domains/vfx/solver.md), [particle coupling](domains/vfx/particle-field-coupling.md), [distortion](domains/vfx/distortion.md) and [light extinction](domains/lighting/docs-density-medium.md).
- **Scenes** — [procedural primitives](domains/vfx/procedural-primitives.md), [transitions](domains/vfx/native-transitions.md), [3D composition](domains/vfx/spatial-composition.md) and [spatial integration](domains/vfx/spatial-integration.md).

## Research and qualification

Use the contracts above to implement a feature. Each report below describes a particular revision, workload and environment. Check those details before applying its conclusions to another build.

- **ExoPack** — [format research](architecture/exopack-research-format.md), [pipeline research](architecture/exopack-research-pipeline.md), [independent review](architecture/exopack-independent-review.md), [bundle sizes](architecture/exopack-bundles.md), [security tests](architecture/exopack-security.md), [runtime qualification](architecture/exopack-qualification.md) and [pipeline qualification](architecture/exopack-pipeline-qualification.md).
- **Spatial** — [renderer](qualification/spatial.md), [content](qualification/spatial-content.md), [lighting research](architecture/advanced-lighting-research.md), [lighting checks](qualification/advanced-lighting.md) and [historical observations](qualification/lighting-historical.md).
- **Audio** — [synthetic evaluation](domains/audio-fx/mir-evaluation.md) and [recorded corpus](../test/domains/audio-fx/fixtures/music/README.md).
- **Effects** — [particle design](domains/particles/evolution.md), [particle checks](domains/particles/qualification.md), [VFX checks](domains/vfx/qualification.md), [spatial research](domains/vfx/spatial-research.md), [spatial checks](../scripts/qualification/spatial-vfx/README.md) and [PixelFX comparison](domains/vfx/pixelfx-comparison.md).
- **Benchmarks** — Use [methodology](../packages/exojs-bench/docs/harness.md), [report interpretation](../packages/exojs-bench/docs/unified-reports.md), [spatial comparison](../packages/exojs-bench/docs/spatial-comparison.md) and [release checks](../packages/exojs-bench/docs/release-benchmark.md) for current work. [Unification decisions](../packages/exojs-bench/docs/unified-migration.md), [prior review](../packages/exojs-bench/docs/competitive-review.md), [presentation baseline](../packages/exojs-bench/docs/presentation-baseline-2026-11-14.md) and [v0.21 evidence](../packages/exojs-bench/docs/historical-release-evidence.md) preserve earlier comparisons.
