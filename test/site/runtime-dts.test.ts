import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { renderRuntimeDts } from '../../scripts/generate-examples-runtime-dts.ts';

const repositoryRoot = resolve(import.meta.dirname, '..', '..');
const committedPath = resolve(repositoryRoot, 'examples', 'shared', 'runtime.d.ts');

describe('examples/shared/runtime.d.ts', () => {
  const committed = readFileSync(committedPath, 'utf8');

  it('matches a fresh emit from runtime.ts', () => {
    expect(committed).toBe(renderRuntimeDts(repositoryRoot));
  });

  it('emits declaration dependencies as type-only imports', () => {
    const declarations = renderRuntimeDts(repositoryRoot);
    expect(declarations).toContain('import type { Scene } from "@codexo/exojs"');
    expect(declarations).toContain('import type { Button, Panel, UITheme } from "@codexo/exojs/ui"');
  });

  it('declares the helper kit the examples import', () => {
    expect(committed).toContain('export declare const mountControls:');
    expect(committed).toContain('export declare const mountControlPanel:');
    expect(committed).toContain('export declare const getExampleMeta:');
  });

  it('keeps the playground globals the runner injects', () => {
    expect(committed).toContain('__EXAMPLE_META__');
    expect(committed).toContain('__EXAMPLE_PREVIEW_AUTOPLAY__');
  });
});
