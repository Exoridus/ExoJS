import { describe, expect, it } from 'vitest';

import { planCi } from '../../scripts/ci/lanes.ts';
import { CHECKED_README_PATHS, effectiveLanes, selectAreas } from '../../scripts/ci/select-lanes.ts';

// Deterministic coverage for the CI path-to-lane policy. The logic under test is
// scripts/ci/select-lanes.ts - the SAME module the "Detect changes" job in
// .github/workflows/ci.yml runs - so these assertions exercise the real
// lane-selection decision, not a copy of it.

/** Areas + concrete lanes for a set of changed files. */
const decide = (...files: readonly string[]) => {
  const areas = selectAreas(files);

  return { areas, lanes: effectiveLanes(areas) };
};

describe('CI lane selection — engine/site areas', () => {
  it.each(['.github/actions/setup/action.yml', '.nvmrc', '.npmrc', 'unknown/tool.ts', 'packages/new-runtime/src/index.ts'])(
    'keeps every obligation when shared or unknown input changes: %s',
    file => {
      expect(Object.values(decide(file).areas).every(Boolean)).toBe(true);
    },
  );

  it('requires both Firefox WebGL2 projects in independent jobs on an engine PR', () => {
    const plan = planCi({
      eventName: 'pull_request',
      changedFiles: ['src/rendering/webgl2/WebGl2Backend.ts'],
      refName: 'next',
    });
    const firefox = plan.test.filter(lane => lane.browser === 'firefox');

    expect(firefox.map(lane => [lane.id, lane.affectedProjects, lane.junit])).toEqual([
      ['firefox', ['browser-webgl-firefox'], true],
      ['firefox-workloads', ['browser-webgl-firefox-workloads'], true],
    ]);
    expect(firefox[1]!.run).toContain('--requires webgl2 --timeout 8');
    expect(firefox[1]!.run).not.toContain('--policy informational');
  });

  it('VFX fields and shaders require native backend and package qualification', () => {
    for (const file of ['packages/exojs-vfx/src/GpuField.ts', 'packages/exojs-vfx/src/shaders/field.frag']) {
      const { areas, lanes } = decide(file);
      expect(areas.engine).toBe(true);
      expect(lanes.unit).toBe(true);
      expect(lanes.packageVerify).toBe(true);
      expect(lanes.browserWebgl2).toBe(true);
      expect(lanes.browserWebgpu).toBe(true);
      expect(lanes.browserFirefox).toBe(true);
    }
  });

  it('tilemap SOURCE change runs every engine lane (unit, coverage, package-verify, all browsers) and site', () => {
    const { areas, lanes } = decide('packages/exojs-tilemap/src/TileMap.ts');
    expect(areas).toMatchObject({ engine: true, site: true, audioFx: false, tilemapWorker: true });
    expect(lanes.browserAudio).toBe(false);
    expect(lanes.unit).toBe(true);
    expect(lanes.coverage).toBe(true);
    expect(lanes.packageVerify).toBe(true);
    expect(lanes.browserWebgl2).toBe(true);
    expect(lanes.browserWebgpu).toBe(true);
    expect(lanes.browserFirefox).toBe(true);
    expect(lanes.typecheck).toBe(true);
    expect(lanes.lint).toBe(true);
    expect(lanes.siteBuild).toBe(true);
  });

  it('tilemap TEST-only change still runs unit + engine lanes', () => {
    const { areas, lanes } = decide('packages/exojs-tilemap/test/view.test.ts');
    expect(areas.engine).toBe(true);
    expect(lanes.unit).toBe(true);
    expect(lanes.coverage).toBe(true);
    expect(lanes.packageVerify).toBe(true);
    expect(lanes.browserWebgl2).toBe(true);
  });

  it('tiled SOURCE change runs engine + package validation + browser lanes', () => {
    const { areas, lanes } = decide('packages/exojs-tiled/src/TiledMap.ts');
    expect(areas).toMatchObject({ engine: true, site: true, audioFx: false, tilemapWorker: false });
    expect(lanes.unit).toBe(true);
    expect(lanes.packageVerify).toBe(true);
    expect(lanes.browserWebgl2).toBe(true);
    expect(lanes.browserWebgpu).toBe(true);
    expect(lanes.browserFirefox).toBe(true);
  });

  it('physics SOURCE change runs every engine lane and site', () => {
    const { areas, lanes } = decide('packages/exojs-physics/src/PhysicsWorld.ts');
    expect(areas).toMatchObject({ engine: true, site: true, audioFx: false, tilemapWorker: false });
    expect(lanes.unit).toBe(true);
    expect(lanes.coverage).toBe(true);
    expect(lanes.packageVerify).toBe(true);
    expect(lanes.browserWebgl2).toBe(true);
    expect(lanes.browserWebgpu).toBe(true);
    expect(lanes.browserFirefox).toBe(true);
  });

  it('tiled FIXTURE change runs unit + package validation', () => {
    const { areas, lanes } = decide('packages/exojs-tiled/test/fixtures/orthogonal-rich.tmj');
    expect(areas.engine).toBe(true);
    expect(lanes.unit).toBe(true);
    expect(lanes.packageVerify).toBe(true);
  });

  it('package README-only change is docs/site, NOT engine (no unit/coverage/package-verify/browser)', () => {
    const { areas, lanes } = decide('packages/exojs-tilemap/README.md');
    expect(areas).toMatchObject({ engine: false, site: true, audioFx: false, tilemapWorker: false });
    expect(lanes.unit).toBe(false);
    expect(lanes.coverage).toBe(false);
    expect(lanes.packageVerify).toBe(false);
    expect(lanes.browserWebgl2).toBe(false);
    expect(lanes.browserWebgpu).toBe(false);
    expect(lanes.browserFirefox).toBe(false);
    expect(lanes.siteBuild).toBe(true);
    // typecheck + lint are ungated, so they still run on every PR.
    expect(lanes.typecheck).toBe(true);
    expect(lanes.lint).toBe(true);
  });

  it('package LICENSE / CHANGELOG changes are docs/site, NOT engine', () => {
    expect(selectAreas(['packages/exojs-tiled/LICENSE'])).toMatchObject({
      engine: false,
      site: true,
      audioFx: false,
      tilemapWorker: false,
    });
    expect(selectAreas(['packages/exojs-particles/CHANGELOG.md'])).toMatchObject({
      engine: false,
      site: true,
      audioFx: false,
      tilemapWorker: false,
    });
  });

  it('the ROOT changelog gates the engine lane (release version-coherence tests read it)', () => {
    expect(selectAreas(['CHANGELOG.md']).engine).toBe(true);
  });

  it('core engine SOURCE change keeps existing behavior (engine lanes, no site)', () => {
    const { areas, lanes } = decide('src/rendering/Drawable.ts');
    expect(areas).toMatchObject({ engine: true, site: false, audioFx: false, tilemapWorker: false });
    expect(lanes.browserAudio).toBe(false);
    expect(lanes.unit).toBe(true);
    expect(lanes.browserWebgl2).toBe(true);
    expect(lanes.packageVerify).toBe(true);
    expect(lanes.siteBuild).toBe(false);
  });

  it.each(['build-api', 'api-cache', 'sort-union-members'])('runs guide consumers when %s changes', script => {
    const { lanes } = decide(`site/scripts/${script}.ts`);
    expect(lanes.unit).toBe(true);
    expect(lanes.siteBuild).toBe(true);
  });

  it('site-only change runs site build but NOT engine/browser/package lanes', () => {
    const { areas, lanes } = decide('site/src/pages/index.astro');
    expect(areas).toMatchObject({ engine: false, site: true, audioFx: false, tilemapWorker: false });
    expect(lanes.unit).toBe(false);
    expect(lanes.browserWebgl2).toBe(false);
    expect(lanes.browserWebgpu).toBe(false);
    expect(lanes.packageVerify).toBe(false);
    expect(lanes.siteBuild).toBe(true);
  });

  it('workflow change triggers broad validation (engine + site)', () => {
    expect(selectAreas(['.github/workflows/ci.yml'])).toMatchObject({ engine: true, site: true, audioFx: true, tilemapWorker: true });
    expect(selectAreas(['.github/workflows/ci.yml'])).toMatchObject({ engine: true, site: true, audioFx: true, tilemapWorker: true });
  });

  it('lockfile / workspace-topology change triggers broad validation (engine + site)', () => {
    const lock = decide('pnpm-lock.yaml');
    expect(lock.areas).toMatchObject({ engine: true, site: true, audioFx: true, tilemapWorker: true });
    expect(lock.lanes.unit).toBe(true);
    expect(lock.lanes.packageVerify).toBe(true);
    expect(lock.lanes.siteBuild).toBe(true);
    expect(lock.lanes.browserAudio).toBe(true);
    expect(lock.lanes.browserTilemapWorker).toBe(true);
    expect(selectAreas(['pnpm-workspace.yaml'])).toMatchObject({ engine: true, site: true, audioFx: true, tilemapWorker: true });
  });

  it('shared exojs-config package source change triggers engine lanes (affects every build/test)', () => {
    const { areas } = decide('packages/exojs-config/vitest/index.ts');
    expect(areas.engine).toBe(true);
  });

  it('create-exo-app change does NOT trigger engine lanes (no engine/browser impact)', () => {
    const { areas, lanes } = decide('packages/create-exo-app/src/index.ts');
    expect(areas.engine).toBe(false);
    expect(lanes.unit).toBe(false);
    expect(lanes.browserWebgpu).toBe(false);
    expect(lanes.packageVerify).toBe(false);
    // It still counts as a packages/** change for the docs/site lane.
    expect(areas.site).toBe(true);
  });

  it('directional dependency (tilemap → tiled) needs no per-package routing: the unit lane runs ALL projects', () => {
    // A tilemap-only change validates the dependent tiled package transitively
    // because the unit lane runs every jsdom project, and triggers the browser
    // lanes (the root tilemap browser tests import both package sources).
    const { lanes } = decide('packages/exojs-tilemap/src/TileMapView.ts');
    expect(lanes.unit).toBe(true);
    expect(lanes.browserWebgl2).toBe(true);
    expect(lanes.packageVerify).toBe(true);
  });

  it('negative: a root docs-only change selects no engine and no site lanes', () => {
    const { areas, lanes } = decide('README.md');
    expect(areas).toMatchObject({ engine: false, site: false, audioFx: false, tilemapWorker: false });
    expect(lanes.browserAudio).toBe(false);
    // The unit lane runs only for the README-example suite (see the site-data block).
    expect(lanes.coverage).toBe(false);
    expect(lanes.browserWebgpu).toBe(false);
    expect(lanes.packageVerify).toBe(false);
    expect(lanes.siteBuild).toBe(false);
    // Only the ungated lanes remain.
    expect(lanes.typecheck).toBe(true);
    expect(lanes.lint).toBe(true);
  });

  it('treats the site manifest and the dist build tooling as site changes', () => {
    for (const file of [
      'scripts/pages/compose-site.ts',
      'scripts/build.ts',
      'scripts/build-extension.ts',
      'scripts/check-dist-fresh.ts',
      'scripts/dist-freshness.ts',
    ]) {
      expect(selectAreas([file]).site, `${file}`).toBe(true);
    }

    expect(selectAreas(['scripts/ci/gates.ts']).site).toBe(false);
  });

  it('handles Windows backslash separators and blank/whitespace entries', () => {
    expect(selectAreas(['packages\\exojs-tilemap\\src\\TileMap.ts', '', '   '])).toMatchObject({
      engine: true,
      site: true,
      audioFx: false,
      tilemapWorker: true,
    });
  });
});

describe('CI lane selection — guide content gates the unit lane', () => {
  it('a guide content change runs the unit lane, without pulling in the rest of engine', () => {
    const { areas, lanes } = decide('site/src/content/guide/en/rendering/sprites.mdx');
    expect(areas.guides).toBe(true);
    expect(areas.engine).toBe(false);
    expect(lanes.unit).toBe(true);
    expect(lanes.coverage).toBe(false);
    expect(lanes.packageVerify).toBe(false);
    expect(lanes.browserWebgl2).toBe(false);
  });

  it('a site change outside content does not set the guides area', () => {
    const { areas, lanes } = decide('site/src/pages/index.astro');
    expect(areas.guides).toBe(false);
    expect(lanes.unit).toBe(false);
  });

  it('an engine change still runs unit through the engine area, independent of guides', () => {
    const { areas, lanes } = decide('src/rendering/Drawable.ts');
    expect(areas.guides).toBe(false);
    expect(lanes.unit).toBe(true);
  });
});

describe('CI lane selection — create-exo-app verify lane', () => {
  it('a create-exo-app SOURCE change runs its own verify lane, not the engine lanes', () => {
    const { areas, lanes } = decide('packages/create-exo-app/src/index.ts');
    expect(areas.createExoApp).toBe(true);
    expect(areas.engine).toBe(false);
    expect(lanes.createExoAppVerify).toBe(true);
    expect(lanes.unit).toBe(false);
    expect(lanes.packageVerify).toBe(false);
  });

  it('a create-exo-app template change runs the verify lane', () => {
    expect(decide('packages/create-exo-app/templates/minimal/package.json').lanes.createExoAppVerify).toBe(true);
  });

  it('an unrelated package change does not run the create-exo-app verify lane', () => {
    expect(decide('packages/exojs-tiled/src/TiledMap.ts').lanes.createExoAppVerify).toBe(false);
  });

  it('workflow / lockfile / workspace changes run the create-exo-app verify lane', () => {
    expect(decide('.github/workflows/ci.yml').lanes.createExoAppVerify).toBe(true);
    expect(decide('pnpm-lock.yaml').lanes.createExoAppVerify).toBe(true);
    expect(decide('pnpm-workspace.yaml').lanes.createExoAppVerify).toBe(true);
  });
});

describe('CI lane selection — package-only change must not skip engine lanes', () => {
  // A change touching only files under the two extension packages (tiled,
  // tilemap), with no core engine files. If `engine` stayed false here, the
  // unit, package-verify and all three browser lanes would be SKIPPED while
  // the required check still went green. This locks in the corrected behavior.
  const EXTENSION_PACKAGE_ONLY_FILES = [
    'packages/exojs-tiled/README.md',
    'packages/exojs-tiled/src/TiledMap.ts',
    'packages/exojs-tiled/src/public.ts',
    'packages/exojs-tiled/src/tiledSourceBinding.ts',
    'packages/exojs-tiled/src/tiledOptions.ts',
    'packages/exojs-tiled/src/tiledRuntimeMapBinding.ts',
    'packages/exojs-tiled/test/extension.test.ts',
    'packages/exojs-tiled/test/fixtures/orthogonal-rich.tmj',
    'packages/exojs-tiled/test/fixtures/tileset-b.tsj',
    'packages/exojs-tiled/test/tiledLoadOptions.test.ts',
    'packages/exojs-tiled/test/tiledRuntimeMapBinding.test.ts',
    'packages/exojs-tiled/test/toTileMap.test.ts',
    'packages/exojs-tilemap/README.md',
    'packages/exojs-tilemap/src/TileMapBand.ts',
    'packages/exojs-tilemap/src/chunkGeometry.ts',
    'packages/exojs-tilemap/test/view.test.ts',
  ];

  it('selects every lane that a naive package-only check would wrongly skip', () => {
    const { areas, lanes } = decide(...EXTENSION_PACKAGE_ONLY_FILES);
    expect(areas).toMatchObject({ engine: true, site: true, audioFx: false, tilemapWorker: true });
    // Previously skipped - must now run:
    expect(lanes.unit).toBe(true);
    expect(lanes.coverage).toBe(true);
    expect(lanes.packageVerify).toBe(true);
    expect(lanes.browserWebgl2).toBe(true);
    expect(lanes.browserWebgpu).toBe(true);
    expect(lanes.browserFirefox).toBe(true);
    // Always ran, still run:
    expect(lanes.typecheck).toBe(true);
    expect(lanes.lint).toBe(true);
    expect(lanes.siteBuild).toBe(true);
    // This change touched no audio-fx code - the browser-audio lane stays off.
    expect(lanes.browserAudio).toBe(false);
  });
});

describe('CI lane selection — browser-audio lane', () => {
  it.each(['src/audio/SoundVoice.ts', 'test/audio/sound-rate-accounting.test.ts', 'test/audio/browser/sound-rate.audio.test.ts'])(
    'native audio change %s runs rendered audio qualification',
    file => {
      expect(decide(file).lanes.browserAudio).toBe(true);
    },
  );

  it('audio-fx SOURCE change runs the browser-audio lane (and the engine lanes)', () => {
    const { areas, lanes } = decide('packages/exojs-audio-fx/src/worklets/pitch-shift.worklet.ts');
    expect(areas.audioFx).toBe(true);
    expect(areas.engine).toBe(true); // audio-fx is a runtime package
    expect(lanes.browserAudio).toBe(true);
    expect(lanes.unit).toBe(true);
  });

  it('audio-fx browser-test change runs the browser-audio lane', () => {
    const { lanes } = decide('packages/exojs-audio-fx/test/browser/pitch-shift.audio.test.ts');
    expect(lanes.browserAudio).toBe(true);
  });

  it('audio-fx README-only change does NOT run the browser-audio lane', () => {
    const { areas, lanes } = decide('packages/exojs-audio-fx/README.md');
    expect(areas.audioFx).toBe(false);
    expect(areas.engine).toBe(false);
    expect(lanes.browserAudio).toBe(false);
  });

  it('a non-audio engine change does NOT run the browser-audio lane', () => {
    expect(decide('src/rendering/Drawable.ts').lanes.browserAudio).toBe(false);
    expect(decide('packages/exojs-physics/src/PhysicsWorld.ts').lanes.browserAudio).toBe(false);
  });

  it('vitest config / shared config / workflow changes run the browser-audio lane', () => {
    expect(decide('vitest.config.ts').lanes.browserAudio).toBe(true);
    expect(decide('packages/exojs-config/vitest/index.js').lanes.browserAudio).toBe(true);
    expect(decide('.github/workflows/ci.yml').lanes.browserAudio).toBe(true);
  });
});

describe('CI lane selection — browser-tilemap-worker lane', () => {
  it('tilemap SOURCE change runs the browser-tilemap-worker lane (and the engine lanes)', () => {
    const { areas, lanes } = decide('packages/exojs-tilemap/src/WorkerSampledChunkSource.ts');
    expect(areas.tilemapWorker).toBe(true);
    expect(areas.engine).toBe(true); // tilemap is a runtime package
    expect(lanes.browserTilemapWorker).toBe(true);
    expect(lanes.unit).toBe(true);
  });

  it('tilemap browser-test change runs the browser-tilemap-worker lane', () => {
    const { lanes } = decide('packages/exojs-tilemap/test/browser/WorkerSampledChunkSource.test.ts');
    expect(lanes.browserTilemapWorker).toBe(true);
  });

  it('tilemap README-only change does NOT run the browser-tilemap-worker lane', () => {
    const { areas, lanes } = decide('packages/exojs-tilemap/README.md');
    expect(areas.tilemapWorker).toBe(false);
    expect(lanes.browserTilemapWorker).toBe(false);
  });

  it('a non-tilemap engine change does NOT run the browser-tilemap-worker lane', () => {
    expect(decide('src/rendering/Drawable.ts').lanes.browserTilemapWorker).toBe(false);
    expect(decide('packages/exojs-physics/src/PhysicsWorld.ts').lanes.browserTilemapWorker).toBe(false);
    expect(decide('packages/exojs-audio-fx/src/worklets/pitch-shift.worklet.ts').lanes.browserTilemapWorker).toBe(false);
  });

  it('vitest config / shared config / workflow changes run the browser-tilemap-worker lane', () => {
    expect(decide('vitest.config.ts').lanes.browserTilemapWorker).toBe(true);
    expect(decide('packages/exojs-config/vitest/index.js').lanes.browserTilemapWorker).toBe(true);
    expect(decide('.github/workflows/ci.yml').lanes.browserTilemapWorker).toBe(true);
  });
});

describe('CI lane selection - example-smoke lane', () => {
  it('example SOURCE change runs the example-smoke lane', () => {
    const { areas, lanes } = decide('examples/input/key-rebinding.ts');
    expect(areas.exampleCatalog).toBe(true);
    expect(lanes.exampleSmoke).toBe(true);
    // The lane consumes the site-build artifact, so that lane has to run too.
    expect(areas.site).toBe(true);
    expect(lanes.siteBuild).toBe(true);
    // The catalog is not engine code.
    expect(areas.engine).toBe(false);
    expect(lanes.browserWebgl2).toBe(false);
    // It IS site data: `examples-sync` fails a `.ts` edit whose generated `.js`
    // twin was not regenerated, and that suite runs in the unit lane.
    expect(areas.siteData).toBe(true);
    expect(lanes.unit).toBe(true);
  });

  it('an example source and the catalog manifest run the lane', () => {
    expect(decide('examples/input/key-rebinding.ts').lanes.exampleSmoke).toBe(true);
    expect(decide('examples/examples.json').lanes.exampleSmoke).toBe(true);
  });

  it('the harness, the preview page and the catalog sync script run the lane', () => {
    expect(decide('site/scripts/smoke-examples.ts').lanes.exampleSmoke).toBe(true);
    expect(decide('site/public/preview.html').lanes.exampleSmoke).toBe(true);
    expect(decide('site/scripts/sync-examples-static.ts').lanes.exampleSmoke).toBe(true);
  });

  it('a site change outside the playground does NOT run the lane, but still builds the site', () => {
    const { areas, lanes } = decide('site/src/layouts/Layout.astro');
    expect(areas.exampleCatalog).toBe(false);
    expect(lanes.exampleSmoke).toBe(false);
    expect(lanes.siteBuild).toBe(true);
  });

  // The lane is the only thing in CI that runs an example. Engine and extension
  // code is what an example executes, so a change there has to run it: a green
  // unit and rendering suite does not prove the catalog still draws.
  it('engine and package source changes run the lane', () => {
    expect(decide('src/rendering/Drawable.ts').lanes.exampleSmoke).toBe(true);
    expect(decide('packages/exojs-particles/src/ParticleSystem.ts').lanes.exampleSmoke).toBe(true);
    expect(decide('packages/exojs-tilemap/src/TileMap.ts').lanes.exampleSmoke).toBe(true);
  });

  it('package documentation alone does NOT run the lane', () => {
    expect(decide('packages/exojs-tiled/README.md').lanes.exampleSmoke).toBe(false);
  });

  // The harness drives the real playground route, so the components and pages
  // that render it are part of what it covers.
  it('playground component and page changes run the lane', () => {
    expect(decide('site/src/components/EditorPreview.tsx').lanes.exampleSmoke).toBe(true);
    expect(decide('site/src/pages/en/playground/index.astro').lanes.exampleSmoke).toBe(true);
  });

  it('workflow / lockfile / workspace changes run the lane', () => {
    expect(decide('.github/workflows/ci.yml').lanes.exampleSmoke).toBe(true);
    expect(decide('pnpm-lock.yaml').lanes.exampleSmoke).toBe(true);
    expect(decide('pnpm-workspace.yaml').lanes.exampleSmoke).toBe(true);
  });

  it('negative: a root docs-only change selects no example-smoke lane', () => {
    expect(decide('README.md').lanes.exampleSmoke).toBe(false);
  });
});

describe('CI lane selection - prose outside the documentation folders', () => {
  it('prose under a code prefix selects no code area, whatever depth it sits at', () => {
    for (const file of [
      'scripts/release/RELEASING.md',
      'test/perf/rendering/README.md',
      'packages/exojs-bench/docs/harness.md',
      'packages/exojs-bench/src/rendering/adapters/README.md',
      'packages/create-exo-app/templates/top-down/README.md',
    ]) {
      const { areas, lanes } = decide(file);
      expect(areas).toMatchObject({ engine: false, audioFx: false, tilemapWorker: false, exampleCatalog: false, benchStructural: false });
      expect(lanes.unit).toBe(false);
      expect(lanes.coverage).toBe(false);
      expect(lanes.packageVerify).toBe(false);
      expect(lanes.browserWebgl2).toBe(false);
      expect(lanes.browserWebgpu).toBe(false);
      expect(lanes.browserFirefox).toBe(false);
      expect(lanes.exampleSmoke).toBe(false);
      expect(lanes.benchStructural).toBe(false);
      expect(lanes.createExoAppVerify).toBe(false);
      expect(lanes.releaseDryRun).toBe(false);
    }
  });

  it('package and template prose still runs the site lane, which renders it', () => {
    expect(decide('packages/exojs-bench/docs/harness.md').lanes.siteBuild).toBe(true);
    expect(decide('packages/create-exo-app/templates/top-down/README.md').lanes.siteBuild).toBe(true);
  });

  it('the code beside that prose keeps every lane it had', () => {
    expect(decide('scripts/release/run.ts').lanes.releaseDryRun).toBe(true);
    expect(decide('test/perf/rendering/cull-margin-correctness.test.ts').lanes.unit).toBe(true);
    expect(decide('packages/exojs-bench/src/rendering/adapters/exojs.ts').lanes.benchStructural).toBe(true);
    expect(decide('packages/create-exo-app/templates/top-down/src/main.ts').lanes.createExoAppVerify).toBe(true);
  });

  it.each([
    'packages/exojs-particles/src/ParticleSystem.ts',
    'packages/exojs-particles/src/gpu/ParticleGlState.ts',
    'packages/exojs-particles/package.json',
  ])('a particles-only change runs the structural gate: %s', file => {
    // The `particles-*` archetypes measure the particle package's renderers, so
    // a change confined to it alters the counters `gate:bench:structural` guards.
    // Without this, the WebGL2 particle simulation's move to transform feedback
    // took `particles-lifecycle` from 1/0/1 to 6/12/10 and the gate could not
    // have noticed.
    expect(decide(file).lanes.benchStructural).toBe(true);
  });

  it('prose in the particle package is still prose', () => {
    // The gate follows the code that decides the counters, and the rule that
    // gates code on its own is unchanged.
    expect(decide('packages/exojs-particles/README.md').lanes.benchStructural).toBe(false);
  });

  it('a licence file is prose too', () => {
    expect(decide('packages/exojs-bench/LICENSE').areas.engine).toBe(false);
    expect(decide('LICENSE').areas.engine).toBe(false);
  });

  it('the ROOT changelog stays the one doc file that gates code', () => {
    expect(decide('CHANGELOG.md').areas.engine).toBe(true);
    expect(decide('CHANGELOG.md').lanes.unit).toBe(true);
  });

  it('guide content keeps its own area, because the unit lane reads it', () => {
    const { areas, lanes } = decide('site/src/content/guide/physics/physics-basics.mdx');
    expect(areas).toMatchObject({ guides: true, engine: false, site: true });
    expect(lanes.unit).toBe(true);
    expect(lanes.siteBuild).toBe(true);
  });
});

describe('CI lane selection - bench structural gate', () => {
  it('rendering source runs the gate, because it decides what the counters record', () => {
    expect(decide('src/rendering/sprite/Sprite.ts').lanes.benchStructural).toBe(true);
  });

  it('the harness and its committed baseline run the gate', () => {
    expect(decide('packages/exojs-bench/src/rendering/adapters/exojs.ts').lanes.benchStructural).toBe(true);
    expect(decide('packages/exojs-bench/baselines/structural.json').lanes.benchStructural).toBe(true);
    expect(decide('packages/exojs-bench/package.json').lanes.benchStructural).toBe(true);
  });

  it('a bench TEST-only change runs the gate too, so it never lands unvalidated', () => {
    expect(decide('packages/exojs-bench/test/rendering/archetype-matrix.test.ts').lanes.benchStructural).toBe(true);
  });

  it('engine code that cannot move a draw-call count does NOT run it', () => {
    expect(decide('src/audio/AudioSystem.ts').lanes.benchStructural).toBe(false);
    expect(decide('src/input/InputSystem.ts').lanes.benchStructural).toBe(false);
  });

  it('a docs-only change runs nothing', () => {
    expect(decide('README.md').lanes.benchStructural).toBe(false);
  });

  it('a workflow change revalidates it, since a workflow edit can alter any lane', () => {
    expect(decide('.github/workflows/ci.yml').lanes.benchStructural).toBe(true);
  });
});

describe('CI lane selection — site data gates the unit lane', () => {
  it('a committed bench profile runs the unit lane that validates it', () => {
    const { areas, lanes } = decide('packages/exojs-bench/results/rtx-5070-ti-windows-11-chromium.json');
    expect(areas.siteData).toBe(true);
    expect(areas.engine).toBe(false);
    expect(areas.benchStructural).toBe(false);
    expect(lanes.unit).toBe(true);
    expect(lanes.coverage).toBe(false);
    expect(lanes.packageVerify).toBe(false);
    expect(lanes.browserWebgl2).toBe(false);
  });

  it('a committed bench profile validates and builds the site without booting the example catalog', () => {
    const { areas, lanes } = decide('packages/exojs-bench/results/rtx-5070-ti-windows-11-chromium.json');
    expect(areas.exampleCatalog).toBe(false);
    expect(lanes.exampleSmoke).toBe(false);
    // The site renders the profile, so the build still has to see it.
    expect(lanes.siteBuild).toBe(true);
    expect(lanes.unit).toBe(true);
  });

  it('runtime package code still runs the example catalog', () => {
    expect(decide('packages/exojs-particles/src/ParticleSystem.ts').lanes.exampleSmoke).toBe(true);
    expect(decide('packages/exojs-assets/package.json').lanes.exampleSmoke).toBe(true);
    expect(decide('packages/exojs-bench/src/rendering/adapters/exojs.ts').lanes.exampleSmoke).toBe(true);
  });

  it('a site library change runs the unit lane, without pulling in the rest of engine', () => {
    const { areas, lanes } = decide('site/src/lib/bench-cards.ts');
    expect(areas.siteData).toBe(true);
    expect(areas.engine).toBe(false);
    expect(lanes.unit).toBe(true);
    expect(lanes.browserWebgl2).toBe(false);
  });

  it('an example source change runs the unit lane alongside the smoke', () => {
    const { areas, lanes } = decide('examples/rendering/sprites/basic.ts');
    expect(areas.siteData).toBe(true);
    expect(lanes.unit).toBe(true);
    expect(lanes.exampleSmoke).toBe(true);
  });

  it('a README with checked examples runs the unit lane that typechecks them', () => {
    for (const file of CHECKED_README_PATHS) {
      const { areas, lanes } = decide(file);
      expect({ file, siteData: areas.siteData, engine: areas.engine, ...lanes }).toMatchObject({
        file,
        siteData: true,
        engine: false,
        unit: true,
        coverage: false,
        packageVerify: false,
        browserWebgl2: false,
      });
    }

    expect(decide('packages/exojs-tilemap/README.md').lanes.unit).toBe(false);
  });

  it('a top-down or platformer template change runs the unit lane that plays the starter, alongside its own verify lane', () => {
    for (const file of [
      'packages/create-exo-app/templates/top-down/src/actor.ts',
      'packages/create-exo-app/templates/top-down/public/assets/town-square.tmj',
      'packages/create-exo-app/templates/platformer/src/objects/Player.ts',
    ]) {
      const { areas, lanes } = decide(file);
      expect({ file, siteData: areas.siteData, engine: areas.engine, unit: lanes.unit, verify: lanes.createExoAppVerify }).toEqual({
        file,
        siteData: true,
        engine: false,
        unit: true,
        verify: true,
      });
    }

    expect(decide('packages/create-exo-app/templates/minimal/src/main.ts').lanes.unit).toBe(false);
  });

  it("the top-down starter's authored map runs the WebGL2 lane that renders it, and nothing else of engine", () => {
    for (const file of [
      'packages/create-exo-app/templates/top-down/public/assets/town-square.tmj',
      'packages/create-exo-app/templates/top-down/public/assets/map-pack.png',
    ]) {
      const { areas, lanes } = decide(file);
      expect({
        file,
        engine: areas.engine,
        webgl2: lanes.browserWebgl2,
        webgpu: lanes.browserWebgpu,
        firefox: lanes.browserFirefox,
        coverage: lanes.coverage,
        packageVerify: lanes.packageVerify,
        unit: lanes.unit,
      }).toEqual({ file, engine: false, webgl2: true, webgpu: false, firefox: false, coverage: false, packageVerify: false, unit: true });
    }
  });

  it('template code and other templates stay out of the WebGL2 lane', () => {
    expect(decide('packages/create-exo-app/templates/top-down/src/scenes/TopDownScene.ts').lanes).toMatchObject({
      unit: true,
      browserWebgl2: false,
    });
    expect(decide('packages/create-exo-app/templates/platformer/public/assets/platformer-tiles.png').lanes).toMatchObject({
      unit: true,
      browserWebgl2: false,
      createExoAppVerify: true,
    });
    expect(decide('packages/create-exo-app/templates/minimal/src/scenes/MainScene.ts').lanes).toMatchObject({
      unit: false,
      browserWebgl2: false,
      createExoAppVerify: true,
    });
    expect(decide('packages/create-exo-app/templates/top-down/README.md').lanes).toMatchObject({
      unit: false,
      browserWebgl2: false,
      createExoAppVerify: false,
    });
  });

  it('site pages and components stay out of the area: no suite reads them', () => {
    const { areas, lanes } = decide('site/src/pages/index.astro', 'site/src/components/Nav.astro');
    expect(areas.siteData).toBe(false);
    expect(lanes.unit).toBe(false);
    expect(lanes.siteBuild).toBe(true);
  });

  it('a bench package README stays prose: no unit lane', () => {
    const { areas, lanes } = decide('packages/exojs-bench/README.md');
    expect(areas.siteData).toBe(false);
    expect(lanes.unit).toBe(false);
  });
});
