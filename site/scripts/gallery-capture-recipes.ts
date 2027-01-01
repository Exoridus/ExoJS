interface CapturePoint {
  x: number;
  y: number;
}

/** One input during the warm-up, so that the first picture already shows the example in use. */
export interface GalleryCaptureStep {
  ms: number;
  key?: string;
  hold?: string;
  move?: CapturePoint;
  click?: CapturePoint;
  press?: CapturePoint;
  release?: boolean;
}

export interface GalleryCaptureRecipe {
  path: string;
  settleMs: number;
  durationMs: number;
  prepare?: readonly GalleryCaptureStep[];
  /** The moment of the clip that becomes the still. The clip's first frame by default. */
  posterMs?: number;
  pointer?: CapturePoint;
  click?: CapturePoint;
  key?: string;
  drag?: { from: CapturePoint; to: CapturePoint; durationMs: number };
  /** For the examples that have no other renderer. */
  renderer?: 'webgpu';
  /** For an interface that does not fit the small capture stage. */
  viewport?: { width: number; height: number };
  /** The example draws frames while it loads and never becomes ready without them. */
  loadsInFrames?: boolean;
}

const still = (path: string, settleMs = 1200, prepare?: readonly GalleryCaptureStep[]): GalleryCaptureRecipe => ({
  path,
  settleMs,
  durationMs: 0,
  ...(prepare ? { prepare } : {}),
});

/** One recipe for every public catalog entry, in catalog order. Review evidence is captured separately. */
export const GALLERY_CAPTURE_RECIPES: readonly GalleryCaptureRecipe[] = [
  still('getting-started/lazy-sprite.js', 1000),
  { path: 'getting-started/hello-world.js', settleMs: 1000, durationMs: 3000 },
  still('getting-started/resize-and-dpr.js'),
  still('application-scenes/scene-less-app.js'),
  still('application-scenes/loading-transition.js', 4000, [{ ms: 300, key: 'Space' }]),
  { path: 'application-scenes/transition-gallery.js', settleMs: 1200, durationMs: 3000, key: 'Space' },
  {
    ...still('debug-layer/asset-browser.js', 2400, [
      { ms: 400, click: { x: 0.05, y: 0.1 } },
      { ms: 1200, click: { x: 0.08, y: 0.33 } },
    ]),
    viewport: { width: 1280, height: 720 },
  },
  still('input/keyboard.js', 1000, [
    { ms: 200, hold: 'd' },
    { ms: 200, hold: 'w' },
  ]),
  still('input/mouse-and-pointer.js', 1200, [
    { ms: 200, press: { x: 0.5, y: 0.5 } },
    { ms: 500, move: { x: 0.58, y: 0.42 } },
    { ms: 800, move: { x: 0.66, y: 0.36 } },
  ]),
  still('input/gamepad.js', 1000),
  still('input/multitouch.js', 1200, [
    { ms: 200, press: { x: 0.5, y: 0.55 } },
    { ms: 600, move: { x: 0.62, y: 0.45 } },
  ]),
  still('ui/settings-menu.js'),
  still('ui/text-entry-and-scrolling.js'),
  still('ui/observable-counter.js', 1000, [
    { ms: 200, click: { x: 0.415, y: 0.63 } },
    { ms: 400, click: { x: 0.415, y: 0.63 } },
    { ms: 600, click: { x: 0.415, y: 0.63 } },
  ]),
  still('showcase/dialog-system.js', 4500, [
    { ms: 300, key: 'Space' },
    { ms: 700, key: 'Space' },
    { ms: 1100, key: 'Space' },
    { ms: 1500, key: 'Space' },
  ]),
  { path: 'sprites-textures/sprite-basics.js', settleMs: 1200, durationMs: 3000 },
  still('scene-graph/masks.js'),
  still('application-scenes/world-vs-screen-coords.js'),
  { path: 'application-scenes/picture-in-picture.js', settleMs: 1200, durationMs: 3000 },
  still('tweens-animation/frame-animation.js'),
  { path: 'tweens-animation/tween-basics.js', settleMs: 1000, durationMs: 3000, posterMs: 600, click: { x: 0.44, y: 0.26 } },
  still('tweens-animation/action-character.js', 1500, [
    { ms: 200, hold: 'd' },
    { ms: 1200, key: 'j' },
  ]),
  { path: 'tweens-animation/mech-titan.js', settleMs: 1200, durationMs: 3000 },
  still('tweens-animation/mech-serpent.js'),
  still('tweens-animation/weighted-deformation.js'),
  still('tweens-animation/mesh-shapes.js'),
  {
    path: 'showcase/boss-intro-cinematic.js',
    settleMs: 1800,
    durationMs: 3000,
    posterMs: 2900,
    prepare: [{ ms: 0, key: 'Space' }],
    key: 'r',
  },
  {
    path: 'geometry-graphics/graphics-quality-lab.js',
    settleMs: 1200,
    durationMs: 3000,
    posterMs: 2700,
    drag: { from: { x: 0.35, y: 0.5 }, to: { x: 0.62, y: 0.5 }, durationMs: 2600 },
  },
  still('geometry-graphics/circles-curves-strokes.js'),
  still('text-fonts/bitmap-text-basic.js'),
  still('geometry-graphics/mesh-textured-quad.js'),
  still('geometry-graphics/mesh-deformed-grid.js'),
  still('filters/crt-scanlines.js'),
  { path: 'filters/custom-fragment-shader.js', settleMs: 1200, durationMs: 3000, pointer: { x: 0.62, y: 0.44 } },
  still('render-targets/trail-feedback.js'),
  { ...still('custom-renderers/custom-triangle-renderer.js', 600), renderer: 'webgpu' },
  { path: 'vfx/arcane-portal.js', key: 'Space', settleMs: 1200, durationMs: 3000 },
  {
    path: 'vfx/fluid-playground.js',
    // Ink is seeded on the first step. Start capturing before software WebGL queues a long solver warmup.
    settleMs: 100,
    durationMs: 3000,
    pointer: { x: 0.2, y: 0.5 },
    drag: { from: { x: 0.2, y: 0.5 }, to: { x: 0.8, y: 0.5 }, durationMs: 1800 },
  },
  still('lighting/many-lights.js'),
  { path: 'lighting/shadow-casters.js', settleMs: 1200, durationMs: 3000 },
  still('particles/bonfire.js'),
  { path: 'particles/fireworks-evolution.js', settleMs: 1500, durationMs: 3000, posterMs: 1200, key: 'Space' },
  still('audio-fx/musical-timeline-studio.js', 1600, [{ ms: 200, key: 'Space' }]),
  {
    path: 'audio-fx/musical-light-garden.js',
    settleMs: 1600,
    durationMs: 3000,
    prepare: [{ ms: 200, click: { x: 0.5, y: 0.5 } }],
  },
  still('audio-basics/play-sound.js', 700, [{ ms: 200, key: '2' }]),
  still('audio-fx/sample-instruments.js', 900, [{ ms: 300, hold: 'g' }]),
  still('showcase/audio-visualisation.js', 2400, [{ ms: 200, click: { x: 0.78, y: 0.05 } }]),
  still('beat-detection/beat-sync-pulse.js'),
  still('spatial-audio/listener-and-source.js'),
  still('tilemap/hexagonal-grid.js', 1000, [{ ms: 300, move: { x: 0.45, y: 0.42 } }]),
  still('pathfinding/tilemap-navigation.js'),
  still('tilemap/paint-autotiled-room.js'),
  {
    path: 'physics/sprite-follows-body.js',
    // The crates have landed by then; a drag that starts earlier grabs thin air.
    settleMs: 2600,
    durationMs: 3000,
    posterMs: 700,
    drag: { from: { x: 0.5, y: 0.74 }, to: { x: 0.67, y: 0.32 }, durationMs: 800 },
  },
  { path: 'physics/joint-driven-shadows.js', settleMs: 1200, durationMs: 3000 },
  { path: 'physics/materials-playground.js', settleMs: 1200, durationMs: 3000, key: 'r' },
  { path: 'spatial/adaptive-geometry.js', settleMs: 1200, durationMs: 3000 },
  { path: 'spatial/hd2d-adventure.js', settleMs: 1200, durationMs: 3000 },
  { path: 'spatial/signal-step.js', settleMs: 1600, durationMs: 3000, posterMs: 1200 },
  { path: 'spatial/sunbreak.js', settleMs: 2500, durationMs: 3000, posterMs: 1200 },
  { path: 'spatial/tide-runner.js', settleMs: 2200, durationMs: 3000, posterMs: 2900 },
  { ...still('spatial/meridian.js', 1200), loadsInFrames: true },
  { path: 'spatial/ragdoll-lab.js', key: 'i', settleMs: 1200, durationMs: 3000, posterMs: 300 },
  still('spatial/dynamic-interior-lighting.js', 600),
  { path: 'spatial/wind-shrine.js', settleMs: 1200, durationMs: 3000, posterMs: 700, key: 'Space' },
];

/** A release keeps its own catalog, so its examples decide what is captured and the recipes only how. */
export const selectGalleryRecipes = (catalog: Readonly<Record<string, ReadonlyArray<{ path: string }>>>): GalleryCaptureRecipe[] =>
  Object.values(catalog)
    .flat()
    .map(({ path }) => GALLERY_CAPTURE_RECIPES.find(recipe => recipe.path === path) ?? still(path));

/** Qualification exercises motion, WebGPU readback and the edited catalog entries. */
export const qualificationRecipes = (changed: readonly string[]): GalleryCaptureRecipe[] => {
  const selected = GALLERY_CAPTURE_RECIPES.filter(
    recipe => recipe.path === 'sprites-textures/sprite-basics.js' || recipe.renderer === 'webgpu' || changed.includes(recipe.path),
  );

  if (!selected.some(recipe => recipe.durationMs > 0) || !selected.some(recipe => recipe.renderer === 'webgpu')) {
    throw new Error('Gallery qualification requires both a motion clip and a WebGPU picture.');
  }

  return selected;
};

export const changedExamples = (): string[] => {
  const paths: unknown = JSON.parse(process.env['EXOJS_CHANGED_EXAMPLES'] ?? '[]');

  if (!Array.isArray(paths) || !paths.every(path => typeof path === 'string')) {
    throw new Error('Expected the planned example paths.');
  }

  return paths;
};
