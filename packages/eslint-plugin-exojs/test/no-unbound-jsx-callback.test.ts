import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Linter } from 'eslint';
import { parser } from 'typescript-eslint';
import { afterAll, describe, expect, it } from 'vitest';

import { noUnboundJsxCallback } from '../src/rules/no-unbound-jsx-callback.ts';

const directory = mkdtempSync(join(tmpdir(), 'exojs-typed-callback-'));

writeFileSync(
  join(directory, 'tsconfig.json'),
  JSON.stringify({
    compilerOptions: {
      target: 'ES2022',
      module: 'ESNext',
      moduleResolution: 'bundler',
      jsx: 'react-jsx',
      jsxImportSource: '@codexo/exojs',
      strict: true,
      noEmit: true,
      types: [],
      paths: { '@codexo/exojs': ['./engine.ts'] },
    },
    include: ['*.ts', '*.tsx'],
  }),
);
writeFileSync(join(directory, 'engine.ts'), 'export function bound(_value: Function, _context: ClassMethodDecoratorContext): void {}');
writeFileSync(
  join(directory, 'base.ts'),
  "import { bound as bindMethod } from '@codexo/exojs'; export class Base { count = 0; @bindMethod run() { this.count++; } }",
);
writeFileSync(join(directory, 'decorators.ts'), "export { bound as bindMethod } from '@codexo/exojs';");
afterAll(() => rmSync(directory, { recursive: true, force: true }));

const lint = (name: string, source: string): Linter.LintMessage[] => {
  const filename = join(directory, `${name}.tsx`);
  const project = join(directory, `${name}.json`);

  writeFileSync(filename, source);
  // CI's single-run parser caches a project's file list. Each generated fixture
  // owns its project so later cases never depend on that cache discovering files.
  writeFileSync(project, JSON.stringify({ extends: './tsconfig.json', files: [filename], include: [] }));

  const messages = new Linter({ cwd: directory }).verify(
    source,
    [
      {
        files: ['**/*.tsx'],
        languageOptions: { parser, parserOptions: { project, tsconfigRootDir: directory } },
        plugins: { 'exojs-types': { rules: { 'no-unbound-jsx-callback': noUnboundJsxCallback } } },
        rules: { 'exojs-types/no-unbound-jsx-callback': 'error' },
      },
    ],
    filename,
  );

  expect(messages.filter(message => message.fatal)).toEqual([]);

  return messages;
};

describe('typed native JSX method callbacks', () => {
  it('recognizes the imported bound symbol, aliases, and a bound inherited override', () => {
    const messages = lint(
      'accepted',
      `
      import { bound as autoBind } from '@codexo/exojs';
      import { Base } from './base';
      declare const Button: any;
      class Model extends Base {
        @autoBind accept() { this.count++; }
        override run() { this.count += 2; }
        arrow = () => this.count++;
        free(this: void) { return 1; }
      }
      const model = new Model();
      const a = <Button onClick={model.accept} />;
      const b = <Button onClick={model.run} />;
      const c = <Button onClick={model.arrow} />;
      const d = <Button onClick={model.free} />;
      const e = <Button onClick={() => model.accept()} />;
      const f = <Button onClick={model.accept.bind(model)} />;
      `,
    );

    expect(messages).toEqual([]);
  });

  it('reports plain methods and rejects a different decorator merely named bound', () => {
    const messages = lint(
      'rejected',
      `
      import { bound as realBound } from '@codexo/exojs';
      declare const Button: any;
      function bound(_method: Function, _context: ClassMethodDecoratorContext): void {}
      class Model {
        count = 0;
        plain() { this.count++; }
        @bound fake() { this.count++; }
        @realBound good() { this.count++; }
        get snapshot() { return this.count; }
      }
      const model = new Model();
      const a = <Button onClick={model.plain} />;
      const b = <Button onClick={model.fake} />;
      const c = <Button value={model.snapshot} />;
      const d = <Button onClick={model.good} />;
      `,
    );

    expect(messages.map(message => message.messageId)).toEqual(['unbound', 'unbound']);
    expect(messages.every(message => message.ruleId === 'exojs-types/no-unbound-jsx-callback')).toBe(true);
  });

  it('preserves the general unbound-method check in React files', () => {
    expect(
      lint(
        'react-host',
        '/** @jsxImportSource react */\ndeclare const Button: any; class Model { run() {} } const model = new Model(); const node = <Button onClick={model.run} />;',
      ).map(message => message.messageId),
    ).toEqual(['unbound']);
  });

  it('resolves namespace and re-export aliases and keeps checks outside native JSX slots', () => {
    const messages = lint(
      'namespace',
      `
      import * as Exo from '@codexo/exojs';
      import { bindMethod } from './decorators';
      declare const Button: any;
      class Model {
        count = 0;
        @Exo.bound first() { this.count++; }
        @bindMethod second() { this.count++; }
        plain() { this.count++; }
      }
      const model = new Model();
      const a = <Button onClick={model.first} />;
      const b = <Button onClick={model.second} />;
      const outside = model.plain;
      `,
    );

    expect(messages.map(message => message.messageId)).toEqual(['unbound']);
  });
});
