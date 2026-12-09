# Independent final foundation review

This focused review was performed by a separate reviewer against the foundation candidate based on `next` revision `3f12358929f48409275fb8e584d92b2a05939bb9`. The reviewer did not implement the production corrections. Final qualification records identify the committed runtime and harness; this review does not certify physical GPU performance or maintainer visual acceptance.

## Result and resolved ownership finding

No unresolved substantive finding remains within the reviewed scope.

The reviewer independently reproduced a P2 ownership defect in `Container.destroy()`: descendant teardown ran before the parent became unavailable. A child's `Component.onDestroy()` could call `parent.addChild(newChild)`, leaving a live child linked to a destroyed parent. The canonical source-runtime probe reproduced this for both `Container` and `Sprite`: destruction returned without error, the parent was destroyed, and its child count was one.

The correction reuses the existing lifetime field for live, hierarchy teardown and base teardown states. Container enters teardown before descendant callbacks. Admission rejects both destroying destinations and destroying children; component attachment and preparation also respect that state. The superclass continuation remains valid, while recursive public destruction returns without repeating cleanup. No additional leaf field or allocation is required.

The reviewer reran the original probe after correction. Both parents finished with zero children; the supplied child remained live and unparented, the original child was destroyed, and the admission error was surfaced. Related source review verified first-error preservation across detach, component, cached-target, retained-resource and borrowed-filter failures. Drawable and sprite cleanup completes in `finally`; retained disposal occurs after lifetime entry and balances its consumer registration.

## Final bounded subclass review

The final read-only follow-up inspected these corrections against the shared lifetime semantics:

- [`AnimatedSprite.destroy()`](../../../src/rendering/sprite/AnimatedSprite.ts) guards repeated destruction, unregisters playback and releases its signals and owned clip rectangles even when superclass teardown throws. Native animation deregistration does not invoke an application callback on this class.
- [`Video.destroy()`](../../../src/rendering/video/Video.ts) attempts superclass teardown, playback stop, owned texture disposal and both audio disconnections independently, then clears its signals. It preserves the first error and clears audio ownership before disconnection. The originally allocated video texture is released even when `Sprite.texture` has been replaced; the replacement remains borrowed.
- [`FrameTexture.destroy()`](../../../src/rendering/texture/FrameTexture.ts) releases an owned source after base destruction completes, including when a texture listener threw. A reentrant call during base texture notification observes incomplete destruction and does not release the still-usable source. Borrowed sources are never destroyed. Source errors cannot replace an earlier texture error, and repeated destruction does not retry disposal.

The reviewer found no substantive cleanup, reentry or source-ownership flaw in these final changes. The permanent regressions inspect observable signal release, clip removal, video-frame callback cancellation, independent audio disconnection, borrowed-resource survival and error ordering. The frame-source fixture deliberately combines listener reentry, a throwing listener and a throwing source destructor.

## Other reviewed foundation paths

| Area                                             | Conclusion                                                                                                                                                                                                                              |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backdrop blending, alpha masks and group opacity | Opacity and coverage are resolved into the source before blending against the real enclosing destination. Coverage is not applied twice. Acquired temporaries unwind in `finally`; borrowed masks remain borrowed.                      |
| WebGL2 backdrop capture                          | Scissor is disabled for the storage-sized blit; target rebinding and scissor restoration run in `finally`.                                                                                                                              |
| Structural indices and lazy child storage        | Invalid indices reject before mutation. Empty reads and rejected insertion do not allocate a child array. The first actual insertion materializes the mutable list.                                                                     |
| Retained subroot and barrier scopes              | An inherited anchor scope restores authored world pose for a selected subroot. A retained owner's barrier content has its own transform entry. Outermost playback uses true-world matrices; nested playback composes relative matrices. |
| Serialization and JSX                            | Native dimensional admission is checked at runtime. Provisional deserializer ownership supports rollback; generic drawable children respect serializer ownership and do not duplicate container child handling.                         |

The reviewer inspected the independent blend and authored-point pixel references in the browser fixtures but did not execute browser tests during this review.

## Legacy extension compatibility follow-up

After the unchanged package-surface gate identified missing legacy declarations, the reviewer inspected the frozen [View](../../../src/rendering/View.ts) compatibility bridge, the error-only [Camera2D](../../../src/rendering/Camera2D.ts) invalidator, restored Sprite scope overloads and their focused fixtures. No substantive source-level state, reentry, ownership or type-exposure defect was found.

The protected `View.updateTransform()` and `updateBounds()` signatures retain polymorphic `this`. A private camera subclass dispatches these hooks lazily for View subclasses, including deeper inheritance and class fields initialized after `super()`. Reentrant getters continue through native calculation instead of recursively invoking the hook. A failed hook rearms translation, rotation, scaling, inverse and bounds channels, so a partially modified matrix cannot become the next retry's clean basis. Destruction clears the callbacks before native camera teardown, including when a destruction listener throws.

Ordinary Views still construct or borrow an ordinary Camera2D and query it directly; only View subclasses allocate bridge state and callbacks. Every View subclass rejects the newly introduced camera-borrowing option before claiming the supplied camera. Shared custom projection uses a Camera2D subclass with ordinary Views. The qualified compatibility contract covers the protected recomputation hooks; arbitrary public projection overrides migrate to Camera2D, as documented in the [view report](views.md).

Sprite's legacy one-argument scope overloads remain public; the optional validation overload and implementation are internal. Their runtime logic is unchanged. The bridge class is not exported, the public camera property remains typed Camera2D, and the error-retry helper is protected and internal. Final emitted declaration and installed-consumer checks remain parent qualification gates rather than conclusions inferred solely from these source annotations.

The reviewer inspected all ten [runtime compatibility cases](../../../test/rendering/view-subclass-compatibility.test.ts) and the [public type fixture](../../../test/type-tests/view-subclass-hooks.type-test.ts). The implementation agent's frozen evidence reports 122 tests passing across four suites, a successful strict scoped type check and passing named lint. An initial exact floating-point assertion observed `25.999999999999996` against `26`; the retained failure was resolved by a `1e-12` numerical tolerance without changing runtime behavior. The manifest at `.workspace/foundation/views/legacy-view-hooks-manifest.json` records input and log fingerprints. The independent reviewer performed no additional runtime execution for this follow-up.

## Evidence classification and limits

The reviewer personally executed only the coordinated source-runtime ownership probe, before and after repair. The original exit code was 1 and the corrected exit code was 0. The probe source, both logs, the pre-fix focused diff and before/after source fingerprints are preserved with the qualification evidence. These are independent diagnostic observations, not timing measurements.

The maintained regression for the same admission and cleanup contracts can be rerun through the canonical unit project:

```sh
pnpm exec vitest run --project exojs test/rendering/node-destruction-reentrancy.test.ts
```

The implementation agent's preserved logs were separately inspected: the initial lifecycle fixtures reproduced 13 failures; the bounded animation/video follow-up reproduced six more. Video callback-cancellation failures then exposed the downstream owned-frame-source defect. The final focused run passed 12 files and 336 tests. All 1,646 test source files typechecked with zero diagnostics; named lint passed. Those suite executions belong to the implementation agent, not the independent reviewer. The intermediate fixture failure expecting null instead of the public empty filter list remains recorded; its corrected assertion retains the ownership and cleanup checks.

Relevant enduring fixtures are [`node-destruction-reentrancy.test.ts`](../../../test/rendering/node-destruction-reentrancy.test.ts), [`video.test.ts`](../../../test/rendering/video.test.ts) and [`frame-texture.test.ts`](../../../test/rendering/frame-texture.test.ts). Additional ownership evidence is described in the [transform and graph review](transform-review.md).

This review did not run builds, browsers or timing workloads. Arbitrary extension overrides must still follow the documented guarded-super-call and `finally` cleanup contract. Aggregate CI, installed-package checks, backend pixels, human visual acceptance and physical hardware qualification remain separate gates.
