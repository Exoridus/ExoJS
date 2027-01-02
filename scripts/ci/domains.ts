/** Dependency-free ownership for the pre-install planner, local checks and test projects. */
interface Domain {
  readonly sources: readonly string[];
  readonly entries: readonly string[];
  readonly test: string;
  readonly project: string;
  readonly graphics?: boolean;
  readonly allocation?: boolean;
  readonly physicsPerf?: boolean;
  readonly bench?: boolean;
  readonly browser?: 'audio' | 'tilemap';
}

const domain = (id: string, sources: string[], entries: string[], checks: Partial<Domain> = {}): Domain => ({
  sources,
  entries,
  test: `test/domains/${id}/`,
  project: `exojs-${id}`,
  ...checks,
});

export const DOMAINS = {
  'audio-fx': domain(
    'audio-fx',
    ['src/audio/dsp/', 'src/audio/music/', 'src/audio/formats/', 'src/audio/finite.ts'],
    ['audio/dsp', 'audio/music'],
    { browser: 'audio' },
  ),
  lighting: domain('lighting', ['src/lighting/2d/'], ['lighting/2d'], { graphics: true }),
  particles: domain('particles', ['src/vfx/particles/'], [], { graphics: true, bench: true }),
  pathfinding: domain('pathfinding', ['src/navigation/'], ['navigation'], { allocation: true }),
  physics: domain('physics', ['src/physics/', 'src/debug/physics/'], ['physics', 'physics/2d', 'physics/3d', 'debug/physics'], {
    physicsPerf: true,
  }),
  skeleton: domain('skeleton', ['src/skeleton/', 'src/importers/spine/'], ['skeleton', 'skeleton/3d', 'spine'], { allocation: true }),
  spatial: domain(
    'spatial',
    ['src/rendering/3d/', 'src/lighting/3d/', 'src/animation/3d/', 'src/importers/gltf/', 'src/importers/fbx/'],
    ['rendering/3d', 'lighting/3d', 'gltf', 'gltf/formats', 'fbx', 'fbx/formats'],
    { graphics: true },
  ),
  tilemap: domain('tilemap', ['src/tilemap/'], ['tilemap'], { graphics: true, browser: 'tilemap' }),
  'tilemap-physics': domain('tilemap-physics', ['src/tilemap/physics/'], ['tilemap/physics']),
  vfx: domain('vfx', ['src/vfx/'], ['vfx', 'vfx/3d', 'vfx/lighting'], { graphics: true }),
  aseprite: domain('aseprite', ['src/importers/aseprite/'], ['aseprite', 'aseprite/formats']),
  ldtk: domain('ldtk', ['src/importers/ldtk/'], ['ldtk', 'ldtk/formats']),
  tiled: domain('tiled', ['src/importers/tiled/'], ['tiled', 'tiled/xml', 'tiled/formats'], { graphics: true }),
};

export type DomainId = keyof typeof DOMAINS;

// Child domains own their own checks. Match tilemap/physics before tilemap and particles before vfx.
const roots = (Object.keys(DOMAINS) as DomainId[])
  .flatMap(id => [...DOMAINS[id].sources, DOMAINS[id].test].map(prefix => ({ id, prefix })))
  .sort((a, b) => b.prefix.length - a.prefix.length);

export const domainFor = (file: string): DomainId | undefined =>
  roots.find(({ prefix }) => (prefix.endsWith('/') ? file.startsWith(prefix) : file === prefix))?.id;

export const unknownDomain = (file: string): boolean =>
  (file.startsWith('test/domains/') || file.startsWith('src/importers/')) && !domainFor(file);
