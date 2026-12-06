import { runInNewContext } from 'node:vm';

import { describe, expect, it } from 'vitest';

import { createDecoratorPlugin } from '../src/decoratorPlugin.js';

describe('standard decorator lowering', () => {
  it('executes modern accessor contexts and instance initialization without legacy metadata', () => {
    const result = createDecoratorPlugin().transform(
      `
      const contexts: string[] = [];
      function observe(value: ClassAccessorDecoratorTarget<object, number>, context: ClassAccessorDecoratorContext<object, number>) {
        contexts.push(context.kind);
        return { init(initial: number) { return initial * 2; }, get: value.get, set: value.set };
      }
      class Model { @observe accessor value = 5; }
      const first = new Model();
      const second = new Model();
      first.value = 12;
      globalThis.result = [first.value, second.value, contexts.join(',')];
      `,
      '/app/model.ts',
    );

    expect(result).not.toBeNull();
    const sandbox: { result?: unknown } = {};

    runInNewContext(result!.code, sandbox);
    expect(sandbox.result).toEqual([12, 10, 'accessor']);
    expect(result!.code).not.toContain('design:type');
    expect(JSON.parse(result!.map).sources).toEqual(['/app/model.ts']);
  });

  it('preserves JSX for the ordinary chosen runtime', () => {
    const result = createDecoratorPlugin().transform(
      '/** @jsxImportSource @codexo/exojs */\nclass Model { @observable accessor count = 1; }\nconst node = <Label text={() => String(model.count)} />;',
      '/app/hud.tsx',
    );

    expect(result!.code).toContain('<Label');
    expect(result!.code).not.toContain('react/jsx-runtime');
    expect(result!.code).not.toContain('@observable');
  });

  it('leaves undecorated and source-string inputs to the existing pipeline', () => {
    const plugin = createDecoratorPlugin();

    expect(plugin.transform("import { Observable } from '@codexo/exojs';", '/app/plain.ts')).toBeNull();
    expect(plugin.transform('@observable accessor value = 1;', '/app/source.ts?raw')).toBeNull();
    expect(plugin.transform('@observable accessor value = 1;', '/app/source.ts?worker')).toBeNull();
    expect(plugin.transform('@observable accessor value = 1;', '/app/style.css')).toBeNull();
  });
});
