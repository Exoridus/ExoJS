export interface GalleryCaptureRecipe {
  path: string;
  settleMs: number;
  durationMs: number;
  pointer?: { x: number; y: number };
  click?: { x: number; y: number };
  prepareKey?: string;
  key?: string;
  drag?: { from: { x: number; y: number }; to: { x: number; y: number }; durationMs: number };
}

/** Explicit product-media selection. Review evidence is captured separately. */
export const GALLERY_CAPTURE_RECIPES: readonly GalleryCaptureRecipe[] = [
  { path: 'getting-started/lazy-sprite.js', settleMs: 1000, durationMs: 0 },
  { path: 'getting-started/hello-world.js', settleMs: 1000, durationMs: 3000 },
  { path: 'vfx/arcane-portal.js', key: 'Space', settleMs: 1200, durationMs: 3000 },
  { path: 'application-scenes/picture-in-picture.js', settleMs: 1200, durationMs: 0 },
  { path: 'application-scenes/transition-gallery.js', settleMs: 1200, durationMs: 3000, key: 'Space' },
  { path: 'input/keyboard.js', settleMs: 1000, durationMs: 0 },
  { path: 'input/gamepad.js', settleMs: 1000, durationMs: 0 },
  { path: 'sprites-textures/sprite-basics.js', settleMs: 1200, durationMs: 3000 },
  { path: 'tweens-animation/tween-basics.js', settleMs: 1000, durationMs: 3000, click: { x: 0.44, y: 0.26 } },
  { path: 'spatial/ragdoll-lab.js', key: 'i', settleMs: 1200, durationMs: 3000 },
  { path: 'showcase/boss-intro-cinematic.js', settleMs: 1800, durationMs: 3000, prepareKey: 'Space', key: 'r' },
  { path: 'geometry-graphics/circles-curves-strokes.js', settleMs: 1200, durationMs: 0 },
  { path: 'filters/custom-fragment-shader.js', settleMs: 1200, durationMs: 3000, pointer: { x: 0.62, y: 0.44 } },
  { path: 'lighting/shadow-casters.js', settleMs: 1200, durationMs: 3000 },
  { path: 'particles/bonfire.js', settleMs: 1200, durationMs: 0 },
  { path: 'audio-basics/play-sound.js', settleMs: 1200, durationMs: 0 },
  { path: 'pathfinding/tilemap-navigation.js', settleMs: 1200, durationMs: 0 },
  {
    path: 'physics/sprite-follows-body.js',
    settleMs: 1200,
    durationMs: 3000,
    drag: { from: { x: 0.5, y: 0.74 }, to: { x: 0.67, y: 0.32 }, durationMs: 800 },
  },
  { path: 'physics/joint-driven-shadows.js', settleMs: 1200, durationMs: 3000 },
  { path: 'physics/materials-playground.js', settleMs: 1200, durationMs: 3000, key: 'r' },
  {
    path: 'vfx/fluid-playground.js',
    // Ink is seeded on the first step. Start capturing before software WebGL queues a long solver warmup.
    settleMs: 100,
    durationMs: 3000,
    pointer: { x: 0.2, y: 0.5 },
    drag: { from: { x: 0.2, y: 0.5 }, to: { x: 0.8, y: 0.5 }, durationMs: 1800 },
  },
];
