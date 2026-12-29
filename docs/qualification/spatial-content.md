# Native spatial content qualification

This procedure qualifies the optional glTF, PBR and spatial animation entries against the existing native renderer. It does not publish a package, create a release tag, or establish human visual acceptance. Use a clean, isolated checkout of the exact candidate revision. Preserve every failed attempt in its original output directory.

The implementation is reviewed as one dependent content change: imported models construct PBR materials and deformation resources, and both use the same narrow native texture-table and vertex-deformation contracts. The optional public entries remain separate. Keeping the dependent changes together permits a working installed-package workflow at the review boundary without temporary public adapters.

## Source and workload identities

Record `git rev-parse HEAD`, `git rev-parse HEAD^{tree}`, `git status --porcelain`, Node, pnpm and browser versions. The qualification scripts record these identities, exact consumer bundles, esbuild metafiles, source input hashes and served asset hashes. They check that their input files do not change during a run. Their default mode requires fresh production output. `--source` and `--allow-dirty` are explicitly diagnostic modes; neither qualifies a physical GPU run.

The main character workload is the original Blender-exported Wayfarer asset. It has 24 joints, five PBR primitives, 5,223 vertices, 8,886 triangles, up to four influences per vertex, four authored clips and two named facial targets. Character counts multiply this actual workload; they are not comparisons with a four-joint demonstration. Separate numerical and native pixel fixtures exercise eight influences and signed simultaneous morph weights. Asset provenance and the independent official validator command are in [the fixture guide](../../scripts/spatial-content/README.md).

Wayfarer instances share geometry, source skin weights, morph deltas, materials, texture resources, skeleton definitions and animation keyframes. They have independent scene nodes, controller state, joint poses and morph weights. By default each actor has five primitive palette textures and up to five main-pass draws. With one pose atlas per compatible primitive, a group shares five textures across its independently animated characters. Shadow, winding and additional view passes can add draws.

## Required correctness and package checks

Install the repository's pinned dependencies and the supported Playwright browsers, build, and run the applicable repository lanes against the actual review base:

```sh
pnpm bootstrap
pnpm exec playwright install chromium firefox
pnpm build
pnpm lanes --base origin/next
pnpm lanes --run --base origin/next
pnpm verify:exports
pnpm verify:declaration-imports
pnpm verify:declaration-semantics
pnpm verify:package-policy
pnpm test:release-dist
pnpm size
git diff --check
```

Do not raise or disable bundle limits to qualify this change. Build an independent checkout of the review base with the same dependencies and build command before comparing size. The ordinary Core 2D and native Spatial entries must exclude the optional glTF, PBR/environment and deformation implementations. A basic PBR consumer must also omit environment convolution, glTF and deformation.

For focused investigation, the new unit tests are under `packages/exojs-spatial/test/{gltf,pbr,deformation,animation}`. Core regressions cover bounded binary acquisition, texture profile interpretation, hosted animation lifecycle and installed consumers. Native tests under `packages/exojs-spatial/test/**/browser` execute the production WebGL2 and WebGPU paths. The complete applicable lanes remain the acceptance gate; focused commands do not replace them.

The installed consumer verifies all four optional export entries, shared class identity, Node-safe typed import analysis, generated authored-name types, direct GLB loading, independent model instances, material overrides and teardown. Raw/minified shader tests must preserve the declared deformation insertion points.

### Independent references

- Byte-exact maintained Khronos fixtures cover sparse/interleaved accessors, skinning, animation, morphing and an externally textured model. They retain their original licenses, source commit and hashes.
- The official Khronos glTF Validator checks both the authored Blender export and the external fixtures. Its warnings, informational messages and hints remain in the report.
- Analytical transforms and independent CPU equations check palette composition, influence accumulation, morph-before-skin order, reflected bases and conservative bounds.
- Native pixel tests compare GPU deformation with separately constructed CPU reference geometry. They exercise lit and PBR materials, cutout shadows, signed morph weights, multiple views and real WebGL context restoration.
- Independent BRDF integration and environment calculations check reciprocity, finite smooth/rough limits, energy bounds, constant-radiance normalization and directional convolution. Pixel tests cover packed channels, color transfer, alpha modes, texture transforms, independent sampler axes and tangent-space frames.

The browser's standard WebGPU API can intentionally destroy a device but cannot request a spontaneous recoverable device loss. Follow the repository's existing [intentional device-loss test](../../test/rendering/browser/webgpu-spatial-vfx.test.ts): native intentional-loss behavior and recording-device recovery are separate evidence. Do not label an intentional destruction as a recovered spontaneous loss.

## Reproducible content measurements

`scripts/spatial-content/benchmark.ts` runs the real native Application, SpatialView, model importer, material and deformation paths. It writes one record per attempted cell, including failures, console errors, adapter identity and teardown outcome. It also retains screenshots and optional WebM recordings. Use `--help` for the full scenario inventory.

### Focused RTX 5070 Ti character comparison

Build a clean checkout with `pnpm build`. Use a new output directory for each run. These two commands exercise the same Blender-exported Wayfarer characters, independent clocks and deterministic phases on both backends. Alternate order on a repeat near the crossover.

```sh
node --import tsx scripts/spatial-content/benchmark.ts --scenarios characters --counts 1,16,64,256,1000 --resolutions 1920x1080 --warmup 12 --frames 45 --repeats 1 --expect-adapter "RTX 5070 Ti" --pose-mode individual --output .workspace/poses-individual
node --import tsx scripts/spatial-content/benchmark.ts --scenarios characters --counts 1,16,64,256,1000 --resolutions 1920x1080 --warmup 12 --frames 45 --repeats 1 --expect-adapter "RTX 5070 Ti" --pose-mode atlas --output .workspace/poses-atlas
```

Check adapter verification, matching captures and teardown first. The second warmup frame counts native pose writes by backing buffer and records pose texture allocations. The probe then removes the wrappers. Timed frames separate controller evaluation, skeleton updates and palette preparation. Submission includes bounds, visibility, a second cached material lookup and draw recording. CPU frame time includes the probes and flush. Heap samples show occupancy, not allocation rates. Compare medians and tails per backend. GPU query readings are asynchronous. Inspect `shadows,morph,multi-view` at 64 only when investigating a pass discrepancy. Last Fare and Meridian are useful visual smoke checks for unaffected rendering but do not replace matched independent character workloads.

The harness distinguishes the following boundaries:

| Measurement        | Boundary                                                                                                                                            |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Model readiness    | Aggregate Loader acquisition, dependency resolution, decode, validation and CPU resource construction                                               |
| Instantiation      | Instance/material/environment creation, cameras and views; environment preparation is included where requested                                      |
| Initial frames     | First native preparation, uploads, pipelines and execution, retained separately from warm samples                                                   |
| Animation CPU      | Deterministic native controller evaluation and explicit morph edits                                                                                 |
| Submission CPU     | Spatial preparation and draw recording for all selected views                                                                                       |
| Frame CPU          | Native frame work through backend flush, excluding RAF waiting and GPU completion                                                                   |
| GPU telemetry      | Last asynchronously available native timer value; query identities are unavailable, so no independent GPU sample count or GPU quantiles are claimed |
| Queue completion   | A final queue-drain wall-time probe, outside the measured frame loop                                                                                |
| Uploads and memory | Native reported bytes/calls and persistent resource accounting; browser heap is reported when available                                             |

CPU samples retain median and p95 summaries. WebGL timer intervals include the frame's GL uploads; WebGPU timers sum render-pass intervals and exclude queue uploads. Their raw numbers have different boundaries. Queue completion is not presentation latency, and the harness does not invent display presentation timestamps or per-decoder loading timings.

Character clips loop explicitly during measurement. Independently phased actors use the existing controller with a deterministic 1/60-second clock. The benchmark world is not registered as a component root, so those manual qualification updates are not duplicated by the native AnimationSystem. The Playground examples instead use ordinary automatic scene scheduling.

The `assets` case loads and instantiates the selected model, preserves its imported rest pose and renders its materials without requiring animation clips. It records zero animation layers and performs no animation sampling. It places instances at a 1.5-unit maximum span using the first instance's native current-pose bounds, centered horizontally and grounded vertically; the report records the original bounds and exact placement transform. Geometry and authored node transforms remain unchanged. Use it for static geometry, external glTF dependencies, embedded GLB, interleaved buffers and textured reference models. Loader readiness remains an aggregate acquisition/decode/validation measurement, with instantiation and first-frame preparation reported separately.

The `hidden` case hides half the actors from rendering while still evaluating their animation. It measures the existing visibility policy, not an animation-rate LOD feature. The `morph` case changes facial weights while body animation continues. The `layers` case evaluates imported Walk and Action clips together, masking the action to the authored Spine subtree while locomotion continues below it. The report records the selected joints and actual layer metadata. `multi-view` uses two independent native views. `shadows` includes the native shadow map. Material scenarios cover unlit, lightweight lit, PBR, textures, normal mapping, environment, emission, cutout and sorted blending.

### Local RTX 5070 Ti run

Use the reviewed candidate commit in an isolated Windows checkout. Close unrelated GPU workloads. Build the candidate and keep its worktree clean. PowerShell commands below stop on a failed native command and use new evidence directories. Replace the first two paths with the actual checkout and the supported Chromium executable; do not use a software adapter flag.

```powershell
$ContentRepo = 'C:\Users\User\Documents\Codex\ExoJS-native-content'
$ContentChromium = 'C:\path\to\chrome.exe'
$ContentEvidence = Join-Path $ContentRepo ('.workspace\qualification\rtx-content-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
Set-Location $ContentRepo
$ErrorActionPreference = 'Stop'
function Invoke-ContentCheck {
    param([string[]]$Arguments)
    & node --import tsx @Arguments
    if ($LASTEXITCODE -ne 0) { throw ('Qualification failed: ' + ($Arguments -join ' ')) }
}
if ((git status --porcelain)) { throw 'Use a clean candidate checkout.' }
git rev-parse HEAD
git rev-parse 'HEAD^{tree}'
pnpm build
if ($LASTEXITCODE -ne 0) { throw 'Production build failed.' }
pnpm size
if ($LASTEXITCODE -ne 0) { throw 'Unchanged size gate failed.' }

Invoke-ContentCheck -Arguments @('scripts/spatial-content/capture.ts', '--output', "$ContentEvidence\showcases", '--executable-path', $ContentChromium, '--expect-adapter', 'RTX 5070 Ti')

Invoke-ContentCheck -Arguments @('scripts/spatial-content/benchmark.ts', '--output', "$ContentEvidence\characters", '--executable-path', $ContentChromium, '--expect-adapter', 'RTX 5070 Ti', '--scenarios', 'characters,morph,layers', '--counts', '1,10,100,500,1000', '--resolutions', '1280x720', '--warmup', '30', '--frames', '120', '--repeats', '3')

Invoke-ContentCheck -Arguments @('scripts/spatial-content/benchmark.ts', '--output', "$ContentEvidence\passes", '--executable-path', $ContentChromium, '--expect-adapter', 'RTX 5070 Ti', '--scenarios', 'hidden,shadows,multi-view', '--counts', '10,100', '--resolutions', '1920x1080', '--warmup', '30', '--frames', '120', '--repeats', '3')

Invoke-ContentCheck -Arguments @('scripts/spatial-content/benchmark.ts', '--output', "$ContentEvidence\materials", '--executable-path', $ContentChromium, '--expect-adapter', 'RTX 5070 Ti', '--scenarios', 'unlit,lit,pbr,textured,normal,environment,emissive,cutout,blend', '--counts', '100', '--resolutions', '1280x720,1920x1080,2560x1440', '--warmup', '30', '--frames', '120', '--repeats', '3')

$ContentAssets = @('examples/assets/models/Triangle.gltf', 'examples/assets/models/BoxTextured.gltf', 'examples/assets/models/SimpleSkin.gltf', 'examples/assets/models/SimpleMorph.gltf', 'examples/assets/models/wayfarer.glb')
foreach ($ContentAsset in $ContentAssets) {
    $ContentName = [IO.Path]::GetFileNameWithoutExtension($ContentAsset)
    Invoke-ContentCheck -Arguments @('scripts/spatial-content/benchmark.ts', '--output', "$ContentEvidence\assets-$ContentName", '--asset', $ContentAsset, '--executable-path', $ContentChromium, '--expect-adapter', 'RTX 5070 Ti', '--scenarios', 'assets', '--counts', '1', '--resolutions', '1280x720', '--warmup', '10', '--frames', '30', '--repeats', '3')
}
```

Both backends are selected by default. These blocks contain 90 character cells, 36 pass cells, 162 material cells and 30 asset-loading cells. Additional reference models use the same `assets` case with an explicit local asset path; retain their source hashes and licenses. Keep unsuccessful cells: a timeout at 1,000 actors is an unfavorable result, not a reason to remove the workload. GPU telemetry may be unavailable on a supported adapter; retain that capability result instead of substituting CPU or queue time.

For software correctness/diagnostics in an isolated Linux environment, add `--software --software-vulkan --headless --executable-path /path/to/chromium`. Use lower counts, frames or resolutions only with their exact settings reported. Such runs never set `physicalGpuQualified` and do not establish RTX throughput.

### Bundle comparison

After building the independent base and candidate checkouts:

```sh
node --import tsx scripts/spatial-content/bundles.ts \
  --baseline /absolute/path/to/base \
  --candidate /absolute/path/to/candidate \
  --output /absolute/path/to/new-bundle-evidence
```

The script preserves raw, gzip and Brotli sizes, complete consumers, module contribution assertions and metadata. Compare identical Core 2D, spatial math, rendering and full Spatial consumers between revisions. Candidate-only glTF, basic PBR, environment, skinning and complete-content consumers report incremental costs separately. The existing spatial qualification runner can also compare the base and candidate's unchanged `2d-static` and `2d-sparse` workloads; use the same adapter, browser, resolution, counts and sampling settings.

## Native visual evidence

`capture.ts` runs three actual Playground examples: Native Asset Gallery, Material and Environment Studio, and Wayfarer Workshop. The workshop combines the imported-character, crowd and hybrid native UI/3D workflows. The gallery loads externally referenced glTF and embedded GLB, shares model resources, changes material parameters and unloads/reloads an exhibit. The material studio uses a linear HDR environment and the native HDR output transform. The workshop uses imported clips, crossfades, a masked upper-body action over continuing locomotion, facial layers and a named hand attachment, with independent crowd phases.

Select `--examples lantern-relay` to capture a Wayfarer character moving through a courtyard with a hand-mounted light, weighted embers, heat distortion, and a second camera shown in the native UI. The capture checks the direct-light toggle, scene replacement and destruction followed by application recreation. Static and motion captures have separate acceptance criteria from performance runs.

On an idle qualification host, run the same example with `--benchmark timing`, `--benchmark gpu` and `--benchmark allocation` in separate output directories. Repeat each mode three times in each lighting state, using `--direct-only` for the matched control. The default 60 warmup and 180 measured frames use the fixed 1280 × 720 render size and the application's continuous clock. Timing uses the native application frame through submission. GPU queries carry a frame identity and retain coverage gaps. V8 allocation sampling includes warmup and reports the observed profile separately from ordinary frame times.

Captures contain PNG states and one WebM per backend/example motion scenario. The harness verifies the actual requested backend and the visible native character-control labels after keyboard input. Recordings observe wall-clock playback; they are not deterministic frame-number claims. Review color, silhouettes, motion, UI legibility, shadows, model cleanup and backend differences. Keep Draft status until the maintainer grants visual acceptance.

## Deliberate limits and integration ownership

- glTF required-extension support is limited to the explicit [import capability matrix](../architecture/gltf-assets.md). BasisU/KTX2, Draco and Meshopt remain optional future importer work; existing Core codecs are not duplicated or made mandatory. PNG/JPEG and native metallic-roughness semantics are the qualified import path.
- Native geometry currently repacks supported attributes into the existing interleaved Float32 layout. Compact validated accessor reads do not imply a zero-copy GPU import. Source metadata does not retain parser buffers after conversion; normal Loader residency still retains its own dependencies.
- Environment preparation accepts already decoded linear floating-point equirectangular radiance and performs deterministic CPU convolution once. RGBE/EXR decoding, offline serialized convolution caches, dynamic reflection probes and local parallax correction are not added here.
- Vertex skinning uses all four or eight influences. All admitted active morph targets participate. There is no mandatory CPU vertex deformation or synchronous readback. Compute deformation, dual quaternions, animation-rate LOD and measured compute/vertex crossover points are not claimed.
- Quaternion masks must keep four components together. Numeric additive layers are supported; additive quaternion composition is explicitly rejected. Root motion, IK and retargeting are outside this delivery.
- Conservative animated bounds support existing culling and shadows. Triangle picking uses authored geometry; the character showcase uses deformed conservative bounds. Exact animated triangle queries are not claimed.
- Native PBR consumes existing direct lights and prepared environment illumination. Screen-space diffuse lighting can capture visible opaque PBR surfaces while applying the same GPU deformation and alpha cutoff. Transparent spatial effects use the shared scene depth and resolved color for soft intersections and distortion.
- Model instances borrow their model's residency. Destroy instances and caller-owned material overrides before releasing the model scope. No hidden Loader claims or second animation scheduler extend their lifetime.

Report these limits beside actual measured results. A software pass, a source bundle, a matching interface or a green numerical test is not a substitute for the corresponding physical, installed, integration or visual acceptance evidence.
