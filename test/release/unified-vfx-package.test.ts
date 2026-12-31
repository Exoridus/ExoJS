import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { rolldown } from 'rolldown';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { runNodeCheck } from '../../scripts/release/external-consumers';
import { type InstalledConsumer, installHybridConsumer, runsAgainstBuild } from '../support/hybrid-runtime-package';

describe.runIf(runsAgainstBuild(['dist/esm/vfx/index.js', 'dist/esm/assets/formats/index.js', 'dist/esm/vfx/lighting/index.js']))(
  'installed unified VFX package',
  () => {
    let consumer: InstalledConsumer;

    beforeAll(() => {
      consumer = installHybridConsumer();
    }, 120_000);
    afterAll(() => consumer?.dispose());

    const code = async (name: string, source: string): Promise<string> => {
      const entry = join(consumer.dir, `${name}.mjs`);
      writeFileSync(entry, source);
      const build = await rolldown({ input: entry, cwd: consumer.dir, platform: 'browser', logLevel: 'silent' });

      try {
        const { output } = await build.generate({ format: 'es', minify: true });

        return output.map(item => (item.type === 'chunk' ? item.code : '')).join('\n');
      } finally {
        await build.close();
      }
    };

    const modules = async (name: string, source: string): Promise<string[]> => {
      const entry = join(consumer.dir, `${name}.mjs`);
      writeFileSync(entry, source);
      const build = await rolldown({ input: entry, cwd: consumer.dir, platform: 'browser', logLevel: 'silent' });

      try {
        const { output } = await build.generate({ format: 'es', minify: true });

        return output.flatMap(item => (item.type === 'chunk' ? item.moduleIds : [])).map(path => path.replaceAll('\\', '/'));
      } finally {
        await build.close();
      }
    };

    test('preserves every particle export and lazy binding in an installed consumer', () => {
      const result = runNodeCheck(
        consumer.dir,
        'unified-vfx',
        'unified-vfx.mjs',
        `
import { Texture } from '@codexo/exojs/rendering';
const old = await import(new URL('./node_modules/@codexo/exojs/dist/esm/vfx/particles/index.js', import.meta.url));
try { await import('@codexo/exojs/particles'); throw new Error('Public compatibility path leaked'); } catch (error) { if (error.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw error; }
import * as current from '@codexo/exojs/vfx';
import { visualEffectImport } from '@codexo/exojs/assets/formats';
for (const [name, value] of Object.entries(old)) {
  if (current[name] !== value) throw new Error('Duplicate particle export: ' + name);
}
if (!current.ParticleSystem.rendererBinding || current.ParticleSystem.rendererBinding !== old.ParticleSystem.rendererBinding) throw new Error('Renderer identity');
if (typeof current.VisualEffect.assetType !== 'object') throw new Error('Missing native asset binding');
if (visualEffectImport.runtime.module !== '@codexo/exojs/vfx') throw new Error('Wrong generated runtime import');
const system = new current.ParticleSystem(Texture.empty, {capacity: 2});
if (!(system instanceof old.ParticleSystem)) throw new Error('Incompatible instance');
system.destroy();
console.log('UNIFIED_VFX_OK');
`,
        'UNIFIED_VFX_OK',
      );
      expect(result.detail ?? 'ok').toBe('ok');
      expect(result.ok).toBe(true);
    });

    test('keeps composition, fluid, fields and lighting out of ordinary particle bundles', async () => {
      const selected = await modules('particles-only', "export { ParticleSystem, BurstSpawn, ApplyForce } from '@codexo/exojs/vfx';\n");
      expect(selected.some(path => path.includes('/particles/ParticleSystem.js'))).toBe(true);
      expect(
        selected.filter(path => /\/vfx\/(?:Fluid|Distortion|Optical|composition\/VisualEffect|Metaball|DensitySurface)/.test(path)),
      ).toEqual([]);
      expect(selected.filter(path => path.includes('/lighting/'))).toEqual([]);
      expect(
        selected.filter(path => /\/particles\/(?:gpu\/ParticleGpu(?:Population|Driver)|events\/ParticleEventDispatcher)/.test(path)),
      ).toEqual([]);
      expect(selected.length).toBe(new Set(selected).size);
    });

    test('emits byte-identical particle consumers through the public and implementation entries', async () => {
      // The /vfx facade evaluates the canonical particle entry first, so bundlers order and mangle both
      // paths identically. A regression in facade emission changes these bytes.
      const names = 'ParticleSystem, BurstSpawn, ApplyForce';
      const legacy = await code(
        'particles-implementation',
        `import { ${names} } from './node_modules/@codexo/exojs/dist/esm/vfx/particles/index.js';\nglobalThis.m = { ${names} };\n`,
      );
      const unified = await code('particles-unified', `import { ${names} } from '@codexo/exojs/vfx';\nglobalThis.m = { ${names} };\n`);

      expect(unified.length).toBeGreaterThan(10_000);
      expect(unified).toBe(legacy);
    });

    test('keeps all VFX out of Core and runtime simulation out of the Node-safe asset analyzer', async () => {
      const core = await modules(
        'core-only',
        "export { Application, Scene } from '@codexo/exojs'; export { Sprite } from '@codexo/exojs/rendering';\n",
      );
      expect(core.filter(path => path.includes('/vfx/') || path.includes('/particles/'))).toEqual([]);
      const formats = await modules('vfx-formats', "export { visualEffectImport } from '@codexo/exojs/assets/formats';\n");
      expect(formats.filter(path => /\/(particles|lighting)\//.test(path))).toEqual([]);
      expect(formats.filter(path => /\/(VisualEffect|VisualEffectInstance|FluidField|GpuField)\.js$/.test(path))).toEqual([]);
    });

    test('ships light layers in their own entry so /vfx never pulls in lighting', async () => {
      const vfx = await modules('vfx-only', "export * from '@codexo/exojs/vfx';\n");
      expect(vfx.filter(path => path.includes('/lighting/'))).toEqual([]);
      const light = await modules('vfx-lighting', "export { LightEffectLayerType } from '@codexo/exojs/vfx/lighting';\n");
      expect(light.some(path => path.endsWith('/lighting/2d/lights/PointLight.js'))).toBe(true);
      expect(light.filter(path => /\/(?:FluidField|ParticleSystem|VisualEffectInstance)\.js$/.test(path))).toEqual([]);
    });
  },
);
