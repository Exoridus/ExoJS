import { createRequire } from 'node:module';

import type { Rule } from 'eslint';
import type ts from 'typescript';

interface TypedServices {
  readonly program?: ts.Program;
  readonly esTreeNodeToTSNodeMap?: ReadonlyMap<object, ts.Node>;
}

const require = createRequire(import.meta.url);

/** An opt-in type-aware check for methods passed as native JSX callbacks. */
export const noUnboundJsxCallback: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: { description: 'Require native JSX method callbacks to preserve their receiver.' },
    schema: [{ type: 'object', properties: { ignoreStatic: { type: 'boolean' } }, additionalProperties: false }],
    messages: {
      unbound:
        'This method may lose its receiver. Use an arrow field, a wrapper, .bind(), this: void, or @bound for a native JSX callback.',
    },
  },
  create(context) {
    const services = context.sourceCode.parserServices as TypedServices;
    const program = services.program;
    const map = services.esTreeNodeToTSNodeMap;

    if (program === undefined || map === undefined) {
      throw new Error('exojs-types/no-unbound-jsx-callback requires TypeScript parser services with a project.');
    }

    const pragma = /@jsxImportSource\s+(\S+)/.exec(context.sourceCode.text)?.[1];
    const importSource = pragma ?? program.getCompilerOptions().jsxImportSource;

    // Loaded only by the explicitly enabled typed rule; the default rule tiers remain syntax-only.
    const typescript = require('typescript') as typeof ts;

    const checker = program.getTypeChecker();
    const canonicalBound = new Set<ts.Symbol>();

    const resolveAlias = (symbol: ts.Symbol): ts.Symbol => {
      const seen = new Set<ts.Symbol>();

      while ((symbol.flags & typescript.SymbolFlags.Alias) !== 0 && !seen.has(symbol)) {
        seen.add(symbol);
        symbol = checker.getAliasedSymbol(symbol);
      }

      return symbol;
    };

    for (const file of program.getSourceFiles()) {
      for (const statement of file.statements) {
        if (
          (!typescript.isImportDeclaration(statement) && !typescript.isExportDeclaration(statement)) ||
          statement.moduleSpecifier === undefined ||
          !typescript.isStringLiteral(statement.moduleSpecifier) ||
          statement.moduleSpecifier.text !== '@codexo/exojs'
        ) {
          continue;
        }

        const module = checker.getSymbolAtLocation(statement.moduleSpecifier);
        const exported = module === undefined ? undefined : checker.getExportsOfModule(module).find(symbol => symbol.name === 'bound');

        if (exported !== undefined) {
          canonicalBound.add(resolveAlias(exported));
        }
      }
    }

    const isBound = (symbol: ts.Symbol): boolean =>
      (symbol.declarations ?? []).some(declaration => {
        if (!typescript.canHaveDecorators(declaration)) {
          return false;
        }

        return (typescript.getDecorators(declaration) ?? []).some(decorator => {
          const decoratorSymbol = checker.getSymbolAtLocation(decorator.expression);

          return decoratorSymbol !== undefined && canonicalBound.has(resolveAlias(decoratorSymbol));
        });
      });

    const inheritedBinding = (type: ts.Type, name: string, seen = new Set<ts.Type>()): boolean => {
      if (seen.has(type)) {
        return false;
      }

      seen.add(type);
      const symbol = type.getProperty(name);

      if (symbol !== undefined && isBound(symbol)) {
        return true;
      }

      return type.isClassOrInterface() && (type.getBaseTypes() ?? []).some(base => inheritedBinding(base, name, seen));
    };

    const isSafeNativeCallback = (node: object): boolean => {
      if (importSource !== '@codexo/exojs') {
        return false;
      }

      const expression = map.get(node);

      if (
        expression === undefined ||
        (!typescript.isPropertyAccessExpression(expression) && !typescript.isElementAccessExpression(expression))
      ) {
        return false;
      }

      let direct: ts.Node = expression;

      while (typescript.isParenthesizedExpression(direct.parent) || typescript.isAsExpression(direct.parent)) {
        direct = direct.parent;
      }

      if (!typescript.isJsxExpression(direct.parent) || !typescript.isJsxAttribute(direct.parent.parent)) {
        return false;
      }

      const symbol = checker.getSymbolAtLocation(expression);

      return symbol !== undefined && inheritedBinding(checker.getTypeAtLocation(expression.expression), symbol.name);
    };

    const upstream = (
      require('typescript-eslint') as {
        plugin: { rules: Record<string, Rule.RuleModule> };
      }
    ).plugin.rules['unbound-method'];

    if (upstream === undefined) {
      throw new Error('exojs-types/no-unbound-jsx-callback requires the typescript-eslint unbound-method rule.');
    }

    // Preserve the general rule everywhere; only a proven native @bound slot suppresses its report.
    const delegated = Object.create(context) as Rule.RuleContext;

    Object.defineProperty(delegated, 'report', {
      value: (descriptor: Rule.ReportDescriptor): void => {
        if ('node' in descriptor && isSafeNativeCallback(descriptor.node)) {
          return;
        }

        context.report({ ...descriptor, messageId: 'unbound' });
      },
    });

    return upstream.create(delegated);
  },
};
