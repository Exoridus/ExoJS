# Automatic GPU stroke expansion

Ordinary `Graphics` selects the rendering representation internally. Callers keep the existing drawing methods, `lineWidth`, `strokeOptions`, paint, Mesh children and scene-graph behavior. There is no public compilation step, GPU mode or manual cache lifecycle.

The optimization targets projection-dependent expansion of eligible solid strokes. It keeps an immutable description of the authored centerline in native Mesh geometry and expands it in the vertex shader. GLSL and WGSL implement the same representation through the existing WebGL2 and WebGPU mesh renderers. No compute pipeline or separate stroke renderer is required.

The implementation is in [gpuGraphicsStroke](../../../src/rendering/primitives/gpuGraphicsStroke.ts), [gpuStrokeTopology](../../../src/rendering/primitives/gpuStrokeTopology.ts) and [GraphicsMesh](../../../src/rendering/primitives/GraphicsMesh.ts). The broader ownership and automatic-packing contracts remain those described in the [native Graphics architecture](../graphics/ARCHITECTURE.md).

## Selection and compatibility

Source eligibility is checked lazily when native context, target and tint conditions first permit an attempt. Authoring alone, a capture-only source or an incompatible WebGL2 connected-path alpha does not create unused GPU topology, geometry or material leases. A declined source is remembered separately from one that has not been attempted, so later context/tint eligibility can recover without repeating permanent source rejection. Projection eligibility is checked before the mesh is collected for rendering. Failing either check selects the existing analytic or tessellated representation automatically.

This avoids preparation that will never be used, but does not erase the first native preparation cost for an opaque source that subsequently fails geometric admission. Construction, first-frame CPU work, total warmup CPU work and warmed timings are measured separately. Public authored Mesh geometry remains eager and mutable under its existing contract.

Ordinary local-width strokes with the default style already have reusable authored geometry. They keep that existing path. The GPU representation participates in the styled/projected stroke machinery, including screen widths, minimum widths and nondefault cap/join styles. This avoids adding view-dependent preparation to ordinary local lines that do not need it.

| Source or condition                                                                                | GPU expansion                                           | Retained behavior or fallback                                                                          |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Solid straight screen-width stroke                                                                 | Yes, for admitted affine transforms                     | Butt, square and round caps; logical screen width and optional minimum                                 |
| Solid styled straight local-width stroke                                                           | Yes, for admitted affine transforms                     | Local width, including its nonuniformly transformed shape                                              |
| Local-width straight stroke with a screen minimum                                                  | Yes, for admitted affine transforms                     | Directional perpendicular-width floor; directionless cap dots use the smallest singular direction      |
| Zero-length round or square cap                                                                    | Yes, when its field remains representable               | A cap dot; butt-capped zero-length sources decline                                                     |
| Connected open line segments                                                                       | Yes, with safe topology and a similarity transform      | Butt/square caps, miter/bevel joins and the miter limit                                                |
| Simple closed line contour                                                                         | Yes, with the same topology and projection restrictions | Connected closing seam; currently limited to the non-round cap/join option families                    |
| Connected WebGL2 path with alpha not exactly representable in RGBA8                                | No                                                      | Existing CPU material preserves automatic batching; byte-representable alpha can resume GPU expansion  |
| Root canvas DPR change                                                                             | Geometry remains reusable when admitted                 | The material's physical/logical pixel ratio changes                                                    |
| Direct explicit RenderTexture                                                                      | Yes, when admitted                                      | One screen-width unit is one target texel                                                              |
| Adaptive curves, circles and rounded outlines                                                      | No                                                      | Existing adaptive flattening, cached geometry variants and native rasterization                        |
| Dashes or inside/outside alignment                                                                 | No                                                      | Existing connected dash progression and aligned-outline construction                                   |
| Connected path under shear or nonuniform scale                                                     | No                                                      | Existing full-metric projected tessellation                                                            |
| Self-intersection, reversal, nonadjacent touching, insufficient clearance or excessive point count | No                                                      | Existing stroke topology and compositing semantics                                                     |
| Connected miter limit too close to a projected or numerical join boundary                          | No                                                      | Existing CPU join classification, including double-precision authored limits                           |
| Partial viewport width or height                                                                   | No                                                      | Existing native raster metric, including its rounding at fractional DPR                                |
| Root backing-store dimensions differ from the CPU stroke raster extent                             | No                                                      | Existing native metric preserves independently rounded canvas dimensions                               |
| Engine-owned filter/cache capture or inherited mask projection                                     | No                                                      | Existing enclosing logical-screen metric and capture sampling behavior                                 |
| Gradient/textured stroke, explicit pixel snapping or custom material                               | No                                                      | Existing corresponding mesh/material path                                                              |
| Exposed public Mesh arrays                                                                         | No                                                      | Mutable authored geometry; subsequent writes remain visible through the existing invalidation contract |
| Singular, ill-conditioned, nonfinite or insufficiently precise projection                          | No                                                      | Guarded existing analytic/tessellated selection                                                        |
| New material parameter key when resident styles reach capacity                                     | No                                                      | Existing analytic/tessellated stroke path; resident parameter keys remain reusable                     |

These are internal decisions, not API settings. A path can move between representations as its projection becomes eligible or ineligible. A fallback is not permission to change the stroke's declared cap, join, width policy or painter order.

## Immutable native geometry

Each encoded vertex uses the existing 20-byte position/UV/color layout:

| Field                        | Straight stroke                          | Connected contour                                     |
| ---------------------------- | ---------------------------------------- | ----------------------------------------------------- |
| Position: two Float32 values | Repeated center of the authored segment  | Repeated centerline point                             |
| UV: two Float32 values       | Half of the authored endpoint difference | Outline offset for the vertex role at unit half-width |
| Color word: four bytes       | Signed Float32 width bits                | Signed Float32 width bits                             |

The color attribute is private representation data. Positive width denotes local units; negative width denotes screen units. The shaders reconstruct the Float32 value from the four normalized bytes. Actual stroke paint and opacity continue through the existing node tint. Reading public Mesh colors, positions, indices or UVs disables this representation before the renderer can confuse the private encoding with caller-authored data.

A straight stroke has four encoded vertices and six indices. Vertex role selects the two sides and endpoints of the expanded hull. The shader receives the ordinary node, group and projection transforms, converts their linear part to physical target pixels, and computes the required tangent, normal, width and antialiasing reserve. Local width follows the complete affine transform. Screen width is perpendicular to the transformed centerline in the logical-screen metric. The minimum-width calculation uses perpendicular thickness rather than the length of a transformed local normal.

Straight strokes reuse the native analytic rectangle/capsule fragment coverage. Round and square cap dots have a defined tangent convention when endpoint distance is zero. Butt, round and square cap shader families remain separate where their expansion differs.

A connected contour stores four vertices per point: incoming left/right and outgoing left/right. Each role stores its outline offset at unit half-width, computed from the original double-precision authored points. This preserves the miter-limit decision before either centers or offsets are encoded as Float32. The vertex shader multiplies the offset by the effective half-width and applies the ordinary transform; it performs no trigonometric decoding or miter-limit comparison. No expanded positions are uploaded when an admitted projection changes. Segment faces share their inner miter boundary. An outer bevel contributes only its own wedge; a miter uses the declared limit and otherwise follows the bevel rule. Closed contours join the final segment to the first through the same topology.

Joined contours use native triangle rasterization and the active target's sample count. They do not gain analytic edge coverage merely because their positions are computed on the GPU. Single-sample joined paths can therefore retain visible triangle-edge stair steps, while eligible straight strokes use analytic coverage.

## Connected-path safety and transparency

The topology builder accepts at most 256 retained points. It removes exact repeated authored points and a repeated closing endpoint, but rejects a finite edge that Float32 encoding would silently collapse. It computes the shortest segment, nonadjacent segment clearance and a conservative join-displacement bound. Near reversals and unsupported round cap/join families decline.

The effective local half-width must remain strictly below the precomputed clearance bound. The admitted displacement is less than one quarter of both the shortest segment and remote segment clearance, with a reserve for offset and centerline encoding error. The runtime also requires a similarity: rotation, uniform scale and reflection preserve that clearance construction; a general affine deformation does not.

Fixed join selection also requires separation from the declared miter limit. With the shared Gram-matrix tolerance `tau = 1e-10`, the admitted squared condition number is bounded by `K = 1 / (1 - sqrt(5) * tau)`. For an authored miter ratio `R`, the interval `[R / K, R * K]` conservatively covers screen-width angular changes and local minimum-width variation. The source check enlarges it by `64 * Number.EPSILON * R^3` for normalized intersection arithmetic and declines a limit inside that interval. Exactly collinear joins need no miter decision; a nonzero turn within the CPU outline's parallel-direction threshold declines.

The CPU outline also adds offsets to finite point coordinates before intersecting them. To preserve its discrete decision when cancellation becomes significant, topology records the minimum positive limit separation multiplied by the absolute turn. Each new view compares that scalar with `64 * Number.EPSILON * (1 + maximumOffset + 2 * coordinate / halfWidth)`. Here `coordinate` is the contour extent for screen strokes, whose CPU outline works relative to the first point, or the authored coordinate magnitude for local strokes. Failure selects CPU tessellation and participates in the existing scalar projection cache. This adds neither a per-view join walk nor new per-frame objects.

These restrictions keep supported segment faces from folding or overlapping remote faces. Adjacent faces share boundaries, so an ordinary transparent connected path does not accumulate opacity at each join. Independently authored strokes still composite independently. Existing fallback cases can retain existing self-intersection or overlapping-cap compositing behavior; the GPU path does not introduce a general analytic union renderer for them.

Clearance validation runs once for each prepared immutable source. Reauthoring a path can repeat that preparation on its first eligible native view, which is why dynamic edits are measured separately from static projection changes. The point ceiling bounds this additional work; it is not a user-facing tuning option.

A local authored half-width that already reaches the topology's strict limit declines before encoded buffers are allocated. No later admitted similarity or minimum-screen-width floor could make that local width smaller.

## Curved commands and authored snapshots

[GraphicsPath](../../../src/rendering/primitives/GraphicsPath.ts) marks internal contours that contain quadratic, cubic, arc or ellipse commands. Public `contours()` objects keep their existing shape. [Graphics.drawShape](../../../src/rendering/primitives/Graphics.ts) retains an adaptive flatten callback only for contours that actually require it.

An all-line `GraphicsPath` can therefore use the same fixed topology as an equivalent immediate path. A curve that happens to flatten to two points at its initial tolerance still carries its adaptive callback and cannot become a permanently straight segment. Both GPU expansion and the CPU straight analytic fallback reject adaptive callbacks before selecting the two-point fast case. The projected curve therefore regains its curvature when magnified, rather than retaining its initial chord.

An explicitly supplied fixed local tolerance already defines a fixed polygonal approximation under the existing API. Such an outline can qualify as fixed line geometry if its other source and projection conditions pass. This does not make curve subdivision projection-independent or add adaptive GPU curve rendering. Default circle, ellipse, rounded-rectangle and curved-path outlines retain the existing adaptive route.

## Logical pixels, physical pixels and projection guards

The shader needs the physical-pixel transform for coverage and the physical/logical pixel ratio for width. On a root canvas that ratio is the active resolution/DPR. For a direct explicit RenderTexture it is one: the texture has target texels rather than independent CSS-pixel metadata.

The ordinary render-plan builder always exposes a logical-screen projection. Its presence alone does not identify a nested capture. GPU admission checks the backend's inherited projection context and the explicit capture state, then verifies that each logical linear component agrees with the physical component divided by the ratio. This comparison permits relative roundoff of `64 * Number.EPSILON`; it does not replace materially different capture metrics with the current target metric.

Partial viewport width or height selects the CPU path. The current native backends round partial raster extents differently from the established stroke metric, which can change physical width at fractional DPR. Returning to a full target viewport permits GPU selection again with the same immutable geometry.

For a root canvas, each actual native backing-store dimension must also equal the physical extent used by the CPU stroke metric. The guard reads the existing native canvas without changing target bindings. This admits matched fractional DPR while preserving fallback for independently rounded axes. For example, a logical 101 by 301 target with ratio `152 / 101` has a computed height of 453 pixels; an actual 152 by 452 backing store requires fallback. A 128 by 128 target at DPR 1.5 with a 192 by 192 backing store remains eligible. Direct explicit RenderTextures require integer dimensions.

The host-side guard normalizes transform values before taking determinants and singular-value bounds. It rejects singular or overly anisotropic transforms, and verifies finite Float32 source encoding, field spacing and position precision. Minimum-width uniforms must remain finite after Float32 conversion. Encoded widths must be normal Float32 values so denormal flushing cannot erase their width-space sign. The target ratio stays between `2^-60` and `2^60`, keeping its squared screen-space basis and inverse inside the normal finite Float32 range. The current connected-path condition bound and shader-field reserve are conservative internal correctness limits. Broad coordinate range or finite matrices alone are insufficient evidence of safe shader arithmetic.

An accepted update changes scalar projection/bounds state. The geometry buffers, indices and Geometry version stay unchanged. A resolution change can select another shared material parameter tuple while preserving that geometry. A rejected update leaves the last accepted representation intact; the owning mesh selects its fallback for the current draw.

Deterministic geometric rejection remembers the four physical linear components and target ratio. Repeated bounds and draw preparation for that metric returns immediately, without repeating singular-value, clearance or precision calculations. Logical-screen consistency is still checked before either accepted or rejected reuse. Material-capacity rejection is not cached: a retiring lease can restore admission at an unchanged projection. Both caches use scalar state and allocate no per-frame objects.

Connected paths also test conservative squared-column bounds before calculating singular values. The largest squared singular value cannot exceed the Gram matrix's trace, and the smallest cannot exceed either squared column length. Those bounds cheaply reject obvious non-similarities and widths that cannot fit. A relative margin leaves near-boundary inputs on the existing exact similarity, width and precision checks. This avoids repeated `hypot` work for rotating paths whose width remains unsuitable without weakening admission.

## Bounds, culling, clipping and picking

Encoded positions describe a centerline, not the expanded rendered silhouette. They must never be treated as the render bounds.

The helper maintains a separate conservative local rendering envelope derived from authored extents, effective stroke displacement and physical-pixel padding. `boundsVersion` changes independently of Geometry version. `GraphicsMesh` prepares view-dependent bounds before ancestor culling and effect capture. A bounds-only change invalidates the appropriate render/cache bounds without regenerating or invalidating the immutable vertex data.

Ordinary public bounds, authored Mesh arrays and mathematical picking retain their previous representation and semantics. GPU expansion is not a new hit-test geometry API. Clipping and render-order decisions use the prepared rendering envelope, while filter/cache and inherited-mask rendering can select the existing capture-aware path. Exposing mutable arrays clears the private optimization and follows the caller's normal Mesh invalidation contract.

## Batching, ownership and recovery

[nativeGraphicsMaterials](../../../src/rendering/primitives/nativeGraphicsMaterials.ts) connects the representation to both existing native mesh renderers. Compatible draws use the current automatic geometry packs and transform slots. They retain the same public children, transforms, tint, alpha, command order and lifecycle. The shader's four-vertex role grouping is preserved by the encoded source layout and compatible pack boundaries.

Material sharing is keyed by shader family, minimum width, joined-path miter limit/bevel policy and target ratio. Width itself lives in the vertex word, so different widths and centerlines can share a material and compatible native batch. Per-instance transforms continue through the existing slot mechanism; they are not baked into stroke vertices.

WebGL2 connected paths whose alpha is not exactly representable in an RGBA8 transform slot keep the default CPU material, which can preserve their existing automatic batch. Selecting a native custom GPU material for those paths would require scalar float-tint draws. Byte-representable transparent alpha remains GPU eligible, including after a tint change. Straight strokes retain their scalar GPU route at arbitrary alpha because their preceding analytic material has the same batching restriction. WebGPU already applies the alpha restriction to both default and native custom automatic batches, so it retains connected GPU geometry at arbitrary alpha without increasing draw count through this distinction.

Owners release their Geometry and material leases on destruction. Renderer resources can retain both ordinary and batch materials beyond the authored owners' lifetime, including until backend disconnect. Disposal and release are idempotent. Geometry buffers, shader resources, context/device recovery and WebGPU pass retirement use the existing native infrastructure; the stroke helper introduces no independent GPU device or submission queue.

The shared registry admits at most 128 resident material parameter keys, including entries held only by renderer leases. Each key owns one ordinary material and at most one batch material, so these styles retain at most 256 material instances. A new source that requires another key declines before allocating topology or immutable geometry. An existing key remains reusable at capacity, including across different widths. The entry leaves the registry only when its final owner or renderer lease releases it, restoring capacity for later acquisitions.

A DPR change also requires admission when its target ratio is not already resident. At capacity that update returns false without changing the last accepted material, bounds, geometry or projection state; `GraphicsMesh` selects its established fallback for the draw. This conservative policy bounds repeated clear/re-author cycles with continuously changing minimum widths or miter limits without evicting resources that the native renderer may still use.

Ordinary resizing at fractional DPR can also introduce distinct ratios: the effective root resolution is the backing width divided by the logical width, so it can vary even when nominal DPR is unchanged. Enough distinct rendered ratios can exhaust the shared budget until renderer leases are released, commonly at disconnect. Existing ratios remain reusable; new ratios use the CPU path. A newly authored source declined at capacity can acquire GPU geometry through subsequent reauthoring after capacity becomes available. Moving the ratio to pass-scoped parameters would remove this limitation, but requires preserving queued material/uniform lifetime across mixed targets and backends.

Immutable source geometry does not imply zero total uploads. Transform slots, node indices, uniforms, new batches and other renderer metadata still have their normal traffic. A DPR-driven material change can affect batching independently of source Geometry identity. Measurements must distinguish source-geometry invariance, pack reuse, requested API buffer writes and actual CPU time.

## Qualification contracts

[GPU representation unit tests](../../rendering/gpu-graphics-stroke.test.ts) cover geometry identity/version stability, bounds, precision fallbacks, material lifetime, width sharing, source eligibility, native selection and public-array mutation. The [GPU shader catalog](../../rendering/gpuGraphicsStrokeShaderSources.ts) contributes ordinary and batched straight/path families to strict WGSL validation and both native browser compilation suites.

The shared native stroke browser suites test rendered widths, caps, joins, transparency, capture semantics and independent geometric references. The [matched evidence harness](README.md) records source/harness identities, native pixels, ordered CPU samples, geometry work, pack reuse, API buffer traffic and optional allocation/GPU/profile diagnostics.

For eligible static paths, the primary structural acceptance condition is that projection changes do not regenerate or invalidate their stroke geometry. Native buffer observations must confirm the downstream effect separately. CPU improvement is established by matched measurements, not by this architecture. Nested projection/flatten/variant timers must not be added together, and offscreen completion wall time must not be labeled presentation frame pacing or GPU execution time.

Physical-GPU performance, browser/driver coverage, observed visual parity and human acceptance belong to the corresponding execution evidence. This document states implementation contracts and selection boundaries without making a hardware-speed or qualification claim.
