import type { AssetModuleExport, AssetSchemaType } from './contract.js';

/** Code-unit order: locale-independent, so output is identical on every machine. */
export const compareText = (a: string, b: string): number => {
  if (a === b) {
    return 0;
  }

  return a < b ? -1 : 1;
};

export const quote = (value: string): string => `'${JSON.stringify(value).slice(1, -1).replaceAll('\\"', '"').replaceAll("'", "\\'")}'`;

const MAX_LINE = 140;
const IDENTIFIER = /^[\p{L}_$][\p{L}\p{N}_$]*$/u;
const PRIMITIVES = new Set(['boolean', 'never', 'number', 'string', 'unknown']);

export const propertyKey = (name: string): string => (IDENTIFIER.test(name) ? name : quote(name));

/** The imports a rendered module needs, merged by module and name; a value import wins over a type-only one. */
export class ImportSet {
  private readonly _byModule = new Map<string, Map<string, boolean>>();

  public add(entry: AssetModuleExport, typeOnly: boolean): void {
    const names = this._byModule.get(entry.module) ?? new Map<string, boolean>();

    names.set(entry.name, (names.get(entry.name) ?? true) && typeOnly);
    this._byModule.set(entry.module, names);
  }

  /** Every imported name, for keeping generated names apart from them. */
  public names(): Set<string> {
    return new Set([...this._byModule.values()].flatMap(names => [...names.keys()]));
  }

  /** The modules that import `name`, to detect one name imported from two modules. */
  public modulesOf(name: string): string[] {
    return [...this._byModule.entries()].filter(([, names]) => names.has(name)).map(([module]) => module);
  }

  /**
   * One import statement per module, ordered as the repository's import sorter
   * orders them (a package's subpaths before sibling packages), names sorted
   * case-insensitively.
   */
  public render(): string[] {
    const sortKey = (module: string): string => module.replaceAll('/', ' ');

    return [...this._byModule.entries()]
      .sort(([a], [b]) => compareText(sortKey(a), sortKey(b)))
      .map(([module, names]) => {
        const entries = [...names.entries()].sort(([a], [b]) => compareText(a.toLowerCase(), b.toLowerCase()) || compareText(a, b));

        if (entries.every(([, typeOnly]) => typeOnly)) {
          return `import type { ${entries.map(([name]) => name).join(', ')} } from '${module}';`;
        }

        return `import { ${entries.map(([name, typeOnly]) => (typeOnly ? `type ${name}` : name)).join(', ')} } from '${module}';`;
      });
  }
}

/**
 * Renders a schema type as TypeScript text, adding the imports it references
 * to `imports`. Literal unions and unions are sorted and deduplicated; object
 * members keep the analyzer's order.
 */
export const renderSchemaType = (type: AssetSchemaType, imports: ImportSet, indent = ''): string => {
  if ('literals' in type) {
    const values = [...new Set(type.literals)].sort(compareText);

    return values.length === 0 ? 'never' : values.map(quote).join(' | ');
  }

  if ('ref' in type) {
    if (type.from !== undefined) {
      imports.add({ module: type.from, name: type.ref }, true);
    } else if (!PRIMITIVES.has(type.ref)) {
      throw new Error(`The schema type "${type.ref}" is no primitive; name the module it is imported from.`);
    }

    return type.ref;
  }

  if ('array' in type) {
    const element = renderSchemaType(type.array, imports, indent);

    return /^[A-Za-z_$][\w$]*$/.test(element) ? `readonly ${element}[]` : `ReadonlyArray<${element}>`;
  }

  if ('union' in type) {
    const members = new Set(flatten(type.union).map(member => renderSchemaType(member, imports, indent)));

    if (members.size > 1) {
      members.delete('never');
    }

    return members.size === 0 ? 'never' : [...members].sort(compareText).join(' | ');
  }

  if (type.members.length === 0) {
    return 'Record<never, never>';
  }

  const inner = `${indent}  `;
  const lines = type.members.map(member =>
    declaration(
      `${inner}readonly ${propertyKey(member.name)}${member.optional === true ? '?' : ''}:`,
      renderSchemaType(member.type, imports, inner),
      inner,
    ),
  );

  return `{\n${lines.join('\n')}\n${indent}}`;
};

const flatten = (types: readonly AssetSchemaType[]): AssetSchemaType[] =>
  types.flatMap(type => ('union' in type ? flatten(type.union) : [type]));

/** The members of a rendered union, split at ` | ` outside single-quoted literals. */
const unionParts = (body: string): string[] => {
  const parts: string[] = [];
  let start = 0;
  let quoted = false;

  for (let index = 0; index < body.length; index++) {
    const char = body[index];

    if (quoted && char === '\\') {
      index++;
    } else if (char === "'") {
      quoted = !quoted;
    } else if (!quoted && body.startsWith(' | ', index)) {
      parts.push(body.slice(start, index));
      start = index + 3;
      index += 2;
    }
  }

  return [...parts, body.slice(start)];
};

/** `head body;`, breaking a long single-line union one member per line, as the formatter would. */
export const declaration = (head: string, body: string, indent: string): string => {
  const parts = body.includes('\n') ? [body] : unionParts(body);

  if (parts.length > 1 && `${head} ${body};`.length > MAX_LINE) {
    return `${head}\n${parts.map(member => `${indent}  | ${member}`).join('\n')};`;
  }

  return `${head} ${body};`;
};

/** `export interface` for a non-empty object schema, `export type` for anything else. */
export const renderSchemaDeclaration = (name: string, type: AssetSchemaType, imports: ImportSet): string => {
  const body = renderSchemaType(type, imports);

  return 'members' in type && type.members.length > 0 ? `export interface ${name} ${body}` : declaration(`export type ${name} =`, body, '');
};
