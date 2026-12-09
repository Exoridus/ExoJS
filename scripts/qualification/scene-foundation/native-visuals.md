# Native foundation examples and visual qualification

The four examples below run through the normal Playground editor and native preview. Their controls, labels, images, meshes, cameras, render targets and effects are ExoJS objects. The capture driver enters the actual Playground route, expands its preview, waits for the reported native backend, and uses the native UI. It does not replace the authored scene with a screenshot fixture.

## Scenarios and review expectations

| Example                                                                              | Native behavior exercised                                                                                                                                                                                                        | Inspect in the stills and motion clip                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Transform & Bounds Workshop](../../../examples/scene-graph/transform-bounds-lab.ts) | A textured ship owns a mesh sensor and nested beacon. The same subtree switches between ordinary and retained parents. Controls expose rotation, basis-angle shear, reflection, origin offset, singular scale and local picking. | Peach reference corners are computed from authored scalar point operations, independently of engine matrices and bounds. Green is the ship's true-world geometry AABB; blue is the lifted subtree render envelope. Reflection and nested shear agree within floating-point tolerance. Zero scale rejects inverse queries. A tap hides the sensor and reports the local hit. |
| [Character Workshop](../../../examples/scene-graph/character-workshop.ts)            | Real spritesheet animation, direct equipment parenting and reparenting, nested tint, inherited alpha, group opacity, retained groups, clipping and filters.                                                                      | Five characters must appear. Compare overlapping characters faded individually with their opaque composite faded once. Equipment changes owner without losing texture or pose ownership. A filter affects the composed panel. Empty comparison panels are a failure even when no console error occurs.                                                                      |
| [Retained environment](../../../examples/scene-graph/retained-container.ts)          | 5,760 native sprites, a retained/ordinary boundary switch, camera and group movement, sparse mutations and a nested shadow barrier.                                                                                              | Terrain remains coherent when switching the retained boundary. Sparse changes and the shadow appear while controls can stop camera/group movement. Overlay counters are diagnostics from the observed frame, not matched performance evidence.                                                                                                                              |
| [Orbital Survey](../../../examples/showcase/orbital-survey.ts)                       | Two or four independent camera presentations of one simulation, native UI, pointer-to-world waypoint mapping, and a separately rendered, demand-driven hangar preview.                                                           | Each view has its own camera framing. Selection changes the preview craft. Preview rotation animates, then the stopped image reuses its target. The shared simulation advances once per step. Setup and resize can cause two initial captures; the relevant observation is steady reuse after setup.                                                                        |

Every scenario has PNG stills and one native-canvas WebM per backend. Videos record wall-clock observations and control transitions; they make no exact simulation-frame claim. PNGs from the full Playground retain the authoring context; canvas-only PNGs make visual details legible. Human visual acceptance remains a separate decision from automation completing without errors.

## Completed capture and published media

The final capture completed all eight scenario/backend cases without recorded errors: 64 PNGs (32 canvas and 32 Playground images) and eight native-canvas WebM clips. Runtime `08eb9e9a7471c01d64dc4d581ba0a29d3fe4aa78` and source/build stamp `29cccbbdb7668c8dc5acf270e4a82347eec56459` remained unchanged throughout acquisition. The recorded working-tree changes were confined to the test-only collection-profiler repair; production sources and examples were unchanged.

The capture driver SHA-256 is `1cb3339f8c5c99d84ea047388e34305ccbbceb7b3dd29fdd05d117fdcd0346ab`; the served runtime fingerprint is `7bcc3e3834017d23903fc5e39582782662fbabd5ddf3a37ab153308df9cac0a6`. Chromium 158.0.8127.0 used the explicit Vulkan/SwiftShader diagnostic profile described below. Actual canvas/device identities, served HTTP byte checks, source fingerprints, control transitions and original failures accompany the raw evidence.

The selected stills and every scenario/backend clip are published in the Draft PR. Each row links the captioned comment and its actual attachments:

| Scenario and caption                                                                               | WebGL2 still / motion                                                                                                                                                            | WebGPU still / motion                                                                                                                                                            |
| -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Character Workshop](https://github.com/Exoridus/ExoJS/pull/1286#issuecomment-7542405799)          | [PNG](https://github.com/user-attachments/assets/25038d92-590e-41e9-a3d6-42e71998a6f3) / [WebM](https://github.com/user-attachments/assets/507cb165-6156-4dd2-a49d-9a754c70fa8a) | [PNG](https://github.com/user-attachments/assets/b48e60a4-e5f7-440b-8f67-674b67757d4f) / [WebM](https://github.com/user-attachments/assets/7b4ecf66-a65a-48a8-9f65-41b4656ec7a9) |
| [Transform & Bounds Workshop](https://github.com/Exoridus/ExoJS/pull/1286#issuecomment-7542423776) | [PNG](https://github.com/user-attachments/assets/cd885a9a-a6f9-4b98-a050-9612ac8e149a) / [WebM](https://github.com/user-attachments/assets/519d0903-1636-4701-bb76-acd84018f79b) | [PNG](https://github.com/user-attachments/assets/011209cb-1bd3-4e3b-9340-40ad9af7de92) / [WebM](https://github.com/user-attachments/assets/549c785a-79c4-4ec0-89a5-f0a5d2d2ec97) |
| [Orbital Survey](https://github.com/Exoridus/ExoJS/pull/1286#issuecomment-7542436401)              | [PNG](https://github.com/user-attachments/assets/43d175c1-fd3f-474e-829d-74f5358b449c) / [WebM](https://github.com/user-attachments/assets/c189169b-5858-4946-a40e-48e2f86e0f09) | [PNG](https://github.com/user-attachments/assets/ae126302-0c60-47fb-ad44-3474059c2352) / [WebM](https://github.com/user-attachments/assets/baa8663b-4010-4529-99cd-6f26730f5c84) |
| [Retained environment](https://github.com/Exoridus/ExoJS/pull/1286#issuecomment-7542446258)        | [PNG](https://github.com/user-attachments/assets/bf54184c-2376-4fb6-abf9-7226c3197a8e) / [WebM](https://github.com/user-attachments/assets/c4deffd2-6278-48a3-8eed-b5a923372df5) | [PNG](https://github.com/user-attachments/assets/921b35c0-05e9-415b-b867-764fbbc8f9ed) / [WebM](https://github.com/user-attachments/assets/c5ad0bac-cf1a-4765-b674-2032328b017c) |

Publication was verified in the live PR: all eight selected images loaded at 1,422 x 800, and all eight video elements loaded with their expected durations. Independent file probing identified VP8 at 1,280 x 720, with durations from 9.41 to 19.24 seconds. Variable-frame-rate container metadata is not interpreted as an achieved frame rate. The installed `gh` rejected `--attach`; the authenticated GitHub upload control completed publication instead. No image or clip was committed to Git.

An independent agent inspected 20 static PNGs covering all four scenarios and both backends. All five principal characters are visible, the multi-view scene and preview are populated, transform/bounds states agree with the reference, and retained terrain remains coherent. No blocking visual concern was found in those inspected stills. The independent review did not watch every video, differing wall-clock poses do not establish pixel parity, and visible counters are not matched performance evidence. The capture record explicitly retains `visualAcceptance: pending`.

## Reproduce from a frozen candidate

Run from the repository root with its locked dependencies installed. Build and sync before capturing; do not rebuild or edit runtime sources while the driver runs.

```sh
pnpm build:all
node --import tsx site/scripts/sync-exo-vendor.ts
node --import tsx site/scripts/sync-monaco-vendor.ts
node --import tsx site/scripts/sync-examples-static.ts
node --import tsx scripts/qualification/scene-foundation/capture-native-examples.ts
```

The default uses the repository's [canonical browser profiles](../../ci/browser-profiles.ts) and Playwright's installed Chromium. `--headed` is available for a desktop review. Each run has a new directory below the repository's current visual-review output, including a `summary.json`, the served runtime file manifest, a server log, and each scenario's metadata, stills and clip. A failed launch, initialization, asset request, backend mismatch or bounded capture step is retained and makes the command fail. The driver owns one foreground site server and closes it on completion; `--port` selects a free local port.

For a focused corrected scenario, select it explicitly:

```sh
node --import tsx scripts/qualification/scene-foundation/capture-native-examples.ts \
  --backends webgl2,webgpu \
  --examples scene-graph/character-workshop
```

The driver reuses the established source stamp, Gallery runtime fingerprint, site file hashing and canonical example transpiler. It verifies:

- Core's built source stamp matches all current Core and runtime-module source files.
- The served executable ESM tree matches the freshly built tree.
- Each served example is equivalent to its authored TypeScript after canonical transpilation; the site's collapsed import formatting is permitted.
- Actual HTTP response bytes for observed engine modules, example files and native demo assets match the served files.
- The selected native renderer is active, native image assets were loaded, and no captured page, console or resource error occurred.
- Runtime source and served engine fingerprints remain unchanged during the run.

The report records the full Git head, working-tree status, source/build hashes, harness hash, browser version, launch arguments and adapter information from the actual canvas context or configured GPU device. If the browser does not expose that identity, it records it as unavailable instead of substituting a separately requested adapter. A dirty working tree remains visible in that identity; it is not misrepresented as a clean commit. The runner is a visual diagnostic, not a second benchmark system and not a substitute for installed-package or browser CI tests.

## Software-renderer diagnostics in the development environment

The available executable was Chromium 158.0.8127.0 from pinned `@sparticuz/chromium` 158.0.0. It is an explicit diagnostic override, distinct from the unavailable canonical Playwright download. WebGL2 reported ANGLE/Vulkan SwiftShader; WebGPU reported Google's SwiftShader fallback adapter. These observations cannot establish physical GPU performance or RTX 5070 Ti qualification.

The canonical WebGPU launch flags reproduced device loss in this environment. The independent renderer investigation also reproduced the affected depth-texture sampling failure on the baseline. The failing runs are preserved. An explicitly named Vulkan/SwiftShader profile completed the native visual scenarios and the corresponding backend diagnostic fixtures. It does not replace the canonical profile or turn those failures into CI passes.

To repeat that diagnostic only, point at the same separately supplied executable:

```sh
node --import tsx scripts/qualification/scene-foundation/capture-native-examples.ts \
  --executable /absolute/path/to/diagnostic/chromium \
  --gpu-profile vulkan-swiftshader
```

The profile name and complete arguments are included in every capture report. Canonical visual-test profiles can deliberately select software rendering even on a workstation: the current WebGL2 profile forces SwiftShader. These visual commands therefore do not establish physical GL qualification. Use the separate [hardware campaign](hardware-campaign.md) and its benchmark hardware protocol for physical timing and retain actual adapter, browser and driver evidence. Do not infer the physical adapter from a requested executable or a friendly renderer string alone.

## Defects found by inspecting images

The initial transform workshop used a Graphics parent for a Graphics child, violating the native Graphics-to-Mesh admission contract. The example was corrected to use an indexed Mesh sensor with a Graphics beacon; the engine's existing rule was preserved.

The singular transform interaction exposed cancellation in a composed world determinant: rotating a mathematically rank-deficient authored basis could produce a tiny nonzero floating-point determinant. Explicit inverse queries now reject an exact-zero authored basis at any synchronized ancestor as well as an exact-zero composed matrix. Independent ordinary/retained regression cases reproduce this without relying on the matrix implementation as their mathematical oracle. Near-singular finite transformations remain supported.

The character images then exposed completely empty retained comparison panels on both backends. Runtime error logs were empty. The mask coordinates were correct world coordinates; the defect was the missing retained transform-group entry inside an owner's effect-barrier child plan. The repair preserves that boundary during capture. The reduced [native pixel fixture](../../../test/rendering/browser/_visualModulation.ts) independently checks translated retained owners with their own world-space masks and composed opacity. Failing screenshots and the reduced pre-repair failures remain evidence. The repaired final captures were independently inspected before the current media was selected for the PR.

Keep the PR in Draft until maintainer visual acceptance. No image in this report is implicitly marked accepted by a successful capture command or attachment upload.
