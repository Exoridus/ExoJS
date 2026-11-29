# Guide coverage and continuation

The Guide is organized by developer goals, with five entry paths: a first interactive scene, adoption by an experienced game developer, UI and applications, a small 2D game, and rendering or extension development. Every chapter has a tutorial, concept, recipe or reference label. These labels describe the page's purpose; the generated API reference remains the source for exhaustive symbol signatures.

## Review coverage

The four coverage manifests record the review and intended changes for each independently reviewed milestone; they do not establish release availability. They account for all 72 English guide source pages. Each row names the chapter, the change or reason for preserving it, and the implementation or maintained example used to check it. The manifests record the reviewed source revision so later changes can be reconciled deliberately.

| Milestone                                   | Chapters | Coverage manifest            |
| ------------------------------------------- | -------: | ---------------------------- |
| Foundations, scene authoring and assets     |       24 | `coverage-foundations.json`  |
| Input, physics, navigation and game recipes |       17 | `coverage-gameplay.json`     |
| Rendering, effects and audio                |       20 | `coverage-presentation.json` |
| Debugging, extensions, React and shipping   |       11 | `coverage-extensions.json`   |

Useful existing content and source regions are retained. Chapter paths and existing headings remain available; the chapter redirect preserves query strings and fragments. German routes continue to show the English fallback notice. The manifests do not claim a German translation, a stable release, or human visual acceptance.

## Version and ownership boundaries

Stable is built from `main`; Next is built from `next`. A published `create-exo-app@latest` starter uses published package versions. Switching documentation or the Playground does not update those dependencies. Check the installed package and its matching guide before adopting a Next feature.

Guide example links select `version=current`, coupling a guide to the source and Engine snapshot published with its site build. `SourceSnippet` regions come from maintained TypeScript files and are validated by the existing extraction workflow. New guide examples stay under `examples/guides/`; they are not automatically Playground catalog entries. Coordinate any future promotion with the Playground/catalog owner, including its standalone import and asset contracts. Playground shell and catalog infrastructure remain outside this documentation work.

## Integrated lighting ownership

Scene-owned lighting is available on Next after [the lighting implementation](https://github.com/Exoridus/ExoJS/pull/1157) was integrated. The rendering milestone updates the lighting chapter and `basic-lightmap` source to use an options-only system in `scene.systems`, automatic light association, and an `OccluderComponent` on the wall. They distinguish active, retained and destroyed scenes, ambiguous system selection, explicit membership, and renderer readiness. Stable v0.20 keeps its supported host-plus-scene construction and explicit registration path.

`test/lighting/scene-membership.test.ts` and the lighting package tests cover these ownership contracts. The moving-shadow example still needs the functioning WebGPU visual acceptance recorded below.

## Reconciliation queue

These are explicit follow-ups, not claims that the functionality is available.

| Trigger                                                                                                                             | Chapters and sources                                                                                                            | Required reconciliation and acceptance                                                                                                                                                                                                                                                                                                                                                          |
| ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Native property bindings and observable JSX props are integrated ([implementation PR](https://github.com/Exoridus/ExoJS/pull/1163)) | `runtime/observable-values`, `runtime/jsx-construction`, `runtime/components`, `runtime/ui-and-widgets`; maintained JSX sources | Reconcile the new initial-write, disposal, batching, rollback and component-host contracts. Keep explicit subscriptions valid. Compare native JSX and React without implying React reconciliation. Link only catalog entries present in the merged catalog.                                                                                                                                     |
| A public Camera Rig or generic Spline implementation becomes available                                                              | `runtime/coordinates-and-views`, `recipes/camera-follow-and-parallax`, `recipes/cinematics`, `pathfinding/waypoint-graphs`      | Verify exported types, coordinate units, time model, ownership and interruption behavior. Replace manual recipes only where the public feature solves the same goal. Record a moving camera and a path traversal on both backends. No corresponding public implementation was found at the reviewed revision.                                                                                   |
| Native Completion or Animation Controller becomes available                                                                         | `rendering/animation`, `recipes/cinematics`, `recipes/game-feel`                                                                | Verify success, cancellation and failure settlement; interrupted/restarted clips; pause and retention; generator composition and cleanup. Keep the existing `SequenceHandle.done`, `AnimatedSprite` and `SceneAnimations` contracts until the new implementation is integrated.                                                                                                                 |
| Custom mesh tint contract is corrected                                                                                              | `effects/custom-mesh-shaders`, `rendering/color-pipeline`; `examples/geometry-graphics/mesh-typed-uniforms.ts`                  | The reviewed WebGL2 legacy custom-material path supplies authored RGB bytes, while WebGPU supplies normalized authored RGB; neither is the documented linear-premultiplied value. Resolve the Engine contract separately, then update guides, API comments and the catalog together. Test a midtone and fractional alpha on both backends. Current guide shaders use an explicit linear colour. |
| Worklet/worker ambient declarations become composable with Vite                                                                     | `shipping/typed-worklets-and-workers`, `shipping/typed-shaders`; `@codexo/exojs-build/client`                                   | A combined consumer containing `vite/client` and the build client's declarations currently collides on `*?worker` and disagrees about string versus constructor. Add a packed consumer case with both declaration sets before removing the scoped configuration guidance.                                                                                                                       |
| React backend switching gains a stronger canvas-lifetime contract                                                                   | `integrations/react`; `packages/exojs-react/src/ExoCanvas.tsx`                                                                  | Verify a real browser switch between context types, disposal of the old application, fresh canvas creation, scene registration and error reporting. Until then, a backend picker should use a new keyed host/canvas as documented.                                                                                                                                                              |
| A functioning WebGPU browser is available for visual acceptance                                                                     | Rendering/effect source examples and their matching previews                                                                    | Repeat the focused rendering probes and repository WebGPU suite. A local software adapter initialized but lost its external instance during readback; blank captures are not visual evidence. WebGL2 checks do not establish WebGPU visual parity.                                                                                                                                              |

The reviewed checkout contains no separate roadmap document. The queue combines the requested upcoming features, the open implementations above, and specific integration defects found during source review. Check the actual merged source and current pull-request state before acting on an entry.

## Small-game continuation

`recipes/build-orb-dodge` keeps its established URL and builds around the maintained Collect & Survive program. Its movement checkpoint is a complete ordinary-project module. The chapters then connect input, collision, UI, a packaged pickup sound, a restartable HUD animation and title/play/result transitions. The optional feedback module gives exact insertion points rather than another framework. The separate featured Orb Dodge example is a further Playground study for atlas artwork, pause and controller restart.

Future additions should keep one playable checkpoint per new mechanic, describe what the reader changes and observes, and preserve the maintained finished program. If an example needs Playground-only helpers, identify that boundary before inviting readers to paste it into a standalone project.

## Verification and future edits

Run the repository's applicable lane plan against the actual PR base. For a guide or source-region edit, the focused entry points are:

```sh
pnpm typecheck:guides
pnpm typecheck:examples
pnpm typecheck:templates
pnpm exec vitest run --project=exojs test/site/guide-structure.test.ts test/site/guide-prose-links.test.ts test/site/source-snippets.test.ts test/site/guide-runtime-contracts.test.ts
pnpm gates site
EXOJS_SITE_CHANNEL=next pnpm site:build
```

The snippet scan permits zero `no-check` blocks and rejects an empty guide corpus. Do not add an exemption to hide a missing import, an obsolete option or a lifetime error. A typecheck cannot establish shader compilation, visible output, correct input focus, scene activation or cleanup, so also run representative complete examples and inspect their output.

Review the learning-path page and diagrams at desktop and narrow viewports in both themes, use a keyboard to expand paths, follow a guide-to-Playground link, check a German fallback route, and exercise an old redirected URL with its fragment. Capture static page evidence as PNG and moving behavior as a short video. Keep evidence outside the source tree and publish it on the Draft PR; human visual acceptance remains a separate requirement.
