# Persistent and advected GPU history

`FeedbackField` composes a persistent numeric field from another centered `GpuField`, optionally transporting its old history with a centered or staggered velocity field. It is an independent consumer of `FluidField.velocity`, demonstrating the GPU sampling boundary intended for other effects and future particle integrations. It never reads simulation texels back to the CPU.

```ts
import { FeedbackField, FluidField } from '@codexo/exojs/vfx';

const smoke = new FluidField({
  width: 128,
  height: 128,
  bounds: { x: 0, y: 0, width: 640, height: 480 },
});
const heatHistory = new FeedbackField({
  width: 96,
  height: 72,
  bounds: smoke.bounds,
  velocity: smoke.velocity,
  decay: 0.8,
  maxValue: 16,
});
heatHistory.setSource(smoke.scalars, 0.4);

// Scene update, in seconds.
smoke.update(delta);
heatHistory.update(delta);

// An ordered native render pass: producers first, dependent history second.
smoke.execute(context.backend);
heatHistory.execute(context.backend);

// A following shader or field renderer samples heatHistory.field.texture.
```

This transports old density/heat marks and integrates new ones; it does not display them automatically. The channels are numeric RGBA, with no sRGB conversion, opacity interpretation or scene-color capture. Heat haze, energy accumulation, lingering marks or motion fields choose their own presentation. A scene-color afterimage additionally needs an explicit color acquisition boundary and a deliberate camera history policy.

## Time integration

For history `H`, source rate `S`, gain `g`, decay rate `lambda` and time step `dt`, each step computes:

```text
Hnew = sample(Hold, point - velocity(point) * dt) * exp(-lambda * dt)
     + sample(S, point) * g * (1 - exp(-lambda * dt)) / lambda
```

At zero decay, the source multiplier is exactly `dt`. The implementation uses `expm1` when forming uniforms so a very small nonzero decay does not lose its source contribution through cancellation. This is the exact constant-source exponential-decay integral before storage rounding. Advection and source variation remain a split, sampled approximation; it is not a mass-conserving transport scheme. Every channel is clamped to `[-maxValue, maxValue]` after the step, bounding energy even with zero decay or signed source gain.

The fixed time step defaults to `1/60` second and supports `1/240` through `1/20`. At most four substeps run per execution by default, configurable from one to eight. `stats.droppedTime` records excess catch-up time. Several renderers may call `execute` in the same frame; queued steps are consumed only once. Pausing does not accumulate wall-clock time. An absent source leaves only advection and decay; an absent velocity leaves local accumulation and decay.

## Sampling contract

All input fields must use the same rendering backend. Source fields must be centered and have the same units as the owned history; scalar is the default, with `units` available for persistent displacement or other numeric quantities. Velocity is explicitly in `domain-per-second` units. Input resolutions and domain rectangles may differ from the history's. Each sample maps through the input's own bounds rather than stretching one texture to another by assumption.

Centered vectors use the ordinary cell-center bilinear footprint. Packed MAC velocity reconstructs horizontal R from right-face locations and vertical G from bottom-face locations independently. Values outside an input's domain are zero. History transported outside its own rectangle is discarded; there is no implicit wrap or clamp-to-edge streak. Bilinear history sampling is dissipative. This generic temporal consumer does not use a fluid obstacle mask or implement authoritative collision response.

Source and velocity surfaces are borrowed. Resolve their producer before history execution, then resolve the history's current texture before each consuming pass. The history owns two persistent RGBA16F surfaces, uses one native shader pass per step, and allocates no new render textures per frame. Logical storage is `width * height * 16` bytes, with dimensions bounded by `GpuField` to 1024 per axis. `stats.cpuSubmissionMs` is CPU elapsed submission time, not GPU duration.

## History invalidation and recovery

`reset`, resize and a changed domain rectangle discard history and queued time. Resizing preserves the domain rectangle and leaves borrowed producers untouched. Changing the source or velocity keeps existing history; call `reset` when the semantic effect changes. Camera movement, zoom or DPR changes do not reset a field anchored in domain/world coordinates. A caller using screen coordinates must reset when the camera or screen mapping changes.

Context/device loss invalidates the surfaces. Ordinary `execute`/`simulate` calls skip unavailable backends safely, preserving only bounded queued time. Recovery clears history before writing again. Advanced direct `GpuField.prepare` still diagnoses unavailable or cross-backend access. Destroying a history releases only its own shader and surfaces; it never destroys the fluid field or other borrowed source/velocity.

## Qualification

Unit coverage checks the source integral for zero, near-zero and ordinary decay rates, the bounded accumulator, source/velocity validation, mismatched domain mappings, separate MAC metadata, safe read/write surfaces, resize/recovery and ownership. Actual shader qualification uses the browser suite: constant-source accumulation and decay have an analytic ODE reference, while a manufactured linear MAC velocity and an affine history provide an independent exact interpolation/translation fixture away from boundaries. Half-float stores introduce rounding each step, so cross-backend tolerances must account for accumulated storage error.
