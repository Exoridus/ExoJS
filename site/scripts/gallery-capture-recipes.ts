interface CapturePoint {
  x: number;
  y: number;
}

/** One input timed from the start of the warm-up or the recorded clip. */
export interface GalleryCaptureStep {
  ms: number;
  key?: string;
  hold?: string;
  keyUp?: string;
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
  during?: readonly GalleryCaptureStep[];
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

const motion = (path: string, action: Partial<Omit<GalleryCaptureRecipe, 'path'>> = {}): GalleryCaptureRecipe => ({
  path,
  settleMs: 1000,
  durationMs: 2400,
  posterMs: 800,
  ...action,
});

const sweep = { from: { x: 0.32, y: 0.55 }, to: { x: 0.68, y: 0.38 }, durationMs: 1900 };

/** One recipe for every public catalog entry, in catalog order. Review evidence is captured separately. */
export const GALLERY_CAPTURE_RECIPES: readonly GalleryCaptureRecipe[] = [
  motion('getting-started/lazy-sprite.js'),
  { path: 'getting-started/hello-world.js', settleMs: 1000, durationMs: 3000 },
  still('getting-started/resize-and-dpr.js'),
  motion('application-scenes/scene-less-app.js'),
  motion('application-scenes/loading-transition.js', { during: [{ ms: 400, key: 'Space' }], posterMs: 2000 }),
  { path: 'application-scenes/transition-gallery.js', settleMs: 1200, durationMs: 3000, key: 'Space' },
  {
    ...still('debug-layer/asset-browser.js', 2400, [
      { ms: 400, click: { x: 0.05, y: 0.1 } },
      { ms: 1200, click: { x: 0.08, y: 0.33 } },
    ]),
    viewport: { width: 1280, height: 720 },
  },
  motion('input/keyboard.js', {
    during: [
      { ms: 100, hold: 'd' },
      { ms: 700, hold: 'w' },
      { ms: 1100, keyUp: 'd' },
      { ms: 1350, keyUp: 'w' },
      { ms: 1750, hold: 'Escape' },
      { ms: 1850, keyUp: 'Escape' },
    ],
  }),
  motion('input/mouse-and-pointer.js', { drag: { ...sweep, from: { x: 0.5, y: 0.5 } } }),
  still('input/gamepad.js', 1000),
  motion('input/multitouch.js', { drag: sweep }),
  still('ui/settings-menu.js'),
  still('ui/text-entry-and-scrolling.js'),
  motion('ui/observable-counter.js', {
    during: [
      { ms: 300, press: { x: 0.5, y: 0.64 } },
      { ms: 450, release: true },
      { ms: 950, press: { x: 0.5, y: 0.64 } },
      { ms: 1100, release: true },
      { ms: 1750, press: { x: 0.69, y: 0.64 } },
      { ms: 1900, release: true },
    ],
  }),
  motion('showcase/dialog-system.js', {
    settleMs: 1500,
    during: [
      { ms: 300, hold: 'Space' },
      { ms: 450, keyUp: 'Space' },
    ],
    posterMs: 1700,
  }),
  { path: 'sprites-textures/sprite-basics.js', settleMs: 1200, durationMs: 3000 },
  motion('scene-graph/masks.js', { drag: sweep }),
  motion('application-scenes/world-vs-screen-coords.js', { drag: sweep }),
  { path: 'application-scenes/picture-in-picture.js', settleMs: 1200, durationMs: 3000 },
  motion('tweens-animation/frame-animation.js'),
  { path: 'tweens-animation/tween-basics.js', settleMs: 1000, durationMs: 3000, posterMs: 600, click: { x: 0.44, y: 0.26 } },
  motion('tweens-animation/action-character.js', { prepare: [{ ms: 800, hold: 'd' }], key: 'j', posterMs: 250 }),
  { path: 'tweens-animation/mech-titan.js', settleMs: 1200, durationMs: 3000 },
  motion('tweens-animation/mech-serpent.js', { drag: sweep }),
  motion('tweens-animation/weighted-deformation.js'),
  motion('tweens-animation/mesh-shapes.js', { key: '2' }),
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
  motion('geometry-graphics/circles-curves-strokes.js', { drag: sweep }),
  motion('text-fonts/bitmap-text-basic.js'),
  motion('geometry-graphics/mesh-textured-quad.js'),
  motion('geometry-graphics/mesh-deformed-grid.js'),
  motion('filters/crt-scanlines.js'),
  { path: 'filters/custom-fragment-shader.js', settleMs: 1200, durationMs: 3000, pointer: { x: 0.62, y: 0.44 } },
  motion('render-targets/trail-feedback.js'),
  { ...still('custom-renderers/custom-triangle-renderer.js', 600), renderer: 'webgpu' },
  { path: 'vfx/arcane-portal.js', posterMs: 380, key: 'Space', settleMs: 1200, durationMs: 3000 },
  {
    path: 'vfx/fluid-playground.js',
    // Ink is seeded on the first step. Start capturing before software WebGL queues a long solver warmup.
    settleMs: 100,
    durationMs: 3000,
    pointer: { x: 0.2, y: 0.5 },
    drag: { from: { x: 0.2, y: 0.5 }, to: { x: 0.8, y: 0.5 }, durationMs: 1800 },
  },
  motion('lighting/many-lights.js', { drag: sweep }),
  { path: 'lighting/shadow-casters.js', settleMs: 1200, durationMs: 3000 },
  motion('particles/bonfire.js'),
  { path: 'particles/fireworks-evolution.js', settleMs: 1500, durationMs: 3000, posterMs: 1200, key: 'Space' },
  motion('audio-fx/musical-timeline-studio.js', { key: 'Space' }),
  {
    path: 'audio-fx/musical-light-garden.js',
    settleMs: 1600,
    durationMs: 3000,
    prepare: [{ ms: 200, click: { x: 0.5, y: 0.5 } }],
  },
  motion('audio-basics/play-sound.js', { key: '2' }),
  motion('audio-fx/sample-instruments.js', {
    during: [
      { ms: 250, hold: 'g' },
      { ms: 1000, keyUp: 'g' },
      { ms: 1350, hold: 'd' },
      { ms: 2100, keyUp: 'd' },
    ],
  }),
  motion('showcase/audio-visualisation.js', { click: { x: 0.78, y: 0.05 } }),
  motion('beat-detection/beat-sync-pulse.js', { click: { x: 0.5, y: 0.5 } }),
  motion('spatial-audio/listener-and-source.js', { prepare: [{ ms: 700, hold: 'd' }] }),
  motion('tilemap/hexagonal-grid.js', {
    during: [
      { ms: 450, key: 'Space' },
      { ms: 1450, key: 'Space' },
    ],
  }),
  motion('pathfinding/tilemap-navigation.js', { key: 'Space' }),
  motion('tilemap/paint-autotiled-room.js', { drag: sweep }),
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
  { path: 'spatial/hd2d-adventure.js', prepare: [{ ms: 1050, hold: 'd' }], posterMs: 620, settleMs: 1200, durationMs: 3000 },
  { path: 'spatial/signal-step.js', settleMs: 1600, durationMs: 3000, posterMs: 1200 },
  { path: 'spatial/sunbreak.js', settleMs: 2500, durationMs: 3000, posterMs: 1200 },
  { path: 'spatial/tide-runner.js', settleMs: 2200, durationMs: 3000, posterMs: 2900 },
  {
    ...motion('spatial/meridian.js', {
      viewport: { width: 480, height: 270 },
      settleMs: 800,
      prepare: [{ ms: 550, hold: 'w' }],
      key: 'Space',
      posterMs: 400,
      durationMs: 1800,
    }),
    loadsInFrames: true,
  },
  { path: 'spatial/ragdoll-lab.js', key: 'i', settleMs: 1200, durationMs: 3000, posterMs: 300 },
  motion('spatial/dynamic-interior-lighting.js', { settleMs: 600, drag: sweep }),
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
