/**
 * Production builds ship every shader through `stripShaderSource`. Beyond the token-stream check
 * in `shader-strip.test.ts` and the driver compile inventories, this spec runs each shipped
 * source-level consumer of shader text on both the authored and the stripped form and requires
 * identical answers: uniform reflection, fragment-output counting, compute binding reflection and
 * the `{{name}}` composition placeholders. Composition anchors in optional packages are covered
 * next to their owners (MacCormack transport, DensityMedium).
 */
import { stripShaderSource } from '@codexo/exojs-build/shader-strip';
import { describe, expect, test } from 'vitest';

import { Shader } from '#rendering/shader/Shader';
import { reflectComputeBindings } from '#rendering/webgpu/compute/reflectBindings';

const shaderModules = import.meta.glob(['/src/**/*.{vert,frag,wgsl}', '/packages/exojs-*/src/**/*.{vert,frag,wgsl}'], {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const shaders = Object.entries(shaderModules).sort(([a], [b]) => a.localeCompare(b));
const placeholders = (source: string): string[] => [...new Set(source.match(/\{\{\w+\}\}/g) ?? [])].sort();

/** Runs a consumer and reports its answer or its error message, so both outcomes compare. */
const outcome = (run: () => unknown): unknown => {
  try {
    return { value: run() };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
};

const consumers = (path: string, source: string): unknown => {
  if (path.endsWith('.wgsl')) {
    return {
      shader: outcome(() => {
        const shader = new Shader({ wgsl: source });

        return { uniforms: shader.getDeclaredUniforms().wgsl, outputs: shader.fragmentOutputs.wgsl };
      }),
      compute: source.includes('@compute') ? outcome(() => reflectComputeBindings(source)) : null,
    };
  }

  return outcome(() => {
    const shader = path.endsWith('.vert')
      ? new Shader({ glsl: { vertex: source, fragment: 'void main() {}' } })
      : new Shader({ glsl: { fragment: source } });

    return { uniforms: shader.getDeclaredUniforms().glsl, outputs: path.endsWith('.frag') ? shader.fragmentOutputs.glsl : null };
  });
};

describe('stripped shader semantics', () => {
  test.each(shaders)('%s answers every source consumer identically', (path, source) => {
    const stripped = stripShaderSource(source, path.endsWith('.wgsl') ? 'wgsl' : 'glsl');

    expect(consumers(path, stripped)).toEqual(consumers(path, source));
    expect(placeholders(stripped)).toEqual(placeholders(source));
  });
});
