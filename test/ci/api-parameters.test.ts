// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import ts from 'typescript';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildCallableMember, convertEntryPoints } from '../../site/scripts/build-api';

const fixture = `
export type RequiredTail = [name: string];

export class Parameters {
  constructor(public readonly name = 'voice', public readonly options = { gain: 1 }) {}
  trailing(count = 1): number { return count; }
  beforeRequired(count = 1, name: string): string { return name + count; }
  required(count: number, name: string): string { return name + count; }
  optional(name?: string): string | undefined { return name; }
  rest(name = 'voice', ...values: number[]): string { return name + values.join(','); }
  tupleRest(count = 1, ...required: [name: string]): string { return required[0] + count; }
  aliasedRest(count = 1, ...required: RequiredTail): string { return required[0] + count; }
  optionalRest(count = 1, ...values: [name?: string, ...numbers: number[]]): number { return count + values.length; }
  unionRest(count = 1, ...values: [] | [name: string]): number { return count + values.length; }
  genericRest<Values extends unknown[]>(count = 1, ...values: Values): number { return count + values.length; }
  constrainedRest<Values extends [string]>(count = 1, ...values: Values): number { return count + values.length; }
  readonlyRest(count = 1, ...values: readonly number[]): number { return count + values.length; }
  trailingRequired(count = 1, ...values: [...numbers: number[], name: string]): number { return count + values.length; }
  unionRequired(count = 1, ...values: [name: string] | [name: string, extra: number]): number { return count + values.length; }
  defaultCallback(observe: (sample: number) => void = () => {}, name: string): void { observe(name.length); }
  defaultUnion(count: number | undefined = 1, name: string): string { return name + count; }
  callback(observe: (name?: string, ...values: number[]) => void): void { observe(); }
}

export class PositionalConstructor {
  constructor(public readonly count = 1, public readonly name: string) {}
}
`;

describe('API documentation parameter contracts', () => {
  let directory: string;
  let project: Awaited<ReturnType<typeof convertEntryPoints>>;
  const compilerParameters = new Map<string, readonly ts.ParameterDeclaration[]>();

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'exojs-api-parameters-'));
    const entryPoint = join(directory, 'fixture.ts');
    const tsconfig = join(directory, 'tsconfig.json');
    writeFileSync(entryPoint, fixture);
    writeFileSync(
      tsconfig,
      JSON.stringify({
        compilerOptions: { strict: true, target: 'ES2022', module: 'ESNext', types: [] },
        files: ['fixture.ts'],
      }),
    );

    const program = ts.createProgram([entryPoint], {
      strict: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      types: [],
      declaration: true,
      emitDeclarationOnly: true,
    });
    expect(ts.getPreEmitDiagnostics(program).map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'))).toEqual([]);
    const emitted = program.emit(undefined, (fileName, content) => {
      if (!fileName.endsWith('.d.ts')) {
        return;
      }

      const declaration = ts.createSourceFile(fileName, content, ts.ScriptTarget.ES2022, true);

      for (const statement of declaration.statements) {
        if (ts.isClassDeclaration(statement) && statement.name?.text === 'Parameters') {
          for (const member of statement.members) {
            if (ts.isMethodDeclaration(member) && ts.isIdentifier(member.name)) {
              compilerParameters.set(member.name.text, member.parameters);
            }
          }
        }
      }
    });
    expect(emitted.emitSkipped).toBe(false);
    project = await convertEntryPoints([entryPoint], tsconfig);
  }, 30_000);

  afterAll(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  const declarationFor = (name: string) => {
    const declaration = project.getChildByName(name);

    return declaration?.isDeclaration() ? declaration : undefined;
  };

  const member = (name: string) => {
    const declaration = declarationFor(name);
    const signature = declaration?.signatures?.[0];

    if (!declaration || !signature) {
      throw new Error(`Missing TypeDoc fixture signature: ${name}`);
    }

    const result = buildCallableMember(declaration.name === 'constructor' ? 'new' : declaration.name, signature, declaration.comment);
    expect(result.signatureTokens.map(token => token.text).join('')).toBe(result.signature);

    return result;
  };

  it('uses real TypeDoc default initializers for optional constructor arguments', () => {
    const parameter = declarationFor('Parameters.constructor')?.signatures?.[0]?.parameters?.[0];
    expect(parameter?.flags.isOptional).toBe(false);
    expect(parameter?.defaultValue).toBe("'voice'");
    const constructor = member('Parameters.constructor');

    expect(constructor.signature).toBe('new(name?: string, options?: { gain: number }): Parameters');
    expect(constructor.params).toEqual([
      { name: 'name', type: 'string', optional: true },
      { name: 'options', type: '{ gain: number }', optional: true },
    ]);
  });

  it('makes a trailing default omittable in signatures and metadata', () => {
    const method = member('Parameters.trailing');

    expect(method.signature).toBe('trailing(count?: number): number');
    expect(method.params).toEqual([{ name: 'count', type: 'number', optional: true }]);
  });

  it('keeps defaults before required arguments positional and accepts undefined', () => {
    const method = member('Parameters.beforeRequired');

    expect(method.signature).toBe('beforeRequired(count: number | undefined, name: string): string');
    expect(method.params).toEqual([
      { name: 'count', type: 'number | undefined', optional: false },
      { name: 'name', type: 'string', optional: false },
    ]);
    expect(member('PositionalConstructor.constructor').signature).toBe(
      'new(count: number | undefined, name: string): PositionalConstructor',
    );
  });

  it('preserves explicit optional and required arguments', () => {
    const optional = member('Parameters.optional');
    const required = member('Parameters.required');

    expect(optional.signature).toBe('optional(name?: string): string | undefined');
    expect(optional.params).toEqual([{ name: 'name', type: 'string', optional: true }]);
    expect(required.signature).toBe('required(count: number, name: string): string');
    expect(required.params.every(parameter => !parameter.optional)).toBe(true);
  });

  it('retains the rest marker without treating a rest array as a required argument', () => {
    const method = member('Parameters.rest');

    expect(method.signature).toBe('rest(name?: string, ...values: number[]): string');
    expect(method.params).toEqual([
      { name: 'name', type: 'string', optional: true },
      { name: 'values', type: 'number[]', optional: false },
    ]);
  });

  it('keeps a default before a required rest tuple positional', () => {
    const method = member('Parameters.tupleRest');

    expect(method.signature).toBe('tupleRest(count: number | undefined, ...required: [name: string]): string');
    expect(method.params[0]).toEqual({ name: 'count', type: 'number | undefined', optional: false });
    expect(member('Parameters.aliasedRest').signature).toBe('aliasedRest(count: number | undefined, ...required: RequiredTail): string');
  });

  it('allows defaults before rest tuples that accept no arguments', () => {
    expect(member('Parameters.optionalRest').signature).toBe(
      'optionalRest(count?: number, ...values: [name?: string, ...numbers: number[]]): number',
    );
    expect(member('Parameters.unionRest').signature).toBe('unionRest(count?: number, ...values: [] | [name: string]): number');
  });

  it('preserves type precedence and existing undefined unions for positional defaults', () => {
    expect(member('Parameters.defaultCallback').signature).toBe(
      'defaultCallback(observe: ((sample: number) => void) | undefined, name: string): void',
    );
    expect(member('Parameters.defaultUnion').signature).toBe('defaultUnion(count: number | undefined, name: string): string');
  });

  it('does not make generic rest arguments required from their constraint', () => {
    for (const name of ['genericRest', 'constrainedRest']) {
      const method = member(`Parameters.${name}`);

      expect(method.signature).toContain('(count?: number, ...values: Values)');
      expect(method.params[0]).toEqual({ name: 'count', type: 'number', optional: true });
    }
  });

  it.each(['readonlyRest', 'trailingRequired', 'unionRequired'])('matches compiler declaration arity for %s', name => {
    const emitted = compilerParameters.get(name)?.[0];
    const method = member(`Parameters.${name}`);

    expect(emitted).toBeDefined();
    expect(emitted?.questionToken).toBeDefined();
    expect(method.params[0]).toEqual({ name: 'count', type: emitted?.type?.getText(), optional: Boolean(emitted?.questionToken) });
    expect(method.signature).toContain(`${name}(count?: number, ...values: `);
  });

  it('preserves explicit optional and rest parameters in callback types', () => {
    const method = member('Parameters.callback');

    expect(method.signature).toBe('callback(observe: (name?: string, ...values: number[]) => void): void');
    expect(method.params).toEqual([{ name: 'observe', type: '(name?: string, ...values: number[]) => void', optional: false }]);
  });
});
