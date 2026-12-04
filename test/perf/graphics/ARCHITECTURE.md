# Native Graphics rendering decisions

Ordinary `Graphics` keeps its existing scene-graph contract. Drawing calls still create public `Mesh` children, and each child keeps its own transform, tint, interaction, filters, masks, blend mode, and lifetime. The implementation improves the representation submitted by those children and the renderer's handling of compatible runs. It does not claim a reduction in public Mesh count or scene-graph traversal complexity.

## Representation and ownership

The internal `GraphicsMesh` separates authored arrays from rendering data. Public mathematical builders and `GraphicsPath.contours()` retain their previous approximation rules. Camera zoom does not edit collision shapes or the arrays returned to callers. Immediate path calls retain a command snapshot; borrowed `addShape` sources remain live and are never destroyed by their drawing.

| Content                           | Rendering representation         | Compatibility boundary                                                      |
| --------------------------------- | -------------------------------- | --------------------------------------------------------------------------- |
| Solid circle or ellipse           | Four vertices, implicit coverage | Projected radius, curvature, conditioning, and Float32 precision guards     |
| Solid rounded rectangle           | A 4 by 4 grid, implicit coverage | Same projection guards, plus projected corner radius                        |
| Curves, outlines, curved paths    | Cached adaptive triangles        | Explicit path tolerance keeps fixed authored detail                         |
| Gradients and textures            | Native textured triangles        | Existing sampling and material behavior                                     |
| Straight polygons and rectangles  | Native triangles                 | Existing topology                                                           |
| Drawings with active Boolean cuts | Fixed authored Boolean triangles | Live source/cut edits rebuild; final-cut removal restores native refinement |
| Public mutable array access       | Authored Mesh arrays             | Permanently disables automatic geometry ownership for that child            |

The last row is a compatibility mechanism, not a recommended optimization control. Code that deliberately edits a child's vertices, indices, UVs, or colors keeps ordinary Mesh behavior. Pending draws refresh representation-dependent data before batching, so a first array access does not prematurely execute the queue. Borrowed source edits likewise remain live until normal flush. Teardown consumes pending draws while their source data and parent transform still exist. Internal backend accessors avoid accidentally exposing arrays during rendering. Public vertex/index counts continue to describe the authored arrays. The laboratories label authored counts and native submitted counters separately.

Each internal triangle variant owns its Geometry. A child retains at most three detail variants, and destruction releases them. A renderer owns its packed Geometry cache and releases it on disconnect. Source Geometry disposal invalidates dependent packs. Backend loss therefore does not transfer resource ownership to the public Graphics object.

## Projected curve detail

The scale input includes the complete affine world transform, view transform, target dimensions, viewport, device-pixel ratio where applicable, and offscreen capture resolution. The largest singular value supplies a conservative scalar bound for anisotropic scale and shear. Translation alone does not affect detail.

The target approximation tolerance is one quarter of a projected pixel. Detail is quantized to powers of two and retained with hysteresis; reducing detail requires a substantially smaller projected footprint. Small zoom steps can reuse an existing variant instead of rebuilding every frame. This is a target with finite recursion and point-count limits, not an unlimited precision guarantee for adversarial coordinates.

Circular arcs use a sagitta/secant bound that includes stroke expansion. Eccentric ellipse strokes also constrain tangent changes near high-curvature tips. Quadratic and cubic paths subdivide using the renderer's tolerance while preserving authored endpoint tangents for butt caps. The existing join and cap policy remains; this change does not add a new public stroke style API.

Authored and rendering flatteners can omit different degenerate contours. Internal subpath IDs advance through every path boundary, including omitted contours, so a later valid contour cannot be replaced by an earlier degenerate one. Each child receives its own subpath envelope for culling and effects. The enclosing Graphics computes the union through the native Container bounds path.

Boolean subtraction keeps its authored approximation while any cut exists. A whole-source envelope can shrink a tiny surviving region's filter capture below a pixel, while an authored-result envelope padded by a curve error is not generally conservative: refinement near coincident boundaries can reveal disconnected regions elsewhere. Fixed cut geometry preserves the existing result and its exact triangle bounds, remains automatically batchable, and still follows source/cut edits. Removing the final cut restores the source's normal rendering on the same public child. Adaptive Boolean refinement is a separate follow-up requiring a proven result envelope or preparation before culling and capture.

## Analytic coverage through native materials

The ellipse shader evaluates the unit-circle field in interpolated local coordinates. It differentiates those coordinates before any divergent branch, transforms the field gradient to pixel space, and evaluates a bounded coverage ramp. Both GLSL and WGSL use the same expression. Coverage multiplies alpha before the existing linear-light, premultiplied-alpha output.

Rounded rectangles use nine connected grid cells. Each axis collapses the interval between its two corner centers to zero in the coverage coordinates. Corner cells then represent quarter circles, outer strips represent straight edges, and the middle cell is filled. Radius and dimensions live in positions and UVs, so differently sized rounded rectangles, circles, and ellipses share one material and one compatible native batch shader. This avoids compiling one program or pipeline for each parameter tuple.

The grid has 16 vertices and 54 indices. It trades a few more vertices than a bounding quad for constant material cardinality and native batching without additional vertex attributes or a parallel renderer. Existing native transform-slot data supplies each child's affine transform and tint. The renderer retains the shared analytic material while connected, so immediate `clear()`/redraw does not repeatedly compile it. The final renderer/source lease releases it; ordinary non-rendered source ownership still disposes immediately after the final owner.

Coverage requires fragments outside the mathematical boundary. The padded hull uses a two-pixel reserve. Its precomputed local envelope conservatively contains every projection admitted by the eligibility guards, including Float32 rounding. The maximum envelope expansion is twice each local dimension, plus rounding; rounded rectangles usually need less. This deliberately conservative envelope is available before collection, including parent culling and effect capture. Public bounds remain unchanged. Overlap-aware draw reordering must use the rendering envelope so fractional-alpha fringes cannot change painter order.

Very small, singular, highly eccentric, excessively large, or insufficiently precise projections use triangles. Explicit pixel snapping also selects triangles. Analytic coverage is a boundary approximation rather than exact integration of every pixel footprint; pixel tests compare it with independent area integration and report their tested error limits.

## Automatic geometry packing

Both native mesh renderers consolidate consecutive compatible owned geometry. They preserve command group, texture, material, blend mode, pipeline key, and binding key. Source vertices remain in local space. One existing native transform-slot index per packed vertex preserves independent child transforms and tint, including retained groups.

A packed run contains at most 16,384 vertices. This bounds upload and invalidation work: an edit can replace its chunk while other chunks remain resident; appending preserves completed chunks. The cache retains at most 256 packs and 1,048,576 packed vertices, so more small runs can remain warm without increasing the previous vertex ceiling. New admission also releases entries unused for more than 120 frame numbers. These are internal resource bounds, not public tuning options. A single oversized source keeps the ordinary mesh path. The packing helper still supports 32-bit indices and excludes the reserved 16-bit restart index.

A pack used in the current `backend.stats.frame` remains protected across flushes. Matching requests reuse it; changed membership with the same first mesh declines until a later frame instead of replacing geometry another planned draw may still reference. When the protected working set fills either budget, the whole new run uses ordinary draws. Protected entry and vertex counts reject that warm tail without scanning or allocating resident packs. WebGPU records admission once before buffer layout, capacity and hazard checks, and clears those selections on failed flushes while retaining the queued source-data leases for retry. WebGL2 draws every member of a declined run without repeatedly scanning its suffixes.

Warm, unchanged packs retain vertex/index buffers. Transform-slot indices and changed transform/tint data still upload as required. Public Mesh and Geometry counts, packed GPU buffers, uploaded bytes, and CPU submission cost measure different things and must not be conflated.

Continuous alpha retains the existing scalar path when the instance tint format cannot represent it exactly. Unsupported custom materials, multiple color attachments, exposed mutable arrays, and native retained recording restrictions retain the appropriate existing path. Packing does not discard public children or bake away their transforms.

For WebGPU, recording a draw and submitting its render pass are separate lifecycle stages. Resources referenced by an active pass are retired through the existing pass coordinator after submission or discard. Immediate buffer destruction during cache eviction or Graphics teardown would invalidate earlier recorded draws. This lifetime rule also applies to multisampled passes.

## Antialiasing and backend boundaries

Curve approximation, edge sampling, texture filtering, offscreen resolution, and CSS canvas scaling are separate quality concerns. More curve segments cannot remove raster stair steps on an otherwise straight edge. The native coverage path addresses eligible fill boundaries; triangle strokes and other polygonal boundaries use the selected render-target antialiasing policy.

WebGPU supports four-sample working/offscreen color targets with compatible pipeline state and resolves. Its canvas surface remains single-sample. Multisampled formats, depth/attachment restrictions, render-pass continuation, stencil replay, output, filtering, and resource accounting follow the RenderTarget/backend capability contract. Existing application antialias defaults remain unchanged; pixel-art sampling is not silently overridden.

`cacheAsTexture` is still useful when its raster lifetime and resolution fit the content. It trades geometry submission for a texture and changes the cost of zooming or frequent invalidation. An explicit compiled snapshot is another comparison point with different ownership and mutation capabilities. Neither is required to optimize ordinary Graphics.

## Research and fit

The following primary sources informed the evaluation. The implementation uses ExoJS's native retained scene graph, Geometry, materials, transform slots, and backend lifecycles rather than importing another renderer's object model.

- [PixiJS Graphics documentation](https://pixijs.com/8.x/guides/components/scene-objects/graphics) describes reusable GraphicsContext geometry and its ownership. Shared geometry is useful, but replacing ordinary ExoJS children would remove existing public behavior.
- [Skia's Wang-formula implementation](https://skia.googlesource.com/skia/+/refs/heads/main/src/gpu/tessellate/WangsFormula.h) demonstrates projected-error-driven curve subdivision. ExoJS keeps its existing path builders and adds conservative scale, tangent, and bounded-detail decisions appropriate to their topology.
- [Skia's analytic rounded-rectangle render step](https://skia.googlesource.com/skia/+/ac09a28afd34fd1e1700e968c8540015c8fe4338/src/gpu/graphite/render/AnalyticRRectRenderStep.cpp) illustrates native analytic shape coverage and the importance of transform/precision guards. ExoJS uses a small position/UV grid to fit its existing vertex and batching contract.
- [Loop and Blinn, GPU Gems 3, chapter 25](https://developer.nvidia.com/gpugems/gpugems3/part-iv-image-effects/chapter-25-rendering-vector-art-gpu) develops implicit curve rendering. General analytic cubic/path filling is a larger problem than the eligible simple fills implemented here and remains outside this implementation.
- The [WebGPU multisample specification](https://gpuweb.github.io/gpuweb/#multisample-state) defines pipeline/pass compatibility; the [WGSL derivative rules](https://gpuweb.github.io/gpuweb/wgsl/#fwidth-builtin) constrain derivative evaluation. The implementation and shader tests enforce those backend rules.

See the adjacent benchmark README and the matched-pixel fixture README for reproduction and measurement boundaries. Timing results, host limitations, final-tree checks, and visual-review status belong with the corresponding evidence; this architecture description makes no hardware-speed or human-acceptance claim.
