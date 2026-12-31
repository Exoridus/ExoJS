// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { rollup } from 'rollup';
import { build } from 'vite';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { describeAsset, isAssetProblem } from '../src/assetImports/analyzeAsset';
import { syncAssetDeclarations } from '../src/assetImports/assetDeclarations';
import { assetPathForDeclaration, declarationPathFor, renderAssetImportModule } from '../src/assetImports/assetImportModule';
import { assetImportPlugin } from '../src/assetImports/assetImportPlugin';
import { generateAssetModule } from '../src/assetImports/assetModule';
import type { AssetImportFormat } from '../src/assetImports/contract';
import { createFormatTable } from '../src/assetImports/formatTable';
import { exojs } from '../src/exojs';

const requireTooling = createRequire(import.meta.url);
const { typescriptCompilerPath } = requireTooling('@codexo/exojs-config/typescript/compiler') as { typescriptCompilerPath: () => string };

/** A project-defined format: `*.quests.json`, typed with its quest ids. */
const quests: AssetImportFormat = {
  id: 'com.example.quests',
  extensions: ['quests.json'],
  runtime: { module: 'quest-runtime', name: 'questsType' },
  resource: { imports: [{ module: 'quest-runtime', name: 'QuestBook' }], type: schema => `QuestBook<${schema}>` },
  analyze(context) {
    const data = context.json() as { quests?: Array<{ id?: unknown }>; art?: unknown };

    if (!Array.isArray(data.quests)) {
      return context.fail('expected a "quests" array');
    }

    if (typeof data.art === 'string') {
      context.read(context.resolve(data.art));
    }

    return { schema: { members: [{ name: 'quests', type: { literals: data.quests.map(quest => String(quest.id)) } }] } };
  },
};

/** A format without analysis, and a second interpretation of the same files. */
const levels: AssetImportFormat = { id: 'com.example.level', extensions: ['lvl'], runtime: { module: 'level-runtime', name: 'Level' } };
const levelStream: AssetImportFormat = {
  ...levels,
  id: 'com.example.levelStream',
  exportName: 'stream',
  runtime: { module: 'level-runtime', name: 'LevelStream' },
};

let work: string;

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'exo-asset-imports-'));
});

afterEach(() => {
  rmSync(work, { recursive: true, force: true });
});

const writeFile = (path: string, content: unknown): void => {
  const target = join(work, path);

  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, typeof content === 'string' ? content : JSON.stringify(content));
};

describe('format tables', () => {
  test('match the longest claimed suffix, as the runtime resolver does', () => {
    const table = createFormatTable([
      quests,
      levels,
      levelStream,
      { id: 'plain', extensions: ['tmj'], runtime: { module: 'm', name: 'n' } },
    ]);

    expect(table.match('a/main.quests.json')?.default?.id).toBe('com.example.quests');
    expect(table.match('a/main.json')).toBeUndefined();
    expect(table.match('a/MAIN.QUESTS.JSON?raw')?.suffix).toBe('quests.json');
    expect(table.match('w.lvl')).toMatchObject({ default: levels, named: [levelStream] });
  });

  test('reject ambiguous or hijacking claims deterministically', () => {
    expect(() => createFormatTable([levels, { ...levels, id: 'other' }])).toThrow(
      'The suffix ".lvl" is claimed by both "com.example.level" and "other"',
    );
    expect(() => createFormatTable([levelStream, { ...levelStream, id: 'other' }])).toThrow('contributed by both');
    expect(() => createFormatTable([{ ...levels, extensions: ['json'] }])).toThrow('would reinterpret every ordinary import');
    expect(() => createFormatTable([levels, levels])).toThrow('listed twice');
    expect(() => createFormatTable([{ ...levelStream, exportName: 'default' }])).toThrow('not a valid named export');
  });
});

describe('asset descriptions', () => {
  test('a module exports frozen descriptors only, and a declaration types them from the content', () => {
    writeFile('assets/act1.quests.json', { quests: [{ id: 'rescue' }, { id: 'escape' }], art: '../shared/act1.png' });
    writeFile('shared/act1.png', '');

    const table = createFormatTable([quests]);
    const description = describeAsset(table, 'act1.quests.json', {
      read: path => readFileSync(resolve(work, 'assets', path), 'utf8'),
      exists: path => existsSync(resolve(work, 'assets', path)),
    });

    if (description === undefined || isAssetProblem(description)) {
      throw new Error('expected a description');
    }

    expect(description.dependencies).toEqual(['../shared/act1.png']);
    expect(renderAssetImportModule(description)).toBe(
      'import { questsType as runtime0 } from "quest-runtime";\nexport default Object.freeze({ type: runtime0, source: \'act1.quests.json\' });\n',
    );
    expect(declarationPathFor('act1.quests.json')).toBe('act1.quests.d.json.ts');
    expect(assetPathForDeclaration('act1.quests.d.json.ts')).toBe('act1.quests.json');
  });

  test('declarations accept a JSON BOM and preserve the last valid schema on malformed UTF-8', () => {
    const path = 'a.quests.json';
    const root = join(work, 'public');
    const declaration = join(root, 'a.quests.d.json.ts');
    const json = '{"quests":[{"id":"forest"}]}';
    writeFile('public/a.quests.json', `\uFEFF${json}`);
    expect(syncAssetDeclarations(root, [quests]).problems).toEqual([]);
    const current = readFileSync(declaration, 'utf8');
    expect(current).toContain("'forest'");

    const broken = Buffer.from(json);
    broken[json.indexOf('forest')] = 0xff;
    writeFileSync(join(root, path), broken);
    expect(syncAssetDeclarations(root, [quests]).problems).toMatchObject([{ path }]);
    expect(readFileSync(declaration, 'utf8')).toBe(current);
  });

  test('declarations follow symbolic links inside the root, once per directory', () => {
    writeFile('shared/linked.quests.json', { quests: [{ id: 'linked' }] });
    mkdirSync(join(work, 'public'), { recursive: true });
    // A junction needs no elevation on Windows and is a directory link elsewhere.
    symlinkSync(join(work, 'shared'), join(work, 'public', 'shared'), 'junction');
    symlinkSync(join(work, 'public'), join(work, 'public', 'shared', 'loop'), 'junction');

    const report = syncAssetDeclarations(join(work, 'public'), [quests]);

    expect(report.changed).toEqual(['shared/linked.quests.d.json.ts']);
  });

  test('declarations follow renames and removals, and never touch files they did not write', () => {
    writeFile('public/a.quests.json', { quests: [{ id: 'one' }] });
    writeFile('public/b.quests.json', { quests: [{ id: 'two' }] });
    writeFile('public/hand.d.lvl.ts', 'export {};');

    const root = join(work, 'public');
    const first = syncAssetDeclarations(root, [quests]);

    expect(first.changed).toEqual(['a.quests.d.json.ts', 'b.quests.d.json.ts']);
    expect(readFileSync(join(root, 'a.quests.d.json.ts'), 'utf8')).toContain("readonly quests: 'one';");
    expect(syncAssetDeclarations(root, [quests], true)).toMatchObject({ changed: [], orphaned: [] });

    rmSync(join(root, 'b.quests.json'));
    writeFile('public/a.quests.json', { quests: [{ id: 'one' }, { id: 'three' }] });

    expect(syncAssetDeclarations(root, [quests], true)).toMatchObject({
      changed: ['a.quests.d.json.ts'],
      orphaned: ['b.quests.d.json.ts'],
    });

    const second = syncAssetDeclarations(root, [quests]);

    expect(second.orphaned).toEqual(['b.quests.d.json.ts']);
    expect(existsSync(join(root, 'b.quests.d.json.ts'))).toBe(false);
    expect(readFileSync(join(root, 'hand.d.lvl.ts'), 'utf8')).toBe('export {};');

    writeFile('public/a.quests.json', '{ broken');

    const broken = syncAssetDeclarations(root, [quests]);

    expect(broken.problems).toEqual([{ path: 'a.quests.json', reason: expect.stringContaining('not valid JSON') }]);
    expect(readFileSync(join(root, 'a.quests.d.json.ts'), 'utf8')).toContain("'three'");
  });
});

describe('generated text', () => {
  const generate = (files: Record<string, unknown>): string => {
    const { code, problems } = generateAssetModule({
      files: Object.keys(files),
      formats: [quests],
      fileSystem: { read: path => JSON.stringify(files[path]), exists: path => files[path] !== undefined },
      rootLabel: 'assets',
    });

    expect(problems).toEqual([]);

    return code;
  };

  test('keeps literals whole when a long line breaks, whatever they contain', () => {
    const longDirectory = `${'very-long-directory-name/'.repeat(5)}a; b`;
    const code = generate({
      [`${longDirectory}/act.quests.json`]: {
        quests: [{ id: 'x | y' }, ...Array.from({ length: 12 }, (_, index) => ({ id: `quest-number-${index}` }))],
      },
    });

    expect(code).toContain(`readonly source: '${longDirectory}/act.quests.json' }`);
    expect(code).toContain("  | 'x | y'");
    // Every quote opened on a line closes on it.
    expect(code.split('\n').filter(line => (line.replaceAll("\\'", '').match(/'/g) ?? []).length % 2 === 1)).toEqual([]);

    const plain = generateAssetModule({
      files: [`${longDirectory}/castle.lvl`],
      formats: [levels],
      fileSystem: { read: () => '', exists: () => true },
      rootLabel: 'assets',
    }).code;

    expect(plain).toContain(`\n  readonly source: '${longDirectory}/castle.lvl';\n`);
  });
});

describe('typed asset imports in a real Vite build', () => {
  const project = (): void => {
    writeFile('public/act1.quests.json', { quests: [{ id: 'rescue' }, { id: 'escape' }] });
    writeFile('public/maps/castle.lvl', 'binary');
    writeFile('public/data/plain.json', { answer: 42 });
    writeFile(
      'src/main.ts',
      [
        "import act1 from '../public/act1.quests.json';",
        "import castle, { stream } from '../public/maps/castle.lvl';",
        "import plain from '../public/data/plain.json';",
        "import castleUrl from '../public/maps/castle.lvl?url';",
        '',
        'export const picked: readonly [string, number] = [act1.source, plain.answer];',
        'export { act1, castle, castleUrl, stream };',
        '',
      ].join('\n'),
    );
  };

  const viteBuild = (plugins: unknown[]) =>
    build({
      root: work,
      logLevel: 'silent',
      configFile: false,
      plugins: plugins as never,
      build: {
        outDir: 'dist',
        minify: false,
        lib: { entry: 'src/main.ts', formats: ['es'], fileName: () => 'main.js' },
        rolldownOptions: { external: [/^(?:quest|level)-runtime$/] },
      },
    });

  test('resolves claimed files to descriptors and leaves JSON, URL imports and the served files alone', async () => {
    project();
    const plugins = exojs({ assetTypes: [quests, levels, levelStream] });
    expect(plugins.map(plugin => plugin.name)).toEqual([
      'exojs-standard-decorators',
      'exojs-shader-source',
      'exojs-worklet-transform',
      'exojs-worker-transform',
      'exojs-asset-imports',
    ]);
    await viteBuild(plugins);

    const main = readFileSync(join(work, 'dist', 'main.js'), 'utf8');

    expect(main).toContain('import { questsType } from "quest-runtime";');
    expect(main).toContain('import { Level, LevelStream } from "level-runtime";');
    // The bundler names each real module in a comment by a path relative to the output, which can climb through the
    // build root; only generated code and generated module ids must stay free of it.
    const generated = main.split('\n').filter(line => !line.startsWith('// ') || line.includes('\\0exojs-asset:'));
    expect(generated).toContainEqual(expect.stringContaining('\\0exojs-asset:public/act1.quests.json'));
    expect(generated).not.toContainEqual(expect.stringContaining(work.replaceAll('\\', '/')));
    expect(main).toMatch(/Object\.freeze\(\{\s*type: \w+,\s*source: "act1\.quests\.json"\s*\}\)/);
    expect(main).toMatch(/Object\.freeze\(\{\s*type: \w+,\s*source: "maps\/castle\.lvl"\s*\}\)/);
    expect(main).toContain('42');
    expect(main).not.toContain('rescue');
    // The asset stays where the descriptor source points, unhashed and complete.
    expect(readFileSync(join(work, 'dist', 'act1.quests.json'), 'utf8')).toContain('rescue');
    expect(existsSync(join(work, 'dist', 'maps', 'castle.lvl'))).toBe(true);
    // Declarations are for the compiler: written beside the source, stripped from the output.
    expect(readFileSync(join(work, 'public', 'act1.quests.d.json.ts'), 'utf8')).toContain("readonly quests: 'escape' | 'rescue';");
    expect(existsSync(join(work, 'dist', 'act1.quests.d.json.ts'))).toBe(false);
  });

  test('declarations type-check the imports, rejecting names the file does not contain', async () => {
    project();
    await viteBuild(exojs({ assetTypes: [quests, levels, levelStream] }));
    writeFile(
      'node_modules/quest-runtime/index.d.ts',
      "export interface QuestBook<S extends { quests: string }> { quest(id: S['quests']): void }\nexport declare const questsType: { readonly id: string };\n",
    );
    writeFile('node_modules/quest-runtime/package.json', { name: 'quest-runtime', types: 'index.d.ts' });
    writeFile('node_modules/level-runtime/index.d.ts', 'export declare class Level {}\nexport declare class LevelStream {}\n');
    writeFile('node_modules/level-runtime/package.json', { name: 'level-runtime', types: 'index.d.ts' });
    writeFile('node_modules/@codexo/exojs/assets.d.ts', 'export type TypedAssetDescriptor<D, R> = D & { readonly __resource?: R };\n');
    writeFile('node_modules/@codexo/exojs/package.json', { name: '@codexo/exojs', exports: { './assets': { types: './assets.d.ts' } } });
    writeFile(
      'src/check.ts',
      [
        "import act1 from '../public/act1.quests.json';",
        "import castle, { stream } from '../public/maps/castle.lvl';",
        "import type { QuestBook } from 'quest-runtime';",
        '',
        "type Book = NonNullable<(typeof act1)['__resource']>;",
        'declare const book: Book;',
        "book.quest('rescue');",
        '// @ts-expect-error - not a quest of act 1.',
        "book.quest('slay');",
        'export const typed: QuestBook<{ quests: string }> = book;',
        "export const sources: ['act1.quests.json', 'maps/castle.lvl', 'maps/castle.lvl'] = [act1.source, castle.source, stream.source];",
        '',
      ].join('\n'),
    );
    writeFile('tsconfig.json', {
      compilerOptions: {
        target: 'es2022',
        module: 'esnext',
        moduleResolution: 'bundler',
        strict: true,
        noEmit: true,
        resolveJsonModule: true,
        allowArbitraryExtensions: true,
        skipLibCheck: true,
        types: [],
      },
      include: ['src/check.ts'],
    });

    const output = (() => {
      try {
        return execFileSync(process.execPath, [typescriptCompilerPath(), '-p', work], { encoding: 'utf8', stdio: 'pipe' });
      } catch (error) {
        const failure = error as { stdout?: string; stderr?: string };

        return `FAILED\n${failure.stdout ?? ''}${failure.stderr ?? ''}`;
      }
    })();

    expect(output).toBe('');
  });

  test('a claimed file outside the asset root fails the build instead of producing an unserved source', async () => {
    project();
    writeFile('assets/outside.quests.json', { quests: [] });
    writeFile('src/main.ts', "import outside from '../assets/outside.quests.json';\nexport { outside };\n");

    await expect(viteBuild(exojs({ assetTypes: [quests] }))).rejects.toThrow(/outside the asset root/);
  });

  test('check mode fails on stale declarations, and a malformed import names the file', async () => {
    project();
    await expect(viteBuild([assetImportPlugin({ formats: [quests, levels, levelStream], declarations: 'check' })])).rejects.toThrow(
      /Asset declarations are out of date: act1\.quests\.d\.json\.ts/,
    );

    writeFile('public/act1.quests.json', '{ "quests": 3 }');
    await expect(viteBuild(exojs({ assetTypes: [quests, levels, levelStream] }))).rejects.toThrow(
      /act1\.quests\.json: expected a "quests" array/,
    );
  });
});

describe('typed asset imports in a Rollup build', () => {
  test('need an explicit asset root, and resolve claimed files to descriptors against it', async () => {
    writeFile('public/act1.quests.json', { quests: [{ id: 'rescue' }] });
    writeFile('src/main.js', "import act1 from '../public/act1.quests.json';\nexport { act1 };\n");

    const input = join(work, 'src', 'main.js');
    const external = ['quest-runtime'];

    await expect(rollup({ input, external, plugins: [assetImportPlugin({ formats: [quests] }) as never] })).rejects.toThrow(
      /need an asset root/,
    );

    const bundle = await rollup({
      input,
      external,
      plugins: [assetImportPlugin({ formats: [quests], root: join(work, 'public') }) as never],
    });
    const { output } = await bundle.generate({ format: 'es' });

    await bundle.close();
    expect(output[0].code).toContain("import { questsType } from 'quest-runtime';");
    expect(output[0].code).toMatch(/Object\.freeze\(\{\s*type: questsType,\s*source: 'act1\.quests\.json'\s*\}\)/);
    expect(existsSync(join(work, 'public', 'act1.quests.d.json.ts'))).toBe(true);
  });
});
