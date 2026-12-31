# Trails and swept attachments

`TrailParticles` records one wake per CPU-simulated particle. `SweptTrail` records a ribbon between two attachment points without creating a particle population. Both render through native ExoJS paths on WebGL2 and WebGPU; history and geometry generation stay on the CPU. They perform no GPU readbacks and do not install another rendering engine.

## A weapon wake

```ts
import { Time } from '@codexo/exojs';
import { Vector } from '@codexo/exojs/math';
import { Curve, SweptTrail } from '@codexo/exojs/vfx';

const trail = new SweptTrail({
  capacity: 96,
  distance: 4,
  duration: 0.35,
  widthCurve: new Curve([
    { t: 0, v: 1 },
    { t: 1, v: 0 },
  ]),
});
const base = new Vector();
const tip = new Vector();

// Each simulation step, before rendering:
trail.update(Time.seconds(1 / 60));
base.set(100, 100);
tip.set(180, 130);
trail.sample(base, tip);
```

Advance the clock once per simulation step before sampling. The sampled points are copied and may be reused immediately. Calling `update` without `sample` fades and expires the existing wake. Registering the drawable with a scene root gives the scene ownership; otherwise destroy it explicitly. A texture or material supplied at construction remains caller-owned.

Coordinates are local to the trail. Keep the trail under an unmoving world parent to leave a wake behind a moving weapon, and transform `BoneSocket` or other attachment positions into that coordinate space before sampling. A trail parent transform, including a reparent, moves its existing geometry according to ordinary Mesh semantics. `clear()` drops the wake and disconnects the next sample, which is useful for teleports, scene cuts or discontinuous attachment changes. Widths follow scene and camera scaling; they are not fixed screen-pixel widths.

The faster endpoint's displacement determines the sample spacing. A rotating blade therefore generates samples even when its midpoint does not move. Positions and timestamps are linearly interpolated between observed poses. The retained tail is clipped at the time boundary, including when a single observed step is longer than the retention duration. No interpolator can recover an unobserved curved trajectory: sample once per simulation step, and break discontinuities explicitly.

Capacity bounds retained cross-sections, work per sample and mesh size. A large movement skips samples that would immediately be overwritten. Only active triangles are uploaded and drawn; the preallocated backing arrays retain their capacity. A stopped wake does not persist because repeated stationary samples arrive.

## Particle wakes

```ts
import { Curve, ParticleSystem, TrailParticles } from '@codexo/exojs/vfx';

const sparks = new ParticleSystem({
  capacity: 256,
  render: new TrailParticles({
    width: 3,
    points: 16,
    distance: 4,
    duration: 0.25,
    widthCurve: new Curve([
      { t: 0, v: 1 },
      { t: 1, v: 0 },
    ]),
    miterLimit: 3,
  }),
});
```

Omitting `distance` retains existing interval sampling: at most one observed position per rendered frame. With `distance`, the observed segment is interpolated onto a distance grid. The ring stores at most `points` samples and a long segment generates at most that many. Histories follow stable particle identity through compaction and restart after slot reuse, clear, lifetime changes or a backwards age change.

`duration` limits the tail by elapsed time in addition to the point count. `widthCurve` and `colorGradient` are evaluated from the head (zero) to the tail (one) by accumulated path length. The gradient multiplies the particle's authored sRGB tint and `fade` multiplies its alpha; linear-light conversion and premultiplication still happen once in the existing render shaders. Joins use bounded miters, with a finite incoming-normal fallback at reversals. Ends are butt-capped.

The per-particle history is observed by the render mode when the system is drawn. It does not record an offscreen trajectory while culled, nor recover curvature hidden between renders. Use `SweptTrail` for explicitly sampled attachment histories independent of rendering. `TrailParticles` remains CPU-simulated because its geometry reads integrated particle positions. GPU-resident trail history is a separate capability, not implied by rendering this CPU geometry through WebGPU.

## Texture repetition and scrolling

Both classes accept `textureLength`, the local-space distance of one U repetition, and expose mutable `uvOffset` in repetitions. Omit `textureLength` to stretch once across the visible wake. Use an ordinary texture configured with repeat wrapping when sampling outside `[0, 1]`; an atlas frame cannot safely repeat into adjacent content. Changing `uvOffset` before the next build/update/sample scrolls the texture. `SweptTrail` anchors repeated UVs to cumulative endpoint travel; `TrailParticles` measures them backwards from each particle's live head.

## Native example and qualification

The `particles/arcane-blade` Playground example combines a procedurally authored weapon, a swept attachment wake, independently retained spark trails and native impact particles. Its controls vary swing speed, direction and zoom and expose the actual impact backend and trail geometry counts. Space pauses motion; breaking the trail demonstrates explicit discontinuity handling. No proprietary assets are used.

The named unit suites `swept-trail.test.ts` and `advanced-trail.test.ts` compare distance-grid sampling to independent straight-line references, cover long steps and retention clipping, capacity bounds, stationary expiry, tint/alpha, repeat UVs, local transforms, reparenting, destruction and stable joins. Existing `render-mode-trail.test.ts` remains the compatibility reference for interval mode. Rendering qualification additionally requires both native browser backends and the example's motion captures; unit tests do not establish physical GPU performance.
