// @vitest-environment node
import { PHYSICS_ARCHETYPES } from '../src/physics/archetypes';
import { PHYSICS_ARMS } from '../src/physics/arms';
import { ARCHETYPES } from '../src/rendering/archetypes';
import { WORKLOAD_CATALOG } from '../src/unified/catalog';
import { parseBenchmarkOptions } from '../src/unified/options';
import { buildAcquisitionPlan, completePlan, requiredPlan, unionPlans } from '../src/unified/plan';

const plan = (...args: string[]) => buildAcquisitionPlan(parseBenchmarkOptions(args).settings);

describe('unified acquisition planning', () => {
  test('bounds the regular campaign and gives every implemented scenario a cell', () => {
    const regular = plan();
    expect(regular.summary).toMatchObject({
      cells: 226,
      uniqueWorkloads: 226,
      independentRepetitions: 1,
      acquisitionBatches: 2,
      renderingFrames: 74490,
      physicsSteps: 18300,
    });
    expect(new Set(regular.cells.map(cell => cell.scenario))).toEqual(
      new Set([...ARCHETYPES, ...PHYSICS_ARCHETYPES].map(scenario => scenario.id)),
    );
    expect(regular.cells.every(cell => cell.spec.rawSamples)).toBe(true);
  });

  test('preserves every existing rendering and physics load ladder', () => {
    for (const archetype of ARCHETYPES) {
      expect(WORKLOAD_CATALOG.find(workload => workload.id === archetype.id)?.loads).toEqual(
        expect.arrayContaining([...archetype.nodeCounts]),
      );
    }

    for (const archetype of PHYSICS_ARCHETYPES) {
      expect(WORKLOAD_CATALOG.find(workload => workload.id === archetype.id)?.loads).toEqual(archetype.bodyCounts);
    }
  });

  test('deduplicates equivalent requests across analytical consumers without collapsing repetitions', () => {
    const overview = plan('--domain=rendering', '--scenario=static-heavy', '--engine=exojs', '--config=current', '--runs=3');
    const comparison = plan('--domain=rendering', '--scenario=static-heavy', '--engine=exojs,pixi', '--config=current,default', '--runs=3');
    expect(overview.cells).toHaveLength(6);
    expect(comparison.cells).toHaveLength(12);
    expect(unionPlans([overview, comparison])).toHaveLength(12);
    expect(unionPlans([overview, overview])).toHaveLength(6);
    expect(new Set(overview.cells.map(cell => cell.repetition))).toEqual(new Set([0, 1, 2]));
  });

  test('never deduplicates incompatible sampling, instrumentation, runtime or capture', () => {
    const base = ['--smoke', '--domain=rendering', '--scenario=static-heavy'];
    const original = plan(...base);

    for (const args of [
      ['--frames=6'],
      ['--warmup-frames=3'],
      ['--instrumentation=gpu'],
      ['--runtime=source'],
      ['--browser=webkit'],
      ['--capture'],
    ]) {
      const changed = plan(...base, ...args);
      expect(unionPlans([original, changed])).toHaveLength(original.cells.length + changed.cells.length);
    }
  });

  test('unsupported backends and ExoJS-only scenes are explicit and never zero-cost cells', () => {
    const selected = plan('--domain=rendering', '--scenario=static-heavy', '--engine=exojs,phaser');
    expect(selected.unsupported).toContainEqual(expect.objectContaining({ engine: 'phaser', backend: 'webgpu' }));
    expect(selected.cells.some(cell => cell.engine === 'phaser' && cell.backend === 'webgpu')).toBe(false);
    const internal = ARCHETYPES.find(archetype => !archetype.crossArm)!;
    const own = plan('--domain=rendering', `--scenario=${internal.id}`);
    expect(own.cells.every(cell => cell.engine === 'exojs')).toBe(true);
  });

  test('selects native physics with the same exojs engine selector', () => {
    const selected = plan('--engine=exojs', '--domain=physics');
    expect(selected.cells).toHaveLength(7);
    expect(selected.cells.every(cell => cell.engine === 'exojs-physics')).toBe(true);
  });

  test('plans every canonical physics arm with its original configuration identity', () => {
    const selected = plan('--domain=physics');
    const identities = PHYSICS_ARMS.map(arm => `${arm.engine}/${arm.config}`);

    expect(new Set(identities).size).toBe(PHYSICS_ARMS.length);
    expect(new Set(selected.cells.map(cell => `${cell.engine}/${cell.config}`))).toEqual(new Set(identities));

    for (const arm of PHYSICS_ARMS) {
      const cells = selected.cells.filter(cell => cell.engine === arm.engine && cell.config === arm.config);

      expect(cells).toHaveLength(PHYSICS_ARCHETYPES.length);
      expect(new Set(cells.map(cell => cell.scenario))).toEqual(new Set(PHYSICS_ARCHETYPES.map(archetype => archetype.id)));
      expect(cells.every(cell => cell.domain === 'physics' && cell.spec.engine === arm.engine && cell.spec.config === arm.config)).toBe(
        true,
      );
    }
  });

  test('keeps instrumentation passes separate while physics is acquired only once', () => {
    const selected = plan('--smoke', '--instrumentation=timing,gpu,deep');
    expect(selected.cells.filter(cell => cell.domain === 'rendering')).toHaveLength(3);
    expect(selected.cells.filter(cell => cell.domain === 'physics')).toHaveLength(1);
    expect(selected.summary.acquisitionBatches).toBe(4);
  });

  test('regular production cells can be reused by mandatory release coverage', () => {
    const regular = plan();
    const required = requiredPlan(regular.settings);
    const requiredIds = new Set(required.cells.map(cell => cell.id));
    expect(regular.cells.some(cell => requiredIds.has(cell.id))).toBe(true);
    expect(required.summary.independentRepetitions).toBe(3);
    expect(required.summary.cells).toBe(141);
    expect(required.cells.some(cell => cell.domain === 'physics' && cell.engine === 'exojs-physics')).toBe(true);
    expect(required.cells.some(cell => cell.domain === 'rendering' && cell.engine === 'pixi' && cell.backend === 'webgpu')).toBe(true);
    expect(unionPlans([regular, required]).length).toBeLessThan(regular.cells.length + required.cells.length);
  });

  test('cell identities are independent of selector order and output destinations', () => {
    const first = plan('--engine=exojs,pixi', '--out=a');
    const second = plan('--engine=pixi,exojs', '--out=b');
    expect(first.hash).toBe(second.hash);
    expect(first.cells).toEqual(second.cells);
  });

  test.each([
    '--mode=deep',
    '--suite=reference',
    '--unknown',
    '--runs=0',
    '--runs=1.5',
    '--frames=999999',
    '--software=false',
    '--backend=webgl',
    '--domain=audio',
    '--scenario=missing',
    '--engine=missing',
    '--config=missing',
    '--load=0',
    '--out',
    '--monitor --smoke',
    '--cpu-profile',
    '--cpu-profile --domain=physics',
    '--dry-run --report=report.json',
    '--idle-seconds=5',
    '--browser=unknown',
    '--baseline=old.json',
    '--runs=2 --runs=3',
    '--resume=result.json --runs=2',
  ])('rejects invalid request %s before acquisition', raw => {
    expect(() => plan(...raw.split(' '))).toThrow();
  });

  test('CPU attribution uses the canonical selected cells but never aliases ordinary timing evidence', () => {
    const selected = ['--domain=rendering', '--engine=exojs', '--scenario=static-heavy', '--backend=webgl2'];
    const ordinary = plan(...selected);
    const profiled = plan(...selected, '--cpu-profile');
    expect(profiled.cells).toHaveLength(ordinary.cells.length);
    expect(profiled.settings.cpuProfile).toBe(true);
    expect(unionPlans([ordinary, profiled])).toHaveLength(ordinary.cells.length * 2);
    expect(requiredPlan(profiled.settings).settings.cpuProfile).toBe(false);
  });

  test('mandatory completion counts retained diagnostic passes and higher repetition counts accurately', () => {
    const previous = plan(
      '--monitor',
      '--domain=rendering',
      '--engine=exojs',
      '--scenario=static-heavy',
      '--instrumentation=gpu',
      '--runs=4',
    );
    const completed = completePlan(previous);
    expect(completed.summary.cells).toBe(requiredPlan(previous.settings).cells.length + 8);
    expect(completed.summary.acquisitionBatches).toBe(10);
    expect(completed.summary.independentRepetitions).toBe(4);
    expect(completed.settings.runs).toBe(4);
    expect(completed.summary.renderingFrames).toBe(
      completed.cells.reduce((sum, cell) => sum + (cell.domain === 'rendering' ? cell.spec.warmupFrames + cell.spec.timedFrames : 0), 0),
    );
    expect(() => completePlan(plan('--smoke'))).toThrow(/monitored Chromium/);
    expect(() => completePlan(plan('--monitor', '--browser=webkit'))).toThrow(/monitored Chromium/);
  });

  test('does not silently invent a differently seeded physics world', () => {
    expect(() => plan('--domain=physics', '--scenario=raycast', '--load=42')).toThrow(/canonical seeded/);
  });
});
