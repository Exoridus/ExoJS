// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { stripShaderSource } from '@codexo/exojs-build/shader-strip';
import { describe, expect, it } from 'vitest';

import { macCormackSources } from '../../../src/vfx/MacCormackAdvection';

const shader = (name: string): string => readFileSync(join(import.meta.dirname, '../../../src/vfx/shaders', name), 'utf8');

describe('MacCormack solver rewrite', () => {
  it.each([
    ['authored', (source: string) => source],
    ['production-stripped', stripShaderSource],
  ])('attaches the correction to %s solver sources', (_label, prepare) => {
    const sources = macCormackSources(prepare(shader('fluid.frag')), prepare(shader('fluid.wgsl')));

    expect(sources.glsl.match(/transport\(operation/g)).toHaveLength(1);
    expect(sources.wgsl.match(/transport\(centered\(/g)).toHaveLength(2);
  });

  it('refuses a solver without the anchors', () => {
    expect(() => macCormackSources('void main() {}', '@fragment fn main() {}')).toThrow(/no longer matches/);
  });
});
