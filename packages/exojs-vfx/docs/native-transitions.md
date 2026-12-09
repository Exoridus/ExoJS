# Native particle and procedural scene transitions

The optional VFX entry exports `BurnAwaySceneTransition`, `PixelDissolveSceneTransition`, `StarIrisSceneTransition` and `PortalSceneTransition`. They use the existing SceneDirector and PhasedSceneTransition lifecycle. Their procedural images are evaluated by native GLSL/WGSL shaders; no transition atlas is downloaded or uploaded.

```ts
import { Time } from '@codexo/exojs';
import { BurnAwaySceneTransition } from '@codexo/exojs/vfx';

await app.scenes.change(ForestScene, {
  transition: new BurnAwaySceneTransition({
    duration: Time.seconds(0.8),
    seed: 42,
    cellSize: 12,
  }),
});
```

`duration` is the duration of **each** phase. Exit and enter therefore take twice that duration in total, plus any loading hold. The definition is reusable. Every navigation receives independent filter, presentation texture and sprite resources through the existing phased-session contract.

## Capture particles

`ParticleDissolveSceneTransition` disperses the outgoing scene capture into independently moving particles, then fades in the committed incoming scene. `ParticleReconstructSceneTransition` fades out the outgoing scene and reconstructs the committed incoming capture from particles. The existing Director phase selection combines both without another scheduler:

```ts
import { Time } from '@codexo/exojs';
import { ParticleDissolveSceneTransition, ParticleReconstructSceneTransition } from '@codexo/exojs/vfx';

const options = {
  duration: Time.seconds(1),
  particleCount: 32768,
  dispersion: 200,
  seed: 42,
};
await app.scenes.change(ForestScene, {
  transition: {
    exit: new ParticleDissolveSceneTransition(options),
    enter: new ParticleReconstructSceneTransition(options),
  },
});
```

These are real native mesh particles. A complete partition of the source capture gives every particle its initial rectangular cell and texture coordinates. Seeded vertex shaders independently evaluate motion, spin, shrinking and alpha, then reverse that same analytic path during reconstruction. Even a prime particle count covers the initial/final capture completely. The shader progressively samples each cell's central color as it disperses. Both native backends use the existing Mesh renderer and one static indexed Geometry/RenderBatch per active particle phase.

This execution is stateless and analytic. It does not claim numerical particle simulation, arbitrary module equivalence or CPU capture sampling. It changes one typed uniform block and the borrowed capture texture per frame; there are no per-particle CPU objects, position uploads, compute/readback waits or intermediate color targets. Native renderer geometry is retained across frames and recreated by normal backend recovery. A resize changes the logical viewport uniforms while keeping the same cells and mesh buffers. There is one transform for the entire particle population, and no culling based on an emitter's location.

`particleCount` is the exact number of quads, from 1 through 65536 (default 8192). `dispersion` is a logical pixel travel scale, from 0 through 1000000 (default 200). `seed` is a uint32. `coverColor` is a copied native sRGB `Color`, made opaque for the loading hold. The base indexed geometry uses four vertices and six indices per particle; large populations use 32-bit indices. Both transition classes allocate it lazily, only for a valid capture in their particle phase, and release it at session teardown. HDR scene color remains linear and premultiplied; no byte-color sampling conversion is introduced.

The pair does not match shapes between two scene captures. Outgoing dissolution and incoming reconstruction meet at the safe opaque hold.

## Two-capture morph

`ParticleMorphSceneTransition` keeps both scenes visible at once. It commits immediately like `CrossFadeSceneTransition`, freezes the outgoing scene as a snapshot, and lets the incoming scene keep rendering into its own texture. Every cell of the outgoing capture is paired with one cell of the incoming capture through a seeded permutation; each quad then flies from its own cell to its partner's while its color blends from the outgoing to the incoming sample:

```ts
import { ParticleMorphSceneTransition } from '@codexo/exojs/vfx';

await app.scenes.change(ForestScene, {
  transition: new ParticleMorphSceneTransition({ duration: Time.seconds(1.2), particleCount: 16384, arc: 120, seed: 7 }),
});
```

Corners carry both cell rectangles, so the first frame reproduces the outgoing snapshot exactly and the last frame the incoming scene's current pixels. Quads change size on the way when the two cells differ in width. `arc` is the peak sideways swing in logical pixels, eased to zero at both ends so quads land without a final jump, and each cell waits a seeded delay of up to 35 % of the duration. Like the other capture transitions the motion is analytic: one static mesh, one draw per frame, two borrowed capture bindings and no readback. The pairing is a deterministic shuffle, not a content-aware correspondence.

A content-aware pairing was evaluated offline with [`particle-morph-correspondence.ts`](../../../scripts/perf/particle-morph-correspondence.ts) on three procedural scene pairs at 128 x 64 cells. Pairing cells by luminance rank lowered the mean color difference between partners by 2 % (day to night), 7 % (night to menu) and 9 % (menu to day) against the shuffle, and did not shorten travel: mean travel stayed between 0.36 and 0.40 of the diagonal for every strategy, except 0.27 for spatial order within luminance bands on the night-to-menu pair. Because each quad already blends its color over the flight, the visible gain is small, while the cost is not: both captures would need a per-transition GPU sort of their cell luminances (about 91 bitonic passes for 8,192 cells on WebGL2, a compute sort on WebGPU) plus partner lookup textures. The shuffle stays the strategy; a content-aware pairing is worth revisiting only with authored correspondences, for example logo-to-logo morphs, where shapes rather than luminance should match.

## Profiles and parameters

| Class                          | Native image                                                      |
| ------------------------------ | ----------------------------------------------------------------- |
| `BurnAwaySceneTransition`      | Multiscale procedural noise with an emissive burn boundary        |
| `PixelDissolveSceneTransition` | Deterministic thresholded screen-space cells                      |
| `StarIrisSceneTransition`      | A five-point procedural iris with an antialiased edge             |
| `PortalSceneTransition`        | Circular reveal, refracted capture coordinates and an optical rim |

`cellSize` is measured in logical screen pixels. Changing DPR does not change the pattern's logical cell width. `seed` is a validated unsigned 32-bit pattern identity. `coverColor` and `edgeColor` are copied linear RGB values. The inherited easing and placement options remain available. `ProceduralSceneTransition` exposes the same implementation with a typed `style` constructor argument for callers selecting a profile in data-driven code.

These are analytic image transitions, not particle simulation. A portal profile displaces capture sampling but does not teleport gameplay objects or implement navigation outside the Director.

## Loading and capture safety

Exit samples the requested outgoing snapshot. At its endpoint the result is completely covered. The inherited session then requests commit exactly once and stays at that opaque endpoint until it observes the Director's actual committed state. Requesting commit is not treated as proof that an incoming capture is valid.

Enter samples `frame.current` only after `frame.committed`. Before that point, or when there is no corresponding scene/capture, the filter renders the cover color. A slow loader therefore does not expose a partially loaded scene, and it does not create a circular wait: exit completion requests the commit that permits loading/activation to complete.

The Director remains responsible for failed loading, cancellation, restore/unload and session teardown. No additional SceneDirector or scene manager is introduced. Session destruction releases only presentation resources. Outgoing and current textures are borrowed and are never resized or destroyed by a transition.

## Resolution, HDR and recovery

The procedural profiles' output target follows the actual capture dimensions and color format, including floating-point captures. The sprite follows the current logical screen viewport, so an outgoing snapshot can remain fixed while the application resizes. Backend texture orientation is handled at the shader boundary.

Transient context/device loss skips GPU submission. Native renderer resources supply ordinary recovery; these transitions have no simulation history to reconstruct. The phased time contract remains the Director's, so the transition does not promise to replay lost frames after recovery.

Each active procedural phase performs one fullscreen draw and a native sprite composite. Targets are allocated lazily and reused. Peak presentation storage can include one output for each phase, plus two 1x1 empty-source textures, in addition to the Director's capture resources and native filter infrastructure. This is a resource description, not a physical GPU performance measurement.

## Qualification and existing atlases

`examples/vfx/native-transitions.ts` provides native controls for the particle pair, either particle direction, all four procedural profiles, phase duration, particle cell count, replay and a slow-loading hold. Lifecycle tests cover independent sessions, commit/holding order, missing captures, HDR, resize, borrowed texture ownership and backend outage. Browser tests execute the actual shaders and probe exact endpoints, finite output and pixel-cell alignment. The particle regression additionally checks a prime cell count, HDR gradient reconstruction, transported source colors and rejection of an uncommitted incoming capture.

The PixelFX atlases, their generator, examples and provenance remain available. Their removal requires visual comparison and maintainer acceptance of the native replacements. The new code does not remove generic atlas, sprite-sheet or animated-sprite support. Atlas residency, startup and physical runtime comparisons remain separate benchmark requirements.
