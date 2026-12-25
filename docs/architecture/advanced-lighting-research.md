# Advanced lighting: research and bounded implementation choices

## Decision and qualification boundary

Keep native 2D Radiance Lighting and native spatial indirect lighting as separate optional execution paths. The first spatial comparison is between deterministic screen-space hemisphere ray marching and finite-thickness visibility-bitmask gathering. Both consume the same native geometry, linear diffuse radiance and emission, surface orientation, diffuse reflectance and depth. Their complete incremental cost includes producing those inputs, gathering, reconstruction and composition. Neither technique can recover geometry or emission absent from the input view.

The initial spatial architecture is deliberately stateless. A light or emissive change can affect the next rendered frame without waiting for history convergence. This avoids history ghosting and invalidation machinery, but it does not prove that sampling is stable under motion. Camera motion, disocclusion and small emitters require native recordings and independent measurements. Temporal accumulation is a later measured optimization, not an unreported prerequisite.

The target is convincing dynamic diffuse illumination at an actual 1920 x 1080 output, with less than 2 ms incremental GPU cost on an RTX 5070 Ti in a defined configuration. Published numbers below motivate experiments; none qualifies this target. Software adapters can establish functional behavior and diagnostic costs only.

## Primary-source findings

### Radiance Cascades and Path of Exile 2

Sannikov's original formulation represents different distance intervals at complementary spatial and angular resolutions. The author describes the Path of Exile 2 implementation as screen-space ray marching into a flatland-like hierarchy, chosen in the context of its camera. It therefore lacks offscreen lights, hidden occluders and surfaces behind the first depth layer. The paper explicitly distinguishes these tracing limitations from the cascade representation itself. Its world-space SDF example reports 30-50 ms on an RTX 3060, with 0.1-0.5 s convergence after a new view; those numbers concern that demonstration, not the game's screen-space implementation. The paper also warns that the finest 3D cascade can have voxelization-like storage costs despite favorable asymptotic scaling. [1]

The official ExileCon 2023 presentation is useful production context. Its existence and authorship are verified; it is not used here as a hardware-normalized timing baseline. [2]

For ExoJS, Radiance Cascades remains directly relevant to the existing 2D implementation. Reusing the method in 3D does not make the visibility problem, input generation or memory layout free.

### Holographic and Split Radiance Cascades

Holographic Radiance Cascades is a 2D variant with an anisotropic organization intended to preserve detail across intervals. The paper's abstract reports 1.85 ms at 512 x 512 and 7.67 ms at 1024 x 1024 on an RTX 3080 Laptop. These are square lighting-image results and cannot be relabeled as 1080p application-frame timings. The author's reference implementation and a co-author's explanation provide useful interval-reuse and storage references. A replacement of ExoJS's established 2D representation would need matched tests for raster coverage, transparent transport, normals, emission fields and media; it is not a safe optimization merely because it uses the same family name. [3][4]

Split Radiance Cascades uses sparse world-space probes and deposits ray intervals according to hit distance. Its primary abstract and reference implementation establish a practical 3D research direction. The reference contains separate ray generation/tracing, sparse-table, merging and final-shading stages. Direct retrieval of the complete paper was unavailable during this review, so detailed performance numbers found through third-party indexing are deliberately not adopted as qualified primary measurements. The implementation is a research reference, not a dependency of ExoJS. [5][6]

### Screen-space visibility bitmasks

Therrien, Levesque and Gilet replace a pair of horizon angles with angular occupancy sectors. A finite assumed thickness gives each observed surface a front/back angular interval and allows illumination behind thin objects. The author's explanation is explicit that its simple AO popcount example omits cosine weighting. This distinction matters: an implementation using uniform sector counts must not claim exact diffuse integration. [7][8]

The authors' presentation identifies the remaining limitations: hidden layers are unknown, intense small sources can produce banding, and sources outside the image cannot contribute a bounce. It also identifies depth/normal/color bandwidth and sampling radius as major costs. The accompanying SSRT3 implementation reports approximately 2-3 ms for the effect on an RTX 3060, but its README does not tie that headline to a specified resolution and complete preset. It offers temporal filtering, spatial denoising and fallback ambient sources; those are separate costs and behaviors. [9][10]

This is a good candidate for ExoJS because the representation needs no scene BVH or particle ownership changes. Its finite thickness remains an approximation, and it can leak behind hidden geometry. A statistically different sampling pattern must be reported as a quality strategy, not presented as an equal-quality optimization.

### Ambient occlusion and depth hierarchy

GTAO provides a radiometric basis for screen-space ambient visibility. Intel's XeGTAO implementation reports about 0.56 ms at full 1920 x 1080 on an RTX 2060 for its high preset, including its spatial filter. It reports roughly 25% additional cost for bent normals and describes optional use of external TAA. These are AO figures, not diffuse-GI figures. Its depth hierarchy and precision choices are useful engineering evidence, but its sample's final lighting combination is explicitly described as ad hoc. [11][12]

Scalable Ambient Obscurance separately demonstrates the importance of filtered depth hierarchies, reconstructing position/normal information and reducing memory traffic. Its author-reported speedup belongs to its estimator, hardware and comparison workload. Reusing these ideas requires measuring ExoJS's own depth preparation, cache behavior and reconstruction error. [13]

### Dynamic irradiance probes

DDGI augments irradiance probes with directional distance statistics for visibility-aware interpolation. The original paper's Table 2 reports 2.6 ms for its listed components using 32 x 8 x 32 probes and 64 rays per probe on the stated RTX 2080 Ti test platform. It explicitly excludes shadow-map, AO and G-buffer generation, and includes a 0.1 ms deferred-direct-shading row. The surrounding prose also contains a conflicting 7 ms total, so the table is retained with its exact boundary rather than silently reconciled. The paper identifies delayed response from incremental updates and probe-density-dependent leakage. [14]

A small bounded probe provider could complement screen-space data, especially for offscreen illumination. Updating it dynamically still needs a qualified visibility source. Adding an unrelated acceleration structure or a dense general-purpose volume would exceed the selected integration boundary.

## Candidate comparison

The following suitability judgments are engineering inferences from the sources and native integration requirements; they are not new measured results.

| Candidate                            | Inputs and persistent storage                                                              | Principal advantage                                                                   | Principal limitation                                                         | Native backend fit                                                              | Decision                                                           |
| ------------------------------------ | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Screen-space hemisphere rays         | Depth, normal, outgoing diffuse/emission, diffuse response; bounded low-resolution outputs | Small optional path; immediate response; easy ray-count budget                        | Missed small emitters, thin-depth ambiguity, offscreen and hidden data       | Fragment passes on WebGL2 and WebGPU; compute is an optional optimization       | Execute as a baseline candidate                                    |
| Visibility-bitmask gathering         | Same inputs; per-invocation angular masks                                                  | Multiple useful directions from observed surfaces; bounded finite-thickness occlusion | Thickness approximation, angular discretization, hidden layers               | Integer masks and native fragment passes on both backends                       | Execute against the same baseline scenes                           |
| Screen-space Radiance Cascades       | Screen input plus spatial/angular interval resources                                       | Reuses interval transport over long distances                                         | More intermediate storage/merging; still screen limited                      | Both viable, but integration and cost are larger                                | Research comparator; do not duplicate established 2D code into 3D  |
| Holographic Radiance Cascades        | Specialized 2D interval representation                                                     | Detailed 2D transport with reusable intervals                                         | Replacing production representation affects all existing transport semantics | Potentially both; storage and pass cost require measurement                     | Preserve as a future matched 2D experiment                         |
| Sparse world-space radiance cascades | Probe hash table, ray visibility, interval deposits and merging                            | Offscreen-capable visibility source; spatially persistent representation              | Significant execution/storage and shared-acceleration dependencies           | WebGPU is the natural candidate; WebGL2 requires a different execution strategy | Defer production selection until shared visibility exists          |
| Dynamic irradiance probes            | Bounded probe radiance and directional-distance resources                                  | Camera-independent complement with smooth diffuse response                            | Dynamic visibility/update cost, interpolation leakage and update latency     | Sampling works on both; updating is the difficult part                          | Define a narrow future provider contract, not a new volume runtime |

No world-space candidate is described as camera independent merely because it stores world positions. Probe allocation, updates and available geometry may still depend on the current view.

## Native input and composition contracts

The spatial renderer owns scene preparation, instance records, geometry, material evaluation, shadow resources and pass order. Indirect lighting borrows renderer-produced inputs and contributes before sorted or weighted transparent rendering. The ordinary direct-only path must not allocate the additional targets or import the optional illumination implementation.

Required inputs have explicit meanings:

- **Surface orientation and depth:** a documented common coordinate system, valid/background coverage and backend depth convention. Normal transforms must preserve mirrored and non-uniform geometry behavior.
- **Diffuse response:** linear base color multiplied by the diffuse fraction. A future metallic material can reduce this fraction without changing the gather algorithm.
- **Outgoing source radiance:** direct diffuse plus explicit emission before fog and output encoding. Existing ambient illumination and the new indirect result must not feed back implicitly.
- **Ambient diffuse:** a separate contribution if screen-space ambient visibility is used. AO must not multiply the final color and thereby darken emission or independently shadowed direct illumination.
- **Coverage:** opaque and alpha-tested geometry must agree with the native main pass. Transparent emission or density needs an explicit later contract; it must not be silently treated as an opaque diffuse surface.

The material integration is a small output contract, not a second PBR model. A custom shader that cannot supply these outputs needs an explicit limitation or fallback. Light, field, particle and animation ownership stays with existing systems. A planar fluid texture can already supply native material emission; independent volumetric emission or density is not implied by that texture route.

## Independent numerical comparison

The independent reference traces explicit geometry in CPU double precision and samples diffuse hemispheres without importing the production gather or renderer. Controlled emitters and occluders distinguish transport errors from differences in direct-light falloff. The reference should include constant incident radiance, a colored area emitter, a thin opaque blocker, a hidden emitter and an emitter leaving the camera view.

For a Lambertian receiver, the reference evaluates outgoing indirect radiance as diffuse reflectance times the average incident radiance under cosine-weighted hemisphere sampling. Misses remain misses; averaging only successful hits would incorrectly brighten sparse environments. A back-facing source blocks a ray while contributing no one-sided emitted radiance.

For the bitmask candidate, let `V` be the direction to the camera and `T` an orthonormal tangent in a sampled screen-aligned slice. Let `N` be the angle of the receiver normal projected into that slice, and `p` the length of that projected normal. The cosine-weighted solid-angle density is `p * cos(theta - N) * abs(sin(theta))`. An independent quadrature checks the sector integrals and their normalization. Each occupied angular sector contributes once; repeated samples cannot add the same directional energy again. The sum is normalized by all available hemisphere measures, including unoccupied sectors, rather than by hit count.

This test verifies a bounded discretized estimator. It does not turn a single-layer screen-space method into full scene transport. Report errors caused by absent geometry separately from numerical reconstruction and angular integration errors.

## Quality and performance acceptance

The following numerical selection gates were fixed on December 14, 2026 after the initial uniform-step models failed and before the projected-line traversal was evaluated. They are additional selection gates, not changes to existing assertions. The controlled geometry is defined by `createLightingReferenceScenes()` in `scripts/qualification/lighting/reference.ts`: a 192 x 128 nearest-sampled capture, radius 6, surface thickness 0.15, the defined center receiver, and 65,536 independent cosine-weighted rays for the converged comparison. Record the full geometry, snapshot and source hashes for each execution.

| Controlled scene                            | Required high-quality numerical result               |
| ------------------------------------------- | ---------------------------------------------------- |
| Parallel area emitter                       | Relative L1 diffuse-radiance error at most 20%       |
| Colored interior                            | Relative L1 diffuse-radiance error at most 20%       |
| Thin wall, illuminated-side center receiver | Relative L1 diffuse-radiance error at most 25%       |
| Closed opaque blocker                       | Zero contribution from the blocked emitter           |
| Every case                                  | Finite nonnegative radiance and visibility in [0, 1] |

The low and balanced profiles must be reported independently; their values cannot automatically qualify the high profile or replace its workload. The offscreen emitter case deliberately demonstrates missing scene information and is expected to lose that contribution. It remains a documented limitation rather than an accepted full-scene transport result. Matching these CPU estimator gates does not qualify shader compilation, native images, motion stability, GPU performance or the overall lighting feature. Those require separate native execution and visual evidence.

Before a preset is selected, fix the output size, internal lighting size, camera, geometry, emission, direct lighting, shadow settings and motion script. Keep the candidate's ray/slice count, sampling steps, radius and thickness in the raw record. Presets should group understandable choices; diagnostic controls must not create an undocumented alternative benchmark workload.

Measure geometry inputs, gather, reconstruction and composition together for the incremental-GI target, and separately for attribution. Also report direct lighting, shadow generation, AO/contact-shadow work, atmosphere and total application time. A timer surrounding only the gather shader is insufficient. CPU preparation/submission, GPU timestamp duration, queue completion and presentation intervals remain different metrics.

Stationary and moving cases need independent repetitions, median, p95 and worst observed representative samples. Record physical/software adapter identity and timestamp support. Preserve the actual backbuffer, viewport, device pixel ratio and internal target sizes. Existing 2D optimization measurements must keep bounce, normal surfaces, field emission, media, occluder coverage and viewport unchanged.

AO is the first supplementary candidate because it can reuse the same angular visibility data. Contact shadows should only be added if short-range visibility is demonstrably missing from existing shadow maps, without duplicate attenuation. Existing depth fog remains useful; height or directional scattering needs a separate bounded cost and optical contract. Many-light assignment belongs to shared spatial execution and should be selected with that infrastructure's measurements.

## Executed independent comparison

The executable reference is `scripts/qualification/lighting/reference.ts`. It traces explicit two-sided opaque triangles using an independent double-precision intersection implementation and integrates one-sided outgoing radiance with cosine-weighted Hammersley directions. Its rectangular-emitter result is checked against the closed-form parallel-rectangle view factor; constant HDR radiance, a completely blocking plane and camera reconstruction also have separate checks. The production estimator models use a different direction sequence from the transport reference. Native matrix reconstruction is checked against the independent analytic perspective and orthographic camera, including both backend depth conventions.

`reference-runner.ts` executes six scenes, sixteen receiver positions, three quality profiles and five estimator variants: the rejected initial depth-window marcher, the rejected crossing-refinement marcher, the rejected uniform-step local-plane marcher, projected-line local-plane traversal, and visibility-bitmask gathering. The 192 x 128 execution therefore records 240 comparisons, including failed methods. Its convergence reference uses 65,536 directions. The machine-readable thresholds in `selection-gates.json` are enforced by the runner and the normal spatial unit-test project. Result files retain geometry, snapshot and source hashes.

These executions exposed two distinct problems in the original coarse-ray approach. Uniform world-distance steps skipped entire projected emitter strips. A camera-depth thickness test also rejected valid grazing intersections because the nearest texel's camera depth can differ substantially from the ray's depth while both points lie on the same surface plane. Bisection improved the interior case but could not repair the missing samples. The selected traversal clips the ray to the view, walks the projected segment with perspective-correct interpolation, intersects an observed local plane, and reprojects that candidate to validate the observed normal and perpendicular surface distance. This uses the existing first camera layer; it does not invent hidden geometry.

The first projected-line high profile used 48 rays and at most 128 traversal steps. Its center errors were 21.60% for the area emitter and 25.09% for the thin-wall illuminated side, failing the fixed 20% and 25% gates. The 64-, 96- and 128-ray variants were then evaluated with the same geometry, camera and direction rule. The 64-ray profile was the smallest tested increase that passed all three center gates. No scene-specific direction rotation or threshold change was applied.

| Profile  | Rays | Maximum traversal steps per ray | Area-emitter error, 192 x 128 | Colored-interior error, 192 x 128 | Thin-wall illuminated-side error, 192 x 128 |
| -------- | ---: | ------------------------------: | ----------------------------: | --------------------------------: | ------------------------------------------: |
| Low      |   12 |                              32 |                        30.31% |                             2.55% |                                      11.19% |
| Balanced |   24 |                              64 |                        30.31% |                            23.48% |                                      11.19% |
| High     |   64 |                             128 |                         8.54% |                             4.64% |                                       6.18% |

The same fixed scene definitions were captured at actual 1280 x 720, 1920 x 1080 and 2560 x 1440 sizes. The camera aspect ratio follows the capture. The receiver is the nearest observed texel to the named world-space probe, and the geometric reference is recomputed at that exact texel position. These are CPU-generated first-layer captures, not rendered screenshots or GPU measurements. They currently retain double-precision data, so they do not prove the native half-float capture's precision behavior.

| Profile  | Area-emitter error, 1920 x 1080 | Colored-interior error, 1920 x 1080 | Thin-wall illuminated-side error, 1920 x 1080 |
| -------- | ------------------------------: | ----------------------------------: | --------------------------------------------: |
| Low      |                          30.42% |                               2.78% |                                        69.91% |
| Balanced |                           4.38% |                              12.17% |                                        15.05% |
| High     |                           4.38% |                               0.39% |                                         4.43% |

The high profile's corresponding 720p errors were 4.35%, 0.46% and 5.95%; its 1440p errors were 4.43%, 0.35% and 4.40%. The captured closed blocker contributed zero source radiance at every tested quality and size. The offscreen emitter was omitted at every quality and size. The original finite-thickness bitmask candidate, with 12 quadratically spaced samples per slice side, underrepresented the overhead emitter by 87.02% in the 192 x 128 high comparison. Three defects caused this: sparse samples left most of a grazing emitter strip unoccupied, a sample's thickness interval was built from the texel center rather than the slice line, so one-texel neighbors produced arbitrary angular intervals, and slices were uniform in screen angle rather than in azimuth around the view direction. The revised estimator walks one texel per step (low 4 x 64, balanced 6 x 128, high 8 x 256 slices x steps), reconstructs each sample on the exact slice line from its texel depth and joins consecutive samples of one surface. With exact sector occupancy, its 32-sector decomposition stays within 3% of a fully visible 2 x 2 wall over camera pitches from 85 to 15 degrees. In the captured scenes at 1280 x 720 the high profile reaches 17.5% (area emitter) and 11.0% (colored interior) relative L1 center errors and zero contribution through the closed blocker; 192 x 128 captures remain worse.

What is established differs in kind. The angular decomposition is verified analytically: with exact sector occupancy it matches the exact wall irradiance within 3% over the pitch sweep, and the sector weights match independent quadrature. The traversal is an estimator whose error is measured, not proven, on three controlled scenes. The remaining error is dominated by azimuthal sampling, as a sweep over slice count shows (high profile with 256 steps, 1280 x 720, relative L1 center error against the converged reference, same receivers and capture as the reference runner, so the 8-slice row is the high profile):

| Slices | Area emitter | Colored interior | Thin wall, center | Thin wall, lit side |
| -----: | -----------: | ---------------: | ----------------: | ------------------: |
|      4 |        54.0% |            24.1% |             25.1% |               18.6% |
|      8 |        17.5% |            11.0% |             40.3% |               20.1% |
|     16 |         3.4% |             1.0% |              9.5% |               29.4% |
|     32 |         3.3% |             5.7% |              5.3% |                9.7% |
|     64 |         2.4% |             3.6% |             14.1% |               11.6% |

Errors are not monotonic in slice count because each count samples a different deterministic set of directions on a scene whose first depth layer misses geometry; the thin-wall scene additionally hides an edge-on wall. Averaging four rotated 8-slice patterns gives the 32-slice result, so per-pixel slice rotation combined with a spatial filter could reach the 16 to 32 slice accuracy at the 8-slice cost. That is an upper bound: it assumes neighboring receivers see the same geometry, and it needs a denoise pass the current reconstruction does not have. The 5% one-bounce gate is not met at any tested count for every scene. It remains an experimental comparison path without an equivalent-quality claim.

Cost increased materially with the more reliable traversal. At the 1080p area receiver, the selected ray-march model performed 358 normal/depth queries for low, 1,365 for balanced and 7,274 for high, including local-plane validation queries; the visibility-bitmask model performed 370, 1,074 and 2,864. These counts describe the estimator's work; they are not texture-cache misses, GPU timings or whole-frame costs. Passing the high numerical gate does not imply the sub-2-ms objective. Low and balanced remain distinct quality strategies, with their own recorded failures.

### Missing-layer and camera-motion limits

The ray-count sweep also evaluated all probes at five camera offsets, from -0.24 to +0.24 world units in X, at 192 x 128. For the selected 64-ray profile, the worst relative error across these discrete captures was 13.75% in the area-emitter scene and 12.95% in the colored interior. The thin-wall center reached 34.79% near the wall boundary. The reference was recomputed at each selected receiver; these samples are not a motion recording and do not establish perceptual temporal stability.

The thin-wall fixture demonstrates a more fundamental failure. Its camera lies in the wall plane, making the zero-thickness wall invisible in the first depth layer. At the left receiver, the independent geometric reference is exactly dark, but the selected estimator returns approximately `(0.1875, 0.046875, 0.011719)` at 720p, 1080p and 1440p. An independent regression proves that removing this wall leaves identical depth, normal and source-radiance snapshots while changing true transport. More rays, finer traversal or temporal filtering cannot reconstruct that absent information reliably. Applications requiring this case need another qualified visibility source or a separately bounded complementary lighting technique. The current implementation does not supply that source.

To reproduce the difficult native scene, use these exact world-space surfaces, each split into two triangles:

| Surface   | Center         | Half-vector U  | Half-vector V | One-sided source radiance |
| --------- | -------------- | -------------- | ------------- | ------------------------- |
| Floor     | `(0, 0, 0)`    | `(3, 0, 0)`    | `(0, 0, -3)`  | `(0, 0, 0)`               |
| Emitter   | `(1, 1.6, 0)`  | `(0.7, 0, 0)`  | `(0, 0, 0.9)` | `(4, 1, 0.25)`            |
| Thin wall | `(0, 0.65, 0)` | `(0, 0.65, 0)` | `(0, 0, 1.2)` | `(0, 0, 0)`               |

The winding normal is `normalize(cross(U, V))`; occlusion is two-sided. The perspective camera is at `(0, 1.4, 5)`, looks at `(0, 0.8, 0)`, has vertical FOV `pi / 3`, near 0.1 and far 1000, and uses the actual capture aspect ratio. Probe positions are `(0, 0, 0)`, `(-0.8, 0, 0)` and `(0.8, 0, 0)`. Use radius 6, thickness 0.15 and the named quality profile. Keeping direct light and ambient at zero makes leaked emitted light easy to inspect. The source definitions in `createLightingReferenceScenes()` are authoritative for the numerical test.

### Reproduction

Run the numerical reference and the normal spatial regression target from the repository root:

```sh
node --import tsx scripts/qualification/lighting/reference-runner.ts --output .workspace/qualification/lighting/reference-selected.json
pnpm exec vitest run --project=exojs-spatial packages/exojs-spatial/test/lighting-reference.test.ts
```

Actual-size comparisons and the retained ray-count/camera sweep are separate commands:

```sh
node --import tsx scripts/qualification/lighting/reference-runner.ts --width 1920 --height 1080 --output .workspace/qualification/lighting/reference-1080.json
node --import tsx scripts/qualification/lighting/reference-sweep.ts --resolutions 1280x720,1920x1080,2560x1440 --output .workspace/qualification/lighting/reference-sweep-hd.json
node --import tsx scripts/qualification/lighting/reference-sweep.ts --camera-offsets '-0.24,-0.08,0,0.08,0.24' --output .workspace/qualification/lighting/reference-sweep-192.json
```

`reference-images.ts` creates a self-contained HTML contact sheet, twelve PNG panels, raw linear float64 arrays and a hashed manifest using Node built-ins. It compares 96 x 54 receiver probes from a 192 x 108 capture, with 4,096 independent geometry rays per receiver. Displayed color is source emission plus 0.8 times incident diffuse, using shared Reinhard mapping and sRGB encoding; the fourth column isolates absolute incoming HDR error. These are explicitly labeled offline CPU diagnostics. The missing-wall case visibly differs from its geometric reference and must not be presented as native visual acceptance.

```sh
node --import tsx scripts/qualification/lighting/reference-images.ts
```

The archived raw set retains the initial, refined, local-plane and 48-ray projected-line attempts as well as the selected profile. The CPU runner does not satisfy native browser compilation, native image comparisons, motion acceptance, context restoration, installed-package qualification or RTX 5070 Ti performance gates. Those results must be reported independently.

## Sources

1. Alexander Sannikov, _Radiance Cascades: A Novel Approach to Calculating Global Illumination_, original paper source, sections on direct radiance fields and limitations: <https://github.com/Raikiri/RadianceCascadesPaper/blob/main/RadianceCascades.tex>.
2. Grinding Gear Games, _ExileCon 2023 - Rendering Path of Exile 2_, published November 1, 2023: <https://www.youtube.com/watch?v=TrHHTQqmAaM>.
3. Rouli Freeman, Alexander Sannikov and Adrian Margel, _Holographic Radiance Cascades for 2D Global Illumination_, May 2025: <https://arxiv.org/abs/2505.02041>.
4. Author reference implementation and co-author explanation: <https://github.com/entropylost/amitabha> and <https://adrianmargel.ca/projects/holographicRadianceCascades/>.
5. Rouli Freeman, Alexander Sannikov and Joe Pitt-Francis, _Split Radiance Cascades: Real-Time Global Illumination via Sparse Radiance Probes_, July 2026, revised October 2026 (v2): <https://arxiv.org/abs/2607.20384v2>.
6. Author Split Radiance Cascades reference implementation: <https://github.com/entropylost/chandra>.
7. Olivier Therrien, Yannick Levesque and Guillaume Gilet, _Screen Space Indirect Lighting with Visibility Bitmask_, January 2023: <https://arxiv.org/abs/2301.11376>.
8. Olivier Therrien, _SSAO using Visibility Bitmasks_, May 11, 2023: <https://cdrinmatane.github.io/posts/ssaovb-code/>.
9. CDRIN, _Screen Space Indirect Lighting with Visibility Bitmask_, author presentation: <https://cdrinmatane.github.io/cgspotlight-slides/ssilvb_slides.pdf>.
10. CDRIN, _SSRT3_, author reference implementation and documented settings: <https://github.com/cdrinmatane/SSRT3>.
11. Jorge Jimenez, Xian-Chun Wu, Angelo Pesce and Adrian Jarabo, _Practical Real-Time Strategies for Accurate Indirect Occlusion_: <https://research.activision.com/publications/archives/atvi-tr-16-01practical-realtime-strategies-for-accurate-indirect-occlusion>.
12. Intel, _XeGTAO_, implementation, timings and integration limitations: <https://github.com/GameTechDev/XeGTAO>.
13. Morgan McGuire, Michael Mara and David Luebke, _Scalable Ambient Obscurance_, HPG 2012: <https://research.nvidia.com/publication/2012-06_scalable-ambient-obscurance>.
14. Zander Majercik, Jean-Philippe Guertin, Derek Nowrouzezahrai and Morgan McGuire, _Dynamic Diffuse Global Illumination with Ray-Traced Irradiance Fields_, JCGT 8(2), June 2019, especially Table 2: <https://jcgt.org/published/0008/02/01/paper-lowres.pdf>.
