# Sampled particle shapes and deterministic morphing

## Purpose and API

`ParticleShape`, `ShapeCorrespondence`, `ShapeSpawn` and `MorphToShape` turn a reusable colored point set into an ordinary native `ParticleSystem`. They use the existing particle extension, renderer, color pipeline and module composition. There is no separate effect engine, mandatory compilation step, graph editor or new Core dependency.

```ts
import { MorphToShape, ParticleShape, ParticleSystem, ShapeCorrespondence, ShapeSpawn } from '@codexo/exojs/particles';

const source = ParticleShape.fromPixels(sourceImageData, { step: 2 });
const target = ParticleShape.fromPath([-100, -100, 100, -100, 100, 100, -100, 100], {
  count: source.count,
  closed: true,
  color: 0xffc080ff,
});
const pairing = new ShapeCorrespondence(source, target, { strategy: 'spatial' });
const particles = new ParticleSystem({ capacity: Math.max(1, pairing.count) });
particles.addSpawnModule(new ShapeSpawn(pairing.source, { lifetime: 6, scale: 2 }));
const morph = new MorphToShape(pairing, { duration: 2, dispersion: 100, stagger: 0.3, seed: 29 });
morph.targetOffset.set(300, 0);
particles.addUpdateModule(morph);
scene.root.addChild(particles);
scene.systems.add(particles);
```

A numeric `morph.progress` overrides per-particle age and permits scrubbing in either direction. Set it back to `null` to evaluate from elapsed lifetime. `sourceOffset`, `targetOffset`, `duration`, `dispersion`, `stagger`, `seed` and `blendColors` are live controls; changing them does not recreate lookup textures or compile shaders. A different correspondence requires a different module. Shape points and offsets are expressed in the system's simulation coordinates.

`MorphToShape` prescribes position and clears velocity. It is suitable for controlled dissolution, assembly and shape transitions. Forces that run before it do not change the prescribed path. Modules after it can add visual offsets, while other position-owning modules require an explicit ordering decision. This is not a spring solver, fluid simulation or gameplay collision response.

## Sources and ownership

| Source           | Supported input                                              | Sampling contract                                                                                                             |
| ---------------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| Explicit points  | `new ParticleShape(interleavedXY, packedColors?)`            | Copies the points and optional `0xAABBGGRR` colors.                                                                           |
| Pixel source     | `ParticleShape.fromPixels({ width, height, data }, options)` | Samples visible pixel centers on an integer grid; preserves authored RGB and alpha.                                           |
| Polyline/contour | `ParticleShape.fromPath(interleavedXY, options)`             | Samples cumulative arc length; open paths include both endpoints; closed paths do not duplicate the closing point.            |
| Triangle surface | `ParticleShape.fromTriangles(interleavedXY, options)`        | Uses a seeded stream, area-weighted triangle selection and uniform barycentric samples; supports indexed/unindexed triangles. |

Shapes own immutable copies of their source data. Accessors return values or write into a caller-owned vector; copy methods return independent typed arrays. A shape has no device resources and may be reused across multiple systems. A correspondence owns its paired source and target snapshots, which also may be shared. Spawn modules own their emission cursor and should be created per system. GPU buffers and lookup textures belong to the particle system and are released by its existing lifecycle.

Pixel input is CPU-owned straight-alpha sRGB RGBA data, such as `ImageData`. The default anchor is the image center, and `scale` controls local units per source pixel. `step` controls grid spacing; `alphaThreshold` rejects low-coverage pixels; `maxPoints` selects deterministic equally spaced buckets from the accepted pixels when an explicit cap is needed. Fully transparent pixels are always omitted. Source alpha is preserved once, rather than multiplied into both particle color and sampling density.

The API does not silently extract pixels from a GPU texture or render target. It does not read arbitrary `Sprite`, `Graphics`, text, skeletal animation or renderable state back to the CPU. Applications may use an existing CPU image or rasterized glyph snapshot; procedural geometry can supply points, contours or triangles directly. Live GPU texture sampling, drawable capture, animated mesh sampling and automatic skeleton attachment remain separate integrations.

`ShapeSpawn.progress` monotonically releases the requested fraction of its samples. Its `order: 'x' | 'y'` sorts an emission boundary spatially, while `order: 'index'` preserves the shape's order. Lowering progress does not remove previously emitted particles. `maxPerUpdate` bounds accepted emissions, and capacity exhaustion retains the remaining cursor for a later update. `reset()` rearms the source without clearing particles already owned by the system. The pending state is a fixed order array and a cursor, not an unbounded queue.

## Stable identity and correspondence

`ParticleWriter.seed` is a full unsigned 32-bit value. The ordinary emitter defaults it to its emission sequence; `ShapeSpawn` writes the sample index. CPU compaction copies this channel, and both GPU paths preserve its integer value. `MorphToShape` selects `seed % pairing.count`, so a particle keeps its target through storage compaction and slot reuse. The module's own `seed` controls only the scatter pattern; it does not change correspondence. Native storage and writers always provide this channel. It remains optional on public structural interfaces for compatibility with existing implementations; a custom CPU batch that omits it uses seed zero in `MorphToShape`.

`ShapeCorrespondence` supports three strategies:

- `spatial`: independently normalize each shape's bounds, quantize to 16 bits per axis, interleave the bits into a Morton key and sort. Equal keys break ties by original index. Matching ranks provides deterministic local coherence without a global distance matrix.
- `index`: retain the input point order, which is useful when geometry already carries a meaningful pairing.
- `shuffle`: retain source order and shuffle target indices using an owned seeded `Random` stream, providing a reproducible intentionally dispersed comparison.

The output count defaults to the larger input shape. The midpoint of each equal-size rank bucket selects an input sample, so unequal counts repeat smaller inputs in a balanced way. An explicit count allows either reduction or repetition. Empty input yields an empty correspondence and emits nothing. Color is copied from the same selected sample as its position.

Spatial sorting is an approximate visual correspondence. It does not promise a globally minimal travel distance, bijection for unequal counts, topology preservation, preserved triangle adjacency or minimum occlusion. Symmetric or rotated shapes can still produce crossings; use index order when authored correspondence is available. The approximation is deliberate: storage is linear and setup scales with sorting, rather than allocating a quadratic assignment matrix.

## Mathematical reference

For source point `a`, target point `b`, normalized progress `t` and deterministic scatter vector `r` in the square `[-1, 1]^2`, the prescribed position is:

```text
s(t) = 3 t^2 - 2 t^3
q(t) = 4 t (1 - t)
p(t) = a + sourceOffset
       + ((b + targetOffset) - (a + sourceOffset)) s(t)
       + r * dispersion * q(t)
```

Both polynomial endpoints are exact: `p(0)` equals the offset source and `p(1)` equals the offset target. No integration history is required for the prescribed path. With age-driven motion, `t = clamp((elapsed - stagger * h(seed)) / duration, 0, 1)`. With manual progress, all particles use the clamped shared value and stagger is ignored. Zero/negative duration is clamped to a small positive divisor; nonfinite live controls use finite defaults.

The scatter hash is the same wrapping 32-bit integer sequence in JavaScript, GLSL and WGSL. Its upper 24 bits map to a floating-point unit interval. The formulas intentionally avoid trigonometric scatter, whose implementations can diverge more noticeably across drivers. Floating-point arithmetic still differs slightly between CPU and GPU; frame partition independence is mathematical and approximate to the precision of the existing elapsed-time channel, not a promise of bit-identical accumulation across arbitrary frame schedules.

Color interpolation uses `s(t)` on the authored sRGB byte components, rounds to the nearest byte and preserves straight alpha. This matches the established particle color-module convention. The native renderer converts and premultiplies the result once in its ordinary color path. A consumer wanting to retain its input tint can set `blendColors: false`.

The triangle sampler selects a triangle proportional to twice its area. For independent uniform `u,v`, the barycentric weights are `1 - sqrt(u)`, `sqrt(u) v`, and `sqrt(u) (1 - v)`. This produces uniform area density rather than overconcentrating points near a triangle vertex. Degenerate triangles have zero selection probability; an entirely degenerate surface is empty.

## Execution and resource costs

The CPU module writes the existing position, velocity and color channels. WebGPU adds its body to the existing compute program; WebGL2 adds its explicit GLSL body to transform feedback. A system can still select CPU when another module or its render mode is ineligible. `simulation: 'cpu'` remains the explicit authoritative/synchronous choice. This module does not add a mandatory readback or synchronization wait.

Source and target positions are packed into one `rgba32float` numeric table as `(source.x, source.y, target.x, target.y)`. Source and target colors use two `rgba8unorm` numeric tables, not hardware-sRGB formats. Lookup uses exact texel loads, so floating-point filtering extensions are unnecessary. Texture width is `min(1024, max(1, count))`; height is enough whole rows to hold the samples. Padding is initialized and never selected by a valid sample index. Both backends enforce their texture-size and resource limits.

For `N` correspondence points and `P` padded texture texels:

| Storage/work                            | Cost                                                                                          |
| --------------------------------------- | --------------------------------------------------------------------------------------------- |
| One `ParticleShape` snapshot            | `12N` bytes of position/color arrays, plus fixed object metadata.                             |
| Paired source/target snapshots          | `24N` bytes; shareable by module instances.                                                   |
| Module table data retained on CPU       | `24P` bytes.                                                                                  |
| Lookup textures per compiled GPU system | `24P` bytes before driver allocation overhead.                                                |
| Per-particle stable seed on CPU         | 4 bytes in particle storage.                                                                  |
| Spatial setup                           | Sorting the two input sets: `O(S log S + T log T)`, plus `O(N)` resampling and table packing. |
| Per-frame evaluation                    | Linear in the active simulation range; no matching, allocation or table uploads per particle. |

Creating a module uploads its tables when the system compiles that module program. Live motion controls update only the existing uniform data. Reusing the same CPU correspondence does not imply cross-system GPU texture pooling. Initial sampling, sorting and lookup uploads are setup costs that should be measured separately from steady-state frames. These resource formulas are allocation bounds, not hardware performance claims.

The morph behavior is analytic, but its current integration deliberately uses the existing CPU or persistent GPU module execution strategies. There is no new standalone vertex-only analytic renderer and no claim that the ordinary simulation dispatch has been eliminated.

## Native examples and verification

- `examples/particles/dissolve-reassemble.ts`: original colored raster artwork morphs into a glyph or halo, with reversible progress, dispersal, target selection and timing controls.
- `examples/particles/particle-morphing-lab.ts`: compares spatial/index/shuffled correspondence from an arc-length contour to a sampled triangle surface or spiral; switches CPU/automatic execution and displays actual backend and frame interval.

Named regression suites:

```sh
pnpm exec vitest run --project=exojs-particles packages/exojs-particles/test/particle-shape.test.ts packages/exojs-particles/test/particle-morphing.test.ts
pnpm --filter @codexo/exojs-module-particles typecheck
pnpm typecheck:examples
```

The independent CPU references include known polyline arc lengths, exact morph endpoints, the smoothstep polynomial, the uniform triangle centroid and the analytic ratio between triangle areas. Tests cover owned snapshots, alpha preservation, deterministic selection, balanced resampling, capacity resumption, compaction, full-width seeds, reversible progress and multirow texture packing. Browser qualification must additionally execute both shader languages, compare CPU/GPU output, and exercise context/device replacement. Software-adapter results must be reported separately from physical GPU evidence.

## Architectural references

Unity's [Point Cache operator](https://docs.unity.cn/Packages/com.unity.visualeffectgraph%4017.6/manual/Operator-PointCache.html) and [Sample Point Cache operator](https://docs.unity.cn/Packages/com.unity.visualeffectgraph%4015.0/manual/Operator-SamplePointCache.html) establish a useful precedent for storing sampled attributes in GPU-readable maps and addressing them by stable point indices. ExoJS keeps those ideas in native classes and existing update modules instead of adding a visual graph requirement.

Wegen, Bottger, Dollner and Trapp's [FERMIUM: A Framework for Real-time Procedural Point Cloud Animation and Morphing](https://diglib.eg.org/items/e46f70da-5d44-406a-b550-7e93c45f5e18), VMV 2021, DOI `10.2312/vmv.20211374`, explores procedural point-cloud animation and correspondence strategies. The 2D Morton ordering here is an engineering adaptation of spatially organized matching, not an implementation of the paper's complete 3D framework or an assertion of optimal assignment.
