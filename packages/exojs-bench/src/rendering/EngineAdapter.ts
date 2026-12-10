import type { ClockReport } from '../shared/clock';
import type { FrameTimeSource } from '../shared/metrics';
import type { BaseCellResult } from '../shared/result';
import type { CellTelemetry, MeasurementOptions } from './telemetry';

/** Rendering backend under test. */
export type Backend = 'webgl2' | 'webgpu';

/** Identifier for one of the fixed set of scene archetypes exercised by the benchmark. */
export type ArchetypeId =
  | 'dirty-0'
  | 'dirty-1'
  | 'dirty-10'
  | 'dirty-25'
  | 'dirty-50'
  | 'dirty-75'
  | 'dirty-100'
  | 'static-heavy'
  | 'dynamic-heavy'
  | 'dynamic-all'
  | 'deep-hierarchy'
  | 'overdraw'
  | 'fill-layers'
  | 'tilemap-scroll'
  | 'tilemap-edit'
  | 'particles-draw'
  | 'particles-lifecycle'
  | 'lights-shadowed'
  | 'lights-unshadowed'
  | 'fx-blur'
  | 'interaction-picking'
  | 'ui-layout-update'
  | 'batch-breaking'
  | 'batch-breaking-atlased'
  | 'split-screen'
  | 'mixed-blend'
  | 'mixed-material'
  | 'mixed-material-atlased'
  | 'instanced-batch'
  | 'mixed-sprite-mesh-array'
  | 'mixed-sprite-mesh-static'
  | 'scrolling-world'
  | 'text-static'
  | 'text-dynamic'
  | 'lifecycle-churn'
  | 'filter-chain-1'
  | 'filter-chain-2'
  | 'filter-chain-4'
  | 'mask-clip'
  | 'mask-clip-animated'
  | 'composite'
  | 'vfx-device-particles';

/**
 * Workload category an archetype belongs to. Categories are SECTION HEADINGS in
 * the published comparison, never rows: a category row would have to average
 * several archetypes into one number, and any average over them hides the worst
 * cell. Nothing in the report aggregates across archetypes.
 */
export type ArchetypeCategory =
  | 'node-scaling'
  | 'fill-and-state'
  | 'material-variety'
  | 'text'
  | 'render-targets'
  | 'camera-and-world'
  | 'submission'
  | 'tilemaps'
  | 'particles'
  | 'lighting'
  | 'interaction';

/** Structural definition of a scene archetype, independent of any engine or backend. */
export interface ArchetypeSpec {
  /** Archetype identifier. */
  readonly id: ArchetypeId;
  /** Workload category this archetype is filed under in the published comparison. */
  readonly category: ArchetypeCategory;
  /**
   * Whether a cross-arm wall-clock comparison of this archetype is meaningful.
   *
   * `false` for the ExoJS-internal structural probes - `split-screen`,
   * `instanced-batch`, the two mesh-interleave rows and the atlas controls - which
   * a competitor arm renders as some OTHER scene entirely because it has no
   * counterpart API. Those rows are measured and reported, but they are excluded
   * from the published comparison table rather than presented beside rows where
   * both arms did the same work.
   *
   * Required rather than optional: an archetype added without stating this would
   * silently default into the comparison, which is the one direction the mistake
   * must not go.
   */
  readonly crossArm: boolean;
  /** Node counts swept for this archetype, smallest to largest. */
  readonly nodeCounts: readonly number[];
  /** Depth of the parent-child nesting used to build the scene. */
  readonly nestingDepth: number;
  /** Number of distinct textures referenced by the scene. */
  readonly textureCount: number;
  /** Fraction of nodes mutated per frame, in 0..1. */
  readonly mutationFraction: number;
  /**
   * Whether frustum/off-screen culling is enabled for this archetype (drives
   * `.cullable` on every spine container and leaf sprite in both adapters).
   *
   * `false` for every archetype whose content is fully on-screen, which is all
   * of them except `scrolling-world`: a cull check can only ever be a no-op
   * there, and the two engines do NOT pay the same cost for an identically-set
   * flag. ExoJS's `cullable` drives a real per-node bounds+intersection check in
   * the render walk (`RenderNode.inView`); Pixi's `cullable` is inert unless
   * `Culler.shared.cull(...)` is called explicitly (`CullerPlugin` hooks the
   * Application ticker, which this harness never runs). Leaving it `true` on a
   * fully-visible archetype would therefore add cull-walk overhead to the ExoJS
   * arm with no matching cost on the Pixi arm.
   *
   * An archetype with genuine off-screen content sets it `true` and is measured
   * on BOTH Pixi arms - `pixi default` leaves culling off (Pixi's out-of-the-box
   * behaviour: it draws the off-screen content too) and `pixi culled` calls
   * `Culler.shared.cull` per frame, so the asymmetry is measured rather than
   * assumed away.
   */
  readonly cullingEnabled: boolean;
  /**
   * Number of simultaneous `View`s the scene is rendered through per frame
   * (the `split-screen` archetype). `undefined`/`1` means the ordinary
   * single-view render every other archetype uses. Only the `exojs` adapter
   * honours this field (it builds and renders through the extra `View`
   * instances); a competitor arm without a comparable multi-viewport API
   * renders its normal single-view scene instead, so `split-screen` is an
   * ExoJS-internal structural probe, not a cross-arm wall-clock comparison -
   * see `adapters/exojs.ts` and the archetype's doc comment in
   * `archetypes.ts`.
   */
  readonly viewCount?: number;
  /**
   * Number of distinct fixed-function blend modes cycled across the scene's
   * leaves. `undefined`/`1` means every leaf keeps the engine's default
   * (`Normal`), which is what every pre-existing archetype does.
   *
   * The mode for leaf `i` is `floor(i / blendRunLength) % blendModeCount`, so
   * the scene contains long same-mode runs rather than alternating per sprite -
   * a per-sprite alternation would degenerate to one draw call per sprite on
   * ANY batcher and would measure nothing but flush overhead. Only modes with a
   * fixed-function GPU blend equation are used (normal / add / multiply /
   * screen), because those exist on both arms; the engine's backdrop-aware
   * "advanced" modes have no Pixi equivalent that costs the same, so including
   * them would make the arms incomparable.
   */
  readonly blendModeCount?: number;
  /** Run length (in leaf index space) of one blend-mode plateau; see {@link blendModeCount}. */
  readonly blendRunLength?: number;
  /**
   * Number of distinct custom sprite materials cycled across the scene's
   * leaves, or `undefined`/`0` for the default (material-less) sprite path.
   *
   * ExoJS-ONLY, like `viewCount`: Pixi 8 has no per-Sprite custom-shader API
   * (its equivalent is a `Mesh` with its own `WebGl2Shader`, a different geometry
   * path entirely), so the Pixi arm renders the same scene WITHOUT materials.
   * An archetype that sets this is therefore an ExoJS-internal probe on the
   * material dimension - read it against the otherwise-identical
   * `mixed-blend` archetype to isolate the custom-material cost - and NOT a
   * cross-arm wall-clock comparison.
   */
  readonly materialCount?: number;
  /** Run length (in leaf index space) of one material plateau; see {@link materialCount}. */
  readonly materialRunLength?: number;
  /**
   * Instances per explicit `RenderingContext.drawBatch` submission. Setting it
   * switches the scene away from a sprite tree entirely: the archetype builds
   * `ceil(nodeCount / batchSize)` {@link RenderBatch}es over one shared geometry
   * and issues one `drawBatch` call each, per frame.
   *
   * ExoJS-ONLY, like `viewCount` and `materialCount`, and more strictly so: an
   * explicit instanced-submission API has no Pixi counterpart at all, so the
   * competitor arm renders the equivalent sprite scene instead and its numbers
   * carry NO cross-arm meaning on this archetype. It exists to measure the
   * immediate batch path's per-call CPU and submit cost, which no scene-graph
   * archetype reaches.
   */
  readonly batchSize?: number;
  /**
   * Spacing, in leaf index space, at which a single {@link Mesh} leaf replaces a
   * sprite: leaf `i` is a mesh when `i % meshEvery === meshEvery - 1`.
   * `undefined` keeps the sprite-only scene every other archetype builds.
   *
   * Renderer SWITCHES are the measured dimension, so the scene is deliberately
   * lopsided - long sprite runs punctuated by one mesh - rather than two equal
   * plateaus. Equal plateaus would fill half the frame with mesh leaves, and the
   * default mesh path costs one draw call per leaf, so the measurement would be
   * swamped by per-mesh draw-call cost and say nothing about the switch. One
   * mesh per run puts `~nodeCount / meshEvery` switch PAIRS in the frame while
   * keeping the mesh draw-call count in the same order as the sprite batch
   * count.
   *
   * On WebGPU each switch used to end the open render pass and `queue.submit`,
   * and the mesh renderer ended its own pass again at the tail of every flush -
   * so the frame's submit count scaled with the switch count.
   *
   * ExoJS-ONLY, like `viewCount` and `materialCount` - a competitor arm builds
   * its ordinary sprite scene instead, so this archetype carries no cross-arm
   * meaning.
   */
  readonly meshEvery?: number;
  /** Consecutive mesh leaves at each {@link meshEvery} boundary; defaults to one. */
  readonly meshRunLength?: number;
  /**
   * Storage form used by mesh leaves. Array meshes exercise per-leaf packing
   * and retained-cache poisoning; shared static geometry exercises replayable
   * renderer switches. Meaningful only when {@link meshEvery} is set.
   */
  readonly meshStorage?: 'array' | 'shared-static-geometry';
  /**
   * Camera travel per frame, in world units, along the world diagonal. Setting
   * it to a positive value makes the archetype a SCROLLING one: the leaf grid
   * covers {@link worldSpan} viewports per axis instead of exactly one, and the
   * camera reflects around inside it (see `world.ts::cameraCenterAt`).
   * `undefined`/`0` keeps the fixed, viewport-sized world with a static camera
   * that every other archetype uses.
   *
   * The two arms express the camera differently and both do so idiomatically:
   * ExoJS moves its `View` centre (the engine has a real camera, and the view
   * rect is what its culling and its retained-product validity are keyed on),
   * while the Pixi arm translates the world container (Pixi has no camera
   * object). Same visible content per frame either way - disclosed in the
   * report's Methodology rather than papered over.
   */
  readonly cameraSpeed?: number;
  /**
   * World size as a multiple of the viewport PER AXIS, so the content multiple
   * is its square: `2` lays the scene out over 4x the viewport's area and leaves
   * roughly 75% of it off-screen at any moment. Meaningful only together with
   * {@link cameraSpeed}.
   */
  readonly worldSpan?: number;
  /**
   * Characters per text leaf, or `undefined` for a scene with no text at all.
   *
   * Setting it replaces every sprite leaf with a text leaf carrying a string of
   * exactly this length, so the archetype's glyph total is
   * `nodeCount * textGlyphsPerNode` while `nodeCount` keeps meaning what it
   * means everywhere else in the matrix - one scene node. The string content is
   * derived from the leaf index (see the adapters' `textForLeaf`), so no two
   * adjacent leaves share a glyph run and a layout cache keyed on the string
   * cannot make the archetype disappear.
   *
   * Text is a cross-arm dimension: all four arms have real text nodes, so an
   * archetype setting this carries full cross-arm meaning - unlike
   * `materialCount` or `batchSize`.
   */
  readonly textGlyphsPerNode?: number;
  /**
   * When `true`, the per-frame mutation RE-SETS each selected text leaf's string
   * instead of moving it, which invalidates that leaf's layout and glyph run.
   *
   * Meaningful only with {@link textGlyphsPerNode}. The selected set is the
   * ordinary {@link mutationFraction} selection, so the static and dynamic text
   * archetypes differ in exactly one thing: what the mutation does to the leaf
   * it was always going to touch.
   */
  readonly textUpdate?: boolean;
  /**
   * When `true`, the per-frame mutation DESTROYS each selected leaf and builds a
   * replacement in its place, instead of moving the existing one.
   *
   * This is structural invalidation rather than transform mutation: the two are
   * separate cost classes, and a retained tier that absorbs the second can still
   * be fully re-collected by the first. The destroyed/created set is the
   * ordinary {@link mutationFraction} selection, so `lifecycle-churn` and
   * `dynamic-heavy` touch the identical leaves and differ only in what they do
   * to them.
   */
  readonly churn?: boolean;
  /**
   * When `true`, every leaf is stretched to the whole viewport and stacked at
   * the origin, so the scene's cost is fill rather than node count.
   *
   * Read through {@link '../rendering/traits'.hasFullViewportLeaves} rather than
   * by testing the archetype id in each arm, so every arm lays the scene out the
   * same way.
   */
  readonly fullViewportLeaves?: boolean;
  /**
   * Alpha every leaf carries, or `undefined` for opaque leaves.
   *
   * Meaningful together with {@link fullViewportLeaves}: a stack of
   * viewport-sized quads is a blend workload only while each of them is
   * translucent. Opaque, the cost depends on whatever occlusion policy each arm
   * happens to have, which is a different comparison.
   */
  readonly leafAlpha?: number;
  /**
   * Renders a tilemap instead of a sprite scene, and whether the scene also
   * edits tiles.
   *
   * `'scroll'` scrolls a fully-populated map past a fixed viewport; `'edit'` does
   * the same and additionally replaces a fixed number of VISIBLE tile ids every
   * frame, so the arm has to submit the change before it draws. The node count is
   * the map's total tile count, not its visible one - a large world with a small
   * window is the point, and `tilemap.ts` maps the count onto the map's
   * dimensions.
   */
  readonly tilemap?: 'scroll' | 'edit';
  /**
   * Renders particles instead of a sprite scene, and whether the scene also
   * simulates them.
   *
   * `'draw'` submits a fixed set of quads through the arm's particle draw path
   * and advances nothing; `'lifecycle'` runs a steady effect - ageing, movement,
   * fading, respawning - on top of that same path. The two answer different
   * questions and a figure from one says nothing about the other, which is why
   * they are separate archetypes. See `particles.ts` for the shared scene.
   */
  readonly particles?: 'draw' | 'lifecycle';
  /**
   * Simulates the particles in a device-owned WebGPU population instead of on
   * the CPU: spawning, ageing and expiry run in compute passes and the draw is
   * indirect. ExoJS-only, because no competitor arm ships a GPU-resident
   * particle simulation the scene could be posed to; see `particles.ts`.
   */
  readonly deviceParticles?: true;
  /**
   * Backends this archetype runs on. `undefined` means every backend the arm
   * supports; a scene whose subject exists on one backend only names it here
   * rather than publishing a fallback under the other backend's name.
   */
  readonly backends?: readonly Backend[];
  /**
   * Lights a fixed sprite field instead of drawing it flat, and whether the
   * lights also cast shadows.
   *
   * The node count is the LIGHT count, not a number of sprites: the field is
   * the same at every rung, and what the ladder sweeps is what a light costs.
   * `'unshadowed'` accumulates the lights alone; `'shadowed'` registers a fixed
   * set of occluding boxes as well, so the delta between the two rows is what a
   * shadow term costs per light. See `lighting.ts` for the shared scene.
   *
   * ExoJS-only. No competitor arm ships 2D lighting whose scene this could be
   * posed to without writing the missing feature first, which is what
   * `crossArm: false` and the coverage predicates say between them.
   */
  readonly lights?: 'shadowed' | 'unshadowed';
  /**
   * Gaussian standard deviation in logical pixels for the effect scene, or
   * `undefined` for every archetype that renders no blur.
   *
   * Setting it replaces the scene with ONE textured quad under a separable
   * two-pass Gaussian blur, and the node count becomes the HEIGHT of that quad
   * rather than a number of nodes - the scene measures how a blur scales with
   * the area it covers, which is what an effect pass actually costs.
   */
  readonly blurStrength?: number;
  /**
   * Point queries resolved against the scene each frame, or `undefined` for an
   * archetype that resolves none.
   *
   * Setting it makes the scene a field of interactive rectangles and the frame's
   * work a block of that many hit tests - the cost a pointer-driven interface
   * pays per frame, which no drawing archetype touches. The node count is how
   * many interactive rectangles the query has to search.
   */
  readonly pointerQueriesPerFrame?: number;
  /**
   * Box-tree layout passes resolved per frame, or `undefined` for the scenes
   * that resolve none.
   *
   * Setting it makes the scene a tree of nested horizontal and vertical boxes
   * and the frame's work a block of that many layout passes, each changing a
   * tenth of the leaf widths and alternating the viewport the root resolves
   * against. The node count is how many leaf widgets the tree holds.
   *
   * The block is the published unit, not one pass: a single resolve lands under
   * the clock's resolution on both arms. Nothing is drawn while the block runs -
   * this archetype measures a layout engine, and a draw would put an arm's
   * renderer into a number that claims to be about layout.
   */
  readonly layoutPassesPerFrame?: number;
  /**
   * Number of chained post-process filters applied to the scene root, or
   * `undefined` for the unfiltered scene every other archetype builds.
   *
   * Each filter is one full render-target pass over the filtered subtree's
   * bounds, so the chain length is the ping-pong depth under study. The filters
   * are deliberately cheap per fragment (a colour matrix) on both arms: the
   * archetype measures target allocation, binding and blit cost, not fragment
   * ALU.
   *
   * WebGL2/WebGPU arms only - see the Phaser exclusion in `archetypes.ts`.
   */
  readonly filterChainDepth?: number;
  /**
   * Number of NESTED axis-aligned rectangle masks applied down the container
   * spine (mask `k` sits on spine container `k`), or `undefined` for the
   * unmasked scene.
   *
   * Rectangles rather than alpha sources on purpose: both arms implement an
   * axis-aligned rect mask as GPU scissor/clip state, so the measured cost is
   * the nesting itself rather than one arm's intermediate-target policy. Each
   * rect is inset from its parent's, so every level genuinely narrows the clip
   * and none of them is a no-op.
   *
   * WebGL2/WebGPU arms only - see the Phaser exclusion in `archetypes.ts`.
   */
  readonly maskDepth?: number;
  /**
   * Whether every mask rect moves each frame. A static clip is one live entry
   * the persistent tiers cut around once; a moving one is the shape a scrolling
   * view has, where the effect changes on every frame while the content behind
   * it does not - the cost being isolated is what an effect change alone does
   * to the retained products around it.
   */
  readonly maskMotion?: boolean;
  /**
   * Blur extent, in logical px, of the bloom-shaped multipass composite, or
   * `undefined` for the single-pass scene every other archetype renders.
   *
   * The archetype captures the scene into an off-screen target, blurs that
   * capture down into a {@link '../rendering/world'.BLOOM_DOWNSCALE}-scale
   * target, draws the scene again directly, and composites the blurred capture
   * over it additively. It is the multipass shape a real post-processing stack
   * has and that no single `filterChainDepth` row reaches: a second full scene
   * walk, a resolution change, and a full-screen additive blend on top of the
   * target ping-pong the filter rows already measure.
   *
   * Stated as the Gaussian standard deviation, which is what BOTH arms'
   * filters take, so neither can end up sweeping further than the other. It is
   * what makes the blur a real separable sweep rather than a blit, and
   * deliberately modest, because the archetype measures the pass structure and
   * not fragment ALU.
   *
   * WebGL2/WebGPU arms only - see the Phaser exclusion in `archetypes.ts`.
   */
  readonly compositeBlurStrength?: number;
}

/** One matrix cell: a single (engine, config, backend, archetype, node count) combination to measure. */
export interface CellSpec {
  /** Optional competitive measurement profile; omitted preserves the baseline acquisition contract. */
  readonly measurement?: MeasurementOptions;
  /** Engine label, e.g. `'exojs'` or `'reference'`. */
  readonly engine: string;
  /** Engine configuration label, e.g. `'current'`. */
  readonly config: string;
  /** Rendering backend for this cell. */
  readonly backend: Backend;
  /** Archetype identifier for this cell. */
  readonly archetype: ArchetypeId;
  /** Node count for this cell. */
  readonly nodeCount: number;
  /** Number of frames timed for this cell, per {@link timedFramesFor}. */
  readonly timedFrames: number;
  /**
   * Number of discarded warmup frames run before timing starts, per
   * {@link warmupFramesFor}: scales up with node count so the
   * necessarily-short timed window at large N is not diluted by residual
   * shader-compile/texture-upload/JIT settling cost.
   */
  readonly warmupFrames: number;
  readonly rawSamples?: boolean;
}

/** Draw-call and state-change counters gathered for a single cell. */
export interface StructuralCounters {
  /** Number of draw calls issued. */
  drawCalls: number;
  /** Number of texture bind operations. */
  textureBinds: number;
  /** Number of buffer upload operations. */
  bufferUploads: number;
}

/** Units and raw observations behind a cell's reported structural counters. */
export interface StructuralMeasurement {
  readonly schemaVersion: 1;
  readonly basis: 'per-frame' | 'total';
  readonly frames: number;
  readonly totals: Readonly<StructuralCounters>;
}

/**
 * Measured outcome for a single matrix cell. Extends the domain-agnostic
 * {@link BaseCellResult} (spec/status/note) with the rendering-specific timing
 * fields (per-frame CPU + full-frame GPU medians/p95) and structural counters.
 */
export interface CellResult extends BaseCellResult<CellSpec> {
  /** Explicit source of frameMs; absent on historical results and never inferred from its numeric value. */
  readonly frameTimeSource?: FrameTimeSource;
  /** Raw observations, only for an explicitly selected competitive profile. */
  readonly telemetry?: CellTelemetry;
  /** Actual live renderer, read before teardown. Absent only in historical results; null fields mean identity was unavailable. */
  readonly renderer?: {
    readonly backend: Backend | 'webgl' | null;
    readonly adapter: string | null;
  };
  /** Median per-frame CPU time in milliseconds. */
  readonly cpuMsMedian: number;
  /** 95th-percentile per-frame CPU time in milliseconds. */
  readonly cpuMsP95: number;
  readonly cpuSamplesMs?: readonly number[];
  readonly cpuMsP99?: number;
  /** Median of the declared frameTimeSource, or null when unavailable. Legacy values may be rAF cadence. */
  readonly frameMsMedian: number | null;
  /** 95th percentile of the declared frameTimeSource, or null when unavailable. */
  readonly frameMsP95: number | null;
  /**
   * WebGPU only: median CPU-observed submit-to-completion interval in milliseconds.
   * Includes queue backlog and callback scheduling. It neither isolates GPU execution
   * nor bounds the complete frame's work; uploads before submission are outside its
   * start boundary. Null when the observation is unavailable.
   */
  readonly queueMsMedian: number | null;
  /** WebGPU only: 95th-percentile submit-to-completion observation; see {@link queueMsMedian}. */
  readonly queueMsP95: number | null;
  /** Structural draw-call counters gathered while measuring this cell. */
  readonly structural: StructuralCounters;
  /** Absent on historical results, whose counter units must not be inferred from their values. */
  readonly structuralMeasurement?: StructuralMeasurement;
  /**
   * What the clock of the page this cell was measured in resolved to, or `null`
   * where no page produced the cell.
   *
   * Recorded per cell rather than per backend because a rendering run opens one
   * browser session per arm: a grid read from whichever page happened to be open
   * would qualify cells it never timed. The comparison builder checks each
   * measured duration against the grid it was actually read on.
   */
  readonly clock: ClockReport | null;
}

/** What an arm reports about the geometry its last layout pass produced. */
export interface LayoutDigestReport {
  /** Index of the last pass the arm resolved, counted from the first pass of the cell (warmup included). */
  readonly pass: number;
  /** Digest of that pass's resolved rectangles, per `uiLayout.ts::layoutDigest`. */
  readonly digest: number;
}

/** Neutral contract an engine arm implements so the harness can drive it identically across arms. */
export interface EngineAdapter {
  /** Engine label, e.g. `'exojs'` or `'reference'`. */
  readonly engine: string;
  /** Engine configuration label, e.g. `'current'`. */
  readonly config: string;
  /** Whether this adapter supports the given backend. */
  supports(backend: Backend): boolean;
  /**
   * Whether this arm should be measured on the given archetype. Optional; an
   * arm that omits it is measured on every archetype, which is the norm.
   *
   * It exists for arms that are a VARIANT of another arm rather than a whole
   * engine - `pixi culled`, which differs from `pixi default` only by an
   * explicit per-frame `Culler.shared.cull` call. On an archetype whose content
   * is fully on-screen that call changes nothing except its own cost, so the
   * variant would spend the whole matrix producing rows that duplicate the arm
   * it varies. Restricting it to the archetypes where the variation is the
   * point keeps the matrix honest and its runtime bounded.
   */
  coversArchetype?(spec: ArchetypeSpec): boolean;
  /** Initialize the engine against the given canvas and backend. */
  init(canvas: HTMLCanvasElement, backend: Backend): Promise<void>;
  /** Build a scene for the given archetype, node count, and RNG seed. */
  buildScene(spec: ArchetypeSpec, nodeCount: number, seed: number): void;
  /** Apply the archetype's per-frame mutation for the given frame index. */
  mutate(frame: number): void;
  /** Render a single frame. */
  renderFrame(): void;
  /** Release resources held by the current scene and engine instance. */
  teardown(): void;
  /**
   * Order-sensitive signature of the mutation-index set the most recent
   * {@link buildScene} selected (see `mutation.ts::mutationSignature`). The
   * harness compares it against the canonical selection for the cell and fails
   * loudly on any divergence, so the cross-arm comparison rests on an assertion
   * rather than a manual contract. Optional: an arm that omits it is
   * skipped with a warning, leaving its determinism unverified rather than
   * blocking the run.
   */
  mutationSignature?(): string;
  /**
   * Hits the picking archetype's last block of queries resolved, for a smoke
   * run to compare across arms: identical points against an identical layout
   * have to produce an identical count, or one arm searched a different scene
   * and its timing is not comparable. Optional - only the picking arms report
   * it.
   */
  pickHits?(): number;
  /**
   * The UI-layout archetype's last resolved pass and a digest of the rectangles
   * it produced (see `uiLayout.ts::layoutDigest`). The harness checks the digest
   * against the geometry the shared definition prescribes for that pass, so an
   * arm that laid out a different scene fails loudly instead of reporting a
   * faster time for less work. Optional - only the layout arms report it.
   */
  layoutDigest?(): LayoutDigestReport;
  /**
   * The live WebGPU device when this adapter was initialised on the `'webgpu'`
   * backend, so the harness can attach a structural probe to it - unlike a
   * WebGL2 context (recoverable from the canvas via `getContext('webgl2')`),
   * the device is not otherwise reachable from outside the engine. Returns
   * `null` on other backends or before {@link init}. Optional: engines that
   * never run WebGPU may omit it.
   */
  gpuDevice?(): GPUDevice | null;
}
