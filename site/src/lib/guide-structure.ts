/** Learning-oriented Guide navigation. URLs remain independent of the topic grouping. */
export type GuideLevel = 'intro' | 'intermediate' | 'advanced';
export const GUIDE_LEVELS: ReadonlyArray<GuideLevel> = ['intro', 'intermediate', 'advanced'];
export const GUIDE_LEVEL_LABEL: Record<GuideLevel, string> = { intro: 'Intro', intermediate: 'Intermediate', advanced: 'Advanced' };
export type GuideKind = 'tutorial' | 'concept' | 'recipe' | 'reference';
export const GUIDE_KIND_LABEL: Record<GuideKind, string> = {
  tutorial: 'Tutorial',
  concept: 'Concept',
  recipe: 'Recipe',
  reference: 'Reference',
};
interface RawChapter {
  path: string;
  level: GuideLevel;
  kind: GuideKind;
  learningGoals: ReadonlyArray<string>;
  prerequisites: ReadonlyArray<string>;
  examples: ReadonlyArray<string>;
  apiLinks: ReadonlyArray<string>;
}
interface RawPart {
  slug: string;
  title: string;
  description: string;
  chapters: ReadonlyArray<RawChapter>;
}
export interface GuideChapterMeta {
  part: number;
  chapter: number;
  partSlug: string;
  partTitle: string;
  slug: string;
  path: string;
  level: GuideLevel;
  kind: GuideKind;
  learningGoals: ReadonlyArray<string>;
  prerequisites: ReadonlyArray<string>;
  examples: ReadonlyArray<string>;
  apiLinks: ReadonlyArray<string>;
}
export interface GuidePartMeta {
  part: number;
  slug: string;
  title: string;
  description: string;
  chapters: ReadonlyArray<GuideChapterMeta>;
}

const RAW_PARTS: ReadonlyArray<RawPart> = [
  {
    slug: 'getting-started',
    title: 'Start here',
    description: 'Start a TypeScript project and size the canvas.',
    chapters: [
      {
        path: 'getting-started/what-is-exojs',
        kind: 'concept',
        level: 'intro',
        learningGoals: [
          'Decide whether a code-first canvas runtime fits the project',
          'Distinguish the Guide, Playground, package README, and API reference',
        ],
        prerequisites: [],
        examples: [],
        apiLinks: ['application', 'scene'],
      },
      {
        path: 'getting-started/setup',
        kind: 'tutorial',
        level: 'intro',
        learningGoals: [
          'Run a starter and choose among the current templates',
          'Locate startup, scene code, public assets, and production output',
        ],
        prerequisites: ['getting-started/what-is-exojs'],
        examples: [],
        apiLinks: ['application'],
      },
      {
        path: 'getting-started/your-first-scene',
        kind: 'tutorial',
        level: 'intro',
        learningGoals: [
          'Draw a visible object without external assets',
          'Separate scene setup, time-based updates, and the default world draw',
        ],
        prerequisites: ['getting-started/setup'],
        examples: ['guide-fixtures/first-scene'],
        apiLinks: ['application', 'scene', 'sprite', 'texture', 'loader'],
      },
      {
        path: 'getting-started/resize-dpr-and-canvas',
        kind: 'concept',
        level: 'intro',
        learningGoals: [
          'Distinguish logical canvas size from CSS and backing pixels',
          'Choose a sizing policy and handle resize without moving every object manually',
        ],
        prerequisites: ['getting-started/your-first-scene'],
        examples: ['getting-started/resize-and-dpr'],
        apiLinks: ['application'],
      },
    ],
  },
  {
    slug: 'runtime',
    title: 'Application, scenes & transforms',
    description: 'Own the application, the scene graph and its coordinate spaces.',
    chapters: [
      {
        path: 'runtime/application',
        kind: 'concept',
        level: 'intro',
        learningGoals: [
          'Give the canvas and application services a clear host lifetime',
          'Await startup and distinguish stop from permanent teardown',
        ],
        prerequisites: ['getting-started/your-first-scene'],
        examples: ['getting-started/hello-world', 'getting-started/resize-and-dpr'],
        apiLinks: ['application'],
      },
      {
        path: 'runtime/scenes-and-lifecycle',
        kind: 'concept',
        level: 'intro',
        learningGoals: [
          'Place asynchronous loading and synchronous updates in the correct hooks',
          'Distinguish ownership, ordinary pause, retention, and final teardown',
        ],
        prerequisites: ['getting-started/your-first-scene'],
        examples: ['application-scenes/multiple-scenes', 'showcase/pause-blur', 'getting-started/hello-world'],
        apiLinks: ['scene', 'loader', 'time'],
      },
      {
        path: 'runtime/scene-graph',
        kind: 'concept',
        level: 'intermediate',
        learningGoals: [
          'Compose local transforms through a parent hierarchy',
          'Separate hierarchy, rendering order, and resource ownership',
        ],
        prerequisites: ['runtime/scenes-and-lifecycle'],
        examples: ['scene-graph/nested-transforms', 'scene-graph/pivot-and-anchor', 'debug-layer/pointer-and-hittest', 'scene-graph/masks'],
        apiLinks: ['container', 'drawable'],
      },
      {
        path: 'runtime/coordinates-and-views',
        kind: 'concept',
        level: 'intermediate',
        learningGoals: [
          'Convert between local, world, and logical canvas coordinates',
          'Render one world through independent views without duplicating simulation',
        ],
        prerequisites: ['runtime/scene-graph'],
        examples: [
          'application-scenes/world-vs-screen-coords',
          'application-scenes/multi-view-split-screen',
          'application-scenes/picture-in-picture',
        ],
        apiLinks: ['view', 'pass-context'],
      },
      {
        path: 'runtime/components',
        kind: 'concept',
        level: 'intermediate',
        learningGoals: [
          'Attach state and per-frame behaviour to scene nodes with component classes',
          'Tell attach, enable, pause and destroy apart, and process components together through queries',
        ],
        prerequisites: ['runtime/scene-graph'],
        examples: [],
        apiLinks: ['component', 'behavior-component', 'component-query'],
      },
      {
        path: 'runtime/observable-values',
        kind: 'concept',
        level: 'intermediate',
        learningGoals: [
          'Hold game and UI state in observable values and derive read-only values from them',
          'Observe vectors and sizes and build live text without per-frame polling',
        ],
        prerequisites: ['runtime/scene-graph'],
        examples: ['ui/observable-counter', 'ui/player-stats', 'ui/debug-inspector'],
        apiLinks: ['observable', 'observable-struct', 'readonly-observable', 'observable-vector', 'observable-size'],
      },
    ],
  },
  {
    slug: 'interaction',
    title: 'Input, UI & React',
    description: 'Bind controls and build a HUD or a hosted application.',
    chapters: [
      {
        path: 'input/keyboard-and-actions',
        kind: 'concept',
        level: 'intro',
        learningGoals: [
          'Bind physical controls to named gameplay actions',
          'Use held values and transition signals with scene availability',
        ],
        prerequisites: ['runtime/scenes-and-lifecycle'],
        examples: ['input/keyboard', 'input/key-rebinding', 'input/action-mapping'],
        apiLinks: ['keyboard', 'input-system', 'chord-action', 'sequence-action', 'action-map'],
      },
      {
        path: 'input/mouse-and-pointer',
        kind: 'concept',
        level: 'intermediate',
        learningGoals: [
          'Convert pointer coordinates through the intended view',
          'Handle capture, gestures, cancellation, and pointer lifetime',
        ],
        prerequisites: ['runtime/coordinates-and-views', 'input/keyboard-and-actions'],
        examples: ['input/mouse-and-pointer', 'input/multitouch', 'application-scenes/world-vs-screen-coords'],
        apiLinks: ['pointer', 'input-system'],
      },
      {
        path: 'input/gamepad',
        kind: 'concept',
        level: 'intermediate',
        learningGoals: ['Assign a connected controller and bind its controls', 'Handle disconnection, analog values, and optional haptics'],
        prerequisites: ['input/keyboard-and-actions'],
        examples: ['input/gamepad', 'application-scenes/multi-view-split-screen'],
        apiLinks: ['gamepad', 'input-system'],
      },
      {
        path: 'runtime/ui-and-widgets',
        kind: 'concept',
        level: 'intermediate',
        learningGoals: [
          'Build a screen-fixed HUD using owned widgets',
          'Coordinate layout, focus, modal interaction, and DOM accessibility',
        ],
        prerequisites: ['runtime/scenes-and-lifecycle', 'input/keyboard-and-actions'],
        examples: ['ui/hud-and-widgets', 'ui/settings-menu', 'ui/text-entry-and-scrolling', 'showcase/dialog-system'],
        apiLinks: ['uiroot', 'widget', 'button', 'panel', 'label', 'progress-bar', 'interaction-system'],
      },
      {
        path: 'recipes/pause-menu',
        kind: 'recipe',
        level: 'intermediate',
        learningGoals: [
          'Pause gameplay while keeping the intended controls usable',
          'Release the modal UI and its owned effects without changing unrelated state',
        ],
        prerequisites: ['runtime/scenes-and-lifecycle', 'runtime/ui-and-widgets'],
        examples: ['showcase/pause-blur'],
        apiLinks: [],
      },
      {
        path: 'runtime/jsx-construction',
        kind: 'concept',
        level: 'intermediate',
        learningGoals: [
          'Configure TypeScript and Vite for the ExoJS JSX runtime',
          'Compose menus and scene graphs from constructors, existing instances and typed element functions',
        ],
        prerequisites: ['runtime/scene-graph', 'runtime/ui-and-widgets'],
        examples: [],
        apiLinks: ['container', 'sprite', 'panel', 'button', 'prefab'],
      },
      {
        path: 'integrations/react',
        kind: 'recipe',
        level: 'intermediate',
        learningGoals: [
          'Let React own the host and ExoJS own the canvas runtime',
          'Handle reactive options and teardown without recreating the engine per render',
        ],
        prerequisites: ['runtime/scenes-and-lifecycle'],
        examples: [],
        apiLinks: ['application', 'scene'],
      },
    ],
  },
  {
    slug: 'assets',
    title: 'Assets & persistence',
    description: 'Load, cache and serialize resources with explicit lifetimes.',
    chapters: [
      {
        path: 'assets/loading-and-resources',
        kind: 'concept',
        level: 'intermediate',
        learningGoals: [
          'Choose awaited loading or a deliberate placeholder',
          'Release independent resource claims through their owning scope',
        ],
        prerequisites: ['runtime/scenes-and-lifecycle'],
        examples: ['application-scenes/loading-screen', 'getting-started/game-loop'],
        apiLinks: ['loader', 'texture', 'application', 'sprite', 'loading-queue', 'loading-scene-transition'],
      },
      {
        path: 'assets/typed-asset-contents',
        kind: 'concept',
        level: 'intermediate',
        learningGoals: [
          'Get compile-time names from inline sprite, frame and clip data',
          'Generate, load and keep current typed descriptors for authored asset files',
        ],
        prerequisites: ['assets/loading-and-resources'],
        examples: ['sprites-textures/asset-catalogs'],
        apiLinks: ['sound', 'spritesheet', 'animated-sprite', 'tile-map', 'assets', 'asset-descriptor', 'loader-scope', 'asset-ref'],
      },
      {
        path: 'assets/device-variants',
        kind: 'concept',
        level: 'advanced',
        learningGoals: [
          'Select an asset source using actual capabilities',
          'Keep a usable fallback and distinguish compression format from container',
        ],
        prerequisites: ['assets/loading-and-resources'],
        examples: [],
        apiLinks: ['loader', 'texture', 'compressed-texture', 'compressed-texture-format', 'asset-variant-set'],
      },
      {
        path: 'assets/offline',
        kind: 'concept',
        level: 'advanced',
        learningGoals: [
          'Separate resident resources from persistent source caching',
          'Handle connectivity without assuming the entire application is offline-ready',
        ],
        prerequisites: ['assets/loading-and-resources'],
        examples: [],
        apiLinks: ['loader', 'connectivity', 'asset-cache', 'connectivity-policy-resolver'],
      },
      {
        path: 'runtime/serialization-and-prefabs',
        kind: 'concept',
        level: 'advanced',
        learningGoals: [
          'Separate persistent state from a live scene graph',
          'Load referenced assets and validate authored or saved data before instantiation',
        ],
        prerequisites: ['runtime/scene-graph', 'assets/loading-and-resources'],
        examples: [],
        apiLinks: ['scene', 'prefab', 'web-storage-store', 'serialization-registry', 'scene-node'],
      },
    ],
  },
  {
    slug: 'drawing',
    title: '2D drawing & textures',
    description: 'Draw shapes, sprites and text.',
    chapters: [
      {
        path: 'rendering/graphics',
        kind: 'concept',
        level: 'intro',
        learningGoals: [
          'Create reusable geometry in local coordinates',
          'Change geometry deliberately instead of rebuilding unchanged shapes every frame',
        ],
        prerequisites: ['getting-started/your-first-scene'],
        examples: ['geometry-graphics/graphics-gradient', 'geometry-graphics/mesh-textured-quad', 'geometry-graphics/mesh-deformed-grid'],
        apiLinks: ['graphics', 'color'],
      },
      {
        path: 'rendering/sprites',
        kind: 'concept',
        level: 'intermediate',
        learningGoals: [
          'Place a texture-backed drawable with intentional anchor and sampling',
          'Distinguish image data, atlas frames, and shared texture lifetime',
        ],
        prerequisites: ['assets/loading-and-resources'],
        examples: [
          'sprites-textures/sprite-basics',
          'sprites-textures/texture-sampling',
          'sprites-textures/blendmodes',
          'tweens-animation/frame-animation',
          'sprites-textures/video-drawable',
        ],
        apiLinks: ['sprite', 'spritesheet', 'texture'],
      },
      {
        path: 'rendering/text',
        kind: 'concept',
        level: 'intermediate',
        learningGoals: [
          'Choose text rendering and load the required font',
          'Distinguish layout, ink bounds, wrapping, and shaping constraints',
        ],
        prerequisites: ['assets/loading-and-resources', 'runtime/scene-graph'],
        examples: ['text-fonts/typographic-styling', 'text-fonts/multiline-and-wrap', 'text-fonts/bitmap-text-basic'],
        apiLinks: ['text', 'bitmap-text', 'text-style'],
      },
      {
        path: 'rendering/pixel-snapping',
        kind: 'concept',
        level: 'intermediate',
        learningGoals: [
          'Choose position or geometry snapping for the intended image',
          'Keep rendering alignment separate from simulation coordinates',
        ],
        prerequisites: ['rendering/sprites', 'getting-started/resize-dpr-and-canvas'],
        examples: ['sprites-textures/texture-sampling'],
        apiLinks: ['drawable', 'sprite', 'view'],
      },
      {
        path: 'rendering/immediate-mode',
        kind: 'concept',
        level: 'advanced',
        learningGoals: [
          'Submit procedural drawing through a reusable immediate-mode path',
          'Keep packed buffers, transforms, and their lifetimes explicit',
        ],
        prerequisites: ['rendering/graphics'],
        examples: ['geometry-graphics/immediate-mode-rendering'],
        apiLinks: ['rendering-context', 'render-batch', 'geometry', 'mesh', 'mesh-material', 'shader', 'matrix', 'color'],
      },
    ],
  },
  {
    slug: 'importers',
    title: 'Importers & worlds',
    description: 'Import artwork and stream levels.',
    chapters: [
      {
        path: 'assets/aseprite',
        kind: 'concept',
        level: 'intermediate',
        learningGoals: [
          'Load an Aseprite export and choose an authored animation tag',
          'Handle frame timing, atlas layout, and resource lifetime',
        ],
        prerequisites: ['assets/loading-and-resources', 'rendering/sprites'],
        examples: ['guide-fixtures/aseprite-tags'],
        apiLinks: ['aseprite-sheet', 'animated-sprite', 'loader'],
      },
      {
        path: 'assets/tiled-maps',
        kind: 'concept',
        level: 'intermediate',
        learningGoals: [
          'Load and render a Tiled JSON map through the generic tilemap runtime',
          'Distinguish visible tiles, authored objects, collision, and streaming',
        ],
        prerequisites: ['assets/loading-and-resources'],
        examples: [],
        apiLinks: ['loader'],
      },
      {
        path: 'assets/ldtk',
        kind: 'concept',
        level: 'intermediate',
        learningGoals: [
          'Choose eager map loading or project-driven level loading',
          'Resolve external levels and keep level resources independently owned',
        ],
        prerequisites: ['assets/loading-and-resources'],
        examples: [],
        apiLinks: ['ldtk-map', 'tile-map', 'tile-map-node', 'loader'],
      },
      {
        path: 'assets/worlds-and-spawning',
        kind: 'concept',
        level: 'advanced',
        learningGoals: [
          'Spawn owned game objects from authored level data',
          'Unload a level and handle failed or cancelled acquisition safely',
        ],
        prerequisites: ['assets/tiled-maps', 'assets/loading-and-resources'],
        examples: ['tilemap/editor-objects-gameplay', 'tilemap/level-loading-and-ownership'],
        apiLinks: [
          'map-world',
          'map-world-runtime',
          'map-level-runtime',
          'map-object-spawner',
          'map-spawn-session',
          'ldtk-project',
          'loader-scope',
        ],
      },
      {
        path: 'rendering/infinite-maps',
        kind: 'concept',
        level: 'advanced',
        learningGoals: [
          'Separate a map source from resident rendered chunks',
          'Budget streaming work and clean up a chunk source at the owner boundary',
        ],
        prerequisites: ['assets/tiled-maps'],
        examples: ['tilemap/worker-streamed-terrain', 'tilemap/tiled-infinite-map'],
        apiLinks: ['tile-map', 'tile-layer', 'chunk-streamer', 'chunk-source', 'tilemap-functions', 'tiled-map'],
      },
    ],
  },
  {
    slug: 'rendering',
    title: 'Rendering, 3D & materials',
    description: 'Compose 2D and 3D views, textures and shaders.',
    chapters: [
      {
        path: 'rendering/render-targets',
        kind: 'concept',
        level: 'advanced',
        learningGoals: [
          'Render into an owned texture with scoped target state',
          'Handle resizing, feedback, and borrowed output textures safely',
        ],
        prerequisites: ['runtime/coordinates-and-views', 'rendering/sprites'],
        examples: ['render-targets/render-to-texture', 'render-targets/mini-map'],
        apiLinks: ['render-target', 'render-texture', 'multi-render-target', 'mesh-material'],
      },
      {
        path: 'rendering/color-pipeline',
        kind: 'concept',
        level: 'advanced',
        learningGoals: [
          'Tell colour from numeric data and declare each at its source',
          'Choose target formats, the output transform and the right readback',
        ],
        prerequisites: ['rendering/sprites', 'rendering/render-targets'],
        examples: ['render-targets/color-pipeline', 'sprites-textures/blendmodes'],
        apiLinks: ['texture', 'render-texture', 'color'],
      },
      {
        path: 'rendering/native-spatial',
        kind: 'concept',
        level: 'advanced',
        learningGoals: [
          'Build spatial worlds with explicit transforms, cameras and resource ownership',
          'Compose spatial views and ordinary UI through native render textures',
          'Choose persistent instancing and supported transparency paths for large scenes',
        ],
        prerequisites: ['runtime/scene-graph', 'runtime/coordinates-and-views'],
        examples: ['spatial/hd2d-adventure', 'spatial/native-environment', 'spatial/physics-vfx-arena'],
        apiLinks: [
          'node3-d',
          'camera3-d',
          'spatial-view',
          'geometry3-d',
          'material3-d',
          'instanced-mesh3-d',
          'sprite3-d',
          'spatial-environment',
        ],
      },
      {
        path: 'effects/custom-mesh-shaders',
        kind: 'concept',
        level: 'advanced',
        learningGoals: [
          'Use material schemas and backend shader counterparts',
          'Separate host-side types from shader compilation and visual validation',
        ],
        prerequisites: ['rendering/graphics', 'rendering/sprites'],
        examples: ['geometry-graphics/mesh-textured-quad', 'geometry-graphics/mesh-deformed-grid'],
        apiLinks: ['mesh'],
      },
    ],
  },
  {
    slug: 'animation',
    title: 'Animation, rigs & cinematics',
    description: 'Animate a pose or direct a sequence.',
    chapters: [
      {
        path: 'rendering/animation',
        kind: 'concept',
        level: 'intermediate',
        learningGoals: [
          'Choose frame animation or property interpolation',
          'Handle repeat semantics, pause policy, and competing animations',
        ],
        prerequisites: ['runtime/scenes-and-lifecycle', 'rendering/sprites'],
        examples: [
          'tweens-animation/easing-curves',
          'tweens-animation/frame-animation',
          'tweens-animation/tween-basics',
          'tweens-animation/tween-chains',
        ],
        apiLinks: [
          'tween',
          'tween-system',
          'animated-sprite',
          'animation-controller',
          'animation-clip',
          'animation-playback',
          'skeleton',
          'skeleton-data',
        ],
      },
      {
        path: 'rendering/character-rigs',
        kind: 'tutorial',
        level: 'advanced',
        learningGoals: ['Choose a controller for state transitions', 'Attach a socket and compare rigid and weighted motion'],
        prerequisites: ['rendering/animation', 'runtime/components'],
        examples: [
          'tweens-animation/action-character',
          'tweens-animation/mech-titan',
          'tweens-animation/mech-serpent',
          'tweens-animation/weighted-deformation',
          'tweens-animation/mesh-shapes',
        ],
        apiLinks: ['animation-controller', 'animation-clip', 'skeleton', 'skeleton-data'],
      },
      {
        path: 'rendering/gltf-character',
        kind: 'tutorial',
        level: 'advanced',
        learningGoals: ['Schedule an imported hierarchy and play a named clip', 'Distinguish a missing update from a rendering failure'],
        prerequisites: ['rendering/native-spatial', 'assets/loading-and-resources'],
        examples: ['spatial/imported-character', 'spatial/moon-rush', 'spatial/sunbreak'],
        apiLinks: ['gltf-model', 'gltf-instance', 'spatial-view'],
      },
      {
        path: 'recipes/cinematics',
        kind: 'recipe',
        level: 'intermediate',
        learningGoals: [
          'Coordinate a skippable sequence with one terminal state',
          'Cancel only the sequence-owned work and preserve the intended gameplay lifetime',
        ],
        prerequisites: ['rendering/animation', 'runtime/scenes-and-lifecycle'],
        examples: ['showcase/boss-intro-cinematic'],
        apiLinks: [],
      },
    ],
  },
  {
    slug: 'effects',
    title: 'Lighting, particles & VFX',
    description: 'Light a scene and apply visual effects.',
    chapters: [
      {
        path: 'effects/lighting',
        kind: 'concept',
        level: 'intermediate',
        learningGoals: [
          'Choose a lighting model rather than an assumed quality tier',
          'Register lights, shadows, and normal sources with correct ownership',
        ],
        prerequisites: ['runtime/scenes-and-lifecycle', 'rendering/sprites'],
        examples: ['lighting/shadow-casters', 'lighting/lightmap-normals', 'lighting/color-transmission'],
        apiLinks: ['lighting', 'point-light', 'spot-light', 'line-light', 'directional-light', 'lit-material'],
      },
      {
        path: 'effects/particles',
        kind: 'concept',
        level: 'intermediate',
        learningGoals: [
          'Build a bounded scene-owned emitter in local space',
          'Inspect CPU/GPU routing and handle changes that restart live particles',
        ],
        prerequisites: ['runtime/scenes-and-lifecycle'],
        examples: [
          'particles/emitter-basics',
          'particles/bonfire',
          'particles/fireworks',
          'particles/cursor-attractor-particles',
          'particles/gpu-particles',
          'particles/custom-wgsl-module',
        ],
        apiLinks: [],
      },
      {
        path: 'effects/filters',
        kind: 'concept',
        level: 'intermediate',
        learningGoals: [
          'Choose a node, group, or frame effect boundary',
          'Own filter resources and distinguish logical effects from hardware passes',
        ],
        prerequisites: ['rendering/sprites'],
        examples: [
          'filters/blur-filter',
          'filters/color-matrix-filter',
          'filters/crt-scanlines',
          'filters/custom-fragment-shader',
          'filters/metaballs',
        ],
        apiLinks: ['filter', 'color-matrix-filter', 'blur-filter'],
      },
      {
        path: 'effects/post-processing',
        kind: 'concept',
        level: 'advanced',
        learningGoals: [
          'Compose frame passes and filters in an explicit order',
          'Avoid read-write feedback and restore scoped rendering state',
        ],
        prerequisites: ['effects/filters', 'rendering/render-targets'],
        examples: [
          'filters/bloom-filter',
          'render-targets/render-pipeline',
          'render-targets/trail-feedback',
          'render-targets/water-mirror',
        ],
        apiLinks: ['render-target', 'filter'],
      },
    ],
  },
  {
    slug: 'audio',
    title: 'Audio, music & analysis',
    description: 'Play sound, mix music and detect beats.',
    chapters: [
      {
        path: 'audio/audio-basics',
        kind: 'concept',
        level: 'intermediate',
        learningGoals: ['Distinguish a loaded audio asset from a playing voice', 'Unlock playback and choose the voice and bus lifetime'],
        prerequisites: ['assets/loading-and-resources'],
        examples: [
          'audio-basics/play-sound',
          'audio-basics/music-loop',
          'audio-basics/crossfade-tracks',
          'audio-basics/sound-pool',
          'audio-basics/audio-buses',
        ],
        apiLinks: ['sound', 'audio-stream', 'audio-system'],
      },
      {
        path: 'audio/spatial-audio',
        kind: 'concept',
        level: 'intermediate',
        learningGoals: [
          'Map world positions into a consistent audio space',
          'Own listener and source updates without conflating pan with volume',
        ],
        prerequisites: ['audio/audio-basics', 'runtime/coordinates-and-views'],
        examples: ['spatial-audio/listener-and-source'],
        apiLinks: ['virtual-audio-listener', 'audio-system', 'audio-send', 'audio-zone', 'spatial-zones'],
      },
      {
        path: 'audio/audio-effects',
        kind: 'concept',
        level: 'intermediate',
        learningGoals: [
          'Route an effect chain without duplicating the dry signal accidentally',
          'Own effect nodes and handle asynchronous worklet or impulse loading',
        ],
        prerequisites: ['audio/audio-basics'],
        examples: ['audio-fx/compressor', 'audio-fx/ducking', 'audio-fx/reverb-and-delay', 'audio-fx/vocoder'],
        apiLinks: ['audio-bus', 'audio-effect'],
      },
      {
        path: 'audio/audio-composition',
        kind: 'concept',
        level: 'intermediate',
        learningGoals: [
          'Select reusable source, emitter and per-play effects without sharing runtime state',
          'Prepare the actual playback graph and own component or recording lifetimes',
          'Choose raw input or processed PCM recording and reuse the resulting Sound',
        ],
        prerequisites: ['audio/audio-basics', 'audio/audio-effects', 'audio/spatial-audio'],
        examples: ['audio-fx/source-effects-and-emitters', 'audio-fx/record-and-replay'],
        apiLinks: ['audio-emitter-component', 'audio-effect', 'prepared-playback', 'audio-recording', 'input-voice'],
      },
      {
        path: 'audio/beat-detection',
        kind: 'concept',
        level: 'intermediate',
        learningGoals: [
          'Tap live audio and distinguish acquisition from a locked estimate',
          'Use timing and confidence without treating detection as an authoritative beatmap',
        ],
        prerequisites: ['audio/audio-basics'],
        examples: ['beat-detection/beat-sync-pulse', 'showcase/audio-visualisation', 'showcase/audio-reactive-particles'],
        apiLinks: ['beat-detector', 'audio-analyser'],
      },
    ],
  },
  {
    slug: 'gameplay',
    title: 'Gameplay & networking',
    description: 'Build interactions and reconcile predicted movement.',
    chapters: [
      {
        path: 'recipes/gameplay-collision',
        kind: 'recipe',
        level: 'intermediate',
        learningGoals: [
          'Choose hit tests, overlaps, sweeps, or a physics world',
          'Keep coordinate space and continuous-motion limitations explicit',
        ],
        prerequisites: ['runtime/scene-graph'],
        examples: ['showcase/rectangles-collision'],
        apiLinks: ['bounds', 'circle'],
      },
      {
        path: 'recipes/build-orb-dodge',
        kind: 'tutorial',
        level: 'intermediate',
        learningGoals: [
          'Connect input, spawning, overlap checks, and score into a complete game',
          'Read the maintained example as a composition of the Guide concepts',
        ],
        prerequisites: ['input/keyboard-and-actions', 'rendering/graphics', 'recipes/gameplay-collision'],
        examples: ['showcase/collect-survive', 'showcase/orb-dodge', 'showcase/screen-shake-on-explosion', 'showcase/gamepad-spaceship'],
        apiLinks: ['scene', 'graphics', 'keyboard', 'text', 'color'],
      },
      {
        path: 'recipes/camera-follow-and-parallax',
        kind: 'recipe',
        level: 'intermediate',
        learningGoals: [
          'Smooth a world-space camera target without frame-dependent overshoot',
          'Compose parallax layers without moving authoritative gameplay state',
        ],
        prerequisites: ['runtime/coordinates-and-views'],
        examples: ['scene-graph/parallax-starfield'],
        apiLinks: [],
      },
      {
        path: 'runtime/prediction',
        kind: 'tutorial',
        level: 'advanced',
        learningGoals: ['Send two ordered inputs over a memory connection', 'Measure correction and replay at a server boundary'],
        prerequisites: ['runtime/scenes-and-lifecycle', 'input/keyboard-and-actions'],
        examples: [],
        apiLinks: ['network-client', 'network-server', 'network-prediction', 'memory-connection', 'network-authority', 'network-replica'],
      },
    ],
  },
  {
    slug: 'simulation',
    title: 'Physics & navigation',
    description: 'Simulate bodies and find routes.',
    chapters: [
      {
        path: 'physics/physics-basics',
        kind: 'concept',
        level: 'intermediate',
        learningGoals: [
          'Bind visible nodes to a scene-owned physics world',
          'Choose exactly one clock and preserve rotation and interpolation conventions',
        ],
        prerequisites: ['runtime/scenes-and-lifecycle'],
        examples: ['physics/sprite-follows-body'],
        apiLinks: ['physics-world', 'physics-body', 'collider', 'box-shape', 'circle-shape', 'physics-binding'],
      },
      {
        path: 'physics/character-movement',
        kind: 'concept',
        level: 'intermediate',
        learningGoals: [
          'Layer a character over a body and its kinematic movement with one movement authority',
          'Keep jump rules in game code on top of reported ground and contact state',
        ],
        prerequisites: ['physics/physics-basics'],
        examples: ['physics/character-movement'],
        apiLinks: [
          'character-movement-component',
          'character-movement-options',
          'kinematic-movement-component',
          'physics-body-component',
          'chain-shape',
        ],
      },
      {
        path: 'physics/joints-and-dynamics',
        kind: 'concept',
        level: 'advanced',
        learningGoals: [
          'Choose a joint or contact policy for the intended motion',
          'Understand fast-body, shape, event, and solver limitations',
        ],
        prerequisites: ['physics/physics-basics'],
        examples: [],
        apiLinks: [
          'joint',
          'distance-joint',
          'revolute-joint',
          'weld-joint',
          'prismatic-joint',
          'wheel-joint',
          'mouse-joint',
          'physics-world',
        ],
      },
      {
        path: 'pathfinding/grid-pathfinding',
        kind: 'concept',
        level: 'intermediate',
        learningGoals: [
          'Build a weighted navigation grid and interpret query results',
          'Separate path search budgets from movement and collision',
        ],
        prerequisites: ['runtime/coordinates-and-views'],
        examples: ['pathfinding/grid-navigation', 'pathfinding/tilemap-navigation'],
        apiLinks: ['pathfinder', 'grid-space', 'grid-space-options', 'path-result', 'find-path-options'],
      },
      {
        path: 'pathfinding/waypoint-graphs',
        kind: 'concept',
        level: 'advanced',
        learningGoals: [
          'Represent authored routes and directed traversal edges',
          'Invalidate stale handles and implement domain-specific traversal separately',
        ],
        prerequisites: ['pathfinding/grid-pathfinding'],
        examples: [],
        apiLinks: ['waypoint-graph', 'waypoint-edge-options', 'path-edge', 'navigation-space'],
      },
      {
        path: 'pathfinding/navigation-agents',
        kind: 'concept',
        level: 'intermediate',
        learningGoals: [
          'Move kinematic bodies with collision-aware movement and route them with navigation agents',
          'Keep tile-map navigation in step with edits while navigation and collision stay separate policies',
        ],
        prerequisites: ['pathfinding/grid-pathfinding', 'physics/physics-basics'],
        examples: ['pathfinding/tilemap-navigation', 'physics/kinematic-movement', 'pathfinding/signal-yard'],
        apiLinks: [
          'navigation-agent-component',
          'navigation-movement',
          'kinematic-movement-component',
          'tile-navigation-space',
          'tile-navigation-source',
          'shape-cast-hit',
        ],
      },
    ],
  },
  {
    slug: 'diagnostics',
    title: 'Debugging & performance',
    description: 'Inspect a scene before optimizing it.',
    chapters: [
      {
        path: 'debugging/debugging-and-inspection',
        kind: 'concept',
        level: 'intermediate',
        learningGoals: ['Inspect drawing, interaction, and filter structure', 'Distinguish diagnostic estimates from GPU measurements'],
        prerequisites: ['getting-started/your-first-scene'],
        examples: [
          'performance/backend-comparison',
          'debug-layer/pointer-and-hittest',
          'render-targets/render-pipeline',
          'input/keyboard',
          'input/gamepad',
          'audio-basics/play-sound',
        ],
        apiLinks: ['debug-overlay', 'performance-layer', 'bounding-boxes-layer', 'hit-test-layer', 'render-pass-inspector-layer'],
      },
      {
        path: 'debugging/performance',
        kind: 'concept',
        level: 'intermediate',
        learningGoals: [
          'Separate simulation, submission, pixel work, and memory',
          'Measure a controlled production workload before keeping an optimization',
        ],
        prerequisites: ['debugging/debugging-and-inspection'],
        examples: ['performance/backend-comparison', 'particles/gpu-particles'],
        apiLinks: ['performance-layer', 'capabilities'],
      },
      {
        path: 'rendering/retained-containers',
        kind: 'concept',
        level: 'advanced',
        learningGoals: [
          'Choose retained recording instead of texture caching for the right workload',
          'Understand structural invalidation, row updates, and reuse limits',
        ],
        prerequisites: ['runtime/scene-graph', 'debugging/performance'],
        examples: ['scene-graph/retained-container'],
        apiLinks: ['retained-container', 'container', 'scene-node', 'view'],
      },
    ],
  },
  {
    slug: 'shipping',
    title: 'CLI, builds & deployment',
    description: 'Build and serve a project.',
    chapters: [
      {
        path: 'shipping/deployment',
        kind: 'recipe',
        level: 'intermediate',
        learningGoals: [
          'Build and host static output with the correct asset base',
          'Verify production headers, capabilities, and failure paths on target devices',
        ],
        prerequisites: ['getting-started/setup'],
        examples: [],
        apiLinks: ['application', 'loader'],
      },
      {
        path: 'shipping/typed-worklets-and-workers',
        kind: 'recipe',
        level: 'advanced',
        learningGoals: [
          'Keep worker and worklet code in the correct execution environment',
          'Own asynchronous startup, messages, and teardown',
        ],
        prerequisites: ['getting-started/setup'],
        examples: [],
        apiLinks: [],
      },
      {
        path: 'shipping/typed-shaders',
        kind: 'recipe',
        level: 'advanced',
        learningGoals: [
          'Import shader files through the build pipeline',
          'Separate typed source imports from actual GPU program validation',
        ],
        prerequisites: ['effects/custom-mesh-shaders'],
        examples: [],
        apiLinks: [],
      },
    ],
  },
  {
    slug: 'extending',
    title: 'Extend ExoJS',
    description: 'Choose the smallest public extension point.',
    chapters: [
      {
        path: 'debugging/authoring-extensions',
        kind: 'concept',
        level: 'advanced',
        learningGoals: [
          'Package explicit renderer, asset, and serializer contributions',
          'Handle installation, rollback, disposal, and compatible peer versions',
        ],
        prerequisites: ['runtime/application'],
        examples: ['custom-renderers/custom-triangle-renderer', 'particles/emitter-basics'],
        apiLinks: ['extension', 'application', 'application-options'],
      },
      {
        path: 'debugging/custom-renderers',
        kind: 'concept',
        level: 'advanced',
        learningGoals: [
          'Choose the smallest rendering extension point that fits',
          'Respect composed pass state and recover caller-owned GPU resources',
        ],
        prerequisites: ['rendering/render-targets', 'effects/custom-mesh-shaders'],
        examples: ['render-targets/render-pipeline', 'custom-renderers/custom-triangle-renderer'],
        apiLinks: [],
      },
      {
        path: 'runtime/writing-your-own-transition',
        kind: 'recipe',
        level: 'advanced',
        learningGoals: [
          'Separate a reusable transition definition from per-navigation state',
          'Handle commit, abort, borrowed frames, and cleanup exactly once',
        ],
        prerequisites: ['runtime/scenes-and-lifecycle', 'rendering/render-targets'],
        examples: ['application-scenes/custom-transition', 'application-scenes/multiple-scenes'],
        apiLinks: [
          'scene-transition',
          'phased-scene-transition',
          'scene-transition-session',
          'scene-transition-lifecycle-error',
          'scene-director',
        ],
      },
    ],
  },
];

/**
 * Sections that moved to another chapter while their old chapter stayed. A bookmark such as
 * `rendering/animation/#attaching-nodes-to-bones` is forwarded only when the old page has no such heading.
 */
export const GUIDE_MOVED_SECTIONS: Readonly<Record<string, { readonly to: string; readonly sections: readonly string[] }>> = {
  'rendering/animation': {
    to: 'rendering/character-rigs',
    sections: [
      'clips',
      'states-parameters-and-transitions',
      'cross-fades-layers-and-masks',
      'events-and-gameplay-timing',
      'typed-events-from-authored-rigs',
      'checking-imported-payloads',
      'completion-and-sequences',
      'procedural-sources',
      'migrating-from-animatedsprite',
      'a-rig-in-code',
      'loading-skeleton-files',
      'cutout-characters',
      'attaching-nodes-to-bones',
      'procedural-bones-and-constraints',
      'weighted-meshes',
      'mesh-shapes',
      'clipping',
      'importing-spine-data',
      'update-order',
      'performance',
      'action-character',
      'mech-titan',
      'mech-serpent',
      'weighted-deformation',
    ],
  },
};
export const GUIDE_REDIRECTS: Readonly<Record<string, string>> = {
  'getting-started/ai-assisted-development': 'getting-started/setup#use-a-coding-agent-with-this-build',
  'getting-started/migration-v020': 'shipping/deployment#upgrade-a-pre-020-project',
  'assets/migrating-to-model-b-plus': 'assets/loading-and-resources#upgrade-custom-assets-and-saved-scenes',
  'assets/asset-catalogs': 'assets/typed-asset-contents#group-a-feature-into-a-catalog',
  'input/chords-and-sequences': 'input/keyboard-and-actions#chords-and-sequences',
  'recipes/ui-patterns': 'runtime/ui-and-widgets#dialogues-and-progress',
  'debugging/renderer-sdk-contract': 'debugging/custom-renderers#the-renderer-sdk-contract',
  'debugging/backend-comparison': 'debugging/performance#compare-webgpu-and-webgl2',
  'shipping/troubleshooting': 'debugging/debugging-and-inspection#diagnose-a-broken-scene',
  'recipes/game-feel': 'recipes/build-orb-dodge#design-the-hit-response',
  'audio/audio-reactive-visualization': 'audio/beat-detection#draw-the-spectrum-and-the-beat',
};

// Old part bookmarks must not follow the first chapter when a topic is reordered.
export const GUIDE_PART_DESTINATIONS: Readonly<Record<string, string>> = {
  'getting-started': 'getting-started/what-is-exojs',
  runtime: 'runtime/application',
  assets: 'assets/loading-and-resources',
  rendering: 'rendering/graphics',
  effects: 'rendering/animation',
  audio: 'audio/audio-basics',
  gameplay: 'recipes/gameplay-collision',
  recipes: 'recipes/camera-follow-and-parallax',
  shipping: 'debugging/debugging-and-inspection',
  extending: 'integrations/react',
};

export const GUIDE_PARTS: ReadonlyArray<GuidePartMeta> = RAW_PARTS.map((part, partIndex) => ({
  part: partIndex + 1,
  slug: part.slug,
  title: part.title,
  description: part.description,
  chapters: part.chapters.map((chapter, chapterIndex) => ({
    ...chapter,
    part: partIndex + 1,
    chapter: chapterIndex + 1,
    partSlug: part.slug,
    partTitle: part.title,
    slug: chapter.path.split('/').at(-1)!,
  })),
}));
export const GUIDE_CHAPTERS: ReadonlyArray<GuideChapterMeta> = GUIDE_PARTS.flatMap(part => part.chapters);
export const GUIDE_CHAPTER_BY_PATH: ReadonlyMap<string, GuideChapterMeta> = new Map(GUIDE_CHAPTERS.map(chapter => [chapter.path, chapter]));
export const GUIDE_PART_BY_SLUG: ReadonlyMap<string, GuidePartMeta> = new Map(GUIDE_PARTS.map(part => [part.slug, part]));
export interface LearningPathStep {
  path: string;
  goal: string;
  example?: string;
}
export interface GuideTopic {
  title: string;
  description: string;
  path: string;
}

export const getAdjacentChapters = (path: string): { previous: GuideChapterMeta | null; next: GuideChapterMeta | null } => {
  const index = GUIDE_CHAPTERS.findIndex(chapter => chapter.path === path);

  return index < 0
    ? { previous: null, next: null }
    : { previous: GUIDE_CHAPTERS[index - 1] ?? null, next: GUIDE_CHAPTERS[index + 1] ?? null };
};

export const isGuidePath = (path: string): boolean => GUIDE_CHAPTER_BY_PATH.has(path);

export const GUIDE_LEARNING_PATH: ReadonlyArray<LearningPathStep> = [
  {
    path: 'getting-started/what-is-exojs',
    goal: 'Understand the runtime and choose the right documentation surface.',
    example: 'getting-started/hello-world',
  },
  {
    path: 'getting-started/setup',
    goal: 'Create a typed starter and locate its entry point and scene.',
  },
  {
    path: 'getting-started/your-first-scene',
    goal: 'Draw and animate an object before introducing external assets.',
    example: 'getting-started/hello-world',
  },
  {
    path: 'runtime/scenes-and-lifecycle',
    goal: 'Place loading, updates, pause, and cleanup at the right lifetime.',
    example: 'application-scenes/multiple-scenes',
  },
  {
    path: 'input/keyboard-and-actions',
    goal: 'Connect physical controls to gameplay actions.',
    example: 'input/action-mapping',
  },
  {
    path: 'assets/loading-and-resources',
    goal: 'Load required resources and give them an explicit owner.',
    example: 'application-scenes/loading-screen',
  },
  {
    path: 'rendering/sprites',
    goal: 'Place and render texture-backed content.',
    example: 'sprites-textures/sprite-basics',
  },
  {
    path: 'audio/audio-basics',
    goal: 'Start audio from a user gesture and own its voices.',
    example: 'audio-basics/play-sound',
  },
  {
    path: 'debugging/debugging-and-inspection',
    goal: 'Inspect a failing drawing or interaction boundary.',
    example: 'debug-layer/pointer-and-hittest',
  },
  {
    path: 'shipping/deployment',
    goal: 'Build and verify the hosted production application.',
  },
];
export interface GuideLearningPath {
  id: string;
  title: string;
  description: string;
  outcome: string;
  steps: ReadonlyArray<LearningPathStep>;
}

export const GUIDE_LEARNING_PATHS: ReadonlyArray<GuideLearningPath> = [
  {
    id: 'first-scene',
    title: 'Your first interactive scene',
    description: 'For developers who know basic TypeScript and are new to ExoJS. Start with visible output, then add input and resources.',
    outcome: 'A running scene you can control, inspect, and build for the web.',
    steps: GUIDE_LEARNING_PATH,
  },
  {
    id: 'adopting-exojs',
    title: 'Port a feature from another engine',
    description:
      'For developers familiar with scenes and input in another engine. Map ownership, scheduling and optional systems to ExoJS.',
    outcome: 'An explicit plan for porting one gameplay feature without importing assumptions from another engine.',
    steps: [
      { path: 'runtime/scenes-and-lifecycle', goal: 'Separate preparation, activation, pause, retention, and teardown.' },
      { path: 'runtime/scene-graph', goal: 'Place nodes in local space and choose sibling render order.' },
      { path: 'runtime/components', goal: 'Choose per-object behaviours or reusable queries and scene-owned systems.' },
      { path: 'assets/loading-and-resources', goal: 'Acquire assets through the lifetime that actually needs them.' },
      { path: 'physics/physics-basics', goal: 'Connect simulated bodies to nodes and let the registered world step once.' },
      { path: 'runtime/coordinates-and-views', goal: 'Keep simulation independent of cameras and split-screen rendering.' },
      { path: 'runtime/prediction', goal: 'Predict a local action and reconcile with the server.' },
    ],
  },
  {
    id: 'ui-apps',
    title: 'Build a UI or application',
    description:
      'For developers familiar with scenes, input and the scene graph. Use imperative construction or native JSX as appropriate.',
    outcome: 'An owned canvas interface with deliberate state updates, focus, and host cleanup.',
    steps: [
      { path: 'runtime/application', goal: 'Give the canvas one host lifetime and await startup and shutdown.' },
      {
        path: 'runtime/ui-and-widgets',
        goal: 'Build a screen-fixed interface and exercise keyboard focus.',
        example: 'ui/hud-and-widgets',
      },
      { path: 'runtime/observable-values', goal: 'Update displayed state when it changes and own subscriptions.' },
      { path: 'runtime/jsx-construction', goal: 'Optionally express the same native node tree in TSX.' },
      { path: 'integrations/react', goal: 'Let React own the host and ExoJS own its scene; keep their JSX runtimes distinct.' },
      { path: 'shipping/deployment', goal: 'Check asset URLs and the built application on its deployment base.' },
    ],
  },
  {
    id: '2d-games',
    title: 'Extend Collect & Survive',
    description:
      'For readers who have finished First 2D Game. Choose an extension. Review sprites before animation and physics basics before character movement.',
    outcome: 'A playable game with input, collision, score, feedback, and a restart flow, plus a route to authored levels.',
    steps: [
      {
        path: 'recipes/build-orb-dodge',
        goal: 'Trace one pickup through the finished game, from movement to score.',
        example: 'showcase/collect-survive',
      },
      { path: 'assets/loading-and-resources', goal: 'Load player art and sound through the scene that needs them.' },
      { path: 'rendering/sprites', goal: 'Set the sprite anchor at the center of the collision circle.' },
      {
        path: 'rendering/animation',
        goal: 'Add sprite or tween feedback with an intentional pause policy.',
        example: 'tweens-animation/frame-animation',
      },
      {
        path: 'audio/audio-basics',
        goal: 'Play feedback after a user gesture and release voices with the scene.',
        example: 'audio-basics/play-sound',
      },
      { path: 'recipes/pause-menu', goal: 'Keep the menu interactive while gameplay waits.', example: 'showcase/pause-blur' },
      { path: 'physics/physics-basics', goal: 'Attach a body and keep its lifetime tied to the scene.' },
      { path: 'physics/character-movement', goal: 'Use a kinematic character when grounded motion and slide response are needed.' },
      { path: 'assets/tiled-maps', goal: 'Replace a hand-built arena with authored tiles and object data.' },
      { path: 'assets/worlds-and-spawning', goal: 'Give streamed levels and spawned entities independent lifetimes.' },
      { path: 'shipping/deployment', goal: 'Build, host, and verify the finished game.' },
    ],
  },
  {
    id: 'rendering-extensions',
    title: 'Extend rendering and the Engine',
    description:
      'For developers comfortable with views, graphics, sprites and the application lifetime. Start from the narrowest public boundary.',
    outcome: 'A scoped extension with explicit resource ownership and WebGL2/WebGPU expectations.',
    steps: [
      { path: 'rendering/render-targets', goal: 'Own offscreen textures and avoid reading from the active output.' },
      { path: 'rendering/color-pipeline', goal: 'Distinguish color, numeric data, and alpha association.' },
      { path: 'effects/filters', goal: 'Try a filter before implementing a new renderer.' },
      { path: 'effects/custom-mesh-shaders', goal: 'Share uniforms and typed material inputs across shader backends.' },
      { path: 'effects/post-processing', goal: 'Compose frame passes with explicit activation and cleanup.' },
      { path: 'debugging/custom-renderers', goal: 'Use the public renderer boundary for a genuinely new primitive.' },
      { path: 'debugging/authoring-extensions', goal: 'Package registrations with installation, rollback, and disposal.' },
    ],
  },
];

export const GUIDE_TOPICS: ReadonlyArray<GuideTopic> = [
  { title: 'Draw a 3D scene', description: 'Place a mesh under a 2D label and move the camera.', path: 'rendering/native-spatial' },
  {
    title: 'Load a custom asset type',
    description: 'Define a decoder and give the resource an owner.',
    path: 'assets/loading-and-resources',
  },
  {
    title: 'Animate a glTF character',
    description: 'Load a model, schedule its hierarchy and test a moving pose.',
    path: 'rendering/gltf-character',
  },
  {
    title: 'Reconcile a networked move',
    description: 'Watch two inputs cross a boundary the client cannot see.',
    path: 'runtime/prediction',
  },
  {
    title: 'Understand scene ownership',
    description: 'Translate familiar engine concepts into ExoJS loading, pause, retention, and teardown.',
    path: 'runtime/scenes-and-lifecycle',
  },
  {
    title: 'Build a complete game',
    description: 'Combine input, spawning, collision, and score in the maintained Collect & Survive example.',
    path: 'recipes/build-orb-dodge',
  },
  {
    title: 'Build a HUD or menu',
    description: 'Use retained widgets, layout, focus, and deliberate DOM integration.',
    path: 'runtime/ui-and-widgets',
  },
  {
    title: 'Load and stream worlds',
    description: 'Turn authored maps and objects into independently owned levels.',
    path: 'assets/worlds-and-spawning',
  },
  {
    title: 'Create visual effects',
    description: 'Choose materials, filters, particles, or lighting without starting from raw GPU code.',
    path: 'effects/filters',
  },
  {
    title: 'Build audio-reactive visuals',
    description: 'Map live analysis and beat estimates into bounded visual changes.',
    path: 'audio/beat-detection',
  },
  {
    title: 'Find a failure',
    description: 'Start with the observed symptom and inspect the relevant runtime boundary.',
    path: 'debugging/debugging-and-inspection',
  },
  {
    title: 'Measure performance',
    description: 'Separate CPU, GPU, memory, and frame pacing before optimizing.',
    path: 'debugging/performance',
  },
  {
    title: 'Embed in React',
    description: 'Keep React hosting and ExoJS runtime ownership distinct.',
    path: 'integrations/react',
  },
  {
    title: 'Ship the application',
    description: 'Check the production build, asset URLs, policies, and target devices.',
    path: 'shipping/deployment',
  },
];
export const CORE_ONBOARDING_PATHS: ReadonlyArray<string> = [
  'getting-started/what-is-exojs',
  'getting-started/setup',
  'getting-started/your-first-scene',
  'runtime/scenes-and-lifecycle',
  'input/keyboard-and-actions',
  'assets/loading-and-resources',
  'rendering/sprites',
  'audio/audio-basics',
  'debugging/debugging-and-inspection',
  'shipping/deployment',
];

// Search vocabulary appears as readable text in each Pagefind article.
export const GUIDE_TERMS: Readonly<Record<string, string>> = {
  'getting-started/setup': 'CLI, create-exo-app, project templates, TypeScript',
  'getting-started/resize-dpr-and-canvas': 'device pixel ratio, high DPI, pixelRatio, responsive canvas',
  'runtime/scene-graph': 'scene hierarchy, local transform, parent node, Container',
  'runtime/serialization-and-prefabs': 'prefab, reusable blueprint, save game',
  'assets/loading-and-resources': 'custom asset types, custom loader, AssetType, app.assets.define, assets.load',
  'assets/aseprite': 'Aseprite importer, animation tags, sprite sheet',
  'assets/ldtk': 'LDtk importer, level editor, tilemap',
  'assets/tiled-maps': 'Tiled importer, TMX, tilemap',
  'input/keyboard-and-actions': 'controls, key bindings, ActionMap, VectorAction',
  'runtime/ui-and-widgets': 'HUD, screen UI, keyboard focus',
  'runtime/jsx-construction': 'native JSX, TSX, declarative UI',
  'integrations/react': 'React host, JSX, canvas integration',
  'rendering/native-spatial': 'hybrid rendering, HD-2D, 3D camera, SpatialView, LitMaterial3D, spatial lighting',
  'rendering/character-rigs': 'Spine importer, bones, skeleton, inverse kinematics',
  'rendering/gltf-character': 'glTF importer, GLB, 3D model animation, attachComponentRoot',
  'effects/particles': 'visual effects, VFX, ParticleSystem, particle emitter',
  'effects/lighting': '2D lighting, custom lighting model, LightingRenderer',
  'audio/audio-basics': 'sound effects, SFX, BGM, Music, audio unlock',
  'audio/beat-detection': 'beat detection, music analysis, audio reactive visuals, BPM',
  'recipes/gameplay-collision': 'hitbox, hurtbox, overlap, collision detection',
  'runtime/prediction': 'multiplayer networking, client prediction, reconciliation, MemoryConnection',
  'pathfinding/navigation-agents': 'route planning, NavigationDomain, RouteQuery',
  'debugging/authoring-extensions': 'plugin, extension, renderer registration, custom asset type',
  'debugging/custom-renderers': 'render pass, RenderPipeline.addPass, RendererBinding',
  'shipping/deployment': 'publish, host, Vite, bundle, production build',
};
