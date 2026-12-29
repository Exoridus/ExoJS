# Real Spine export qualification

This runner exercises the published ExoJS conversion and rendering entrypoints
against pinned, unmodified Spine example exports. It does not use Spine Runtimes
source. It supplements the original, repository-owned unit fixtures and existing
browser suites.

## Run

Build the current runtime and install the repository's pinned Playwright Chromium
before running the browser qualification. Node 24 executes the TypeScript runner
directly; using the root `tsx` configuration would resolve workspace aliases to
source rather than the built public entrypoints.

```sh
pnpm build
pnpm exec playwright install chromium
node scripts/qualification/spine-exports.ts \
  --assets /tmp/exojs-spine-evaluation \
  --download \
  --backend both \
  --out .workspace/visual-review/current/spine
```

`--assets` must point outside this checkout when downloading. Existing files are
always checked against the pinned byte lengths and SHA-256 hashes. A mismatched
file fails the run; it is not silently overwritten. The downloader requests only
the JSON, atlas and PNG files listed in `spine-corpus.json`.

For hosted provenance, pass `--expected-head <full-commit-sha>` or set
`EXOJS_QUALIFICATION_HEAD`. The runner requires that checkout and a clean tracked
working tree, checks the runtime source stamp before and after the run, and
records the source hash, build information and corpus manifest hash. Run this
step before another tool rewrites tracked captures. Generated evidence belongs
under `.workspace/visual-review/` and is uploaded as CI artifacts.

The existing `scripts/ci/browser-profiles.ts` supplies Chromium flags and
headedness. On Linux CI, use the normal Xvfb environment with
`EXOJS_WEBGPU_CI_HEADED=1`. Backend fallback is a failure: a requested WebGPU case
must actually use WebGPU. `--executable-path <path>` selects an explicitly
provisioned Chromium. `--backend webgl2` or `--backend webgpu` selects one backend.

For a browser-independent diagnostic:

```sh
node scripts/qualification/spine-exports.ts \
  --assets /tmp/exojs-spine-evaluation \
  --conversion-only \
  --out .workspace/spine-conversion-qualification
```

That mode makes no rendering claim. A missing browser in a normal run records a
failure and exits nonzero.

## Corpus and provenance

The upstream repository's [licensing section](https://github.com/EsotericSoftware/spine-runtimes#licensing)
allows evaluation of its examples. Keep original evaluation assets outside Git;
do not copy them into examples, packages or published site assets. Review the
upstream terms independently before any use beyond evaluation. The committed
manifest contains paths, commit IDs, byte lengths and SHA-256 hashes only.

| Export series | Pinned upstream commit                     | Cases                                                              |
| ------------- | ------------------------------------------ | ------------------------------------------------------------------ |
| 3.8.55        | `8b4844bd4b193ba9e54487ed397a777993cbad56` | Spineboy Essential and Pro                                         |
| 4.1.17        | `77a5db0ec6d16331f5efbaa7662bba9355bd3424` | Spineboy Essential and Pro                                         |
| 4.2.22        | `5cb78e77d3711ddcd80c7bd043bb11cf70fcc88c` | Spineboy Essential and Pro; Goblins Pro with each of its two skins |

All source files come from `examples/*/export/` in
[`EsotericSoftware/spine-runtimes`](https://github.com/EsotericSoftware/spine-runtimes).
The pins do not follow moving branch tips.

## What a successful run establishes

Every case goes through `convertSpineSkeleton`, `parseSpineAtlas`,
`spineAtlasRegions` and `new SkeletonData`. The Node stage constructs native
`Skeleton` instances, visits 33 samples of every exported animation, checks that
bone/mesh/constraint values remain finite, and checks the emitted event sequence.
The two Goblins cases select different skins while sharing the same source files.

Each requested browser backend creates a real `Application` and textures decoded
from the original atlas PNG. It checks for nonblank setup geometry and draw calls,
visits 17 samples of every clip, and requires changing image pixels for the
representative `run` or `walk` animation. It captures setup, exact midpoint and
exact end stills, then records three wall-clock seconds of automatic native
animation playback in a separate video context. The video report includes frame
count, distinct poses, simulation time and wall time. Software rendering on a CI
adapter is identified through the active GPU device/context metadata.

`report.json` contains conversion results, warnings, animation sample counts,
browser versions, actual backend/device information and failures. Each
`<backend>/<case>/` directory contains `setup.png`, `motion-midpoint.png`,
`motion-end.png`, `motion.webm` and `captures.json`. Stills use named simulation
times; videos are observations of playback and do not claim an exact rendered
frame rate.

## Limits and warnings

This is native import and playback qualification, not a pixel comparison with an
official Spine runtime. A pass with warnings does not establish full Essential or
Pro feature compatibility. All importer warnings remain in the report and such
cases are marked `PASS_WITH_WARNINGS`.

The pinned inputs contain transform constraints and shear, which the converter still
drops; their additive slots convert to the native slot blend mode. The converter
reports those unsupported features. Dropped attachment keys become empty slots with explicit diagnostics so playback
can continue. Other unsupported constraints and timelines can visibly change a Pro
pose even when the supported geometry renders and animates correctly.

### Rotation-free inheritance

The Pro foot tips use `noRotationOrReflection`. The converter reads both `transform` and `inherit` into the native v1 bone field. The origin follows the complete parent transform, including signed scale and translation. For the basis, take the unit parent x direction and its perpendicular as the axes of a symmetric stretch. Their factors are the length of the parent x column and the absolute perpendicular component of its y column. This discards shear, rotation and reflection while preserving anisotropy in skeleton space. Apply this stretch to the child's own rotated, signed axes. A tilted anisotropic stretch can change a direction even without inherited rotation.

When x vanishes within machine precision relative to y, keep only the stretch along y. Two collapsed axes give zero stretch. IK, weighted binds and shape offsets on these bones use the minimum-norm inverse for numerically rank-one frames. It projects onto the surviving direction and assigns zero along the lost direction. A fully collapsed frame contributes only its origin and offers no direction to aim. The v1 shared bind cannot recover an unobservable local coordinate if the bone later expands.

For #1194, use the pinned 4.2 Pro setup pose. For each of `front-foot` and `rear-foot`, map each packed influence's `(x, -y)` through its evaluated bone with `toSkeleton`, then sum by weight. Measure the direction from vertex 8 to 7 (zero-based) in y-down coordinates. Compare against a separate in-memory control with `noRotationOrReflection` changed to `normal` before conversion. The control isolates the historical fallback. Current `next` already contains the original mode mapping from #1215.

Native weighted meshes store a shared bind position and weights. Spine exports
store a local position for each influence. Reconstructing a shared bind position
can lose small differences from export rounding, and dropped shear can produce
much larger discrepancies. Finite vertices and changing rendered pixels
do not establish exact weighted-mesh fidelity. A future per-influence native
schema change would need its own versioned document declaration and fixtures.

Delayed first keys are preceded by a stepped setup-valued key. This preserves the
setup pose until the original first timestamp without changing the native clip's
first-key holding contract. It does not preserve Spine's lower-track passthrough
before a delayed first key when layering animations: the converted channel writes
its setup value during that interval. The corpus runner qualifies single-clip
playback, not equivalence of layered Spine mixing.

The original regression tests cover the defects found while loading this corpus:
separate bone/slot/constraint namespaces, attachment name/path precedence, linked
mesh skin lookup, setup attachments from a selected skin, dropped attachment
playback, 4.x RGB Bezier normalization, explicit IK ordering, and weighted binds
with every inheritance mode. No upstream export bytes are copied into those
tests.

## Deform timelines and clipping

These features occur in the pinned evaluation inputs and affect the rendered result. Counts below are per source JSON file, across all its skins and animations; the two Goblins qualification cases share one file. A deform timeline is one animation/skin/slot/attachment entry. Spine 3.8 stores these under `deform`, while these 4.x files store them under `attachments/.../deform`.

| Pinned source       | Rigid deform timelines | Weighted deform timelines | Deform keys | Clipping attachments |
| ------------------- | ---------------------: | ------------------------: | ----------: | -------------------: |
| Spineboy Pro 3.8.55 |                     15 |                        11 |          83 |                    1 |
| Spineboy Pro 4.1.17 |                      2 |                         2 |           9 |                    1 |
| Spineboy Pro 4.2.22 |                      2 |                         2 |           9 |                    1 |
| Goblins Pro 4.2.22  |                     11 |                         0 |          65 |                    0 |

The three Essential files contain neither feature. Each Pro Spineboy clipping attachment is a rigid, concave nine-vertex polygon named `clipping`, activated by `portal`, with `head-bb` as its end slot. These counts describe the exact hashes in `spine-corpus.json`, not every export from those editor versions.

**Deform timelines convert to native mesh shapes.** Every deform key with offsets becomes a named shape of its mesh (`MeshAttachmentDefinition.shapes`), and a `'<slot>/shape:<name>'` weight track rises from the previous key, reaches 1 at its own time and falls to the next key with the source curves, so adjacent weights sum to 1 and the sampled geometry equals the interpolated offsets. Shape weights live on the slot instance, so compiled attachments stay shared and unmodified; the mesh is recomputed from setup geometry plus weighted offsets on each pose, blends through layers and cross-fades like any numeric channel, and returns to setup when no animation weights it. Linked meshes that inherit timelines receive the same shapes.

Spine stores a weighted deform offset per influence, in that bone's frame; the native format stores one setup-space offset per vertex and derives each influence's offset from it. When the influences of a vertex move it identically at the setup pose, the conversion is exact. Otherwise the converter uses their weight-blended average and warns with the largest disagreement in pixels; such a vertex deviates from the source when its influences later move differently. Sequence timelines are still dropped with a warning.

**Clipping converts to native clip attachments.** A Spine clipping attachment becomes a `clip` attachment with the same polygon (mirrored into y-down space) and end slot. While shown, it clips every slot drawn after it through the end slot with a stencil `RenderNode.clipShape` placed in skeleton space every pose; clipped slots follow draw-order and attachment changes. A weighted clipping polygon keeps its setup shape on its slot bone, with a warning; a clip starting inside another clip's range is ignored, and sockets are never clipped. The pinned Pro Spineboy `portal` animation now reveals the character only inside the portal on both backends.
