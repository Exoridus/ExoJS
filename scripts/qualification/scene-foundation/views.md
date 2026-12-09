# Camera, presentation and multi-view foundation

## Scope and input identities

This part of the v0.22 candidate separates native 2D camera state from its presentations, adds an explicit root/camera/target rendering entry point, retains four incompatible stationary view selections independently, and supports demand-driven offscreen previews. It preserves the existing ordered pipeline, target coordinator, native UI pass and per-scene simulation clock. It does not implement a spatial renderer or a general input router for embedded applications.

The inspected production baseline is `3f12358929f48409275fb8e584d92b2a05939bb9`. The spatial research source and evidence were inspected at `963315cca8b0810570afe4a7ac772647d763b655`; unified VFX interfaces were initially inspected at `1c31f4e1b5f3c74669ef9c23e829880b8da028df`, then compared with observed head `6af34e6fde54955cdfd370f024f77bbcdcd933fe`. The bounded field/distortion/composition inputs are byte-identical across those VFX heads. Neither independent branch was modified or merged. Exact final candidate, harness and built-artifact identities belong in the accompanying final qualification record.

## Initial source audit

[`View`](../../../src/rendering/View.ts) already had useful demand-driven projection caching, independent translation/rotation/scale dirty flags, cached sine/cosine, inverse transforms, rotated visibility bounds, zoom, legacy follow/shake, controller ownership and normalized viewports. It did not own a canvas. Its coupling was between pose/projection and presentation: two views could not share a camera without copying mutable state or keeping two camera controllers synchronized.

[`RenderingContext`](../../../src/rendering/RenderingContext.ts) already separated simulation from rendering. `render`, `renderTo` and `capture` build/play native plans; they do not advance scene systems. Its `preFrame` phase advanced each previously rendered or explicitly tracked View once. Once two presentations share a camera, uniqueness must be measured by camera identity instead. The candidate deduplicates by `Camera2D` within one context. A camera used by independent application contexts requires an explicitly chosen external owner; this change does not invent a process-global clock.

The context already had a safe target/view save-and-restore path through the backend pass coordinator. `renderView` uses that path for offscreen output. `RenderTarget` and `RenderTexture` retain their existing resource and default-view ownership. The new presentation owns neither an injected root nor its target.

[`RenderPipeline`](../../../src/rendering/RenderPipeline.ts) orders high-level passes. [`RenderPass`](../../../src/rendering/RenderPass.ts) enforces one pipeline owner per mutable pass. This remains the right boundary. An application can execute a producer once, render several camera presentations, then compose their images. It does not need a general render graph just to show a minimap or an inventory preview. Independent pipelines must use independent pass instances, even when they borrow the same immutable texture, geometry or camera.

[`RetainedRootRepresentation`](../../../src/rendering/plan/RetainedRootRepresentation.ts) already separated a camera-independent `RenderRootSource` from view-dependent selection and compiled capture products. It held two capture slots keyed by backend and target. Four different stationary cameras on one target therefore looked like repeated movement of one camera. A shared source could be built unnecessarily, and membership had to be selected again as views alternated. Conversely, the existing canonical `split-screen` archetype intentionally shows the same world rectangle through four screen rectangles. Its views are compatible and do not expose this selection problem. The candidate preserves that shared-capture fast path.

[`Scene.draw`](../../../src/core/scene/Scene.ts) is a presentation hook. Its default draws `Scene.root` once; overriding it does not cause a second default draw. The native `Scene.ui` layer is composited once afterward, in screen coordinates. No scene lifecycle, animation, physics, coroutine or component simulation loop was moved into rendering.

[`InteractionSystem`](../../../src/input/InteractionSystem.ts) resolves native UI first, then the application's single camera world. Its root observations carry no presentation identity, and pointer capture records a node rather than a `(node, view)` pair. Simply swapping a global camera during pointer dispatch would break capture and overlapping presentations. This candidate provides explicit viewport selection and coordinate conversion for game/editor commands. Automatic native widget focus, hover and drag capture across multiple presentations remains separate work.

## External architecture findings

The following are primary-source findings; the ExoJS decisions drawn from them are engineering judgments.

| Source                                                                                                                                                                                                                      | Relevant contract                                                                                                                                   | Adaptation to ExoJS                                                                                                                                                                       |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Three.js Camera](https://threejs.org/docs/pages/Camera.html)                                                                                                                                                               | Camera supplies pose-related inverse and projection state; scene and renderer/output are separate.                                                  | Own 2D pose and orthographic projection in `Camera2D`; keep destination and viewport in `View`.                                                                                           |
| [Three.js Object3D](https://threejs.org/docs/pages/Object3D.html), [Group](https://threejs.org/docs/pages/Group.html), [Scene](https://threejs.org/docs/pages/Scene.html)                                                   | Object3D owns a spatial hierarchy. Group primarily expresses grouping intent. Scene adds presentation/environment responsibilities.                 | Shared hierarchy is useful, but a universal spatial transform is incompatible with deterministic ExoJS 2D nodes. No extra Group class is justified solely by the Three.js name.           |
| [Godot viewport tutorial](https://docs.godotengine.org/en/4.2/tutorials/rendering/viewports.html)                                                                                                                           | Viewport textures support content composition in either direction, including 3D inside 2D. Cameras and viewport presentation are distinct concepts. | An independently rendered root, camera and RenderTexture are the reusable bridge. The current candidate qualifies its native 2D side.                                                     |
| [Godot SubViewport](https://docs.godotengine.org/en/stable/classes/class_subviewport.html)                                                                                                                                  | Standalone subviewports do not directly draw to a window or automatically receive input. Update modes include once, visible and always.             | Use explicit texture presentation and explicit input mapping. Add only the demand mode that current native invalidation can support; no invisible scheduler or special inventory wrapper. |
| [Unity GameObjects](https://docs.unity.cn/6000.6/Documentation/Manual/GameObjects.html) and [Transform](https://docs.unity.com/en-us/engine/6000.0/manual/working-with-gameobjects/gameobject-fundamentals/class-transform) | Components separate behavior from objects, while Transform carries hierarchy. Nonuniform parent scale with child rotation can produce shear.        | Reuse existing ExoJS component and affine-transform contracts. A mandatory ECS or one universal transform would add costs without solving the presentation problem.                       |
| [Unity rendering to a texture](https://docs.unity.com/en-us/engine/6000.3/manual/cameras/urp/multiple/rendering-to-a-render-texture)                                                                                        | Cameras can render to independent textures, then other presentations consume those textures.                                                        | Preserve explicit producer-before-consumer pass ordering and caller-owned resources.                                                                                                      |

Godot's camera association with a viewport is not copied literally: a `Camera2D` here may be borrowed by several Views. Three.js's spatial inheritance is also not a proposed implementation for ordinary ExoJS 2D consumers.

## Implemented public contract

```ts
const camera = new Camera2D({
  center: { x: 400, y: 300 },
  size: { width: 800, height: 600 },
  rotation: 0, // degrees
  zoom: 1,
});

const left = new View({ camera, root: world, viewport: [0, 0, 0.5, 1] });
const secondCamera = new Camera2D({ center: { x: 1000, y: 300 }, size: { width: 800, height: 600 } });
const right = new View({
  camera: secondCamera,
  root: world,
  viewport: [0.5, 0, 0.5, 1],
});

// Run gameplay and simulation once in Scene.update, then present the same state.
context.renderView(left);
context.renderView(right);
```

An explicitly supplied camera is borrowed. The application owns both cameras and views in this example; normal scene code uses `Scene.track(camera)` and `Scene.track(view)` for teardown. Alternatively, omitting `camera` and supplying pose options makes the View own the camera it constructs:

```ts
const view = new View({ root: world, center: { x: 400, y: 300 }, size: { width: 800, height: 600 } });
view.center.x = 420;
console.assert(view.center === view.camera.center);
view.destroy(); // releases its own Camera2D
```

`CameraOptions2D` names the construction options. A View rejects a non-Camera2D runtime camera, a destroyed camera, and combined explicit-camera/pose initialization. The object cannot silently become spatial. The camera reference is stable for the View's lifetime; root, target, clear and update policy can be changed explicitly.

`View.updateId` combines camera and viewport revisions without a per-view camera subscription. The existing direct pose accessors and fluent methods forward to the same Camera2D state. There is no copied position, zoom, matrix or follow target to synchronize.

Legacy View subclasses retain their protected `updateTransform()` and `updateBounds()` hooks, including `super` continuation and class-field overrides initialized after the base constructor. A private Camera2D subclass forwards lazy recomputation to those hooks while keeping one authoritative set of matrices, bounds and dirty channels. Ordinary Views continue to construct an ordinary Camera2D and acquire no callback or per-query compatibility check. The bridge exists only for View subclasses, releases its owner callbacks during destruction, and restores complete projection dirtiness when a hook fails after a nested getter has cleared a native dirty bit.

Every View subclass owns its camera. The newly introduced explicit borrowing option is rejected for subclasses, including otherwise empty subclasses: construction cannot predict a hook field that initializes after `super()`. Shared custom projection belongs in a Camera2D subclass borrowed by ordinary Views. This restriction does not remove a legacy construction option. Overriding arbitrary public projection getters or replacing methods after construction is not the qualified compatibility contract; move custom public projection implementations into Camera2D so conversion, bounds and shared presentations use the same state.

| Object             | Owns                                                                                          | Borrows                                                           |
| ------------------ | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `Camera2D`         | Center, size, rotation, zoom, projection/inverse/bounds caches, follow/shake/controller state | A follow target                                                   |
| `View`             | Normalized viewport, presentation request revision, a camera only when it creates it          | Explicit camera, render root, target, clear color                 |
| `RenderingContext` | Its default/screen Views, per-context camera-update set, lazily allocated demand snapshots    | Assigned/tracked Views, backend                                   |
| `RenderTexture`    | Native destination resources and existing default-view machinery                              | Any explicitly associated view under the existing target contract |

Destroying a borrowed View does not destroy its root, target or camera. Destroying a camera makes its borrowing Views unusable. A controller attached through a View is released when that View is destroyed, even when the camera remains alive. At most one active CameraController can claim a camera across all its presentations. A controller may also be constructed directly with a Camera2D.

Destruction notifies every attached listener and releases owned projection/presentation resources even when a listener throws. A failed listener cannot leave a borrowed camera claimed by a destroyed View. Teardown rethrows the original failure, or an AggregateError for several failures, after cleanup; repeated destruction is inert. Independent review identified this exceptional path, and adversarial tests cover it.

### Offscreen demand and composition

```ts
const target = scene.track(new RenderTexture(512, 512));
const camera = scene.track(new Camera2D({ size: { width: 256, height: 256 } }));
const preview = scene.track(
  new View({
    root: previewRoot,
    camera,
    target,
    clear: Color.transparentBlack,
    updateMode: 'on-demand',
  }),
);
const image = new Sprite(target).setScale(0.5);
scene.ui.addChild(image);

// Call while visible. Native state decides whether a draw is needed.
const submitted = context.renderView(preview);
```

`renderView` returns whether it submitted a draw, not whether asynchronous GPU execution has completed. The default update mode is `always`. On-demand mode requires an offscreen target; a canvas framebuffer is not a retained image.

The presentation entry validates a native 2D RenderNode root and an actual RenderTexture destination before changing backend view or target state. A reduced JavaScript-caller regression reproduced accidental acceptance of a canvas RenderTarget through the typed offscreen property; explicit admission now rejects it in both update modes. Foreign-dimensional roots, already rejected later by the native builder, are also rejected before presentation mutation. Three new boundary regressions and the named camera/context/application lifecycle suites passed 177 tests in four files after the correction.

Before comparing demand snapshots, the context synchronizes native pending bindings and prepares the root. The key includes root identity, content/structure/transform revisions, its true-world transform stamp, camera/viewport revision, explicit request revision, destination identity/dimensions/texture revision/sample count, and clear color including exact alpha. Reading `getWorldTransform()` before that stamp includes movement across retained ancestors. Backend restoration invalidates all demand snapshots. A failed draw is not published as clean. The saved key is observed before drawing, so a custom producer that mutates state during drawing causes another frame.

The recovery subscription is installed only when the context first uses an on-demand image. Ordinary contexts acquire no additional recovery listener. The optional signal must support both subscription and removal; disposal removes the exact listener. An initial eager-subscription implementation broke add-only lifecycle test doubles and changed listener ordering during backend fallback. Moving the subscription to the capability's actual use preserves ordinary lifecycle behavior while retaining complete demand-cache recovery.

Inherited modulation above a selected subroot contributes to its effective content revision. Parent tint and alpha therefore invalidate that subroot's offscreen image. A parent group-opacity boundary belongs to the parent's presentation and is intentionally outside a view that renders only the child root; changing that outside composite does not invalidate the child image.

The snapshot deliberately excludes `RenderTarget.version`: selecting/restoring a View also changes that counter, so using it would invalidate an otherwise unchanged image on the next call. Physical destination changes are compared separately.

On-demand targets are exclusive retained images. External writes, untracked time uniforms and external GPU simulation publications require `preview.requestRender()`. Shared target composition uses `always`, with a clear issued once before the composing Views. `View.clear` clears the full target, not only its normalized viewport. Skipping `renderView` while a preview is hidden naturally stops drawing it; calling it again performs pending native preparation before deciding whether reuse is valid.

Texture presentation supports independent resolution and effects through existing Sprite/material/filter contracts. Applying a filter to the presentation sprite affects that image only. No mutable RenderPass is shared between pipelines, and no mandatory filter capture is added to ordinary Views.

### Explicit input coordinates

```ts
if (view.containsScreenPoint(pointerX, pointerY, app.width, app.height)) {
  const world = view.screenToWorld(pointerX, pointerY, app.width, app.height);
  setWaypoint(world.x, world.y);
}

// UVs span the displayed view's content, with (0, 0) at its top left.
const local = preview.uvToWorld(u, v, reusablePoint);
```

Viewport membership excludes right and bottom edges, so adjacent rectangles have one owner at a shared edge. Overlapping picture-in-picture presentations choose application-defined input priority. `uvToWorld` consumes content UVs; if a hit supplies UVs over an entire texture containing several subviewports, the application first normalizes into the selected subviewport. A future spatial surface must explicitly account for its UV orientation.

`Camera2D.project` and `unproject` operate in clip coordinates, independently of any output surface. Supplying an output object reuses it. The existing two-argument View screen conversions retain their unzoomed design-space semantics; the four-argument overload includes the normalized output viewport.

## Retention changes and their limits

The capture cache now holds at most four products across backend, target and explicit presentation identity, allocated only as needed. A View is an explicit presentation when `view.root` is the render root being drawn. Compatible view-independent captures may still share instructions. Per-view source-promotion history prevents alternating stationary cameras from masquerading as a moving camera. LRU promotion shifts the short array in place instead of allocating a removed-element array.

Legacy callers that supply a new positional View at every camera step keep the existing target-keyed source-promotion behavior. Keying every ephemeral View unconditionally would prevent a moving camera from reaching persistent-source selection and regress existing workloads. This compatibility choice is tested rather than inferred from the new API alone.

Collection failure aborts the selected capture and its promotion history. A partially collected frame cannot become the first successful frame of a persistent-source streak. Empty or aborted products are reused before evicting valid captures, including when a failed presentation was most recently selected. `RetainedCaptureSlot` also releases its owned cull rectangle during disposal.

The camera-independent source, persistent backend records and structural delta machinery remain shared. Moving, incompatible Views still use the existing current-membership `DerivedRootProduct` and persistent selection state. This candidate does not claim that every dynamic multi-view combination has independent persistent membership or avoids every camera-dependent upload. Four stable disjoint views are the concrete optimized case. A fifth incompatible capture uses bounded eviction rather than unbounded memory growth.

## Confirmed camera correctness defect

The old bounds-constraint implementation clamped center by unrotated width/height even when the camera was rotated. For a 200-by-100 camera at zoom 1.5 constrained to `(-50, -60, 400, 300)`, independent corner calculations reproduced an escape of about 33 world units at 37 and 90 degrees, and 36.5 units at 137 degrees.

The candidate uses absolute extents of the cached rotation basis. Rotation does not add repeated sine/cosine evaluation during constraints. An axis too large to fit remains centered on that axis. Shake retains its existing intentional overscan relative to the base framing. This is a correctness change for previously incorrect rotated constraints; axis-aligned behavior is preserved.

## Selected roots beneath retained ancestors

A View may select a subroot that is still parented beneath a retained transform boundary. The original collection path began below that boundary, while descendant render matrices deliberately remained group-relative. The resulting image omitted the retained ancestor's transform. The reduced native fixture reproduced the error on both backends: a child appeared at its local `(3, 4)` despite a translated, rotated parent. The ordinary-container reference passed.

The render-plan builder now supplies the missing inherited transform scope without reparenting the authored tree. A top-level group playback uses its true-world transform; nested group playback retains group-relative composition. World-space item culling and root-source selection are bypassed only for this relative-space entry, so the current implementation conservatively submits that subtree and relies on native clipping. That is a deliberate correctness cost for an arbitrary subroot beneath a retained boundary, rather than a claim of optimized per-view visibility for every such entry. Ordinary whole-root retention remains available.

The on-demand snapshot uses the existing true-world revision through an internal getter, adding no new node storage. The independent pixel reference inverts authored rigid bases at every pixel center and covers ordinary ancestry, one retained ancestor, and two nested retained ancestors. Moving only the outer retained ancestor redraws the image; an immediately repeated unchanged request reuses it. All ten multi-view browser tests passed across WebGL2 and WebGPU after these corrections, followed by 82 passing context/camera/retained-root unit tests in three files. An initial version of the new oracle used the wrong rotation sign; it was corrected to the documented ExoJS `R(-rotation)` convention before establishing the ordinary-pass/retained-fail result. Both that fixture error and the actual failing renderer evidence remain recorded.

A separate read-only review of [`RenderPlanBuilder._collectRoot`](../../../src/rendering/plan/RenderPlanBuilder.ts) and the group/retained `EnterGroup` paths in [`RenderPlanPlayer`](../../../src/rendering/plan/RenderPlanPlayer.ts) found no additional blocking issue. The entry supplies exactly the missing retained anchor, outermost playback resolves its complete world ancestry, and nested playback composes the existing group-relative basis once. The entry scope and culling suppression are balanced in `finally` blocks; unrelated whole-root source selection remains unchanged. This source review and the independent pixel oracle support correctness for the tested entry contract, while the conservative culling limitation remains explicit.

## API and migration decisions

| Existing contract                                         | Candidate                                                                               | Architectural and runtime consequence                                                                                                        | Migration, serialization and isolation                                                                                                                           |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| View owns pose and viewport                               | Camera2D owns pose; View owns presentation                                              | One extra camera object per legacy View, with existing matrices/vectors moved rather than duplicated. Shared cameras reuse projection state. | Existing constructor/accessor use remains valid. No node serialization format changes from this part. No spatial math dependency.                                |
| `new View(x, y, w, h)` and `View.from(...)`               | Both retained; options constructor added                                                | Legacy code need not allocate an extra facade or synchronize state.                                                                          | A View-created camera remains owned. Explicit cameras are borrowed.                                                                                              |
| View subclass overrides protected projection/bounds hooks | Existing owned-camera hooks preserved; specialize Camera2D for shared custom projection | Private subclass bridge preserves lazy dispatch and superclass continuation without changing ordinary View queries.                          | View subclasses reject the new explicit-camera option; use ordinary Views borrowing a Camera2D subclass. Custom public projection overrides migrate to Camera2D. |
| `CameraController(view)`                                  | Accepts View or Camera2D                                                                | One actual camera claim across shared presentations.                                                                                         | Public `controller.view` is now the union of the accepted targets; code reading viewport-only properties must narrow to View.                                    |
| `context.render(root, { view })` / `renderTo`             | Preserved; `renderView(view)` added                                                     | Explicit root/destination and optional demand reuse use the existing native plan/coordinator.                                                | Existing passes and custom renderers remain valid. No new required package/subpath.                                                                              |
| Two target-keyed capture products                         | Up to four compatible/presentation-keyed products                                       | Stable disjoint multi-view selection is retained; compatible views share.                                                                    | Positional ephemeral camera behavior is retained. Extra products are lazy and bounded.                                                                           |
| Camera-specific input uses manual inverse mapping         | Output-aware membership plus explicit screen/UV mapping                                 | No reflection or global camera swapping during dispatch.                                                                                     | Automatic cross-presentation widget capture/focus is not implemented.                                                                                            |

No universal camera, generic transform injection, additional Viewport wrapper, camera-owned canvas, or complete RenderGraph was introduced. A future `Camera3D` may expose orthographic and perspective modes within one spatial camera class, but that class needs real projection, frustum, clipping and depth conventions. It cannot be passed into the current 2D View/backend contract by a type assertion.

## Qualification inventory

[`camera2d.test.ts`](../../../test/rendering/camera2d.test.ts) checks authoritative shared state, independently calculated rotated projection/inverse, rotated bounds constraints, viewport edge ownership, rotated screen/UV mappings, runtime admission, camera ownership and controller lifecycle. Together with the existing View, RenderingContext, controller and lifecycle suites, the focused run passed 133 tests in five files at the documented intermediate implementation state. Final exact-head validation is recorded by the parent campaign.

The unchanged package-surface gate subsequently detected four removed View hook signatures across root and renderer-SDK exports. The implementation restored the actual hook behavior rather than adding declaration-only stubs. [`view-subclass-compatibility.test.ts`](../../../test/rendering/view-subclass-compatibility.test.ts) qualifies lazy cadence, authoritative camera state, superclass chains, class-field overrides, independent scalar projection/conversion/bounds results, nested-read failure retries and callback release despite throwing teardown listeners. These tests and the existing View/Camera2D/RenderingContext suites pass 122 tests across four files. The first run's sole failure compared `25.999999999999996` with integer `26`; the independent inverse-coordinate assertion now states a 1e-12 tolerance and the failed log is preserved. The public [`view-subclass-hooks.type-test.ts`](../../../test/type-tests/view-subclass-hooks.type-test.ts) covers both exported entrypoints, protected visibility, polymorphic `this`, field overrides and the Camera2D migration path. Fresh installed-package and package-surface qualification follow the source freeze.

[`rendering-context.test.ts`](../../../test/rendering/rendering-context.test.ts) adds shared-camera once-per-step updates, native reactive preparation before demand comparison, root/camera/target/request invalidation, recovery invalidation, failure/destruction during preparation, target ownership restrictions and exact clear-alpha changes. Existing rig and scene camera lifecycle tests were also exercised during implementation.

After the recovery-listener correction, the application lifecycle/destroy/fallback and context suites passed 178 tests in four files. The added ancestor-modulation context run passed 52 tests. The adversarial Camera2D/View destruction tests plus existing scene cancellation, audio teardown and lifecycle isolation suites passed 83 tests in five files. These are focused intermediate records, not a substitute for the final exact-head aggregate validation.

The focused retained-root/source/visibility/persistent-slot/partial-transform suite passed 111 tests in eight files. The new four-view regression verifies each view's recorded leaf identities and the absence of unnecessary source promotion. Early tests caught two real implementation mistakes during development: global source history leaked across view selections, and failed collection could leave a promotion streak. The final implementation uses per-capture history and explicit abort handling. A separate 58-test follow-up across Camera2D, controllers, camera lifecycle and retained roots passed after the independent-review fixes, including reuse of an aborted capture without evicting valid work.

[`_multiViewFoundation.ts`](../../../test/rendering/browser/_multiViewFoundation.ts), invoked by separate WebGL2 and WebGPU specs, checks every pixel of a 64-by-64 four-camera target across five frames, then changes one camera and verifies only the expected quadrant selection changes. The independent oracle uses authored solid colors and pixel quadrant membership. It also checks native target/view restoration and exact offscreen preview pixels after no-op reuse, tint mutation and camera movement. The expanded fixture verifies inherited parent modulation and exclusion of a parent composite boundary outside the selected subroot. All four browser tests passed again after those additions on the available diagnostic Chromium 158 profile. The canonical pinned Playwright browser was unavailable because its download returned HTTP 403; the alternate executable and launch identity are preserved in the campaign's evidence. This is software-renderer correctness evidence, not physical-GPU qualification.

The first browser fixture run failed before its intended preview assertion because a plain `{x, y, width, height}` was supplied to an API requiring `Rectangle.left/top`. The fixture now uses a real Rectangle, and that original failure remains recorded. A new mathematical test also initially demanded bitwise equality for inverse projection; it now states a 1e-12 numeric tolerance, consistent with floating-point division. Neither event is classified as a transient pass on retry.

The new canonical [`multi-view-capture-scaling.test.ts`](../../../test/perf/rendering/multi-view-capture-scaling.test.ts) exercises four disjoint static Views at 1,000 and 10,000 sprites, observing collection, source adoption/selection, capture commits, instances and actual recorded upload bytes. It is designed to run unchanged against baseline and candidate, including preserving the baseline's failing candidate assertions. This record reports matched structural counters; timing and allocation qualification remain separate. Instrumented diagnostic hooks are not timed, and no performance percentage is inferred from unit-test duration or SwiftShader.

Run the diagnostic fixture through the existing canonical project:

```bash
pnpm exec vitest run --project rendering-perf test/perf/rendering/multi-view-capture-scaling.test.ts --silent=false
```

For a matched baseline, copy this exact fixture into the same path of an independently installed and built baseline worktree, then run that command from each worktree. The fixture uses the baseline positional View constructor and a plain root assignment; it does not depend on Camera2D construction or `renderView`. Preserve the copied fixture hash, both runtime heads, command exit statuses, and each `MULTIVIEW_CAPTURE` JSON record. Candidate expectations are intentionally retained in the baseline run, so a baseline assertion failure documents the old behavior instead of concealing it. The fixture observes four warm-up frames and ten measured frames at each population; it reports every cell before asserting.

The matched source-stage run used an identical fixture and identical canonical harness files in both worktrees. The fixture SHA-256 was `d24fd078c43092502eb1f5a58a00356db543b2d1b460af045d3fde117a577488`; runtime source-tree fingerprints were stable across each run. The candidate passed both cells; the baseline retained both expected candidate-assertion failures. The first run omitted passing console output under the canonical reporter default, so both lanes were repeated with `--silent=false`; the initial logs and statuses remain preserved.

Both worktrees still had Git HEAD `3f12358929f48409275fb8e584d92b2a05939bb9` during this diagnostic; the candidate included uncommitted implementation changes. The baseline runtime source-tree SHA-256 was `db41100b48aff36dbcef29cb984176614dcdcd94625944e29de5f812f2f2d724`; the candidate source-tree SHA-256 for the recorded verbose run was `167372d37e862ee3dbedde210204302f3f2e0e559812dd74efe881e92f398f37`. Each digest covers sorted path/content hashes of tracked and untracked source files under `src/` and `packages/*/src/`, excluding the separately fingerprinted harness. The before/after digest matched within each run. Later implementation changes require final clean-head qualification; these observations are not represented as a final artifact or physical-hardware campaign.

| Structural observation                                 | Baseline, 1,000 sprites | Candidate, 1,000 sprites | Baseline, 10,000 sprites | Candidate, 10,000 sprites |
| ------------------------------------------------------ | ----------------------: | -----------------------: | -----------------------: | ------------------------: |
| Draw calls over 10 frames                              |                      40 |                       40 |                       40 |                        40 |
| Instances over 10 frames                               |                  10,000 |                   10,000 |                  100,000 |                   100,000 |
| Source selections over 10 frames                       |                      40 |                        0 |                       40 |                         0 |
| Recorded buffer-upload bytes over 10 frames            |                  40,000 |                        0 |                  400,000 |                         0 |
| Recorded transform-texture upload bytes over 10 frames |               2,621,440 |                        0 |                7,864,320 |                         0 |
| Leaf collection calls over 10 frames                   |                       0 |                        0 |                        0 |                         0 |
| Source discoveries during warm-up                      |                       1 |                        0 |                        1 |                         0 |
| Capture commits during warm-up                         |                       2 |                        4 |                        2 |                         4 |
| Leaf collection calls during warm-up                   |                   1,250 |                    1,000 |                   12,500 |                    10,000 |
| Source records retained at the end                     |                   1,000 |                        0 |                   10,000 |                         0 |
| Capture slots retained at the end                      |                       1 |                        4 |                        1 |                         4 |

Both implementations already avoid steady leaf collection. Separate bounded captures remove the repeated source selections and uploads for these four stationary disjoint cameras, while preserving draw and instance counts. Four initial capture commits replace the baseline's two commits and whole-source discovery. This fixture does not measure heap cost, CPU latency, driver cost or GPU execution, and it does not establish a percentage frame-time improvement. Final exact-head timing and hardware results belong to the parent qualification campaign.

### Canonical composite counter attribution

The structural CI gate exposed two exact-counter changes in the existing `exojs/current/webgl2/composite/200` workload. A matched native diagnostic used the unchanged canonical [`createExoJsAdapter`](../../../packages/exojs-bench/src/rendering/adapters/exojs.ts), archetype, seed `0xc0ffee`, 1280-by-720 output, and raw [`attachWebGl2Probe`](../../../packages/exojs-bench/src/rendering/structural.ts). It rendered nine frames and independently traced actual GL calls by rendering phase. The adapter's complete color-managed presentation path was retained: scene capture, downsampled blur, direct scene draw, additive overlay, then output transformation.

| Steady-frame observation                         | Baseline | Candidate |
| ------------------------------------------------ | -------: | --------: |
| Draw calls                                       |        6 |         6 |
| Actual `bindTexture` calls, including null binds |       31 |        33 |
| Actual upload calls                              |        5 |         3 |
| Buffer-upload bytes                              |    2,688 |     1,088 |
| Persistent scene draws                           |        2 |         0 |
| Retained scene draws                             |        0 |         2 |

The cause is per-target source-promotion history, rather than the increased four-slot capacity. This workload has only two scene targets, which already fit the baseline's two slots. The baseline's root-global rebuild streak interprets the second target's first collect as another unchanged rebuild and discovers a persistent source. The candidate records that history per capture, so each stationary target keeps its own clean retained product without promoting a source.

The native trace identifies the exact exchange. The baseline's [`WebGl2PersistentSlotStore.uploadOrder`](../../../src/rendering/webgl2/WebGl2PersistentSlotStore.ts) uploads 200 four-byte order indices for each scene presentation: two 800-byte `bufferSubData` calls every steady frame. The candidate omits both. Its two retained products own distinct transform and tint textures, so the direct scene presentation adds two bindings, on texture units 16 and 18. The two 528-byte blur uniform uploads and the 32-byte overlay geometry upload are unchanged. Every other phase's texture-bind count is unchanged.

The final complete RGBA framebuffers are byte-identical: both SHA-256 values are `fbb375c40366f128083e3236bec9c0fc3989a57595848abcb99015a2d47cb8dc`. Both contexts report no GL error. This establishes a concrete structural tradeoff: two extra bindings for two fewer uploads and no unnecessary source promotion. It does not establish a CPU or GPU latency improvement, and does not justify changing unrelated limits. Shared persistent records remain useful for genuinely changing selections; forcing stationary targets through that path solely to recover the previous bind count would restore the avoidable index uploads.

The diagnostic compared baseline `3f12358929f48409275fb8e584d92b2a05939bb9` with published candidate `a3f0c3280fd7b4fecd3f85b58f655e549c14d699` plus the two approved Sprite declaration-only `@internal` annotations. Both runtime trees remained unchanged during acquisition. The exact diagnostic fixture SHA-256 is `31f7577641cc8adb5d32b6f2e212d7c3f89e293a54c468a29f50c230fc455c9d`; the fixture, redirect configuration, canonical Vitest configuration, browser profile, adapter, archetypes and raw probe are byte-identical between worktrees. Source fingerprints cover sorted tracked path/content hashes under `src/` and `packages/exojs-bench/src/`: baseline `ec3b4289bdebcc06e8386172057cd04100c64d6e9b2633d776bda18fe3335093`, candidate `f72592cf6327658af1f79663a68e8d870c5583b98a7632edb994c57e2b9c6aba`. Diagnostic Chromium 158 used the canonical WebGL2 launch flags and reported ANGLE/Vulkan SwiftShader. The retained raw traces are untimed software-renderer evidence. The canonical structural gate remains responsible for acquiring and reviewing any exact golden changes across its complete guarded inventory.

The old [`target-slot-thrash.test.ts`](../../../test/perf/rendering/target-slot-thrash.test.ts) still asserted a two-product ceiling and therefore failed in CI. Its replacement keeps the existing single- and two-target checks and exercises four targets for ten steady frames with no misses or captures. It then touches the oldest target, verifies that a fifth target reuses the second target's exact product allocation, confirms all three survivors and the new capture replay without recollection, and verifies that returning to the evicted target reuses the next least recently used allocation. The cache remains exactly four products throughout. All five tests pass; the original failed CI and optional-suite runs remain preserved.

## Native example and spatial handoff

[`Orbital Survey`](../../../examples/showcase/orbital-survey.ts) uses native ExoJS cameras, sprites, retained asteroid scenery, directly parented exhaust attachments, and native UI widgets. Two or four views share one fleet update. Each viewport accepts its own world waypoint, including a rotated camera. A separate 592-by-448 RenderTexture shows the selected craft at half display scale; the native status display counts captures and reused frames. Holding the preview stops its redraws while flight and the other views continue. The preview also maps content UVs into its own coordinates. It uses actual catalog artwork, with resource teardown through scene ownership.

Actual native WebGL2 Playground capture verified startup, four-to-two-view switching, a world waypoint, and changing the preview craft with zero recorded errors. The independently inspected screenshots show two setup captures followed by 21 reused frames, and three captures after selection followed by 39 reused frames; startup is not claimed to require exactly one capture. Native canvas WebGPU initially hit device loss under the canonical diagnostic flags. That failure is preserved. The subsequent explicitly labeled Vulkan/SwiftShader diagnostic profile captured the real WebGPU Playground flow with zero recorded errors; independent inspection confirmed the complete four-view scene and two-view selection/waypoint state, with 25 and 52 reused preview frames respectively. Metadata identifies actual WebGPU, a Google SwiftShader fallback adapter, the browser/launch profile, source diff and built-artifact fingerprints. These provisional images establish observed software-renderer behavior, not physical hardware qualification or maintainer visual acceptance.

The subsequent spatial implementation can reuse destination ownership, texture presentation, producer-before-consumer pass ordering, scene update ownership, View-style input mapping and explicit invalidation concepts. The following still require specialized work:

- A spatial camera with 4-by-4 projection, orthographic/perspective selection, depth conventions, frustum bounds and ray construction.
- Spatial render source records, bounds, visibility and ordering. The existing rectangle-based capture tolerance is a 2D algorithm, not a generic frustum algorithm.
- A native spatial presenter/material that samples a 2D RenderTexture, or a spatial renderer that produces one for an ordinary 2D Sprite.
- Surface intersections, UV orientation and event forwarding with per-pointer presentation identity, focus ownership and capture teardown.
- Visibility-aware scheduling and asynchronous preview replacement that observes asset ownership/cancellation and a publication generation. The example uses already loaded textures and makes no asynchronous replacement claim.
- Source membership/cache accounting for several moving spatial cameras, with measurements of memory versus upload savings.

The VFX candidate's `DistortionPass` uses existing View construction, resize, center and `RenderingContext.renderTo`; `RefractionFilter` uses projection/inverse matrices and `RenderTexture.getViewport(view)`. Those signatures remain available. `GpuField` keeps its own backend-owned ping-pong history and publication revision. A field producer must run once before its consumers; an on-demand image consuming the field must request a new frame after publication. The camera split neither resets world-domain fields on camera motion nor absorbs their simulation into per-view rendering.

The [bounded VFX integration qualification](./vfx-compatibility.md) now records a successful strict source compile of the original field/distortion implementations and 71 passing original resource, distortion and composition tests against candidate Core. It also records the full-source limits: the independent VFX particle additions are absent from both baseline and candidate, and the newly inherited `Mesh.width` accessor requires an explicit migration of `EnergyBeam`'s thickness field. No VFX source or branch was changed; neither these unit checks nor the camera source audit claim complete VFX native-rendering qualification.
