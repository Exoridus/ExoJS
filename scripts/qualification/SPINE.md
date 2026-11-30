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

The pinned inputs contain additive blending, unsupported inheritance modes,
clipping, transform constraints, shear, and deform timelines. The converter
reports those unsupported features. Dropped clipping attachment keys become empty
slots with explicit diagnostics so playback can continue; their masks are not
rendered. Other unsupported constraints and timelines can visibly change a Pro
pose even when the supported geometry renders and animates correctly.

The pinned Pro Spineboy files use `noRotationOrReflection` on their foot-tip
bones. The full-inheritance fallback visibly rotates those toes downward in the
captured setup poses. The warning identifies a visible pose limitation, not just
unused metadata; successful rendering does not qualify those feet as faithful to
the source inheritance behavior.

Native weighted meshes store a shared bind position and weights. Spine exports
store a local position for each influence. Reconstructing a shared bind position
can lose small differences from export rounding, and unsupported inheritance can
produce much larger discrepancies. Finite vertices and changing rendered pixels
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
with translation-only inheritance. No upstream export bytes are copied into those
tests.

## Deform and clipping follow-ups

These features occur in the pinned evaluation inputs and affect the rendered result. Counts below are per source JSON file, across all its skins and animations; the two Goblins qualification cases share one file. A deform timeline is one animation/skin/slot/attachment entry. Spine 3.8 stores these under `deform`, while these 4.x files store them under `attachments/.../deform`.

| Pinned source       | Rigid deform timelines | Weighted deform timelines | Deform keys | Clipping attachments |
| ------------------- | ---------------------: | ------------------------: | ----------: | -------------------: |
| Spineboy Pro 3.8.55 |                     15 |                        11 |          83 |                    1 |
| Spineboy Pro 4.1.17 |                      2 |                         2 |           9 |                    1 |
| Spineboy Pro 4.2.22 |                      2 |                         2 |           9 |                    1 |
| Goblins Pro 4.2.22  |                     11 |                         0 |          65 |                    0 |

The three Essential files contain neither feature. Each Pro Spineboy clipping attachment is a rigid, concave nine-vertex polygon named `clipping`, activated by `portal`, with `head-bb` as its end slot. These counts describe the exact hashes in `spine-corpus.json`, not every export from those editor versions.

**Deform requires native instance state.** [`MeshAttachmentDefinition`](../../packages/exojs-skeleton/src/SkeletonDefinition.ts) stores static geometry, and compiled attachments in `SkeletonData` are shared by instances. The [`Skeleton`](../../packages/exojs-skeleton/src/Skeleton.ts) animation target currently exposes bone transforms, slot attachment/color/order and constraint mix, not per-attachment vertex channels. Mutating the compiled arrays while converting or sampling a clip would affect other instances. Baking a deform into an attachment would also lose its timing and blending. A bounded first implementation could add rigid-mesh deformation with instance-owned buffers, validated channel addressing, sparse offset expansion, curve sampling, setup/reset behavior and attachment-switch tests. It would be a native format/runtime feature with its own declared document compatibility, rather than a conversion-only patch.

Weighted deformation additionally addresses offsets for individual influences. The current native document stores one shared setup position per vertex, then reconstructs each influence's bind offset. Faithful weighted deformation needs a representation that preserves the source influence offsets and their animated deltas, including linked-mesh identity and inheritance behavior. Averaging those deltas into one point cannot preserve arbitrary subsequent bone transforms. This belongs with the separately versioned per-influence mesh work; current warnings must remain until that contract and its playback tests exist.

**Clipping requires an ordered slot range.** The native attachment union contains regions, meshes and gameplay bounding boxes; it has no clipping attachment or end-slot contract. Core already provides geometric clipping through `RenderNode.clipShape` with `Geometry` on both backends, so a follow-up can reuse that renderer capability. It still needs a native clip polygon, concave triangulation, bone evaluation and a draw-order boundary for exactly the affected slots, including attachment changes, animated draw order and sockets. Applying a mask to the entire skeleton or importing the polygon as a bounding box does not implement that range. A rigid clipping follow-up can target the pinned `portal` case first, with explicit exclusions for weighted/deformed clip polygons and fresh WebGL2/WebGPU captures. The present converter continues to drop clipping with diagnostics.
