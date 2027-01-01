import type { CollectionEntry } from 'astro:content';

import { stripInlineMarkdown } from './api-prose';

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
  'react',
] as const;

export type ApiSubsystem = (typeof API_SUBSYSTEM_ORDER)[number];

export const API_SUBSYSTEM_META: Record<ApiSubsystem, { label: string; description: string }> = {
  react: { label: 'React', description: 'Mount an ExoJS canvas and connect scenes and signals to React with @codexo/exojs-react.' },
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
    description: 'Build emitters, choose distributions and combine particle modules. Import these types from @codexo/exojs/vfx.',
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
    description: 'Define an Extension, register renderer and serializer bindings, and release resources when the extension is removed.',
  },
  tilemap: {
    label: 'Tilemap (Core subpath)',
    description: 'The @codexo/exojs/tilemap subpath: generic tilemap runtime, chunks, layers, and views.',
  },
  tiled: {
    label: 'Tiled',
    description: 'Load Tiled JSON (.tmj) and XML (.tmx) maps through the built-in Tiled importer.',
  },
  physics: {
    label: 'Physics (Core subpaths)',
    description:
      'Use @codexo/exojs/physics/2d for 2D bodies, joints and CCD. The separate @codexo/exojs/physics/3d entry provides rigid bodies, primitive collisions, sensors and spatial queries.',
  },
  aseprite: {
    label: 'Aseprite (Core subpath)',
    description: 'The @codexo/exojs/aseprite subpath: load Aseprite sprite sheets and their frame/tag animation data.',
  },
  ldtk: {
    label: 'LDtk (Core subpath)',
    description: 'The @codexo/exojs/ldtk subpath: load LDtk levels and layers through the loader.',
  },
  'tilemap-physics': {
    label: 'Tilemap physics (Core subpath)',
    description: 'The @codexo/exojs/tilemap/physics subpath: static physics colliders built and streamed from tilemap collision geometry.',
  },
  lighting: {
    label: 'Lighting (Core subpath)',
    description:
      'Use @codexo/exojs/lighting/2d for 2D lighting and @codexo/exojs/lighting/3d for spatial lights. Clustering and screen-space lighting live in @codexo/exojs/rendering/3d.',
  },
  pathfinding: {
    label: 'Pathfinding (Core subpath)',
    description: 'Use @codexo/exojs/navigation for weighted grids, waypoint graphs, navigation meshes and agents.',
  },
  vfx: {
    label: 'Visual effects (Core subpath)',
    description: 'The optional @codexo/exojs/vfx subpath: GPU fields, fluid simulation, shared distortion and procedural effect rendering.',
  },
  spatial: {
    label: 'Native spatial rendering (Core subpath)',
    description:
      'Use @codexo/exojs/rendering/3d for scene nodes, cameras, geometry and instancing, /math for vectors and transforms, and /lighting/3d for lights.',
  },
  skeleton: {
    label: 'Skeleton (Core subpath)',
    description:
      'The @codexo/exojs/skeleton subpath: native skeletal and cutout rigs, bone sockets, IK and chain constraints, and weighted meshes.',
  },
  'skeleton-spine': {
    label: 'Spine import (Core subpath)',
    description: 'The @codexo/exojs/spine subpath: convert Spine JSON skeletons and atlases into native skeleton rigs.',
  },
};

export const FEATURED_SYMBOLS = ['application', 'scene', 'sprite', 'texture'] as const;

export const compactDescription = (value: string, maxLength = 140): string => {
  const normalized = stripInlineMarkdown(value).replace(/\s+/g, ' ').trim();

  if (normalized.length <= maxLength) {
    return normalized;
  }

  return `${normalized.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
};

export const toApiHref = (baseUrl: string, symbol: string): string => `${baseUrl}api/${symbol}/`;

export { apiImportExample } from './api-import';
