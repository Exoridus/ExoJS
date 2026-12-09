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

The character images then exposed completely empty retained comparison panels on both backends. Runtime error logs were empty. The mask coordinates were correct world coordinates; the defect was the missing retained transform-group entry inside an owner's effect-barrier child plan. The repair preserves that boundary during capture. The reduced [native pixel fixture](../../../test/rendering/browser/_visualModulation.ts) independently checks translated retained owners with their own world-space masks and composed opacity. Failing screenshots and the reduced pre-repair failures remain evidence; repaired captures must be reviewed before selecting current PR media.

Publish the selected current PNG and WebM files through the repository's pull-request attachment workflow, verify the returned attachment URLs, and keep the PR in Draft until maintainer visual acceptance. No image in this report is implicitly marked accepted by a successful capture command.
