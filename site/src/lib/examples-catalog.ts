import examplesCatalog from '../../../examples/examples.json';
import { PRESERVED_EXAMPLES } from './preserved-examples';

export type Capability =
  | 'webgl2'
  | 'webgpu'
  | 'pointer'
  | 'keyboard'
  | 'gamepad'
  | 'touch'
  | 'audio'
  | 'fullscreen'
  | 'vibration'
  | 'offscreenCanvas'
  | 'webWorkers';

export type ExampleLevel = 'intro' | 'intermediate' | 'advanced';

export interface CatalogEntry {
  slug: string;
  path: string;
  title: string;
  description: string;
  backend: string;
  language?: string;
  capabilities?: Array<Capability>;
  tags?: Array<string>;
  featured?: boolean;
  showcase?: {
    order: number;
    motif: 'particles' | 'chroma' | 'fft' | 'frames' | 'easing' | 'camera' | 'lights';
    hero?: boolean;
  };
  level?: ExampleLevel;
}

export type ExamplesCatalog = Record<string, Array<CatalogEntry>>;

export const EXAMPLES_CATALOG = examplesCatalog as ExamplesCatalog;

export const getExamplesForChapter = (chapterSlug: string): Array<CatalogEntry> =>
  getRunnableExamples().filter(entry => entry.path.startsWith(`${chapterSlug}/`));

export const getAllExamples = (): Array<CatalogEntry & { chapter: string }> =>
  Object.entries(EXAMPLES_CATALOG).flatMap(([chapter, entries]) => entries.map(entry => ({ ...entry, chapter })));

export const getRunnableExamples = (): Array<CatalogEntry & { chapter: string }> => [...getAllExamples(), ...PRESERVED_EXAMPLES];
