import { createRng } from '../shared/rng';
import type { ArchetypeSpec, Backend, CellSpec, EngineAdapter } from './EngineAdapter';
import { LAYOUT_PASSES_PER_FRAME } from './uiLayout';

// Re-exported from `shared/` so existing importers (e.g. the archetype tests and
// `shared/mutation.ts`'s canonical selection) keep a single RNG implementation
// while the definition lives in the domain-agnostic layer.
export { createRng };

const SCALING_COUNTS = [1_000, 5_000, 25_000, 100_000] as const;
const GPU_BOUND_COUNTS = [1_000, 5_000, 25_000] as const;
/**
 * Node counts for the text archetypes. A text leaf costs one to two orders of
 * magnitude more than a sprite leaf (layout, glyph lookup, per-glyph quad
 * generation), so the sprite ladder's top steps would be pure abort cells on
 * every arm and would say nothing about text scaling. These three steps still
 * span 25x, which is enough to fit a slope, and their glyph totals -
 * `nodeCount * TEXT_GLYPHS_PER_NODE` - reach 60k glyphs, well past what any
 * real HUD or dialogue scene contains.
 */
const TEXT_COUNTS = [200, 1_000, 5_000] as const;

/**
 * Node counts for `dynamic-all`. Three steps spanning 100x, sharing 1k and 100k
 * with the sprite ladder so the row can be read against `static-heavy` and
 * `dynamic-heavy` at both ends of the sweep. The intermediate rungs the sprite
 * ladder carries would only refine a slope this archetype states plainly.
 */
const DYNAMIC_ALL_COUNTS = [1_000, 10_000, 100_000] as const;

/** Common load ladder for the flat scene's dirty-rate sweep. */
const DIRTY_RATE_COUNTS = [1_000, 10_000, 25_000] as const;
const DIRTY_RATES = [0, 1, 10, 25, 50, 75, 100] as const;

/**
 * Layer counts for `fill-layers`. The load is full-screen layers, not scene
 * nodes, so the ladder is three steps of a few dozen rather than thousands: 8 is
 * an ordinary parallax stack, 32 a heavy one, and 128 past anything that ships.
 * At 1280x720 the top step already resolves the viewport 128 times over.
 */
const FILL_LAYER_COUNTS = [8, 32, 128] as const;

/**
 * World tile totals for the tilemap scenes. The visible window is the same at
 * every rung - 1280x720 over 32 px tiles is about 41x23 tiles - so the ladder
 * sweeps how large a map an arm can hold rather than how much of it it draws.
 * `tilemap.ts` maps each count onto the map's dimensions.
 */
const TILEMAP_COUNTS = [10_000, 100_000, 1_000_000] as const;

/**
 * World tile totals for the editing scene. It stops below the million the
 * scrolling scene reaches: an edit is submitted per frame, and at a million tiles
 * an arm that has to repack or re-upload a whole map's worth of data would be
 * measured on its allocator rather than on its tile path.
 */
const TILEMAP_EDIT_COUNTS = [10_000, 100_000] as const;

/**
 * Particle counts for the draw-only scene. Four steps spanning 1000x: the top
 * one is a million quads submitted in a frame, which is where a particle draw
 * path either holds up or does not.
 */
const PARTICLE_DRAW_COUNTS = [1_000, 10_000, 100_000, 1_000_000] as const;

/**
 * Light counts for the lighting archetypes. The sprite field underneath is the
 * same at every rung, so the ladder sweeps what a light costs rather than what a
 * scene costs: 8 is a lamp-lit room, 64 the forward renderer's own default cap,
 * and 512 well past what a hand-placed scene contains - which is where an
 * accumulated light field either holds up or does not.
 */
const LIGHT_COUNTS = [8, 64, 512] as const;

/**
 * Particle counts for the lifecycle scene. It stops below the million the
 * draw-only scene reaches: a million simulated particles measures each arm's
 * update loop rather than the effect, and no effect anything ships keeps that
 * many alive at once.
 */
const PARTICLE_LIFECYCLE_COUNTS = [1_000, 10_000, 100_000] as const;

/**
 * Filtered heights for the blur scene, in logical pixels; the quad keeps a 16:9
 * shape, so the count is also the area. 720 is the viewport itself, 360 a
 * quarter of that area and 1080 more than twice it - an effect applied to a
 * region larger than the screen, which a zoomed-out camera produces.
 */
const BLUR_HEIGHTS = [360, 720, 1_080] as const;

/**
 * Standard deviation of the shared Gaussian, in logical pixels.
 *
 * Both filters are configured from it directly - ExoJS's `strength` and Pixi's
 * `strength` are the same quantity - so neither arm can end up blurring further
 * than the other while the comparison claims they match.
 */
export const BLUR_SIGMA = 2;

/**
 * Standard deviations the shared blur reaches outside its input on every edge.
 *
 * Part of the contract rather than an implementation detail: a filter that held
 * the effect back sooner would darken the border of the filtered region, and the
 * arms derive their own padding from different multiples, so the reach is stated
 * here and each arm is configured to it. Three sigmas is where a Gaussian has
 * less than half a percent of its mass left.
 */
export const BLUR_KERNEL_SIGMAS = 3;

/**
 * Taps per side of the shared blur kernel, so both arms sweep 4 + 1 + 4 = nine.
 *
 * Exported because each arm configures its own filter from it, and a tap count
 * that differed between them would be a quality difference published as a
 * performance one.
 */
export const BLUR_TAPS_PER_SIDE = 4;

/**
 * Interactive rectangle counts for the picking scene. The query cost is what
 * scales here, so the ladder sweeps how much scene the hit test has to search -
 * a thousand is an ordinary interface, a hundred thousand is a map of clickable
 * entities.
 */
const PICKING_COUNTS = [1_000, 10_000, 100_000] as const;

/**
 * Point queries resolved per frame.
 *
 * A block rather than one, because a single hit test is far below the clock's
 * resolution: a hundred of them is a duration the timer can actually separate,
 * and it is also roughly what an interface with hover, tooltips and a drag
 * candidate resolves while a pointer moves.
 */
export const POINTER_QUERIES_PER_FRAME = 100;

/**
 * Leaf widget counts for the UI-layout scene. A hundred is a settings panel, a
 * thousand an inventory or a property grid, five thousand the point where a
 * layout engine's per-node cost is the whole frame.
 */
const UI_WIDGET_COUNTS = [100, 1_000, 5_000] as const;

/**
 * Characters per text leaf across both text archetypes. Twelve is the length of
 * an ordinary label (a score, a name, a damage number) - long enough that layout
 * and glyph iteration dominate the per-node cost, short enough that no arm's
 * line-breaking policy enters the measurement.
 */
const TEXT_GLYPHS_PER_NODE = 12;

/**
 * Scene archetypes. `SCALING_COUNTS` sweeps 100x over four geometric steps -
 * enough to fit a slope and spot a knee. The two GPU/state-bound archetypes cap
 * at 25k: a 100k measurement there would be dominated by overdraw and state
 * changes and would say nothing about node scaling.
 */
// Fairness: `cullingEnabled` is `false` on every archetype below except
// `scrolling-world`, the only one with genuine off-screen content.
// Every other archetype keeps its sprites fully on-screen (`GRID_MARGIN` in the
// adapters), so a viewport cull check never actually removes a node there -
// it can only ever be a no-op. Left on, it was pure asymmetric overhead: the
// exojs adapter's `cullable` flag drives a REAL per-node bounds+intersection
// check in the render walk (`RenderNode.inView`, called from every
// `RenderNode.build`), while Pixi's `cullable` flag is inert data unless the
// app registers `CullerPlugin` (or something calls `Culler.shared.cull(...)`
// explicitly) - neither adapter does, so the Pixi arm paid nothing for the
// identically-set flag. That inflated ExoJS's per-node cost in every
// cross-arm comparison for a check that never changed the visible set.
// Disabling it on both arms makes them do the same visible-set work; see
// `EngineAdapter.ts`'s `cullingEnabled` doc and the report's Methodology
// section for the full disclosure. `scrolling-world` is the exception the last
// sentence of that note asked for: it has real off-screen content, so it runs
// on two Pixi arms - `default` (culling off, Pixi's out-of-the-box behaviour)
// and `culled` (explicit per-frame `Culler.shared.cull`) - instead of resolving
// the asymmetry by assumption.
export const ARCHETYPES: readonly ArchetypeSpec[] = [
  {
    id: 'static-heavy',
    category: 'node-scaling',
    crossArm: true,
    nodeCounts: SCALING_COUNTS,
    nestingDepth: 4,
    textureCount: 1,
    mutationFraction: 0,
    cullingEnabled: false,
  },
  {
    id: 'dynamic-heavy',
    category: 'node-scaling',
    crossArm: true,
    nodeCounts: SCALING_COUNTS,
    nestingDepth: 4,
    textureCount: 1,
    mutationFraction: 0.075,
    cullingEnabled: false,
  },
  // EVERY leaf moves, every frame. `dynamic-heavy` builds the identical scene
  // and moves 7.5 % of it, which is the shape a real scene has - a few actors
  // over a mostly still background - so the delta between the two rows is what
  // the remaining 92.5 % costs once it stops being still.
  //
  // It is a separate archetype rather than a raised `mutationFraction` on
  // `dynamic-heavy` because the two answer different questions and both are
  // worth publishing; changing the existing one would also silently invalidate
  // every number measured under its name.
  {
    id: 'dynamic-all',
    category: 'node-scaling',
    crossArm: true,
    nodeCounts: DYNAMIC_ALL_COUNTS,
    nestingDepth: 4,
    textureCount: 1,
    mutationFraction: 1,
    cullingEnabled: false,
  },
  // Keep the scene flat and change only the nominal mutation probability. The
  // canonical selector uses one seeded threshold draw per leaf, so lower rates
  // select subsets of higher rates while the realized count can differ from
  // nodeCount * rate. These IDs preserve the older nested workload definitions.
  ...DIRTY_RATES.map((rate): ArchetypeSpec => ({
    id: `dirty-${rate}`,
    category: 'node-scaling',
    crossArm: true,
    nodeCounts: DIRTY_RATE_COUNTS,
    nestingDepth: 1,
    textureCount: 1,
    mutationFraction: rate / 100,
    cullingEnabled: false,
  })),
  {
    id: 'deep-hierarchy',
    category: 'node-scaling',
    crossArm: true,
    nodeCounts: SCALING_COUNTS,
    nestingDepth: 16,
    textureCount: 1,
    mutationFraction: 0.01,
    cullingEnabled: false,
  },
  // Sprites are stretched to the full viewport by the exojs adapter (see the
  // `overdraw` branch in `adapters/exojs.ts::buildScene`) so stacking
  // nodeCount of them is genuine fill-bound overdraw, not 8x8px noise (review
  // B6: the archetype was previously "dead" - negligible fill, never
  // analyzed). NOTE: this changes the benchmark definition - results measured
  // before this fix (8x8px stacked sprites) are not comparable on this
  // archetype.
  {
    id: 'overdraw',
    category: 'fill-and-state',
    crossArm: true,
    nodeCounts: GPU_BOUND_COUNTS,
    nestingDepth: 2,
    textureCount: 1,
    mutationFraction: 0,
    cullingEnabled: false,
    fullViewportLeaves: true,
  },
  // The same geometry as `overdraw` at a workload a real scene reaches: a
  // handful of translucent full-screen layers rather than thousands of them.
  // `overdraw` sweeps 1k to 25k viewport-sized quads, which is a fill-rate
  // ceiling probe and not something anything ships; this sweeps 8 to 128, the
  // range a parallax background, a weather pass and a few tint overlays add up
  // to.
  //
  // `leafAlpha: 0.05` is what makes it a blend workload: every layer has to be
  // composited, and none of them can be skipped by an occlusion policy the way
  // an opaque top layer could. The load is the LAYER COUNT rather than a node
  // count, which is why it carries its own short ladder instead of the sprite
  // one.
  {
    id: 'fill-layers',
    category: 'fill-and-state',
    crossArm: true,
    nodeCounts: FILL_LAYER_COUNTS,
    nestingDepth: 1,
    textureCount: 1,
    mutationFraction: 0,
    cullingEnabled: false,
    fullViewportLeaves: true,
    leafAlpha: 0.05,
  },
  // 40 textures: must exceed EVERY sprite-batcher slot ceiling any granted
  // backend/tier reaches, or the archetype silently stops breaking batches on
  // the machines that don't. The binding ceiling is the WebGPU sprite batcher's
  // top texture-slot tier (32, negotiated per device - 8/16/32), which is higher
  // than the exojs WebGL2 batcher's fixed 16 slots and typical reference
  // batchers' 16-texture ceiling. A count between 33 and the top tier would keep
  // breaking batches on WebGL2 and lower WebGPU tiers while collapsing to a
  // single batch on any 32-slot device - measuring a different code path there
  // without anyone noticing. 40 stays above the top tier on every granted tier,
  // so the archetype breaks batches everywhere and stays cross-machine
  // comparable; the resolved tier is stamped into the report provenance so a
  // future ceiling change is visible in the data rather than silently
  // invalidating this archetype. NOTE: this changes the benchmark definition -
  // results measured with a lower textureCount are not comparable on this
  // archetype.
  {
    id: 'batch-breaking',
    category: 'fill-and-state',
    crossArm: true,
    nodeCounts: GPU_BOUND_COUNTS,
    nestingDepth: 2,
    textureCount: 40,
    mutationFraction: 0,
    cullingEnabled: false,
  },
  // Otherwise identical to `static-heavy` (same nesting/texture/mutation
  // shape), so the retained tier fully retains it - but rendered through 4
  // simultaneous `View`s instead of 1 (split-screen / multi-viewport). Only
  // the exojs adapter implements the extra views (see `viewCount` on
  // `ArchetypeSpec` and `adapters/exojs.ts`); this archetype exists to prove
  // an ExoJS-internal structural property (recorded-instruction replay costs
  // O(batches) per view, not O(nodes) per view) and is NOT a cross-arm
  // wall-clock comparison - a competitor arm renders it as an ordinary
  // single-view static-heavy scene instead.
  {
    id: 'split-screen',
    category: 'submission',
    crossArm: false,
    nodeCounts: SCALING_COUNTS,
    nestingDepth: 4,
    textureCount: 1,
    mutationFraction: 0,
    cullingEnabled: false,
    viewCount: 4,
  },
  // State-churn archetypes. `batch-breaking` already covers ONE batch-breaking
  // axis (texture-slot exhaustion); these two cover the other two axes a real
  // mixed scene hits - blend mode, and (ExoJS-only) custom material - because
  // both engines' sprite batchers treat them as hard flush boundaries:
  //   - ExoJS WebGL2: `WebGl2SpriteRenderer._renderDefault` flushes on
  //     `blendModeChanged`; `_renderCustom` flushes on material OR base-texture
  //     change (WebGl2SpriteRenderer.ts:507-564).
  //   - Pixi 8: `Batcher.add` starts a new batch when `blendMode` differs from
  //     the current batch's.
  //
  // `blendRunLength: 64` (not 1) is deliberate: alternating blend modes per
  // sprite would flush per sprite on any batcher and would measure nothing but
  // flush overhead. A 64-leaf plateau produces a realistic "a few hundred state
  // switches per frame" scene whose draw-call count the report records, so the
  // measured CPU cost can be read per batch rather than per node.
  {
    id: 'mixed-blend',
    category: 'fill-and-state',
    crossArm: true,
    nodeCounts: GPU_BOUND_COUNTS,
    nestingDepth: 2,
    textureCount: 4,
    mutationFraction: 0,
    cullingEnabled: false,
    blendModeCount: 4,
    blendRunLength: 64,
  },
  // Identical to `mixed-blend` in every field EXCEPT `materialCount`, so the
  // delta between the two rows on the ExoJS arm is exactly the custom-material
  // path's cost. NOT a cross-arm comparison: the Pixi arm cannot express
  // per-sprite custom shaders and renders this as plain `mixed-blend` (see
  // `ArchetypeSpec.materialCount`).
  {
    id: 'mixed-material',
    category: 'material-variety',
    crossArm: false,
    nodeCounts: GPU_BOUND_COUNTS,
    nestingDepth: 2,
    textureCount: 4,
    mutationFraction: 0,
    cullingEnabled: false,
    blendModeCount: 4,
    blendRunLength: 64,
    materialCount: 4,
    materialRunLength: 64,
  },
  // ATLAS CONTROLS. Each is byte-for-byte its partner archetype with
  // `textureCount: 1` - i.e. exactly the scene a runtime texture-atlas packer
  // would produce if it merged that partner's N distinct base textures into a
  // single atlas page and rewrote every sprite's UV frame. Nothing else about
  // the scene changes (node count, nesting, blend plateaus, materials), so the
  // measured delta `partner - atlased` IS the upper bound on what a runtime
  // atlas packer could buy on this hardware, with no modelling or estimation in
  // between. `textureCount: 1` is the ideal case (zero packing waste, one page,
  // no per-frame repack cost), so the delta is an upper bound, never a forecast.
  {
    id: 'batch-breaking-atlased',
    category: 'material-variety',
    crossArm: true,
    nodeCounts: GPU_BOUND_COUNTS,
    nestingDepth: 2,
    textureCount: 1,
    mutationFraction: 0,
    cullingEnabled: false,
  },
  // The only archetype that leaves the scene graph behind: it drives
  // `RenderingContext.drawBatch` directly, the explicit instanced-submission
  // path, which every other archetype misses entirely. `batchSize: 64` mirrors
  // the blend/material plateaus - one call per 64 instances puts a few hundred
  // `drawBatch` calls in a 25k frame, the shape a data-driven renderer (tiles,
  // bullets, grass) actually produces. Per-call overhead is exactly what this
  // measures: on WebGPU that path used to end and submit its own render pass per
  // call, so the frame cost scaled with the CALL count rather than the instance
  // count. ExoJS-only - see `ArchetypeSpec.batchSize`.
  {
    id: 'instanced-batch',
    category: 'submission',
    crossArm: false,
    nodeCounts: GPU_BOUND_COUNTS,
    nestingDepth: 1,
    textureCount: 1,
    mutationFraction: 0,
    cullingEnabled: false,
    batchSize: 64,
  },
  // The only archetypes that put TWO renderers in one frame. Every other one
  // draws through a single renderer, so the cost of handing the draw stream
  // from one to the next was invisible to the matrix. Both use the same
  // `meshEvery: 64` switch density and four global mesh leaves per plateau;
  // their only intentional difference is mesh storage. Leaves are distributed
  // round-robin over the depth-2 spine, so four global leaves become two
  // adjacent meshes in each traversal stream. WebGPU needs that run of two
  // identical static meshes to select its instanced, retained-recordable path.
  // The shared static geometry case therefore isolates renderer-switch/replay
  // cost. The array case cannot be retained and instead isolates per-leaf
  // repacking/residency cost. Keeping distinct
  // IDs prevents results from the old ambiguous archetype being compared as if
  // its semantics had not changed. ExoJS-only - see `ArchetypeSpec.meshEvery`.
  {
    id: 'mixed-sprite-mesh-static',
    category: 'submission',
    crossArm: false,
    nodeCounts: GPU_BOUND_COUNTS,
    nestingDepth: 2,
    textureCount: 1,
    mutationFraction: 0,
    cullingEnabled: false,
    meshEvery: 64,
    meshRunLength: 4,
    meshStorage: 'shared-static-geometry',
  },
  {
    id: 'mixed-sprite-mesh-array',
    category: 'submission',
    crossArm: false,
    nodeCounts: GPU_BOUND_COUNTS,
    nestingDepth: 2,
    textureCount: 1,
    mutationFraction: 0,
    cullingEnabled: false,
    meshEvery: 64,
    meshRunLength: 4,
    meshStorage: 'array',
  },
  // The only archetype with content OUTSIDE the view, and the only one with a
  // moving camera. Every other archetype builds its scene fully on-screen under
  // a static view, so nothing in the matrix has ever measured what a scrolling
  // map costs - which is the shape of practically every real 2D scene.
  //
  // `worldSpan: 2` lays `nodeCount` leaves over 4x the viewport's AREA, so about
  // 25% are visible at any moment and the other 75% are the off-screen content
  // under study. `nodeCount` stays the WORLD total, exactly as it is on every
  // other archetype, so the per-node build/traversal cost is comparable across
  // the matrix; only the drawn quarter of it reaches the GPU.
  //
  // `cameraSpeed: 8` is 8 world units per frame along the diagonal, i.e. ~480
  // units/s at 60fps - a brisk but ordinary scroll rate for a 1280x720 view.
  // It is the archetype's one free parameter, and the one to sweep when reading
  // any "how often does the camera invalidate a cached product" curve: that
  // frequency falls roughly linearly with (tolerance band width / camera speed).
  //
  // Otherwise identical to `static-heavy` (depth 4, one texture, no mutation),
  // so the delta between the two rows is the camera and the off-screen content
  // and nothing else.
  {
    id: 'scrolling-world',
    category: 'camera-and-world',
    crossArm: true,
    nodeCounts: SCALING_COUNTS,
    nestingDepth: 4,
    textureCount: 1,
    mutationFraction: 0,
    cullingEnabled: true,
    worldSpan: 2,
    cameraSpeed: 8,
  },
  {
    id: 'mixed-material-atlased',
    category: 'material-variety',
    crossArm: false,
    nodeCounts: GPU_BOUND_COUNTS,
    nestingDepth: 2,
    textureCount: 1,
    mutationFraction: 0,
    cullingEnabled: false,
    blendModeCount: 4,
    blendRunLength: 64,
    materialCount: 4,
    materialRunLength: 64,
  },
  // TEXT. The largest cost class the matrix did not cover: every archetype above
  // draws quads, and none of them pays for layout or glyph lookup. All four arms
  // have real text nodes, so these two rows carry full cross-arm meaning.
  //
  // `text-static` lays out once at build time and never mutates; `text-dynamic`
  // sets `mutationFraction: 0.25` and `textUpdate`, so each selected leaf has its
  // string re-set every frame rather than moved - the shape a real HUD produces
  // (a few counters change, the rest of the labels do not). The delta between the
  // rows covers string generation, the setter and the resulting re-layout; the
  // selection machinery itself is measured separately by `dynamic-heavy`.
  // A fraction of 1 was rejected: re-laying out every label in the scene every
  // frame is not a workload anything ships, and at the top step it would abort on
  // every arm, replacing three comparable rows with three aborts.
  {
    id: 'text-static',
    category: 'text',
    crossArm: true,
    nodeCounts: TEXT_COUNTS,
    nestingDepth: 4,
    textureCount: 1,
    mutationFraction: 0,
    cullingEnabled: false,
    textGlyphsPerNode: TEXT_GLYPHS_PER_NODE,
  },
  {
    id: 'text-dynamic',
    category: 'text',
    crossArm: true,
    nodeCounts: TEXT_COUNTS,
    nestingDepth: 4,
    textureCount: 1,
    mutationFraction: 0.25,
    cullingEnabled: false,
    textGlyphsPerNode: TEXT_GLYPHS_PER_NODE,
    textUpdate: true,
  },
  // STRUCTURAL INVALIDATION. `dynamic-heavy` moves existing leaves; this one
  // destroys them and builds replacements. The two share every other field -
  // depth 4, one texture, the same `mutationFraction: 0.075`, hence the same
  // selected leaf set - so the delta between the rows is exactly what structural
  // churn costs over transform mutation, per arm.
  //
  // That distinction is where a retained tier is vulnerable: a moved leaf can be
  // absorbed by re-uploading a transform, while a destroyed one invalidates the
  // recorded instruction stream its group owned. The ladder stops at 25k rather
  // than following `dynamic-heavy` to 100k because churn at 100k means 7 500
  // node constructions and destructions per frame, which is an allocator
  // benchmark, not a renderer one; the three shared steps are what the delta is
  // read on.
  {
    id: 'lifecycle-churn',
    category: 'node-scaling',
    crossArm: true,
    nodeCounts: GPU_BOUND_COUNTS,
    nestingDepth: 4,
    textureCount: 1,
    mutationFraction: 0.075,
    cullingEnabled: false,
    churn: true,
  },
  // RENDER-TARGET PING-PONG. Three rows sweeping chain depth 1 / 2 / 4 as
  // separate archetypes rather than as an extra axis, because the matrix sweeps
  // exactly one axis (`nodeCounts`) per archetype and a second one would make
  // every cell's identity ambiguous in `results.json`.
  //
  // Otherwise identical to `static-heavy` at depth 2, so `filter-chain-1 minus
  // static-heavy` is one target pass and the step from 1 to 2 to 4 is the
  // marginal cost of each further pass. The filter is a colour matrix (cheap per
  // fragment, one full-target pass): the archetype measures target allocation,
  // binding and blit, so a heavy kernel would move the bottleneck into the
  // fragment shader and hide the thing under test.
  //
  // Arms with validated render-target support only. Competitor gaps here are
  // coverage gaps, not approximations of a different scene.
  {
    id: 'filter-chain-1',
    category: 'render-targets',
    crossArm: true,
    nodeCounts: GPU_BOUND_COUNTS,
    nestingDepth: 2,
    textureCount: 1,
    mutationFraction: 0,
    cullingEnabled: false,
    filterChainDepth: 1,
  },
  {
    id: 'filter-chain-2',
    category: 'render-targets',
    crossArm: true,
    nodeCounts: GPU_BOUND_COUNTS,
    nestingDepth: 2,
    textureCount: 1,
    mutationFraction: 0,
    cullingEnabled: false,
    filterChainDepth: 2,
  },
  {
    id: 'filter-chain-4',
    category: 'render-targets',
    crossArm: true,
    nodeCounts: GPU_BOUND_COUNTS,
    nestingDepth: 2,
    textureCount: 1,
    mutationFraction: 0,
    cullingEnabled: false,
    filterChainDepth: 4,
  },
  // BLOOM-SHAPED MULTIPASS. The composite a real post-processing stack renders,
  // which no `filter-chain-*` row reaches: the scene is captured into an
  // off-screen target, that capture is blurred DOWN into a half-resolution
  // target, the scene is drawn again directly, and the blurred capture is
  // composited over it additively.
  //
  // Read against `filter-chain-1` (one target pass over the same scene at the
  // same nesting depth and node ladder), the difference is what a multipass
  // costs beyond a single filter: a second full scene walk, a resolution change
  // between two targets, and a full-screen additive blend. Read against
  // `static-heavy`, it is the whole post-processing stack.
  //
  // The blur radius is small on purpose - the archetype measures the pass
  // structure, and a wide kernel would move the bottleneck into fragment ALU
  // and hide it, the same reason the filter rows use a colour matrix.
  //
  // WebGL2/WebGPU arms only, like every other render-target row.
  {
    id: 'composite',
    category: 'render-targets',
    crossArm: true,
    nodeCounts: GPU_BOUND_COUNTS,
    nestingDepth: 2,
    textureCount: 1,
    mutationFraction: 0,
    cullingEnabled: false,
    compositeBlurStrength: 2,
  },
  // NESTED CLIPPING. One axis-aligned rectangle mask per spine container, each
  // inset inside its parent's rect so no level is a no-op. Both arms implement an
  // unrotated rect mask as GPU scissor/clip state, so the row measures the
  // nesting rather than one arm's intermediate-target policy.
  //
  // Shares the render-target machinery of the filter rows and the same coverage
  // exclusion; otherwise identical to `static-heavy` at depth 4.
  //
  // The nesting depth is one greater than the mask depth on purpose: the scene
  // root stays unmasked so the Pixi arm has somewhere to host its mask sources
  // (a Pixi mask source parented under the container it masks would be clipped by
  // its own mask), and both arms therefore clip spine levels 1..3.
  {
    id: 'mask-clip',
    category: 'render-targets',
    crossArm: true,
    nodeCounts: GPU_BOUND_COUNTS,
    nestingDepth: 4,
    textureCount: 1,
    mutationFraction: 0,
    cullingEnabled: false,
    maskDepth: 3,
  },
  // TILEMAPS. The one scene shape practically every 2D game has and that no
  // sprite archetype describes: a world far larger than the viewport, drawn
  // through a dedicated tile path rather than one node per tile.
  //
  // `scrolling-world` is NOT this test. It lays independent sprite nodes over a
  // world a few viewports across, and its per-node cost is the finding; here the
  // world is a hundred thousand tiles, the visible window never changes size, and
  // what is being compared is each arm's tile path - an instanced chunk renderer,
  // an imperatively painted quad buffer, a shader over a data texture.
  //
  // `nodeCount` is the WORLD tile total, so the ladder says how large a map an
  // arm can hold, not how much of it is on screen. The visible tile count is
  // fixed by the viewport at every rung, which is exactly what makes the two
  // questions separable. See `tilemap.ts` for the shared map, camera and edits.
  {
    id: 'tilemap-scroll',
    category: 'tilemaps',
    crossArm: true,
    nodeCounts: TILEMAP_COUNTS,
    nestingDepth: 1,
    textureCount: 1,
    mutationFraction: 0,
    cullingEnabled: true,
    tilemap: 'scroll',
  },
  // The same map and the same camera, with visible tile ids replaced every frame.
  // The delta against the row above is what submitting a tile change costs -
  // which is where the three tile paths differ most sharply, because a shader
  // reading a data texture has to re-upload it, a chunked quad buffer has to
  // repack the affected chunk, and an instanced renderer has to invalidate the
  // chunk's cached geometry.
  {
    id: 'tilemap-edit',
    category: 'tilemaps',
    crossArm: true,
    nodeCounts: TILEMAP_EDIT_COUNTS,
    nestingDepth: 1,
    textureCount: 1,
    mutationFraction: 0,
    cullingEnabled: true,
    tilemap: 'edit',
  },
  // PARTICLES. Two scenes on one draw path, kept apart because they answer
  // different questions and a figure from one would be read as the other.
  //
  // `particles-draw` submits a fixed set of small translucent quads and
  // simulates nothing, so it measures the submission path alone: an arm's
  // particle renderer, Pixi's `ParticleContainer`, a Phaser emitter whose
  // simulation is not stepped. A million quads here is a million quads drawn,
  // NOT a million interactive sprites, and nothing in the published figure may
  // suggest otherwise.
  {
    id: 'particles-draw',
    category: 'particles',
    crossArm: true,
    nodeCounts: PARTICLE_DRAW_COUNTS,
    nestingDepth: 1,
    textureCount: 1,
    mutationFraction: 0,
    cullingEnabled: false,
    particles: 'draw',
  },
  // The same draw path with a steady effect on top: every particle ages, moves,
  // fades and respawns at the end of its life, with the pool held at the node
  // count. The delta against the row above is what the simulation costs, which
  // is the half a bare container never pays.
  {
    id: 'particles-lifecycle',
    category: 'particles',
    crossArm: true,
    nodeCounts: PARTICLE_LIFECYCLE_COUNTS,
    nestingDepth: 1,
    textureCount: 1,
    mutationFraction: 0,
    cullingEnabled: false,
    particles: 'lifecycle',
  },
  // DEVICE-OWNED PARTICLES. The lifecycle scene's question - age, move,
  // expire and respawn a steady pool - answered by a WebGPU compute population
  // instead of the CPU, so the delta against `particles-lifecycle` on the same
  // backend is what moving the simulation onto the device buys. WebGPU only,
  // because the population exists only there, and ExoJS-only because no other
  // arm has one. It carries no catalogue scenario, so it runs under `full` and
  // never enters the pinned reference protocol.
  {
    id: 'vfx-device-particles',
    category: 'particles',
    crossArm: false,
    nodeCounts: [10_000, 100_000, 1_000_000],
    nestingDepth: 1,
    textureCount: 1,
    mutationFraction: 0,
    cullingEnabled: false,
    deviceParticles: true,
    backends: ['webgpu'],
  },
  // LIGHTS OVER A FIXED SPRITE FIELD. The node count is the LIGHT count and the
  // field beneath it never changes, so the row states what one more light costs
  // - which is the number the `lightmap` renderer exists to make affordable, and
  // the one no correctness test can report.
  //
  // Two rows rather than one. Unshadowed is the accumulation alone: one
  // instanced draw over every light, each paying the fill of its own radius.
  // Shadowed adds a fixed set of occluding boxes, so the delta between the rows
  // is what the shadow term costs per light - a CPU polar row per light plus one
  // texture fetch per lit fragment. Averaging the two into one figure would hide
  // whichever half is the problem, which is the same reason the particle scenes
  // are two rows.
  //
  // EXOJS-ONLY, and the excluded list says so rather than the comparison table
  // implying a win. No competitor arm ships 2D lighting this scene could be
  // posed to unmodified; `@pixi/lights` plus `@pixi/layers` would be the fair
  // opponent and is a dependency decision that has not been taken.
  {
    id: 'lights-unshadowed',
    category: 'lighting',
    crossArm: false,
    nodeCounts: LIGHT_COUNTS,
    nestingDepth: 1,
    textureCount: 1,
    mutationFraction: 0,
    cullingEnabled: false,
    lights: 'unshadowed',
  },
  {
    id: 'lights-shadowed',
    category: 'lighting',
    crossArm: false,
    nodeCounts: LIGHT_COUNTS,
    nestingDepth: 1,
    textureCount: 1,
    mutationFraction: 0,
    cullingEnabled: false,
    lights: 'shadowed',
  },
  // A BLUR OVER A FIXED AREA - the one effect every 2D project reaches for, and
  // the only archetype whose load is an AREA rather than a node count. The scene
  // is a single textured quad, so nothing about scene traversal enters the
  // measurement: what scales is the filter's own target passes.
  //
  // A TWO-ARM comparison. ExoJS and Pixi both realize the shared contract - a
  // separable two-pass Gaussian, nine taps, sigma 2, three sigmas of reach - and
  // a capture of the two agrees to within 18 of 255 on the worst channel of the
  // worst pixel at every rung, with more than 98 % of pixels inside 8. That is
  // the stated tolerance: two GPU filters are never bit-identical, and what has
  // to match is the kernel rather than the rounding.
  //
  // Getting there took two corrections on the Pixi side, both in the arm rather
  // than in either engine, and both worth knowing before the row is read.
  // `BlurFilter.strength` is a tap SPACING, not a sigma - the weights are a
  // fixed table - so passing the archetype's sigma through blurred that arm
  // about twice as far; and the two filters derive their reach from different
  // multiples of the blur, which showed up as a several-pixel band at the
  // filtered region's border. See the Pixi adapter's blur scene for both.
  //
  // Phaser sits the archetype out. `Filters.Blur` is an iterative step blur on a
  // camera, parameterized by an offset and a step count rather than by a kernel,
  // so it cannot be configured to the shared nine taps at sigma 2 - and matching
  // it would mean writing a kernel of our own rather than measuring Phaser's.
  {
    id: 'fx-blur',
    category: 'render-targets',
    crossArm: true,
    nodeCounts: BLUR_HEIGHTS,
    nestingDepth: 1,
    textureCount: 1,
    mutationFraction: 0,
    cullingEnabled: false,
    blurStrength: BLUR_SIGMA,
  },
  // HIT TESTING - the one cost a pointer-driven interface pays every frame that
  // no drawing archetype touches. The scene is a field of interactive
  // rectangles and the frame's work is a block of point queries against it, so
  // what scales is each arm's spatial index rather than its renderer.
  //
  // All three arms expose a point query, and each is asked the identical
  // hundred points: ExoJS through `interaction.nodeAt`, Pixi through its event
  // boundary's `hitTest`, Phaser through `input.hitTest`. Nothing here writes a
  // replacement search - the arm's own index is the thing under comparison.
  {
    id: 'interaction-picking',
    category: 'interaction',
    crossArm: true,
    nodeCounts: PICKING_COUNTS,
    nestingDepth: 1,
    textureCount: 1,
    mutationFraction: 0,
    cullingEnabled: false,
    pointerQueriesPerFrame: POINTER_QUERIES_PER_FRAME,
  },
  // BOX-TREE LAYOUT - the cost an interface pays when a widget resizes and the
  // boxes around it have to be resolved again. The scene draws nothing worth
  // measuring: the frame's work is a block of layout passes over a tree of
  // nested horizontal and vertical boxes, each pass changing a tenth of the leaf
  // widths and alternating the viewport the root resolves against.
  //
  // A TWO-ARM comparison, and that is a capability finding rather than an
  // omission. ExoJS resolves the tree through its own `Stack`, Pixi through
  // `@pixi/layout` over Yoga. Phaser 4 ships no layout engine at all - its
  // `Actions.GridAlign` places objects on a fixed raster and re-solves nothing -
  // and Excalibur ships none either, so neither arm has a public path that
  // answers this question. Building one inside the harness would measure the
  // harness.
  //
  // The two algorithms are allowed to differ; the shared scope is what is
  // fixed, and `layoutDigest` compares the resolved rectangles outside the
  // timed bracket so a divergence surfaces as a failed check rather than as a
  // faster arm.
  {
    id: 'ui-layout-update',
    category: 'interaction',
    crossArm: true,
    nodeCounts: UI_WIDGET_COUNTS,
    nestingDepth: 3,
    textureCount: 1,
    mutationFraction: 0,
    cullingEnabled: false,
    layoutPassesPerFrame: LAYOUT_PASSES_PER_FRAME,
  },
  // `mask-clip` with every rect moving each frame: the delta against the row
  // above is what an effect change alone costs the retained products around
  // it, which is the shape of every scrolling clip.
  {
    id: 'mask-clip-animated',
    category: 'render-targets',
    crossArm: true,
    nodeCounts: GPU_BOUND_COUNTS,
    nestingDepth: 4,
    textureCount: 1,
    mutationFraction: 0,
    cullingEnabled: false,
    maskDepth: 3,
    maskMotion: true,
  },
];

/**
 * Timed-frame count shrinks as node count grows so a cell's wall-clock stays
 * bounded. The value used is recorded per cell in the report: a median over 30
 * frames must not be presented as equal in confidence to one over 120.
 */
export const timedFramesFor = (nodeCount: number): number => {
  if (nodeCount >= 100_000) {
    return 30;
  }

  if (nodeCount >= 25_000) {
    return 60;
  }

  if (nodeCount >= 5_000) {
    return 90;
  }

  return 120;
};

/**
 * Warmup-frame count for a given node count. Scales UP as node count grows -
 * the inverse of {@link timedFramesFor}, which scales DOWN so wall-clock stays
 * bounded. At the largest node counts the timed window is
 * necessarily short (30 frames at 100k), so any warmup shortfall (residual
 * shader-compile/texture-upload/JIT settling bleeding into the first timed
 * frames) eats a much larger fraction of that short window's confidence than
 * it would at 1k/120 frames. More warmup at large N buys back that confidence
 * without touching the timed-frame budget the report already labels honestly.
 */
export const warmupFramesFor = (nodeCount: number): number => {
  if (nodeCount >= 100_000) {
    return 40;
  }

  if (nodeCount >= 25_000) {
    return 25;
  }

  return 10;
};

/** Cross-product of adapters x backends x archetypes x node counts, capability-gated. */
export const buildMatrix = (adapters: readonly EngineAdapter[], backends: readonly Backend[]): CellSpec[] => {
  const cells: CellSpec[] = [];

  for (const adapter of adapters) {
    for (const backend of backends) {
      if (!adapter.supports(backend)) {
        continue;
      }

      for (const archetype of ARCHETYPES) {
        // Arms that are a variant of another arm cover only the archetypes
        // where the variation is the point (see `EngineAdapter.coversArchetype`).
        if (adapter.coversArchetype?.(archetype) === false || (archetype.backends !== undefined && !archetype.backends.includes(backend))) {
          continue;
        }

        for (const nodeCount of archetype.nodeCounts) {
          cells.push({
            engine: adapter.engine,
            config: adapter.config,
            backend,
            archetype: archetype.id,
            nodeCount,
            timedFrames: timedFramesFor(nodeCount),
            warmupFrames: warmupFramesFor(nodeCount),
          });
        }
      }
    }
  }

  return cells;
};
