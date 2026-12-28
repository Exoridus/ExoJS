import type { CollectionEntry } from 'astro:content';

export type ApiEntry = CollectionEntry<'api'>;

export const API_SUBSYSTEM_ORDER = [
  'core',
  'rendering',
  'ui',
  'input',
  'network',
  'platform',
  'audio',
  'animation',
  'assets',
  'math',
  'extensions',
  'debug',
  'particles',
  'tilemap',
  'tiled',
  'physics',
  'tilemap-physics',
  'lighting',
  'pathfinding',
  'vfx',
  'spatial',
  'skeleton',
  'skeleton-spine',
  'aseprite',
  'ldtk',
] as const;

export type ApiSubsystem = (typeof API_SUBSYSTEM_ORDER)[number];

export const API_SUBSYSTEM_META: Record<ApiSubsystem, { label: string; description: string }> = {
  core: {
    label: 'Core',
    description: 'Application lifecycle, scenes, and runtime coordination.',
  },
  rendering: {
    label: 'Drawing / Rendering',
    description: 'Drawables, renderer backends, views, and filter systems.',
  },
  ui: {
    label: 'UI',
    description: 'Widgets, layout, and interface primitives.',
  },
  platform: { label: 'Platform', description: 'Browser and offscreen adapters, surfaces and host services.' },
  network: {
    label: 'Networking',
    description: 'Connections, authoritative simulation, snapshots and local prediction.',
  },
  input: {
    label: 'Input',
    description: 'Keyboard, pointer, touch, and gamepad abstractions.',
  },
  audio: {
    label: 'Audio',
    description: 'Playback, analysis, spatialization, and effect chains.',
  },
  particles: {
    label: 'Particles (Core subpath)',
    description: 'The @codexo/exojs/vfx subpath: particle systems, modules, distributions, and GPU-backed simulation.',
  },
  animation: {
    label: 'Animation',
    description: 'Tweens, timing helpers, and motion utilities.',
  },
  assets: {
    label: 'Assets',
    description: 'Loader, manifests, asset factories, and caching strategies.',
  },
  math: {
    label: 'Math',
    description: 'Vectors, bounds, geometry, and collision primitives.',
  },
  debug: {
    label: 'Debug / Tooling',
    description: 'Debug layers, overlays, and inspection helpers.',
  },
  extensions: {
    label: 'Extensions',
    description: 'The extension system: renderer/asset/serializer bindings and the extension registry.',
  },
  tilemap: {
    label: 'Tilemap (Core subpath)',
    description: 'The @codexo/exojs/tilemap subpath: generic tilemap runtime, chunks, layers, and views.',
  },
  tiled: {
    label: 'Tiled (official extension)',
    description: 'The @codexo/exojs-tiled package: load Tiled (.tmj or .tmx) tilemaps through the loader.',
  },
  physics: {
    label: 'Physics (Core subpaths)',
    description:
      'Use @codexo/exojs/physics/2d for 2D bodies, joints and CCD. The separate @codexo/exojs/physics/3d entry provides rigid bodies, primitive collisions, sensors and spatial queries.',
  },
  aseprite: {
    label: 'Aseprite (official extension)',
    description: 'The @codexo/exojs-aseprite package: load Aseprite sprite sheets and their frame/tag animation data.',
  },
  ldtk: {
    label: 'LDtk (official extension)',
    description: 'The @codexo/exojs-ldtk package: load LDtk levels and layers through the loader.',
  },
  'tilemap-physics': {
    label: 'Tilemap physics (Core subpath)',
    description: 'The @codexo/exojs/tilemap/physics subpath: static physics colliders built and streamed from tilemap collision geometry.',
  },
  lighting: {
    label: 'Lighting (Core subpath)',
    description:
      'Use @codexo/exojs/lighting/2d for 2D lighting and @codexo/exojs/lighting/3d for spatial lights, clustering and screen-space lighting.',
  },
  pathfinding: {
    label: 'Pathfinding (Core subpath)',
    description:
      'Use @codexo/exojs/navigation/2d for weighted grids and waypoint graphs and @codexo/exojs/navigation/3d for navigation meshes and agents.',
  },
  vfx: {
    label: 'Visual effects (Core subpath)',
    description: 'The optional @codexo/exojs/vfx subpath: GPU fields, fluid simulation, shared distortion and procedural effect rendering.',
  },
  spatial: {
    label: 'Native spatial rendering (Core subpath)',
    description:
      'Use @codexo/exojs/spatial for scene nodes, cameras, geometry and instancing, /math for vectors and transforms, and /lighting/3d for lights.',
  },
  skeleton: {
    label: 'Skeleton (Core subpath)',
    description:
      'The @codexo/exojs/skeleton subpath: native skeletal and cutout rigs, bone sockets, IK and chain constraints, and weighted meshes.',
  },
  'skeleton-spine': {
    label: 'Spine import (Core subpath)',
    description: 'The @codexo/exojs/skeleton/spine subpath: convert Spine JSON skeletons and atlases into native skeleton rigs.',
  },
};

export const FEATURED_SYMBOLS = ['application', 'scene', 'sprite', 'texture'] as const;

export const compactDescription = (value: string, maxLength = 140): string => {
  const normalized = value.replace(/\s+/g, ' ').trim();

  if (normalized.length <= maxLength) {
    return normalized;
  }

  return `${normalized.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
};

export const toApiHref = (baseUrl: string, symbol: string): string => `${baseUrl}api/${symbol}/`;

/** Keep type-only examples usable with verbatimModuleSyntax, including archived records. */
export const apiImportExample = (line: string, kind?: string): string =>
  kind === 'type' || kind === 'interface' ? line.replace(/^import \{/u, 'import type {') : line;
