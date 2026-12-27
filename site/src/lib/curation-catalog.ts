import curation from '../../../docs/curation/catalog.json';
import { resolveExampleAlias } from './example-aliases';
import { getAllExamples, getRunnableExamples } from './examples-catalog';
import { buildPlaygroundNavModel } from './playground-nav';
import type { Example, ExamplesMap } from './types';

export const CURATED_SECTIONS = [
  { key: 'A', slug: 'start-here', title: 'First steps', order: 1 },
  { key: 'B', slug: 'sprites-cameras', title: 'Scene and camera', order: 2 },
  { key: 'C', slug: 'input-ui', title: 'Input and UI', order: 3 },
  { key: 'D', slug: 'animation-game-feel', title: 'Animation', order: 4 },
  { key: 'E', slug: 'graphics-text', title: 'Graphics and text', order: 5 },
  { key: 'F', slug: 'effects-rendering', title: 'Effects and media', order: 6 },
  { key: 'G', slug: 'lights-particles', title: 'Light and particles', order: 7 },
  { key: 'H', slug: 'audio', title: 'Audio', order: 8 },
  { key: 'I', slug: 'worlds-navigation', title: 'Tilemaps and navigation', order: 9 },
  { key: 'J', slug: 'physics-collision', title: 'Physics', order: 10 },
] as const;

const sourcePath = (source: string): string => source.replace(/^examples\//, '').replace(/\.ts$/, '.js');

// The gallery opens with what the engine can do and a visitor can play with, and no two neighbours show the same thing.
// The leading entries are the featured ones of the catalog; the others follow because they say something at a glance.
export const PLAYGROUND_LEADING_PATHS = [
  'spatial/tide-runner.js',
  'vfx/arcane-portal.js',
  'pathfinding/tilemap-navigation.js',
  'spatial/ragdoll-lab.js',
  'audio-fx/musical-light-garden.js',
  'vfx/fluid-playground.js',
  'spatial/meridian.js',
  'tweens-animation/mech-titan.js',
  'physics/materials-playground.js',
  'spatial/adaptive-geometry.js',
  'application-scenes/picture-in-picture.js',
  'physics/sprite-follows-body.js',
  'spatial/hd2d-adventure.js',
  'geometry-graphics/graphics-quality-lab.js',
  'spatial/wind-shrine.js',
  'audio-fx/sample-instruments.js',
  'showcase/boss-intro-cinematic.js',
  'filters/custom-fragment-shader.js',
  'spatial/sunbreak.js',
  'tweens-animation/mech-serpent.js',
  'particles/fireworks-evolution.js',
  'geometry-graphics/circles-curves-strokes.js',
  'audio-fx/musical-timeline-studio.js',
  'application-scenes/transition-gallery.js',
  'lighting/many-lights.js',
  'tilemap/hexagonal-grid.js',
  'tweens-animation/mesh-shapes.js',
  'spatial/dynamic-interior-lighting.js',
  'filters/crt-scanlines.js',
  'particles/bonfire.js',
] as const;

/** Small, quick to load and short to read: a better first edit than the scene that leads the gallery. */
const PLAYGROUND_DEFAULT_PATH = 'physics/sprite-follows-body.js';

/** Every example once: the leading ones, then the rest in catalog order, which starts with the first steps. */
export const orderGalleryExamples = (examples: readonly Example[]): Example[] => {
  const byPath = new Map(examples.map(example => [example.path, example]));
  const leading = PLAYGROUND_LEADING_PATHS.flatMap(path => byPath.get(path) ?? []);

  return [...new Set([...leading, ...examples])];
};

export const getPlaygroundDefault = (examples: readonly Example[]): Example | null =>
  examples.find(example => example.path === PLAYGROUND_DEFAULT_PATH) ?? orderGalleryExamples(examples)[0] ?? null;

export const getCuratedExamples = () => {
  const entries = new Map(getRunnableExamples().map(entry => [entry.path, entry]));

  return curation.targets.map(target => {
    const path = sourcePath(target.source);
    const entry = entries.get(path);
    const section = CURATED_SECTIONS.find(candidate => candidate.key === target.section);

    if (!entry || !section) {
      throw new Error(`Missing curated source or section: ${target.id}`);
    }

    return { ...entry, ...target, path, chapter: section.slug, section: section.slug };
  });
};

export const getPlaygroundNavigation = (): ExamplesMap => {
  const entries = getAllExamples()
    .filter(entry => resolveExampleAlias(entry.path) === entry.path)
    .map(entry => ({ ...entry, backend: entry.backend as Example['backend'], section: entry.chapter }));

  return new Map(buildPlaygroundNavModel(entries).map(category => [category.title, category.examples]));
};
