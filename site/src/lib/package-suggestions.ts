import type ts from 'typescript';

export interface PackageSuggestion {
  name: string;
  source: string;
  typeOnly: boolean;
  offset: number;
}

export const packageSuggestions = (
  compiler: typeof ts,
  service: ts.LanguageService,
  libs: Record<string, { content: string }>,
  file: string,
  offset: number,
  prefix: string,
  modules: boolean,
): PackageSuggestion[] => {
  const program = service.getProgram();
  const model = program?.getSourceFile(file);

  if (!program || !model) {
    return [];
  }

  const checker = program.getTypeChecker();
  const suggestions: PackageSuggestion[] = [];
  const search = prefix.toLowerCase();
  let inType = false;
  const visible = new Set<string>();
  let insert = compiler.getShebang(model.text)?.length ?? 0;

  if (insert) {
    insert = model.text.indexOf('\n') + 1;
  }

  if (!modules) {
    const atCursor = (node: ts.Node): ts.Identifier | undefined => {
      if (offset <= node.pos || offset > node.end) {
        return;
      }

      return compiler.isIdentifier(node) ? node : compiler.forEachChild(node, atCursor);
    };

    const identifier = atCursor(model);

    if (!identifier || (compiler.isPropertyAccessExpression(identifier.parent) && identifier.parent.name === identifier)) {
      return [];
    }

    if (compiler.findAncestor(identifier, compiler.isImportDeclaration)) {
      return [];
    }

    inType = compiler.isPartOfTypeNode(identifier);

    for (const symbol of checker.getSymbolsInScope(
      identifier,
      compiler.SymbolFlags.Type | compiler.SymbolFlags.Value | compiler.SymbolFlags.Alias,
    )) {
      // DOM globals such as Text can be shadowed by a module import.
      if (symbol.declarations?.some(declaration => declaration.getSourceFile() === model)) {
        visible.add(symbol.name);
      }
    }

    for (const statement of model.statements) {
      if (!compiler.isExpressionStatement(statement) || !compiler.isStringLiteral(statement.expression)) {
        break;
      }

      insert = statement.end;
    }
  }

  // The selected vendor tree exposes only package roots and generated public shims outside dist.
  for (const [path, lib] of Object.entries(libs)) {
    const match = /^file:\/\/\/node_modules\/(@codexo\/exojs(?:-[\w-]+)?)\/(?!dist\/)(package\.json|.+\.d\.ts)$/.exec(path);

    if (!match || !libs[`file:///node_modules/${match[1]}/package.json`]) {
      continue;
    }

    const [, pkg, entry] = match;
    const root = entry === 'package.json';
    const source = root ? pkg : `${pkg}/${entry.slice(0, -5)}`;

    if (modules) {
      if (source.startsWith(prefix)) {
        suggestions.push({ name: source, source, typeOnly: false, offset: 0 });
      }

      continue;
    }

    const types = root ? (JSON.parse(lib.content) as { types: string }).types : '';
    const target = root ? path.replace(/package\.json$/, types.replace(/^\.\//, '')) : path;
    const declaration = program.getSourceFile(target);
    const symbol = declaration && checker.getSymbolAtLocation(declaration);

    if (!symbol) {
      continue;
    }

    for (const item of checker.getExportsOfModule(symbol)) {
      const name = item.name;

      if (!name.toLowerCase().startsWith(search) || visible.has(name) || name === 'default') {
        continue;
      }

      const original = item.flags & compiler.SymbolFlags.Alias ? checker.getAliasedSymbol(item) : item;
      const typeOnly =
        !(original.flags & compiler.SymbolFlags.Value) || !!item.declarations?.some(compiler.isTypeOnlyImportOrExportDeclaration);

      if (inType ? !(original.flags & compiler.SymbolFlags.Type) : typeOnly) {
        continue;
      }

      suggestions.push({ name, source, typeOnly, offset: insert });
      visible.add(name);
    }
  }

  return suggestions;
};
