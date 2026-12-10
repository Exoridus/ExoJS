# Shared particle / field resources

`GpuField` remains an optional native VFX resource. The particle sampler and Lighting density consumer depend on structural numeric-field contracts, not on its implementation or on each other. Core does not import VFX. This keeps one resource identity usable across these systems without introducing another mandatory resource manager or moving an optional simulation into Core.

The shared contract retains a top-left domain, explicit channel semantics and units, centered or staggered layouts, backend texture orientation, distinct read/write publications, history generations and externally owned resources. Origins and extents remain separate values. Consumers validate the coordinates they actually upload: camera-relative renderers and particle deposition rebase on the CPU, while the absolute-coordinate particle sampler requires distinguishable Float32 domain corners.

## Native device coupling

`ParticleSystem.setGpuFields()` samples the producer's latest publication on each device update. A velocity field uses domain units per second; a fluid MAC field stores right-face velocity in R and bottom-face velocity in G. Centered scalar R/G channels supply density and temperature to declared Float32 particle attributes. The particle module imports no VFX runtime.

`ParticleFieldContribution` supplies the opposite direction. It borrows an ordinary `ParticleSystem` using `gpuProgram` and a centered scalar `GpuField`. The instance buffer and indexed indirect count feed one native additive draw; no CPU particle objects, field download or population-count readback are needed.

```ts
import { FluidField, GpuParticleProgram, ParticleFieldContribution, ParticleSystem } from '@codexo/exojs/vfx';

const fluid = new FluidField({
  width: 144,
  height: 72,
  bounds: { x: 0, y: 0, width: 1200, height: 560 },
});
const particles = new ParticleSystem({
  capacity: 2048,
  simulationSpace: 'world',
  gpuProgram: new GpuParticleProgram({
    attributes: { density: 'f32', temperature: 'f32' },
    stages: [{ lifetime: 2, velocityY: -80 }],
  }),
});
particles.setGpuFields({
  velocity: fluid.velocity,
  scalars: fluid.scalars,
  densityAttribute: 'density',
  temperatureAttribute: 'temperature',
  velocityInfluence: 1.4,
});
const contribution = new ParticleFieldContribution(particles, fluid.scalars, {
  radius: 18,
  rates: [0.3, 0.35, 0, 0],
});
```

Execute pending fluid work, then update particles, then call `contribution.deposit(backend, delta)`. The next fluid step transports the resulting density and temperature. Rendering and Lighting may immediately sample the publication. Multiple cameras reuse it; they must not each call `deposit` for the same simulation step. The native `vfx/particle-fluid-coupling` example consumes a pending step only once in its draw phase and demonstrates this ordering.

The producer copies the old publication into the distinct write surface, closes that pass, deposits kernels and submits the native draw before swapping field surfaces. No pass samples a texture it is writing. Feedback has an explicit one-step delay. Sources destroyed during their lifetime suppress subsequent deposition; device replacement resolves the new population and recreates only the contribution's owned buffers. Destroying the contribution leaves both the particle system and field alive.

## Snapshot outputs and particle distortion

`accumulate: false` turns the contribution into a per-step snapshot: the write surface is cleared instead of receiving the previous publication, and each kernel peaks at `rates` rather than `rates * delta`. Nothing carries over between steps, so a snapshot field needs no decay and suits consumers that want only the current particles.

A snapshot field drives distortion directly. `DistortionField.setMap(field, { mode: 'gradient' })` reads the spatial derivative of a scalar channel, so every particle bends the background around its own kernel without a scene capture per particle and without a CPU copy:

```ts
const haze = new GpuField({ width: 128, height: 128, bounds: fluid.bounds });
const hazeDeposit = new ParticleFieldContribution(particles, haze, { radius: 10, rates: [4, 0, 0, 0], accumulate: false });
const distortion = new DistortionField({ width: 128, height: 128, bounds: fluid.bounds });
distortion.setMap(haze, { mode: 'gradient', strength: 2 });

// Each step, after particles update and before the distortion consumer:
hazeDeposit.deposit(backend, delta);
```

The gradient of the compact kernel points toward the particle; the sign of `strength` selects whether the stored displacement points toward or away from it. One `DistortionPass` then refracts the background once for all particles together.

## Velocity forcing and event splats

A program created with `exportMotion: true` publishes each live particle's velocity and stage next to its draw instance (16 bytes per particle). Two contribution options build on it:

- `mode: 'velocity'` deposits the particle velocity, scaled by `rates[0]`, into a velocity field. On a staggered field such as `FluidField.velocity` each component lands on its own face: x half a cell right of the texel centre, y half a cell down, matching how the solver and the particle field sampling read them. Particles moving through the fluid drag it along.
- `stage` deposits only particles of one program stage. An event rule that spawns a one-step stage on `death` or `collision` turns those events into weighted splats without reading anything back.

```ts
const program = new GpuParticleProgram({
  exportMotion: true,
  stages: [{ lifetime: [0.6, 1.2], velocityY: [-140, -80], events: [{ on: 'death', stage: 1 }] }, { lifetime: 0.02 }],
});
const wake = new ParticleFieldContribution(particles, fluid.velocity, { mode: 'velocity', radius: 14, rates: [0.8, 0, 0, 0] });
const puffs = new ParticleFieldContribution(particles, fluid.scalars, { stage: 1, radius: 20, rates: [2, 1.5, 0, 0] });
```

Velocity increments are bounded the same way as scalar ones: the aggregate peak per call stays within 4096 domain units per second, using the device count and each particle's own speed. This is an artistic momentum source; use the conservative exchange below when momentum and carried amounts must balance.

## Conservative two-way fluid exchange

`FluidParticleCoupling` couples a device particle population with a `FluidField` so that particles are dragged toward the local fluid velocity and the fluid is pushed back by exactly the momentum the particles gained. It also moves finite carried density and heat from particles into the fluid. `ParticleFieldContribution` stays the bounded visual source; the exchange is the conserving one. Both require WebGPU and a `GpuParticleProgram`.

```ts
const program = new GpuParticleProgram({ stages: [{ lifetime: 20, attributes: { heat: 2 } }], attributes: { heat: 'f32' } });
const coupling = new FluidParticleCoupling(particles, fluid, {
  mass: 0.05,
  dragRate: 20,
  carriedTemperature: 'heat',
  temperatureRelease: 4,
});

coupling.attach(backend); // once the backend exists; call again after fluid.resize()

// per step, in this order
fluid.execute(backend);
particles.update(Time.seconds(dt));
coupling.apply(backend);
```

### Update ordering

1. `fluid.execute` publishes fluid version N.
2. `particles.update` runs one extra compute dispatch before the particle step. Each live particle of an exchanging stage reads version N once, computes the exchange from its own state and that texture, adds integer increments for the faces and cells it touches to a shared int32 accumulator, and then changes its own velocity and carried amounts by exactly those integers.
3. `coupling.apply` adds the accumulator to the velocity, density and temperature fields, publishes them as version N+1 and clears the accumulator. The next fluid step starts from N+1.

Both sides therefore use the same inputs and the same numbers: the fluid never recomputes the exchange, it consumes what the particle step recorded. Integer atomics make the result independent of invocation order. Nothing is read back and no particle is visited by the CPU. Two particle updates before one `apply` read the same fluid version and their increments add.

### What is exchanged

Per axis a particle samples the four faces of its bilinear stencil (x on right faces, y on bottom faces, each component on its own face set), averaged with weights `w`. With particle mass `m`, fluid density `rho`, cell area `A` and drag rate `k`:

```text
sampled = sum(w_f u_f) / sum(w_f)            (over exchangeable faces)
mu      = m * sum(w_f^2) / (sum(w_f)^2 * rho * A)
beta    = (1 - exp(-k dt)) / (1 + mu)
J       = m * beta * (sampled - v)            particle gains J
du_f    = -J * w_f / sum(w_f) / (rho * A)     face f loses it (adjoint of the sampling stencil)
```

For an isolated particle the relative velocity `sampled - v` decays exactly as `exp(-k dt)` per step, so the result is independent of the step size and, through `rho * A`, of the grid resolution. `mu` accounts for the sampled fluid velocity moving as the fluid pays for the impulse; it keeps the exchange monotone. Carried amounts decay by `1 - exp(-rate dt)` of what a particle still holds; the released amount is added over the four stencil cells as concentration (amount divided by `A`) and subtracted from the particle's attribute. Finite carried amounts are the contract: a particle never releases more than it carries, because increments are truncated toward zero before the particle's own attribute is reduced.

### Boundaries and solids

An exchangeable face has fluid on both sides. Faces on a solid cell, on a `FluidObstacle` or on a domain wall never receive momentum, and solid cells never receive scalars. The stencil is renormalized over the exchangeable faces, so the particle is dragged toward the average of the open faces and the full impulse lands on them. When no face or cell of the stencil is open the particle is not coupled in that step and keeps its state. Particles outside the field domain are not coupled. No momentum is sent into a wall.

### Event-driven contributions

`stages` selects the program stages that exchange. A short-lived stage spawned by a `death`, `collision` or `periodic` event rule that inherits the carried attribute releases that amount at the event location, like the splats of `ParticleFieldContribution`, but with the amount accounted for. `inheritAttributes` copies the attribute to every child: with `count > 1` the children together carry more than the parent did, so give each child the stage's own default or use `count: 1`.

### Conservation contract

In exact arithmetic of the recorded increments, for each axis, `sum(m v)` over the particles plus `rho A sum(u_f)` over the faces is unchanged by an exchange step, and each carried amount plus `A` times the matching fluid concentration is unchanged. The unit of the increments is 2^-14 of a face velocity or concentration per particle and step, and the particle side is derived from the integers, so quantization does not break the balance. What is not conserved:

- Publishing into RGBA16F rounds each cell once per step. The conversion may round to nearest or toward zero, so published totals agree to one half-float ulp per written cell per step, not to float32.
- A projection removes the divergent part of the velocity. With solid or wall faces, pressure forces on them change the total, and open boundaries change it too. Compare totals before and after the exchange of the same step (the exchange is conservative in isolation), not across `fluid.execute`.
- Fluid-side dissipation, buoyancy, wind, vorticity confinement, sources, scalar clamping at 32 and advection diffusion are sources and sinks of their own.
- Stability is per particle. Many particles in one cell can each take a full share of the same face; keep the total mass per cell well below `rho * A`, or lower `dragRate * dt`.

### Ownership

The coupling owns the accumulator buffer (16 bytes per fluid texel) and two small pipelines. The particle population owns its exchange pipeline and parameter buffer. The field and the population stay externally owned. The fluid must not be resized without calling `attach` again. Device loss rebuilds the owned resources on the next `attach` or `apply`. While exchange is bound, the legacy velocity relaxation of `velocityInfluence` is not applied to velocity.

## Numeric and ownership boundaries

The compact radial kernel is `max(0, 1 - distance² / radius²)²`. Each channel rate specifies its peak scalar increment per second per particle. The fluid density and temperature channels are dimensionless visual scalars; temperature is not measured in Kelvin. For example, a heat rate of `0.35` adds `0.35 * delta` at one particle's kernel center before contributions from overlapping particles. It is not a resolution-independent total mass specification. Radius is measured in world/domain units, so local particle positions first receive the source's native world transform. World simulation uses the identity transform and remains independent of later attachment motion.

Before deposition the prior scalar values are limited to ±16000. The shader uses the actual device population count to limit aggregate peak increments to ±4096 per call. This is a bounded visual saturation policy that keeps dense overlap finite in RGBA16F; it is not a conservative fluid pressure or energy solver. Delta must be finite in `[0, 1]`; zero changes no field publication. Rates are copied and lie in ±4096, and radius lies in `[0.0001, 1000000]`.

Affine coefficients are limited to ±1e15 and field-relative translations to ±1e30. Combined with the particle program's numeric position envelope, these leave a Float32 arithmetic margin. Field extents must be normal positive Float32 values (at least `2^-126`), because shader implementations may flush subnormal values to zero. The kernel rectangle is clipped in domain space before UV division. Invalid mappings reject before submitting copy or draw commands. Rebasing the transform translation against the field origin in JavaScript preserves narrow local domains even at a billion-unit world offset.

The contribution owns a copy filter, one uniform buffer and one tiny index buffer. Shader pipeline caches and bind groups use native WebGPU resources. It borrows the population buffers only while the system exposes that population; it resolves them again on every call. Field history, particle history and native rendering ownership remain separate.

WebGL2 and host-authored particle populations are explicitly unsupported by this deposition strategy. Their ordinary simulation and rendering paths remain available. This implementation contributes centered scalar channels and, in velocity mode, velocity on centered or staggered fields. Snapshots, velocity forcing and stage splats use the same kernel. It does not claim mass-conserving fluid forcing.

## Evidence

`test/rendering/browser/webgpu-fluid-coupling.test.ts` reads back particle state, the integer accumulator and the published fluid fields on a real adapter. It checks one step against a float64 CPU reference (`packages/exojs-vfx/test/fluidCouplingReference.ts`) and against the integer momentum the fluid received, then total particle plus fluid momentum, heat and smoke over several steps without projection, solid faces and cells receiving nothing, and a 16, 32 and 64 cell by timestep sweep. The CPU reference test checks the same contract against a closed form for any step size and resolution.

`test/rendering/browser/webgpu-particle-field.test.ts` evaluates the independent radial formula at exact texel centers, verifies signed multi-channel accumulation and repeated publication, checks rotated/scaled local coordinates, rejects invalid mappings, and exercises dense saturation, cancellation, reset and borrowed ownership on a real WebGPU adapter. Readbacks in this file are explicit test observations; the runtime does not call them. See the integration report for the exact adapter and revision used.
