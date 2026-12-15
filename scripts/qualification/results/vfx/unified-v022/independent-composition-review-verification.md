# Independent verification of composition review repairs

## Decision and exact scope

**Accepted for the five reported defects, with no remaining concrete defect identified in the repair diff.** This is an independent source-and-regression review, not whole-repository production qualification.

- Reviewer: `/root/fields_recon`, who did not author these repairs.
- Date: 2026-12-07.
- Base revision: `f81eb34947bdd21140eeb510a694fc24d30aa9a0`.
- Base tree: `b5faac92c300ef53b780c0c3f1209f4dd93c3764`.
- Reviewed state: uncommitted repair diff against that revision, covering nine files listed below.
- SHA-256 of `git diff --binary f81eb34947bdd21140eeb510a694fc24d30aa9a0 -- packages/exojs-vfx/src/composition packages/exojs-vfx/test/composition-reentrancy.test.ts packages/exojs-vfx/test/composition.test.ts packages/exojs-vfx/test/effect-assets.test.ts packages/exojs-vfx/docs/composition.md`: `024026116e1b29305312509d6db8385573bc8e4a4d0298a4734d74f4f393f885`.

The original review remains in `independent-composition-review.md`, including the explicitly root-authored fifth finding. This verification does not alter those pre-fix findings.

## Repair checks

### F1 -- Activation during system detachment

`VisualEffectSystem.onDetach()` now marks `_detaching` and removes the published root before invoking cancellation. `_requireRoot()` rejects detached, detaching or destroyed systems; `play()` reaches that check before constructing an instance. A new owner replay preflight runs before `VisualEffectInstance.replay()` cancels or replaces its run/promise. Detachment's guard remains active throughout callbacks and its finalizer restores an explicit configured root only after teardown returns. Recursive detachment is a no-op; destruction during detachment prevents root restoration.

The new parameterized regression exercises both `play` and `replay` from a custom destructor, including a recursive `onDetach` call, with two active instances and an explicit root. Assertions cover empty ownership/root children, exactly one destruction per old runtime, unchanged completion-promise/run identity on rejected replay, cleanup of the second instance, and valid explicit-root playback after detachment completes.

**Result:** Accepted. Rejected replay cannot create an orphaned replacement promise or run during detachment.

### F2 -- Native component callback replay during settlement

`VisualEffectInstance._settle()` captures the old run and completion resolver, then `_takeLayers()` snapshots and clears that run's layer/dependency ownership before invoking owner removal. It subsequently disposes only the captured snapshot. If a native component callback replays, the replacement map/resources remain outside old-run cleanup. Final outcome/state writes are guarded by the captured run ID, and the captured resolver settles the old promise.

Owner-removal exceptions are captured instead of skipping cleanup/completion. Layer unlink and custom destruction are attempted separately, so a failed unlink cannot suppress the destructor. Teardown errors retain a failed original outcome's error when aggregated.

The regression uses an actual native `SceneDirector`, `Scene`, `SystemRegistry` and `Component.onSceneChange` callback; it does not call private settlement hooks. Assertions cover old completion, new promise identity, undefined new outcome, native scene/root membership, active-system ownership, old/new destructor counts, exact surviving child and later advancement. Final destruction verifies the replacement is released once too.

**Result:** Accepted. The old resolver and old resource snapshot are independent of the replacement run.

### F3 -- Continuous native color alpha

`EffectParameters` keeps one reusable RGB/alpha snapshot per declared color. In-place observation compares packed RGB (which is exact for native integer RGB channels) and exact alpha separately. Parameter assignment uses native `Color.equals`, verified in `src/core/Color.ts` to compare each provided channel without RGBA8 quantization. `RingEffectRuntime` uses the same exact equality.

The regressions exercise both assignment and in-place mutation from alpha `0.5` to `0.501`, explicitly prove the two values pack to the same RGBA8 value, and assert the stored parameter plus particle and ring native tint values retain `0.501`. They also verify caller-color isolation and no ring-child recreation on an unchanged subsequent update.

**Result:** Accepted. The repair preserves continuous alpha and still coalesces unchanged values without per-frame snapshot allocation.

### F4 -- Own resource-reference membership

Particle texture validation now uses `Object.hasOwn(resources, definition.texture)`. Parameterized tests cover `toString`, `valueOf` and `hasOwnProperty`: missing inherited names are rejected by both definition construction and the asset codec, while explicitly authored resources with those identifiers are accepted and normalize consistently.

**Result:** Accepted. A prototype member cannot stand in for an authored resource, and valid own identifiers remain usable.

### F5 -- Continue destruction after a native component throws

`VisualEffectSystem.destroy()` keeps destruction closed to new activation, iterates a snapshot, catches each instance failure independently, and clears the active set/root in `finally`. It reports failures only after all instances have been attempted, preserving a single original error or aggregating multiple errors. Repeated destruction remains a no-op.

The new test attaches a native `Component` whose `onDestroy` throws to the first of two active instances. It asserts the expected error is reported, both instances are destroyed, ownership and root children are empty, both owned runtimes are destroyed once, both effect completion promises settle, repeat destruction does not throw, and the borrowed root survives.

**Result:** Accepted. The first failing native teardown cannot strand later owned effects.

## Observed regression evidence

These commands were run by the author/coordinating agent; this reviewer inspected the retained logs and the actual test assertions. This reviewer launched no tests, builds, browsers or benchmarks.

| Evidence                                         | Observed result                                                                                                                                              |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `composition-review-before.log`                  | Original review regressions produced failures, including exact-alpha loss and inherited texture-reference acceptance. Retained summary: 8 failed, 50 passed. |
| `composition-native-scene-registered-before.log` | Actual native component replay reproduced the old-runtime leak: old destruction count was 0 instead of 1.                                                    |
| `composition-review-after.log`                   | First four repairs: five focused files, 61 tests passed.                                                                                                     |
| `composition-destroy-before.log`                 | Fifth finding reproduced: the second instance remained undestroyed after the first native component threw.                                                   |
| `composition-review-final.log`                   | Final repair batch: five focused files, 62 tests passed.                                                                                                     |

All evidence paths are under `evidence/vfx-unified-v022/`. Earlier failed logs remain intact. Narrow lint/typecheck and later production gates are the coordinating agents' responsibilities and are not inferred from this review's acceptance.

## Reviewed files

- `packages/exojs-vfx/src/composition/VisualEffectSystem.ts`
- `packages/exojs-vfx/src/composition/VisualEffectInstance.ts`
- `packages/exojs-vfx/src/composition/EffectParameters.ts`
- `packages/exojs-vfx/src/composition/RingEffectRuntime.ts`
- `packages/exojs-vfx/src/composition/effectValidation.ts`
- `packages/exojs-vfx/test/composition-reentrancy.test.ts`
- `packages/exojs-vfx/test/composition.test.ts`
- `packages/exojs-vfx/test/effect-assets.test.ts`
- `packages/exojs-vfx/docs/composition.md`

Documentation changes match the repaired contracts: exact alpha observation, native component replay isolation, and detachment blocking until cleanup completes. No public asset schema, broad architectural rewrite, threshold reduction or workflow/security relaxation was introduced by this repair diff.
