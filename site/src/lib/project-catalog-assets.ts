import type { ContentManifest } from '../../../packages/exojs-assets/src/content';

const assetPackage = '@codexo/exojs-assets';

/** Dynamic access retains its possible category or catalog, while literal access can ship only the named descriptor. */
export const referencedCatalogPaths = async (
  sources: readonly { readonly path: string; readonly source: string }[],
  manifest: ContentManifest,
): Promise<Set<string>> => {
  const ts = await import('typescript');
  const paths = new Set<string>();

  const add = (category?: string, key?: string): void => {
    for (const entry of manifest.entries) {
      const matchesCategory = category === 'fixtures' ? typeof entry.media?.fixture === 'string' : !category || entry.category === category;

      if (matchesCategory && (!key || entry.key === key)) {
        paths.add(entry.path);
      }
    }
  };

  for (const { path, source } of sources) {
    if (!source.includes(assetPackage)) {
      continue;
    }

    const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
    const aliases = new Set<string>();
    const declarations = new Set<unknown>();
    const nameOf = (node: import('typescript').Node): string | undefined =>
      ts.isStringLiteralLike(node) || ts.isIdentifier(node) ? node.text : undefined;

    const visit = (node: import('typescript').Node): void => {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        const module = node.moduleSpecifier && nameOf(node.moduleSpecifier);

        if (module === assetPackage || module?.startsWith(`${assetPackage}/`)) {
          const category = module.slice(assetPackage.length + 1);

          if (category && !manifest.entries.some(entry => entry.category === category)) {
            if (category === 'fixtures') {
              add(category);
            }

            return;
          }

          if (ts.isImportDeclaration(node)) {
            if (node.importClause?.isTypeOnly) {
              return;
            }

            const bindings = node.importClause?.namedBindings;

            if (!bindings || ts.isNamespaceImport(bindings)) {
              if (bindings) {
                add(category);
              }

              return;
            }

            for (const binding of bindings.elements) {
              if (binding.isTypeOnly) {
                continue;
              }

              const exported = (binding.propertyName ?? binding.name).text;

              if (category) {
                add(category, exported);
              } else if (exported === 'assets') {
                aliases.add(binding.name.text);
                declarations.add(binding.name);
                declarations.add(binding.propertyName);
              }
            }
          } else if (category && node.exportClause && ts.isNamedExports(node.exportClause)) {
            for (const binding of node.exportClause.elements) {
              if (!binding.isTypeOnly && !node.isTypeOnly) {
                add(category, (binding.propertyName ?? binding.name).text);
              }
            }
          } else if (!node.isTypeOnly) {
            add(category);
          }
        }
      }

      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const specifier = node.arguments[0];

        if (
          specifier &&
          ts.isStringLiteralLike(specifier) &&
          (specifier.text === assetPackage || specifier.text.startsWith(`${assetPackage}/`))
        ) {
          add(specifier.text.slice(assetPackage.length + 1));
        }
      }

      ts.forEachChild(node, visit);
    };

    visit(file);

    const access = (node: import('typescript').Node): [import('typescript').Node, string | undefined] | undefined => {
      const parent = node.parent;

      if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
        return [parent, parent.name.text];
      }

      if (ts.isElementAccessExpression(parent) && parent.expression === node) {
        return [parent, ts.isStringLiteralLike(parent.argumentExpression) ? parent.argumentExpression.text : undefined];
      }

      return undefined;
    };

    const uses = (node: import('typescript').Node): void => {
      const propertyName = node.parent && ts.isPropertyAccessExpression(node.parent) && node.parent.name === node;

      if (ts.isIdentifier(node) && aliases.has(node.text) && !propertyName && !declarations.has(node)) {
        const category = access(node);
        const key = category && access(category[0]);

        add(category?.[1], key?.[1]);
      }

      ts.forEachChild(node, uses);
    };

    if (aliases.size) {
      uses(file);
    }
  }

  return paths;
};
