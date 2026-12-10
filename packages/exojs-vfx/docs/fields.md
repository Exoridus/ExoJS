# GPU field ownership and integration

`GpuField` is the shared numeric resource used by the optional `@codexo/exojs/vfx` module. It owns two existing ExoJS `RenderTexture` objects and supplies domain, layout and publication metadata. It adds neither a renderer nor a particle dependency. Ordinary applications use `FluidField`, `DistortionField` and their presentation passes; `GpuField` is the advanced integration point for producers and consumers that already submit native shaders.

## Representation

The two surfaces are RGBA16F, nearest sampled, without mipmaps or alpha premultiplication. Their channels contain signed numeric values rather than display color. A value in R is not sRGB decoded, and A is a numeric channel whose meaning belongs to the producer. A presentation shader must convert density, temperature or other values to linear premultiplied color before ordinary scene compositing.

Construction accepts integer texture dimensions from 1 through 1024 on each axis. A pair uses `width * height * 16` logical texture bytes: 256 KiB at 128 by 128, 1 MiB at 256 by 256, and 16 MiB at the resource maximum. Driver objects and other effect resources add to those numbers. `FluidField` applies its own smaller maximum of 512 cells per axis and owns six pairs. Resizing reuses the same two texture objects; their backing storage is resized by the native backend.

The field requires renderable and blendable RGBA16F support, checked through the active backend's existing color-format capabilities. This accommodates the native ShaderFilter path, including its WebGL blend state. There is no unsigned RGBA8 fallback: it would change the meaning of negative velocities, pressure and displacement. The module does not require full-float filtering; its numerical shaders perform their own interpolation. Unsupported formats or dimensions fail explicitly before an initialized field is advertised.

RGBA16F provides signed values with a largest finite magnitude of 65,504 and roughly three decimal digits of precision. The resource does not make arbitrary producer shaders stable: each producer must bound its inputs, intermediate arithmetic and stored outputs. Fluid velocity, scalar and pressure bounds are documented in [the solver contract](solver.md). A long sequence of field passes rounds after every texture store and therefore cannot be assumed equivalent to an all-float32 solver.

## Domain and sample placement

`bounds` is an immutable copy of the axis-aligned domain `{ x, y, width, height }`. Coordinates and extents must remain finite when converted to shader float32, and extents must remain positive; individual solvers impose tighter stability ranges. The origin is the top left, with positive x right and positive y down. The domain can describe world coordinates, local effect coordinates or another explicitly chosen space. A field does not silently follow a camera, scene node or target size. Producers and consumers must agree on the same space.

`toUv(x, y, output)` computes top-left domain UV without clamping:

```ts
u = (x - bounds.x) / bounds.width;
v = (y - bounds.y) / bounds.height;
```

`units` records the main interpretation of stored samples: dimensionless `'scalar'`, displacement in `'domain'` units, or velocity in `'domain-per-second'`. `channels` is a descriptive RGBA tuple, not a shader decoder or unit conversion. Mixed-channel fields such as obstacle occupancy and wall velocity retain the more specific producer contract. A consumer must recognize both that contract and `layout`; it must not infer channel meaning from the texture format.

For `layout: 'center'`, texel `(i,j)` samples the domain at `bounds.origin + (i + 0.5, j + 0.5) * cellSize`. `FluidField.velocity` uses `layout: 'staggered'`: R is on the cell's right face and G on its bottom face. Its two components must be interpolated at different locations. With `g = (point - bounds.origin) / cellSize`, the fractional texel indices are:

| Sample                    | Fractional texel indices |
| ------------------------- | ------------------------ |
| Centered scalar           | `g - (0.5, 0.5)`         |
| Fluid horizontal velocity | `g - (1.0, 0.5)`         |
| Fluid vertical velocity   | `g - (0.5, 1.0)`         |

The packed velocity representation makes the pressure gradient and divergence operators compatible. Sampling RG together as if both values lived at cell centers would introduce a half-cell positional bias. `DistortionField.setMap` and `RefractionFilter` reject staggered fields; a caller must first reconstruct a centered vector field to use velocity as displacement. Temperature-driven refraction can instead sample the centered `fluid.scalars` channel directly through gradient mode.

## Native texture orientation

The coordinate domain is backend independent. Native render-target storage is not: after `prepare`, `orientation` is `-1` for WebGL2 and `+1` for WebGPU. A top-left domain UV becomes native storage UV as:

```ts
storageU = u;
storageV = 0.5 + (v - 0.5) * field.orientation;
```

For integer texel access, a top-left row `j` becomes `height - 1 - j` on WebGL2 and remains `j` on WebGPU. ShaderFilter's native fullscreen UV convention follows that backend distinction. The VFX shaders apply it once at their boundary and keep internal arithmetic in top-left domain coordinates. Do not copy a shader's UV flip into a consumer without identifying whether its input UV is already native or top-left.

This orientation describes render targets. A CPU `DataTexture` control table uploads row zero first and uses its own numeric texture contract; applying the render-target row flip to a source descriptor table would reverse source indices. Camera projection and viewport mapping are separate from either storage convention. `RefractionFilter` receives the actual camera and uses the texel-rounded capture viewport so lower-resolution and split-screen captures preserve the same mapping.

## Publication and lifetime

The `GpuField` object is stable. Its `texture` getter returns the latest borrowed read surface and `writeTexture` returns the other surface. Never retain one of those getters as a permanent field binding. A successful producer follows this sequence inside an explicitly ordered rendering phase:

```ts
field.prepare(backend);
producer.setUniform('uField', field.texture);
producer.apply(backend, field.texture, field.writeTexture);
field.swap();
```

`prepare` initializes both surfaces to zero through native child passes and otherwise performs no steady-state allocation or clear. `swap` publishes the completed write surface and advances `revision`. It does not submit work, wait for the GPU or perform a readback. The producer owns command order and must finish its write before publishing. The consumer resolves the live `texture` immediately before its native pass. Reading and writing the same texture is prohibited by this ownership contract even if the WebGL driver appears to tolerate it.

`generation` is the history epoch. Reset, texture resize, domain replacement and backend context/device loss advance it. `revision` advances on both publication and history invalidation. `RenderTexture.textureVersion` is not a replacement for these counters: allocation/upload metadata does not identify which numerical result the field currently publishes. A consumer cache may retain a result only when the field identity, revision and generation it depends on remain valid.

Preparation binds one backend identity after validating its capabilities and before clearing its surfaces. Multiple cameras and passes on that backend may share the field. Sharing it between applications with distinct backends throws; create a separate simulation for each backend. Context/device loss invalidates history, and recovery clears both surfaces before reuse. Preparation checks native context/device availability even before subscribing to lifecycle signals, so a field first prepared during recovery fails rather than declaring skipped clears complete. Cached format capabilities alone do not prove that the backend can currently initialize an attachment.

Ordinary VFX simulation and presentation entry points pause submission while the backend is unavailable, matching the native renderer's recovery behavior. They do not turn a transient outage into a repeated frame error. Direct `GpuField.prepare` remains strict: an advanced producer that bypasses those entry points must avoid calling it while the backend is lost and must not publish work that the backend skipped.

`reset()` marks history invalid and defers the clear to the next preparation. `reset(backend)` performs that initialization immediately. `resize` changes texture dimensions without changing the domain extent. `setBounds` replaces the mapping and resets history, because reinterpreting old samples under a different domain would silently move or rescale the simulation. Moving a camera across a fixed world-space fluid does not require a reset. A screen-space feedback effect must supply its own reset policy for camera changes and disocclusion.

Fields own their textures; consumers borrow them. Never resize or destroy a borrowed texture, and never destroy a field owned by `FluidField` or `DistortionField`. Explicit destruction releases both textures and backend lifecycle listeners. Resolving a destroyed field's texture, or a field whose borrowed surface was incorrectly destroyed, fails. Removing a source or destroying a presentation pass leaves caller-owned sources, fields and cameras intact.

## Particle sampling and GPU contributions

The integration boundary is a live numeric-field reference plus the known producer contract. The device-owned `GpuParticleProgram` strategy now samples centered or staggered velocity and centered density/temperature directly. It resolves the published texture after fluid execution and reconstructs MAC components at the offsets above. The field domain must match the particle simulation space. No CPU sample copy is required. The particle sampler uses a structural contract and does not import the VFX field runtime.

`ParticleFieldContribution` borrows that same population to deposit bounded centered scalar channels through an indexed indirect native WebGPU draw. The producer preserves the old publication in the other surface, adds kernels and publishes after submitting both passes. Its explicit visual saturation and one-step feedback policies are documented in [particle / field coupling](particle-field-coupling.md). Host-authored particles and WebGL2 remain separate paths; this contribution does not silently read them back.

Game logic can also contribute bounded persistent `FluidSource` objects or queue `FluidField.impulse` records. These small control descriptors are uploaded; the field contents stay on the GPU. `FluidField.project(backend)` projects externally produced velocity and refreshes diagnostics without consuming simulation time. Scalar contributions publish before the next fluid step or presentation pass. Simultaneous writers, staggered velocity deposition and direct event-weighted field scatter are not provided by the scalar contribution.

The native Lighting `DensityMedium` accepts the structural field contract without depending on VFX. It borrows the same live scalar publication for bounded Lightmap extinction of point, spot, line and Sun lights. See the [Lighting contract](../../exojs-lighting/docs-density-medium.md) for backend formats and unsupported lighting modes.

Secondary effects can sample centered density, temperature or distortion in the same manner. To avoid a rendering feedback cycle, first produce the numerical field, then sample it into a distinct presentation target, then composite that target. Several optical or visual layers can borrow one field without creating separate fluid simulations or per-source background copies.

## Qualification scope

`gpu-field.test.ts` exercises bounded allocation, signed texture configuration, backend identity, two-surface reuse, epochs, failure restoration and context/device recovery. `distortion-contracts.test.ts` independently checks publication caching, map rotation, camera transform packing, texel-rounded viewports, capture ordering, HDR target inheritance and ownership. These tests use backend stubs to isolate contracts. Actual GLSL/WGSL execution, numerical residuals, rendered appearance and physical-GPU cost require the browser and hardware qualification described by the effect's report; passing a stub test is not a GPU performance or pixel-correctness result.
