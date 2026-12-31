import { globSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { domainFor, DOMAINS } from '../../scripts/ci/domains.ts';
import { planCi } from '../../scripts/ci/lanes.ts';
import { selectLocalPolicy } from '../../scripts/ci/local-policy.ts';

const config = readFileSync('vitest.config.ts', 'utf8');
const hosted = (file: string) => planCi({ eventName: 'pull_request', changedFiles: [file], refName: 'next' });

// Fixed obligations from the former workspace locations. Keeping these separate
// from the planner catches a missing prefix or an accidentally dropped lane.
const sources = {
  'audio-fx': 'src/audio/dsp/index.ts',
  particles: 'src/vfx/particles/ParticleSystem.ts',
  vfx: 'src/vfx/GpuField.ts',
  spatial: 'src/rendering/3d/Node3D.ts',
  physics: 'src/physics/2d/PhysicsWorld.ts',
  tilemap: 'src/tilemap/index.ts',
  'tilemap-physics': 'src/tilemap/physics/index.ts',
  lighting: 'src/lighting/2d/index.ts',
  skeleton: 'src/skeleton/index.ts',
  pathfinding: 'src/navigation/2d/Pathfinder.ts',
  aseprite: 'src/importers/aseprite/index.ts',
  ldtk: 'src/importers/ldtk/index.ts',
};

describe('domain project and lane coverage', () => {
  it.each(Object.entries(sources))('keeps %s obligations for both source and test changes', (id, source) => {
    const testRoot = `test/domains/${id}/`;
    const files = globSync(`${testRoot}**/*.test.ts`);
    expect(files.length).toBeGreaterThan(0);
    expect(config).toContain(`name: 'exojs-${id}'`);
    expect(config).toContain(`'${testRoot}**/*.test.ts'`);
    expect(config).toContain("'test/domains/**'");

    for (const file of [source, files[0]!.replaceAll('\\', '/')]) {
      expect(domainFor(file)).toBe(id);
      const plan = hosted(file);
      expect(plan).toMatchObject({ build: true, site: true, smoke: true, skipBudget: true });
      expect(plan.verify.map(job => job.id)).toContain('package');
      const required = [
        'unit',
        'unit-packages',
        'unit-perf',
        'webgl',
        'webgpu',
        'webgpu-workloads',
        'lighting-visual',
        'firefox',
        'firefox-workloads',
      ];
      const local = selectLocalPolicy([file]);
      expect(local.fullUnit).toBe(false);
      expect(local.unitProjects).toContain('exojs*');
      expect(local.gates).toEqual(expect.arrayContaining(['typecheck', 'typecheck:test', 'typecheck:packages']));

      if (id === 'audio-fx' || id === 'tilemap') {
        const row = id === 'tilemap' ? 'tilemap' : 'audio';
        expect(local.browser).toContain(row);
        required.push(row);
      }

      for (const row of required) {
        expect(plan.test).toContainEqual(expect.objectContaining({ id: row, junit: true }));
      }

      if (['particles', 'vfx', 'tilemap', 'spatial', 'lighting'].includes(id)) {
        expect(local.browser).toEqual(expect.arrayContaining(['webgl', 'webgpu', 'lighting-visual']));
        expect(local.smoke).toBe(true);
      }

      if (id === 'particles') {
        expect(local.bench).toBe(true);
        expect(plan.test.map(job => job.id)).toContain('bench');
      }

      if (id === 'physics') {
        expect(local.physicsPerf).toBe(true);
      }

      if (id === 'pathfinding' || id === 'skeleton') {
        expect(local.allocation).toBe(true);
      }
    }
  });

  it('routes each declared prefix and fails closed on unknown domains', () => {
    for (const [id, domain] of Object.entries(DOMAINS)) {
      for (const prefix of [...domain.sources, domain.test]) {
        expect(domainFor(prefix)).toBe(id);
      }
    }

    for (const file of ['test/domains/unmapped/example.test.ts', 'src/importers/unmapped/index.ts']) {
      expect(Object.values(hosted(file).areas).every(Boolean)).toBe(true);
      expect(selectLocalPolicy([file]).fullUnit).toBe(true);
    }
  });
});
