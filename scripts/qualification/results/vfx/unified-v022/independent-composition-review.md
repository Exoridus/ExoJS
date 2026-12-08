# Independent composition and asset review

## Review identity and method

- Reviewed revision: `f81eb34947bdd21140eeb510a694fc24d30aa9a0`.
- Reviewed Git tree: `b5faac92c300ef53b780c0c3f1209f4dd93c3764`.
- Review date: 2026-12-07.
- Reviewer: independent fields/lighting/transitions implementation agent (`/root/fields_recon`); the composition/asset runtime was authored by another agent.
- Method: read-only source and test inspection. The review did not execute new tests, builds, browsers or benchmarks and made no runtime changes. Reproduction descriptions below are derived from control flow, not claims of executed regressions.
- Scope: `VisualEffect`, `VisualEffectInstance`, `VisualEffectSystem`, `EffectParameters`, built-in particle/ring runtimes, custom-layer contracts, document normalization, native asset codec/factory, format/type generation and relevant composition/asset tests. Native component removal and loader dependency/cancellation paths were inspected to confirm ownership behavior.

The original findings are preserved below. Any later patch review belongs in a separate verification record; it must not overwrite this pre-fix evidence.

## F1 -- P1: detachment permits effect resurrection

**Pre-fix locations:** `packages/exojs-vfx/src/composition/VisualEffectSystem.ts:51-54` (`onDetach`), `:120-124` (`cancelAll`), and `:141-150` (`_requireAvailable`).

**Contract:** Registry detachment cancels active owned resources. Native nodes must not remain attached as unscheduled live effects after the system is detached.

`onDetach()` calls `cancelAll()` while `_root` is still live and without a detaching guard. `cancelAll()` iterates a snapshot. A custom layer destructor can call `system.play(otherEffect)` or replay its owner during cancellation. `_settle()` has already removed the previous run from the active set, so capacity is available. The fresh run is absent from the cancellation snapshot. The final `_root` assignment does not release it.

**Minimal reproduction structure:**

1. Construct an explicit `Container` root and `VisualEffectSystem({ root })`.
2. Register a custom layer whose destructor destroys its node, then once calls `system.play(ringDefinition)` when armed.
3. Play the custom effect, arm its destructor, and call `system.onDetach()`.
4. Pre-fix control flow leaves `activeCount === 1` and a native root child. A companion case calls `owner.replay()` instead of starting another effect.

**Required regression behavior:** No newly activated run survives detachment. Block activation throughout teardown, including with an explicit configured root; preserve ordinary post-detachment configured-root semantics outside the teardown operation if intended.

## F2 -- P1: settlement can destroy a replayed run and lose the old runtime

**Pre-fix locations:** `packages/exojs-vfx/src/composition/VisualEffectInstance.ts:629-653` (`_settle`), particularly owner removal at `:640` before the ownership snapshot at `:609-613` (`_disposeLayers`). The system's owner callback is `VisualEffectSystem.ts:78-81`.

**Contract:** Reentrant native callbacks cannot make old-run cleanup destroy a new run. Every run retains independent completion and releases exactly its owned runtimes.

`_settle()` invokes `_onSettled`, which removes the instance from its root, before capturing and clearing the old run's layer map. Native component scene-change hooks run synchronously during this removal: `ComponentRuntime._changeRuntime` invokes `Component._setRuntime`, which calls `onSceneChange` after scene ownership changes.

A component can replay the instance from its scene-exit callback. The fresh run activates while the old layer map remains populated. Its same-ID entries overwrite the old runtime entries while the old native nodes still exist. The original settlement then snapshots the current map and destroys the new run's layers. Old runtimes become untracked; the new run may complete empty on a later update.

**Minimal reproduction structure:**

1. Use a scene-owned root with active native component membership and a `VisualEffectSystem`.
2. Play a custom probe layer and attach a component to the returned instance.
3. In a one-shot `onSceneChange(previous)`, call `instance.replay()` when `previous !== null` and `this.scene === null`.
4. Capture the old `finished` promise and call `instance.cancel()` outside an instance update.

**Required regression behavior:** The old runtime is destroyed exactly once; the new runtime remains alive and accessible; the old completion resolves; the replacement completion remains pending; subsequent updates advance the replacement. Capture and clear old ownership before any reentrant owner-removal callback, then clean only the captured snapshot. Merely moving the owner callback after destruction is insufficient because a custom destructor may itself replay and a stale owner callback must not remove that new run.

## F3 -- P2: valid continuous-alpha parameter changes are silently discarded

**Pre-fix locations:** `packages/exojs-vfx/src/composition/EffectParameters.ts:35-43` (revision observation), `:96-104` (assignment equality), and `packages/exojs-vfx/src/composition/RingEffectRuntime.ts:49-54` (tint equality).

**Contract:** Typed native `Color` parameters preserve native color values, support independent copies, and propagate live in-place edits. `Color.a` is continuous; `Color.toRgba8()` is explicitly a quantized texture-pixel representation.

These paths compare colors through `toRgba8()`, which truncates alpha to eight bits. For the same RGB, alpha `0.5` and `0.501` pack identically. Assignment of the latter is discarded, leaving the stored alpha at `0.5`. In-place mutation to `0.501` changes the stored `Color` but does not increment the revision, leaving bound output unchanged. Ring rendering independently suppresses same-bin changes even when a binding is reapplied.

**Minimal reproduction structure:** Set a color parameter to a native color with alpha `0.5`, update once, then assign the same RGB with alpha `0.501`; inspect the stored parameter and bound native particle tint. Repeat by mutating `.a` in place. Exercise a ring binding separately.

**Required regression behavior:** Assignment and in-place mutation preserve and propagate sub-`1/255` alpha changes. Equality/dirty tracking must include exact alpha, not treat an RGBA8 pixel as the complete native color value.

## F4 -- P2: inherited object properties satisfy missing resource references

**Pre-fix location:** `packages/exojs-vfx/src/composition/effectValidation.ts:456-458`.

**Contract:** Effect documents reject particle texture IDs absent from their declared resource table before playback allocation.

The normalizer creates resources as an ordinary `{}` but checks a texture reference with `resources[definition.texture] === undefined`. `texture: 'toString'` and `resources: {}` therefore pass document and codec validation via `Object.prototype.toString`. The actual texture `Map` contains no such resource, and playback fails later.

This is a validation failure, not evidence that asset data executes JavaScript.

**Required regression behavior:** Reject inherited names absent from authored resources; accept the same identifiers when explicitly declared with valid resource records. Validate own-key membership.

## Additional inspected boundaries

No additional concrete asynchronous-loading ownership defect was identified in the reviewed paths. The native loader releases dependency scopes on failure/cancellation and rejects late candidates after the abort signal is set. Visual effect definitions and instances borrow textures; their documented contract requires the owning loader scope to remain alive for active instances. Absence of a second effect-local cancellation system is therefore not itself a leak finding.

Existing instance-level custom `instantiate`, `set`, `advance`, and destruction reentrancy regressions cover several previously repaired cases. F1 and F2 concern additional system/native-component callback boundaries that those tests did not cover at the reviewed revision.

## Follow-up verification

Pending a patch-ready notification. Record actual changed files, regression assertions, any observed test evidence supplied by the author, and the independent review outcome in a separate `independent-composition-review-verification.md` file. No repair is claimed by this original report.

## Root reviewer addendum -- F5: system destruction stops after a native component throws

This additional finding was supplied by the root reviewer during the repair review. It does not replace or expand the attribution of the four original independent findings above.

**Severity:** P1 ownership/teardown failure. **Pre-fix location:** `packages/exojs-vfx/src/composition/VisualEffectSystem.ts:126-138` at the reviewed revision (`destroy`).

`destroy()` sets `_destroyed = true`, then calls each active instance's `destroy()` without per-instance error isolation. A native component's `onDestroy` may throw; the native Component/Container/SceneNode teardown contracts propagate that error after their own cleanup. The exception interrupts the system loop before remaining instances are destroyed and before `_instances`/`_root` are cleared. Further `destroy()` calls return immediately because `_destroyed` is already true, leaving remaining live resources unscheduled.

**Minimal reproduction structure:** Play two owned effects. Attach a native component to the first instance whose `onDestroy` throws. Destroy the system. The first native node may finish its own cleanup, but the second effect must still be destroyed; system ownership and root children must be empty even though teardown reports the failure.

**Required regression behavior:** Attempt every owned instance's teardown, clear system ownership/root, then report accumulated failures. A throwing first instance must not prevent release of subsequent instances. Final independent repair verification is recorded separately.
