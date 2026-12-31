# Fluid solver contract and numerical qualification

`FluidField` is a bounded two-dimensional gas simulation implemented through ExoJS render textures and native shader passes. It transports smoke density, temperature and colored dye, responds to localized injection and analytic solids, and provides velocity to other GPU consumers. Presentation is a separate `FluidRenderer`. The simulation is a visual approximation, not authoritative gameplay physics, a liquid free-surface solver or volumetric 3D rendering.

## Representation

Every simulation resource uses two persistent, nearest-sampled RGBA16F render textures. No sRGB transfer, premultiplication, mip generation or CPU simulation readback is involved. Both shaders implement the same manual interpolation and store half precision after each pass. GLSL declares both arithmetic and sampler precision explicitly as `highp`; storage still rounds to half precision. Float renderability is required; an unsupported device reports the field capability failure rather than substituting an unsigned 8-bit pressure or velocity texture.

| Resource           | Channels                                                                       | Sample placement                                       |
| ------------------ | ------------------------------------------------------------------------------ | ------------------------------------------------------ |
| `velocity`         | R horizontal velocity, G vertical velocity, B unused, A one                    | R at the right face, G at the bottom face of each cell |
| `scalars`          | R smoke density, G temperature, B unused, A one                                | Cell centers                                           |
| `dye`              | RGB linear color multiplied by transported density, A one                      | Cell centers                                           |
| `pressure`         | R normalized pressure potential, GB unused, A one                              | Cell centers                                           |
| `diagnosticsField` | R physical divergence, G curl, B unused, A one                                 | Cell centers                                           |
| `obstacleField`    | R solid occupancy, G horizontal wall velocity, B vertical wall velocity, A one | Cell centers; supplies adjacent normal face velocities |

Coordinates run right and down in an axis-aligned domain rectangle. Velocity is in domain units per second; density and temperature are dimensionless visual quantities. Numeric textures remain GPU-resident. A consumer resolves `field.texture` after its producer completes, because the published surface rotates. The field identity and domain metadata remain stable. `GpuField.orientation` maps the top-left domain to backend storage; direct RG sampling of a staggered velocity texture is not a centered vector sample.

For a point with cell coordinates `g = (point - bounds.origin) / cellSize`, bilinear horizontal velocity uses index coordinates `g - (1, 0.5)` and vertical velocity uses `g - (0.5, 1)`. Centered quantities use `g - (0.5, 0.5)`. Shader arithmetic uses coordinates relative to the field origin; input positions are translated on the CPU before the small control upload, preventing a small field far from the origin from losing cell spacing during float32 subtraction. Camera position, camera zoom and DPR do not change simulation coordinates or resolution.

## One fixed step

1. Semi-Lagrangian self-advection transports the two face velocities independently, followed by exponential velocity decay.
2. A centered curl pass supports vorticity confinement.
3. Wind, buoyancy, smoke weight, confinement and circular source impulses modify face velocities. Heat acts upwards in the y-down domain. Source velocity values describe velocity change per second for persistent emitters and one-time changes for impulses.
4. Compatible discrete divergence and pressure-gradient operators perform bounded pressure projection.
5. The projected velocity advects density/temperature and dye. Each scalar uses exponential decay; heat injected in this step contributes to buoyancy in the next step.
6. Diagnostic divergence and curl refer to the projected velocity.

Sources use a compact smooth kernel, `(1 - squaredDistance / radiusSquared)^2` inside the source radius and zero outside. Multiple sources contribute to the same fields. Temperature/density/dye are bounded to 32 per stored channel. Pressure potential is bounded to +/-2048; physical velocity is limited by `maxVelocity` and by a two-cell-per-step characteristic bound. These are explicit visual-simulation stability limits, not conservation laws.

The velocity cap and four-segment backtrace prevent transport through a complete one-cell-thick wall along the traced path. Bilinear scalar sampling omits solid donors and renormalizes the remaining weights. An all-solid donor neighborhood returns zero. This is a conservative raster obstacle treatment, with stair-step boundaries and corner approximations; it is not cut-cell geometry. Density and heat are zero inside solids. Outer walls are closed and stationary; obstacle faces use the supplied normal wall velocity with tangential free slip. Moving obstacles must be given both their current position and velocity. Automatically inferring wall velocity from frame deltas would make behavior depend on how often a camera renders the field.

Velocity interpolation extends tangential components evenly across outer walls, omits face donors wholly inside an obstacle, and renormalizes the remaining weights. A face between a fluid and solid cell retains the prescribed normal wall velocity. Curl derivatives use the adjacent fluid value for tangential ghosts at both outer and obstacle walls. Setting those ghosts to zero would manufacture curl from uniform tangential flow and allow confinement to amplify alternating rows. These sampling and curl boundary rules leave the normal-face divergence and pressure-gradient operators unchanged.

## Scalar transport schemes

By default, density, temperature and dye use one bilinear backtrace per step. Assigning `advection: new MacCormackAdvection()` predicts with the same backtrace into a scratch field, traces that prediction forward along the same velocity and adds half the round-trip difference. The correction is a separately imported strategy: it rewrites the solver's transport hook in its own filter, so fields without it carry none of its shader or runtime code. The corrected value is clamped to the extrema of the fluid donors of the backtrace, so it cannot create new maxima or minima; solid donors are excluded as in the plain scheme. Decay and source injection follow the correction. Velocity self-advection stays semi-Lagrangian in both modes.

The browser suite compares both schemes on both backends against an independent oracle: a Gaussian bump (sigma 2 cells) transported for 20 steps of 1/20 s by the steady cellular flow `psi = A sin(pi x / L) sin(pi y / L)` on a 32x32 grid, with each reference value traced back along the analytic velocity by RK4. On the local qualification run, the interior L1 error fell from 6.68 to 2.92 on WebGPU and from 6.64 to 2.78 on WebGL2. The transported peak rose from 0.70 to 0.91 (initial 1.0), with no value below 0 or above 1. The scheme costs two fullscreen passes per step (from 139 to 141 in that configuration with 128 pressure iterations) and one additional field pair of GPU memory, owned by the strategy.

## Why the pressure operators agree

The packed MAC representation places each velocity component between its two adjacent pressure cells. Let `hx`, `hy` be cell extents. At cell `(i,j)`, the discrete divergence is:

```text
D(v) = (u(i,j) - u(i-1,j)) / hx + (v(i,j) - v(i,j-1)) / hy
```

The pressure correction on the right face uses `(p(i+1,j) - p(i,j)) / hx`; the bottom face uses `(p(i,j+1) - p(i,j)) / hy`. Their composition is the same five-point Laplacian solved by the pressure passes. Using centered differences for both velocity divergence and pressure gradient with a nearest-neighbor Poisson solve would violate that identity and leave checkerboard pressure modes undetected.

The implementation normalizes pressure to keep half-float storage practical. With `h0 = min(hx,hy)` and bounded speed `s`, the neighbor coefficients are `(h0/hx)^2` and `(h0/hy)^2`, and the right-hand side is `D(v) * h0 / s`. Gradient subtraction multiplies the normalized pressure differences by `s * h0 / cellSize`. This normalization changes storage units, not the physical projection.

Only fluid neighbors contribute to a pressure row and its diagonal. A solid face imposes the wall normal velocity and the corresponding Neumann pressure boundary. A fluid cell with no fluid neighbors uses zero pressure, avoiding division by zero. Every pressure solve starts at zero. Damped Jacobi uses relaxation `2/3` to suppress the alternating error of an undamped all-Neumann grid.

### Bounded projection is approximate

The public range is 4 through 128 pressure iterations, with 32 by default. This is a quality/performance control, not a convergence guarantee. Jacobi removes short spatial modes much faster than long ones. For a square periodic grid and equal frequency `k` in both axes, the exact damped-Jacobi error factor after `m` iterations is:

```text
(1 - (2/3) * (1 - cos(2*pi*k/N)))^m
```

As an algorithm analysis, 40 iterations on a 128-square grid retain approximately 96.84% of the `k=1` mode but 12.45% of the `k=8` mode. These numbers are derived from the discrete operator, not GPU benchmarks. Closed boundaries change the eigenmodes; the conclusion about slow global pressure correction remains. Qualification must therefore report residual divergence and include smooth manufactured fields, not just show a visually plausible local impulse. No supported configuration is advertised as an exact incompressible solve. The opt-in multigrid solver below removes long modes in a few cycles, but it is still bounded and approximate.

### Multigrid pressure

`pressureSolver: new MultigridPressure({ cycles })` replaces the Jacobi loop; `pressureIterations` is then unused. `cycles` ranges from 1 to 8, with 2 by default. The field owns the solver and destroys it with itself. Like MacCormack transport, the solver is a separately imported class with its own shader: a field without it carries only the dispatch hook (55 bytes gzip in the field feature set).

The hierarchy halves both axes, rounding up, until neither exceeds two cells: 64, 32, 16, 8, 4 and 2 below a 128-square field. Each coarse level is one RGBA16F pair holding the correction, the right-hand side and a solid flag. The finest level is the field itself, using the same normalized right-hand side and Jacobi pass as the default solver.

- **Restriction** sums the residuals of the four child cells. A coarse cell is four times larger, so the sum is the rediscretized coarse equation, and because both axes halve, the anisotropic neighbor coefficients carry over unchanged. A coarse cell is solid only when all of its children are solid or outside the domain, so coarse obstacles are conservatively thinner and never seal off a fluid gap.
- **Smoothing** uses two damped Jacobi sweeps before and two after the coarse correction on every level, and four on the coarsest. Relaxation is `4/5`, the factor that best damps short modes of the five-point stencil. The plain Jacobi loop keeps `2/3`.
- **Prolongation** interpolates the coarse correction bilinearly from fluid coarse cells only, renormalizing the remaining weights in the same way as the scalar sampler. Solid cells keep zero pressure, and the result is clamped to the same +/-2048 bound.

Each cycle after the first subtracts the current pressure gradient from velocity, recomputes the divergence and solves for the remaining correction from zero. A long mode's potential is about `N / pi` times larger than its neighbor differences, so rounding an accumulated half-float potential sets a residual floor that grows with resolution. In the same 128-square test, one cycle without this step left about 20% of the residual after four Jacobi sweeps, and more cycles did not lower it. With the step, the floor is set by velocity storage instead. After a multigrid projection, `pressure` therefore holds the last cycle's correction potential, not the accumulated one.

Coarsening halves both axes and smoothing is pointwise damped Jacobi, so strongly anisotropic cells (a cell aspect ratio far from 1) and obstacles thinner than a coarse cell slow convergence toward plain Jacobi; add cycles or keep cells near square. One solver instance serves one field and throws when another field uses it. Odd sizes round coarse levels up; a 33 x 17 browser test with an obstacle checks them against a dense reference solve.

A cycle submits `6 * L + 4` passes for `L` coarse levels: 28 at 32-square, 40 at 128-square and 52 at 512-square. Each cycle after the first adds three fullscreen passes. A fixed step therefore uses `cycles * (6 * L + 4) + 3 * (cycles - 1) + 10` passes, and a stand-alone projection uses 4 fewer. The levels add `16` bytes for each coarse cell, about a third of the field's cell count in total. That is 87,360 bytes and twelve render textures at 128-square, allocated on the first projection and reported in `stats`.

The browser suite measures the solver's own divergence diagnostic (L2 norm) after one projection. The fixture is a 32-square field with a box obstacle, seeded with the slowest manufactured mode plus 0.3 of mode (5, 3). Jacobi runs exactly as many passes as each multigrid configuration. Measurements are from the local qualification run:

| Configuration                  | Passes |  WebGPU |  WebGL2 |
| ------------------------------ | -----: | ------: | ------: |
| Four Jacobi sweeps (reference) |     20 |   1.226 |   1.227 |
| Multigrid, 1 cycle             |     44 |   0.238 |   0.236 |
| Jacobi, equal passes           |     44 |   0.398 |   0.395 |
| Multigrid, 2 cycles            |     75 |  0.0468 |  0.0461 |
| Jacobi, equal passes           |     75 |   0.255 |   0.253 |
| Multigrid, 4 cycles            |    137 | 0.00878 | 0.00870 |
| Jacobi, equal passes           |    137 |   0.203 |   0.200 |

A diagnostic WebGPU run of the same fixture at 128-square, measured with and without the obstacle, gave the following equal-pass pairs. One cycle reached 0.093 against 0.351 for 40 Jacobi sweeps. Two cycles reached 0.015 against 0.306, and three reached 0.0027 to 0.0054 against 0.268. The default 32 sweeps leave 0.360. For correctness, a 16 x 16 field on a 16 x 24 domain with a box obstacle projects manufactured mode (4, 3), which 128 Jacobi sweeps resolve. On both backends, four multigrid cycles deviate from the dense finite-volume reference by at most 0.0013 per face velocity and from the converged Jacobi result by at most 0.0035. Jacobi itself deviates from the reference by up to 0.0028.

Coarse passes cost about the same as fullscreen passes when per-pass overhead dominates (see [qualification](qualification.md#fluid-pressure-pass-cost)). The useful comparison is therefore residual per pass, not per texel.

### Compute-fused pressure (WebGPU)

`pressureSolver: new ComputePressure({ iterations, sweepsPerDispatch, strategy })` runs the same damped Jacobi sweeps as the default loop inside one compute pass. A workgroup loads a 16 by 16 tile plus a halo of `sweepsPerDispatch` cells (1 to 4, default 4) of pressure, right-hand side and solid flags into workgroup memory, relaxes it that many times while the valid region shrinks by one cell per sweep, and writes only the interior to a float32 buffer; the next dispatch reads that buffer and writes the other one. Halo cells are recomputed redundantly by neighboring workgroups, so fusing changes where sweeps run, never their arithmetic. One further pass converts the final buffer into the pressure texture. N sweeps cost `ceil(N / sweepsPerDispatch)` dispatches plus that pass instead of N fullscreen passes.

The stencil, anisotropic weights, relaxation factor, clamp, domain walls and solid cells are the fragment solver's, so results agree with it to half-float rounding (the fragment path rounds the potential to RGBA16F after every sweep, the fused path only when publishing). `iterations` rounds up to a multiple of `sweepsPerDispatch`. Two float32 buffers add 8 bytes per cell. Obstacles are read from the published obstacle field, so they are identical to the fragment path. `strategy` is `'auto'` (fused on WebGPU, the fragment loop on WebGL2), `'fused'` (WebGPU only, otherwise an error) or `'fragment'`; `resolvedStrategy` reports the choice. Fused is selected on both hardware and software adapters because the measurements in [qualification](qualification.md#compute-fused-pressure) favor it on both; the field's own default, without a `pressureSolver`, stays the portable fragment loop so that no compute code reaches consumers that do not import `ComputePressure`. It does not replace multigrid for long modes: at equal sweeps it leaves the residual of Jacobi, only cheaper. A red-black Gauss-Seidel smoother was prototyped; it reduced the residual more at 64-square but less at 256-square and above on the same fixture, so it was not kept.

Choose a grid aspect ratio that gives approximately square domain cells. Non-square cells use the correct anisotropic coefficients, but extreme cell aspect ratios make the pressure problem poorly conditioned and can require a normalized potential beyond the explicit half-float storage bound. Dimension/domain validation protects finite resource and shader inputs; it is not a pressure-accuracy guarantee for every allowed aspect ratio.

`project(backend)` is the narrow integration point for an external GPU velocity producer: prepare the live velocity field, render into its write surface and publish it, then call projection. This operation updates obstacles, solves pressure and refreshes diagnostics without source injection, scalar transport or consumption of queued simulation time. It uses exactly the projection routine that regular simulation uses.

## Time, limits and ownership

`update(seconds)` accumulates time. `execute(backend)` consumes at most `maxSubsteps` fixed steps, once across any number of renderers or cameras. The defaults are `1/60` second and four substeps; supported fixed steps range from `1/240` to `1/20` and substeps from one to eight. Catch-up beyond the bounded accumulator is dropped explicitly and recorded in `stats.droppedTime`. Pausing does not accumulate wall-clock time. An impulse is snapshotted when queued and applied only in the first executed substep, even when an update triggers several substeps.

Resolution is 16 through 512 cells independently on each axis. There are at most 32 persistent sources, 32 pending impulses and 16 analytic circle/box obstacles. Queue overflow is visible: `impulse` returns false, while exceeding persistent-source or obstacle capacity throws. Persistent source/obstacle objects are borrowed and mutable; removing them does not destroy them. Field destruction releases its owned textures, filters and device listeners.

Reset, resize and domain replacement discard all simulation history and pending impulses. Persistent source and obstacle registrations remain. Context/device loss invalidates all field surfaces; recovery clears them before sampling. World-anchored fields remain intact when a camera moves. Rendering history belonging to a screen-space temporal effect needs its own camera-change policy.

## Cost model and measurement

The six field pairs occupy `width * height * 96` logical texture bytes. Source and obstacle descriptor textures add 4,608 bytes. This is approximately 1.50 MiB at 128-square, 6.00 MiB at 256-square and 24.00 MiB at 512-square, before backend framebuffer/pipeline overhead. The twelve render textures are allocated once and resized only on explicit request. Descriptor uploads are small bounded user input, never a copy of simulation fields.

With the default Jacobi solver, a regular fixed step uses `pressureIterations + 10` shader passes, plus one obstacle raster pass per execution batch; multigrid counts are given above. A stand-alone projection uses `pressureIterations + 6`, including obstacle rasterization. Initializing or recovering the field clears twelve surfaces. `stats.lastPasses` includes these logical clear passes; backend draw counts can therefore differ. `stats.cpuSubmissionMs` measures CPU submission elapsed time only; it is not GPU duration or a physical-hardware performance claim. Full effect measurements must include scalar colorization, compositing, glow/distortion, source upload and final display as well as simulation.

The current solver uses the same fragment-pass implementation on WebGL2 and WebGPU. A compute implementation is not claimed. A large number of pressure passes can be submission-bound even at modest resolutions. The measured per-pass cost and the evaluated pass fusions are recorded in [qualification](qualification.md#fluid-pressure-pass-cost).

## Independent qualification

`test/fluidReference.ts` builds a cell/face incidence matrix, forms its dense normal equation and solves it using pivoted Gaussian elimination. This is deliberately separate from the production Jacobi and shader code. It supports non-square cell extents, static obstacle masks and disconnected fluid regions with independent pressure gauges. The manufactured cosine-gradient fixture checks the analytic discrete Neumann eigenvalue; its exact projection should vanish to float64 tolerance. General projections must reduce divergence, not increase kinetic energy, and be idempotent once converged.

The CPU-reference tests establish those properties independently. Resource/scheduling tests exercise bounded catch-up, single application of impulses, camera sharing, GPU read/write separation, reuse, resize, lifecycle and the projection seam. Browser regressions also check that a manufactured curl-free MAC gradient does not acquire wall curl, tangential advection preserves a constant field next to outer and raster obstacle walls, and the density diagnostic presents the raw field independently of display grain and animation time. A half-float store has about one part in 2,048 relative rounding error for normal values; pressure subtraction and long iteration chains magnify that error. Backend comparisons must use measured residuals and justified absolute/relative tolerances rather than demand bit equality or hide residuals behind visually chosen thresholds.

Additional useful browser fixtures are constant-field advection, translation of an affine scalar away from boundaries, exact exponential density/heat decay, positive dye transport without new extrema, zero scalar inside obstacles, manufactured pressure gradients on anisotropic cells, closed-wall normal velocities and field resize/recovery. Semi-Lagrangian advection is dissipative and is not mass-conserving. BFECC detail recovery, diffusion, open boundaries and obstacle distance fields are evaluated follow-ups, not current runtime capabilities.

## Primary technical references

- [Jos Stam, Stable Fluids (1999), Autodesk Research](https://www.research.autodesk.com/publications/stable-fluids/): stable semi-Lagrangian flow integration.
- [Mark Harris, GPU Gems chapter 38](https://developer.nvidia.com/gpugems/gpugems/part-vi-beyond-triangles/chapter-38-fast-fluid-dynamics-simulation-gpu): fragment-pass field simulation, ping-pong resources and pressure iteration. Its collocated pedagogical stencils are not copied as the projection contract here.
- [Robert Bridson and Matthias Mueller-Fischer, Fluid Simulation course notes](https://www.cs.ubc.ca/~rbridson/fluidsimulation/): MAC pressure/velocity discretization, boundary handling and independent pressure references.
- [Fedkiw, Stam and Jensen, Visual Simulation of Smoke (2001)](https://www.graphics.stanford.edu/papers/smoke/): gas motion, moving obstacles and vorticity confinement.
- [Crane, Llamas and Tariq, GPU Gems 3 chapter 30](https://developer.nvidia.com/gpugems/gpugems3/part-v-physics-simulation/chapter-30-real-time-simulation-and-rendering-3d-fluids): obstacle-aware real-time simulation and the detail/limiter tradeoffs of higher-order advection.
- [Selle et al., An Unconditionally Stable MacCormack Method](https://andyselle.com/papers/7/): error-corrected advection compared with BFECC; a possible later quality mode.
- [Khronos EXT_color_buffer_float](https://registry.khronos.org/webgl/extensions/EXT_color_buffer_float/) and [EXT_color_buffer_half_float](https://registry.khronos.org/webgl/extensions/EXT_color_buffer_half_float/): floating-point attachment capability boundaries.
- [Khronos OpenGL ES Shading Language 3.00 specification](https://registry.khronos.org/OpenGL/specs/es/3.0/GLSL_ES_Specification_3.00.pdf): sampler precision and texture lookup result precision.
- [W3C WebGPU specification](https://www.w3.org/TR/webgpu/): format capabilities and texture binding rules.
