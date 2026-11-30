# Physics lifetime qualification

This records the ownership and performance evidence for releasing simulation
scratch when a PhysicsWorld is destroyed. It qualifies a specific lifetime
improvement; it is not an overall engine speedup or a claim that every physics
resource lifetime has been audited.

## Ownership contract and root cause

`PhysicsWorld.destroy()` ends the world's ownership of its simulation. Its
public body and joint arrays were already emptied, but several internal paths
still retained the last simulation when a caller kept the destroyed world
handle: stepped bodies, active joints, CCD/leaf scratch, contact event and
solid-contact buffers, the modifier context, the broadphase's last synchronization
collider, and query candidates/cast geometry.

Teardown now clears this engine-owned state. Caller-owned query arrays and hit
objects remain valid objects with their original references. Collider-before-body
marking, deferred registration handling, destruction during contact dispatch and
idempotent destruction retain their existing behavior. The implementation adds
no solver, clock, collision-quality, public API or runtime-dependency change.

The permanent ownership regressions are in
[teardown-retention.test.ts](../../packages/exojs-physics/test/teardown-retention.test.ts).
They exercise the retaining paths directly rather than depending on GC timing.
Related world, removal-event, query, shape-cast, modifier, lifecycle and broadphase
tests were also run: 170 tests passed for the measured implementation.

## Immutable comparison

Measured on November 30, 2026:

- Baseline: `25bc013c3bae01c0d3df08b6798b082351cc197d`.
- Physics implementation: `3b96751ff50c263c6129953b036def740fe44b69`.
- Implementation tree: `be2d85efc617ee42ff97b80b05e55ea37d521fc8`.
- Node 24.22.3, V8 13.6.233.17-node.63, Linux 6.18.57, AMD EPYC 9V74;
  nine logical CPUs available in a shared container.
- Separate fresh production ESM builds, pinned dependencies, clean tracked
  source and the repository's content-hash freshness check. Records include
  source/tree, distribution and harness digests.

Later generated Gallery media and documentation do not change the measured
runtime sources. Their publication commits are distinct from the implementation
revision above. Existing hardware profiles remain historical and unchanged.

## Retained-handle diagnostic

Three independent process pairs alternate baseline/candidate, candidate/baseline,
baseline/candidate. Each process warms ten complete lifecycles, then creates,
simulates, queries and destroys 150 worlds, deliberately keeping their destroyed
handles. Every world has 96 dynamic bodies and 12 joints, runs three fixed steps,
produces 48 solid contacts, and performs native AABB and shape-cast queries.
Query counts and the final position checksum match in all processes.

Every 25 cycles, three forced GCs run across event-loop job boundaries. Body
WeakRefs are inspected afterward. Clearing the retained-world array and repeating
collection provides a negative control. GC and diagnostic assertions are outside
the measured CPU phase clocks.

| Observation after 150 worlds              |                Baseline |             Candidate |
| ----------------------------------------- | ----------------------: | --------------------: |
| Surviving body WeakRefs, every process    |                  14,400 |                     0 |
| Median extra post-GC JS heap              |            35,904,000 B |           1,721,384 B |
| Extra heap range across processes         | 35,881,656-36,069,208 B | 1,700,904-1,758,496 B |
| Bodies alive after dropping world handles |                       0 |                     0 |

The measured retained-handle excess falls by 34,182,616 bytes (95.21%). Remaining
heap includes empty worlds, WeakRef/harness records and JIT state. Both versions
collect the bodies when the world handles become unreachable. The result
therefore concerns reachable destroyed handles; it does not demonstrate a leak
of entirely unreachable worlds.

CPU costs are retained even where unfavorable. Median-of-process medians were:

| Phase                                     | Baseline ms | Candidate ms |
| ----------------------------------------- | ----------: | -----------: |
| Create, including WeakRef instrumentation |    0.424866 |     0.477904 |
| Three steps plus native queries           |    1.689099 |     2.056630 |
| Destroy                                   |    0.012528 |     0.022763 |

This diagnostic shows no CPU improvement. Its forced-GC schedule and WeakRef
instrumentation differ from ordinary gameplay. The absolute teardown increment
is approximately 0.0102 ms per 96-body world here; that is not a universal bound.

## Combined native lifecycle control

A separate production workload uses native SceneDirector/SceneScope, component
and system lifecycles, physics/interpolation, observables and CPU light
registration/publication. It includes 128 component-driven kinematic actors,
four other bodies, one joint, scene-owned subscriptions and attached point lights.
Each cycle includes creation, activation, 60 ordinary frames, detach/reattach,
one complete subsequent frame, and awaited unload. It performs no browser,
shader, framebuffer or GPU work.

Three fresh process pairs each use four warmup and eleven measured cycles.
All 66 work signatures match, including 7,808 fixed/update/notification calls per
cycle, notification values, positions and lifecycle counts. Public collections
reach zero in both arms. Every inspected candidate scratch count reaches zero.

| Median of process medians      | Baseline ms/cycle | Candidate ms/cycle |
| ------------------------------ | ----------------: | -----------------: |
| Complete measured lifecycle    |            55.229 |             55.884 |
| Simulation, 61 frames combined |            30.531 |             31.248 |
| Awaited teardown               |             3.647 |              3.710 |

Complete-cycle medians increase by 0.84%-2.26% across the pairs. This small-sample
shared-host result establishes no CPU win and no tight regression bound. The
recorded P95 at eleven cycles is the process maximum, not a rendered-frame
percentile. Two forced GCs between cycles affect subsequent heap state but are
outside the phase clocks; no trace attributes a specific outlier to GC.

## Ten-minute lifecycle soak

The physics candidate completed 7,818 measured cycles after four warmups during
a 600-second wall-clock acquisition, using the same 128-actor/61-frame workload
and a bounded ring of eight destroyed-world handles. Every measured cycle
preserved the work signature; all public post-teardown counts and inspected
scratch references were zero. The retained ring had its expected bounded size.

Post-GC median heap was 30,942,392 bytes in cycles 1,025-1,280 and 31,045,672 bytes
in the final 256 cycles, an increase of 103,280 bytes (about 0.33%). Final heap
was 31,048,272 bytes; the maximum observed post-GC heap was 31,612,816 bytes.
This bounded-window observation does not prove absence of all leaks.

Whole-cycle CPU median/P95/maximum were 40.467/79.713/394.435 ms. They describe a
candidate-only diagnostic with forced-GC checkpoints, not browser frame pacing,
natural GC pauses, GPU execution or a baseline/candidate speed comparison.
Accelerated simulation time does not extend the actual ten-minute observation
into a multi-hour soak.

## Qualification and reproduction boundaries

Run the named ownership and related test files through the repository's normal
Vitest configuration. Use the existing physics-performance project separately
from builds and other timing work. Production comparisons require the normal
freshness, build and size checks, rather than TypeScript source aliases or a
hand-patched distribution. Detailed acquisition records and commands accompany
the review evidence on [PR 1203](https://github.com/Exoridus/ExoJS/pull/1203).

The seven configured bundle budgets passed on the measured fresh builds with no
budget changes. Core gzip remains 433,746 bytes. A report-only run of the same size-limit tool
with Core external measures the PhysicsWorld consumer at 24,146 to 24,287 bytes
(+141), and the complete physics subpath at 36,348 to 36,484 bytes (+136), gzip.
The two configured lighting subset entries each differ by +11 bytes; no lighting
performance improvement is inferred.

Hosted renderer qualification uses software adapters. Local pinned Chromium was
unavailable because download attempts returned HTTP 403; headless Firefox returned
no WebGL2 context and exposed no WebGPU; headed Firefox could not start without
a display. No physical GPU performance or complete
GPU/native/audio-memory accounting is claimed. Required exact-head CI verdict,
independent review, applicable visual acceptance and merge authorization remain
separate integration requirements.
