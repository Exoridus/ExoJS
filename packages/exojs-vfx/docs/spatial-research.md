# Spatial VFX decisions and reused evidence

## Inspected production baseline

The implementation starts from qualified `next`
`6db6dd3ad6f3ea59c5edcd585642ba5b7c51a173`, not an old VFX branch. The
[baseline and ownership contract](spatial-integration.md)
records the native scene/renderer dependencies and CI provenance.

The existing `GpuParticleProgram`/`ParticleGpuPopulation` implementation already
contains bounded GPU allocation, active/free lists, copied event records,
indirect dispatch arguments, checkpoint copies, shared outputs, adaptive
execution and GPU trail history. Its
[device population contract](../../exojs-particles/docs/gpu-populations.md),
[unified qualification](qualification.md) and
[historical engineering report](unified-engineering-report.md) are retained.
Raw historical repeated population samples live in
`scripts/qualification/results/vfx/unified-v022/performance-samples/`.
They retain their original source and adapter identities; none is relabelled as
a measurement of the new spatial implementation.

`Character Transport`, `Combined Explosion`, `Swarm Arena`, `Inferno`,
`Living Fog` and `Black Hole` remain existing native examples. Their source,
field-sharing, optical capture and particle/fluid integration are reused as
product references rather than rewritten. Existing fused compute pressure,
MacCormack transport, multigrid pressure, `FieldEmission`, `DensityMedium` and
scene transitions remain optional 2D features. Their old results do not prove
3D gas simulation or new spatial throughput.

| Baseline mechanism                                             | Decision                                                                                                                                                                            |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Effect definitions, typed parameters, timeline/cues, lifecycle | Extract one dimension-independent playback/scheduler, keep separate native 2D/3D instance wrappers and strict asset dimensionality.                                                 |
| Device allocation, compaction and bounded events               | Reuse the proven ownership/publication approach; specialize the storage and numerical shader for XYZ. The original XY modules are unchanged.                                        |
| `ParticleShape`, correspondence and morph                      | Keep the stable sampled-shape model; add explicit 3D immutable tables and spatial correspondence instead of optional Z coordinates.                                                 |
| WebGL2 transform-feedback program                              | Keep the original 2D path. Spatial fallback is CPU simulation with native instanced drawing, avoiding an expensive allocator emulation.                                             |
| Native Spatial renderer                                        | Add one optional procedural-node draw hook in its existing passes. Reuse scene preparation, cameras, targets, opaque depth, weighted composition, textures and resource accounting. |
| Fluid fields and pressure solvers                              | Reuse existing planar simulation/presentation; do not generalize the solver to a dense volume.                                                                                      |
| GPU trails                                                     | Preserve existing 2D device history; spatial trails use bounded portable history and native geometry in this foundation.                                                            |
| Lighting                                                       | Emit linear HDR and use existing direct/environment lighting and bounded effect light proxies. GI algorithms remain the Lighting session's responsibility.                          |

## Sampling and correspondence

Uniform sphere-volume sampling uses cube-root radial sampling and isotropic
directions; surface sampling uses its own distribution. Triangle selection is
proportional to transformed triangle area, followed by square-root barycentric
sampling. The independent reference is the probability derivation in
[PBRT, sampling transformations](https://www.pbr-book.org/3ed-2018/Monte_Carlo_Integration/2D_Sampling_with_Multidimensional_Transformations)
and [PBRT, triangle meshes](https://www.pbr-book.org/4ed/Shapes/Triangle_Meshes).
Tests compare primitive moments, transformed triangle frequencies, normal
orientation and deterministic repeats rather than copying the sampler's code.

Stable index, deterministic shuffled and spatially coherent Morton ordering
provide bounded correspondence preparation. Morton order is a locality heuristic,
not an optimal global assignment. It can be cached as asset data. Morph progress
uses exact endpoints, smooth interpolation and seeded midpoint dispersion;
reversing progress is stateless. Mesh disappearance and sampled-particle
appearance are coordinated visual representations, not a physically continuous
mesh fracture.

## Transparency and optical cost

[McGuire and Bavoil's weighted blended OIT](https://jcgt.org/published/0002/02/09/)
provides the native renderer's bounded-memory transparency strategy. Reusing the
same accumulation/revealage attachments permits particles and native transparent
geometry to interact without a per-particle sort. The approximation cannot
recover exact layer ordering; additive particles remain the lower-cost choice
when that blend matches the intended appearance.

[GPU Gems 3, High-Speed, Off-Screen Particles](https://developer.nvidia.com/gpugems/gpugems3/part-iv-image-effects/chapter-23-high-speed-screen-particles)
explains why screen coverage and depth composition matter as much as particle
count. The benchmark therefore distinguishes tiny additive discs from large
weighted smoke, mesh fragments and multiple views, and records output resolution.
Soft intersections compare linearized view distances. Distortion shares one
native scene acquisition and rejects foreground samples at both source and
shifted positions.

## Numerical agreement and performance claims

The CPU reference uses explicit seeded integration and independent geometry
formulas. GPU storage uses f32 and WGSL built-ins. The
[WGSL accuracy contract](https://www.w3.org/TR/WGSL/#floating-point-accuracy)
permits finite sin/cos approximation error; isotropic sampling reduces angles to
the specified interval. Hashes, seed identities, colors and bounded lifecycle
counts are checked exactly where ordering permits; nonlinear direction and
integration comparisons use stated numerical tolerances. The closed-form
constant-acceleration integration test retains a tighter tolerance than the
seeded trigonometric test. Same seeds need not imply globally unique particles,
so comparisons include generation/age where necessary and never assume GPU
active-list order equals CPU order.

Physical performance remains a separate qualification. A successful
1,048,576-slot software-adapter test establishes allocation, execution, expiration
and teardown correctness. It does not establish a physical GPU frame budget.
The [reproducible matrix](../../../scripts/qualification/spatial-vfx/README.md)
records raw repeated CPU scheduling, uploads, optional pass timestamps, queue
completion, memory estimates, coverage and adapter identities. Missing timing,
unfavorable measurements and failed attempts are retained.
