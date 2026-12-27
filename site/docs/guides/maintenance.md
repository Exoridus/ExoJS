# Guide coverage and continuation

The Guide is organized by developer goals, with five entry paths: a first interactive scene, adoption by an experienced game developer, UI and applications, a small 2D game, and rendering or extension development. Every chapter has a tutorial, concept, recipe or reference label. These labels describe the page's purpose; the generated API reference remains the source for exhaustive symbol signatures.

## Review coverage

The four coverage manifests record the review and intended changes for each independently reviewed milestone; they do not establish release availability. They describe the 72 English chapters present at that review. Use `GUIDE_CHAPTERS` and `GUIDE_REDIRECTS` for current coverage. Each row names the chapter, the change or reason for preserving it, and the implementation or maintained example used to check it. The manifests record the reviewed source revision so later changes can be reconciled deliberately.

| Milestone                                   | Chapters | Coverage manifest            |
| ------------------------------------------- | -------: | ---------------------------- |
| Foundations, scene authoring and assets     |       24 | `coverage-foundations.json`  |
| Input, physics, navigation and game recipes |       17 | `coverage-gameplay.json`     |
| Rendering, effects and audio                |       20 | `coverage-presentation.json` |
| Debugging, extensions, React and shipping   |       11 | `coverage-extensions.json`   |

Useful existing content and source regions are retained. Former chapter URLs preserve query strings and explicit fragments. Without a fragment, a consolidated chapter opens at its new section. A removed heading can still require a new bookmark. German routes continue to show the English fallback notice. The manifests do not claim a German translation, a stable release, or human visual acceptance.

## Check the consumer boundary

After building the workspace packages, run `pnpm --dir site vendor:sync:exo` and then `node --import tsx scripts/verify-guide-consumers.ts` at the repository root. This opt-in check needs npm registry access. It installs the site's package archives and the local React adapter in a disposable external project. It checks generated guide modules and example sources, the React chapters with the React JSX runtime and the reference imports with verbatim module syntax. Rebuild and resync after export changes. A passing type check says nothing about a texture loading or a scene moving.

For edits to one chapter, run `pnpm typecheck:guides` and `pnpm exec vitest run --project=exojs test/site/guide-workshop.test.ts`. Check the built chapter at narrow and wide widths. Start and stop its interactive examples twice and verify the stated outcome. When moving a chapter, check the old URL too.

## Version and ownership boundaries

Stable is built from `main`; Next is built from `next`. A published `create-exo-app@latest` starter uses published package versions. Switching documentation or the Playground does not update those dependencies. Check the installed package and its matching guide before adopting a Next feature.

Guide example links select `version=current`, coupling a guide to the source and Engine snapshot published with its site build. `SourceSnippet` regions come from maintained TypeScript files and are validated by the existing extraction workflow. New guide examples stay under `examples/guides/`; they are not automatically Playground catalog entries. Coordinate any future promotion with the Playground/catalog owner, including its standalone import and asset contracts. Playground shell and catalog infrastructure remain outside this documentation work.

## Integrated lighting ownership

Scene-owned lighting is available on Next after [the lighting implementation](https://github.com/Exoridus/ExoJS/pull/1157) was integrated. The rendering milestone updates the lighting chapter and `basic-lightmap` source to use an options-only system in `scene.systems`, automatic light association, and an `OccluderComponent` on the wall. They distinguish active, retained and destroyed scenes, ambiguous system selection, explicit membership, and renderer readiness. Stable v0.20 keeps its supported host-plus-scene construction and explicit registration path.

`test/lighting/scene-membership.test.ts` and the lighting package tests cover these ownership contracts. The moving-shadow example still needs the functioning WebGPU visual acceptance recorded below.

## Integrated camera, spline and completion contracts

Next includes composable `CameraRig` recipes, scene-owned `CameraController` systems, immutable `Spline2D` paths and native `Completion` handles. The coordinates chapter introduces the ownership choice; the camera recipe covers tracking, behavior order, interruption and path transitions. The navigation guide distinguishes a geometric spline from a route that avoids obstacles.

The rendering and gameplay milestones update the animation and cinematics chapters to distinguish `Tween.start()`, which returns one execution's `TweenRun`, from fluent `Tween.play()`, which returns the tween. Generator scripts wait directly on the run or camera transition through `context.waitFor(handle)` instead of the removed tween adapter. Completion outcomes distinguish completed, cancelled and failed work, and cancellation ownership is explicit. Stable v0.20 retains its documented tween-only authoring path.

Review `test/animation/tween-completion.test.ts`, `test/core/sequencer.test.ts`, `test/rendering/camera-controller.test.ts`, `test/rendering/camera-rig.test.ts` and `test/math/spline-2d.test.ts` when these contracts change. The maintained camera-director example supplies an existing catalog entry; the gameplay milestone tracks its HUD with the scene so teardown releases the atlas callback. Catalog metadata remains with the implementation owner.

## Integrated property bindings and observable JSX

Next provides `bindProperty` for writable fields and setters and observable props for native JSX. The health HUD uses two node-owned bindings that write their initial values immediately. The observable guide also keeps manual subscriptions for side effects and explains batched notification. The JSX and components guides cover host-typed `components` lists, construction order and rollback. The UI guide follows the same health update from a button to a normalized progress bar.

The three published examples, `ui/observable-counter`, `ui/player-stats` and `ui/debug-inspector`, exercise these contracts. Recheck the property-binding, JSX binding and JSX component suites when the implementation changes. Scope future reviews of native bindings separately from React host mounting and rendering.

## Reconciliation queue

This review covers Engine source through `79769b991e243e465da51b0bfb0b3b36ac896aa0`. Record later changes here with their affected chapters and a concrete acceptance check.

| Trigger                                                           | Chapters and sources                                                                                           | Required reconciliation and acceptance                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Camera and spline visual acceptance on a functioning WebGPU host  | `recipes/camera-follow-and-parallax`, `recipes/cinematics`; `examples/showcase/camera-rig-director.ts`         | Record tracking, an interrupted transition and a spline traversal on both supported backends. Check scene retention, screen-fixed UI and input conversion through the controlled view. Unit or typecheck results do not substitute for the remaining backend visual acceptance.                                                                                                                  |
| A public Animation Controller becomes available                   | `rendering/animation`, `recipes/cinematics`, `recipes/game-feel`                                               | Verify clip interruption/restart, pause and retention, native Completion settlement, generator composition and cleanup. Keep the current `AnimatedSprite` and `SceneAnimations` contracts until the implementation is integrated.                                                                                                                                                                |
| The text renderer fixes the parity label's fallback font          | `rendering/text`, `runtime/observable-values`; `examples/ui/observable-counter.ts`                             | The [bindings implementation](https://github.com/Exoridus/ExoJS/pull/1163) documents the same serif fallback on WebGL2 and WebGPU with direct setter calls. Change the label to `odd` in the same frame that the Reset button becomes visible, and compare with a label changed on its own. Verify the intended font in both cases on both backends before closing the text-rendering follow-up. |
| Custom mesh tint contract is corrected                            | `effects/custom-mesh-shaders`, `rendering/color-pipeline`; `examples/geometry-graphics/mesh-typed-uniforms.ts` | The reviewed WebGL2 legacy custom-material path supplies authored RGB bytes, while WebGPU supplies normalized authored RGB; neither is the documented linear-premultiplied value. Resolve the Engine contract separately, then update guides, API comments and the catalog together. Test a midtone and fractional alpha on both backends. Current guide shaders use an explicit linear colour.  |
| Worklet/worker ambient declarations become composable with Vite   | `shipping/typed-worklets-and-workers`, `shipping/typed-shaders`; `@codexo/exojs-build/client`                  | A combined consumer containing `vite/client` and the build client's declarations currently collides on `*?worker` and disagrees about string versus constructor. Add a packed consumer case with both declaration sets before removing the scoped configuration guidance.                                                                                                                        |
| React backend switching gains a stronger canvas-lifetime contract | `integrations/react`; `packages/exojs-react/src/ExoCanvas.tsx`                                                 | Verify a real browser switch between context types, disposal of the old application, fresh canvas creation, scene registration and error reporting. Until then, a backend picker should use a new keyed host/canvas as documented.                                                                                                                                                               |
| A functioning WebGPU browser is available for visual acceptance   | Rendering/effect source examples and their matching previews                                                   | Repeat the focused rendering probes and repository WebGPU suite. A local software adapter initialized but lost its external instance during readback; blank captures are not visual evidence. WebGL2 checks do not establish WebGPU visual parity.                                                                                                                                               |

The reviewed checkout contains no separate roadmap document. The queue combines the requested upcoming features, the pending integrations above, and specific integration defects found during source review. Check the actual merged source and current pull-request state before acting on an entry.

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

The snippet scan permits zero `no-check` blocks without a recorded reason and rejects an empty guide corpus. Do not add an exemption to hide a missing import, an obsolete option or a lifetime error. A typecheck cannot establish shader compilation, visible output, correct input focus, scene activation or cleanup, so also run representative complete examples and inspect their output.

Review the learning-path page and diagrams at desktop and narrow viewports in both themes, use a keyboard to expand paths, follow a guide-to-Playground link, check a German fallback route, and exercise an old redirected URL with its fragment. Capture static page evidence as PNG and moving behavior as a short video. Keep evidence outside the source tree and publish it on the Draft PR; human visual acceptance remains a separate requirement.
