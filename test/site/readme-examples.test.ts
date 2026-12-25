import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { runTypeScriptCompiler } from '@codexo/exojs-config/typescript/compiler';
import { describe, expect, it } from 'vitest';

import { CHECKED_README_PATHS } from '../../scripts/ci/select-lanes.ts';

describe('complete README examples', () => {
  it('typechecks every listing against the public package entry points', ({ onTestFinished }) => {
    const root = process.cwd();
    // Keep the snippets inside the workspace so consumer imports such as vite resolve normally.
    const workspace = join(root, '.workspace');
    mkdirSync(workspace, { recursive: true });
    const directory = mkdtempSync(join(workspace, 'readme-'));
    onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
    const files = [join(root, 'src/typings.d.ts')];

    for (const path of CHECKED_README_PATHS) {
      const blocks = [...readFileSync(join(root, path), 'utf8').matchAll(/^```ts[ \t]*\r?\n([\s\S]*?)^```/gm)];
      expect(blocks.length, `${path} must retain its complete example`).toBeGreaterThan(0);

      for (const [index, block] of blocks.entries()) {
        const file = join(directory, `${path.replaceAll('/', '-')}.example-${index}.ts`);
        writeFileSync(file, `${block[1]}\nexport {};\n`);
        files.push(file);
      }
    }

    const config = join(directory, 'tsconfig.json');
    writeFileSync(config, JSON.stringify({ extends: join(root, 'tsconfig.examples.json'), include: [], files }));
    const result = runTypeScriptCompiler(['--noEmit', '--pretty', 'false', '-p', config], { cwd: root, stdio: 'pipe' });
    expect(result).toEqual({ status: 0, output: '' });
  }, 30000);
});
