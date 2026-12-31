import { globSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';

import ts from 'typescript';

import { domainFor, DOMAINS } from './domains.ts';

interface Edge {
  from: string;
  to: string;
  type: boolean;
}

export const invalidEdge = ({ from, to, type }: Edge): boolean => {
  const internal = (root: string): boolean => from.startsWith(root);
  const target = (root: string): boolean => to.startsWith(root);
  const importer = /^src\/importers\/[^/]+\//.exec(to)?.[0];

  if (importer && !internal(importer)) {
    return true;
  }

  if (target('src/tilemap/physics/') && !internal('src/tilemap/physics/')) {
    return true;
  }

  if (target('src/vfx/lighting/') && !internal('src/vfx/lighting/')) {
    return true;
  }

  if (type) {
    return false;
  }

  if (target('src/debug/') && !internal('src/debug/')) {
    return true;
  }

  if (target('src/physics/') && !internal('src/physics/') && !internal('src/debug/physics/') && !internal('src/tilemap/physics/')) {
    return true;
  }

  if ((internal('src/physics/2d/') && target('src/physics/3d/')) || (internal('src/physics/3d/') && target('src/physics/2d/'))) {
    return true;
  }

  if (target('src/rendering/3d/') && (internal('src/lighting/') || internal('src/animation/') || internal('src/skeleton/'))) {
    return true;
  }

  if (
    target('src/vfx/3d/') &&
    internal('src/vfx/') &&
    !internal('src/vfx/formats/') &&
    !internal('src/vfx/3d/') &&
    !internal('src/vfx/lighting/')
  ) {
    return true;
  }

  return false;
};

const specifiers = (source: ts.SourceFile, add: (specifier: string, type: boolean, reexport: boolean) => void): void => {
  const walk = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
      const clause = n.importClause;
      const named = clause?.namedBindings;
      const type =
        clause?.isTypeOnly === true ||
        (!clause?.name && !!named && ts.isNamedImports(named) && named.elements.length > 0 && named.elements.every(e => e.isTypeOnly));
      add(n.moduleSpecifier.text, type, false);
    } else if (ts.isExportDeclaration(n) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) {
      const named = n.exportClause;
      add(n.moduleSpecifier.text, n.isTypeOnly || (!!named && ts.isNamedExports(named) && named.elements.every(e => e.isTypeOnly)), true);
    } else if (
      ts.isCallExpression(n) &&
      n.expression.kind === ts.SyntaxKind.ImportKeyword &&
      n.arguments[0] &&
      ts.isStringLiteralLike(n.arguments[0])
    ) {
      add(n.arguments[0].text, false, false);
    } else if (ts.isImportTypeNode(n) && ts.isLiteralTypeNode(n.argument) && ts.isStringLiteral(n.argument.literal)) {
      add(n.argument.literal.text, true, false);
    }

    ts.forEachChild(n, walk);
  };

  walk(source);
};

export const checkDomainEdges = (): void => {
  const files = new Set(globSync('src/**/*.{ts,tsx,mjs,frag,vert,wgsl}').map(name => name.replaceAll('\\', '/')));
  const entries = JSON.parse(readFileSync('package.json', 'utf8')).exports as Record<string, { types: string } | string>;
  const graph = new Map<string, Set<string>>();
  const errors: string[] = [];
  let types = 0;
  let values = 0;

  for (const [id, domain] of Object.entries(DOMAINS)) {
    for (const entry of domain.entries) {
      const target = entries[`./${entry}`];

      if (!target || typeof target === 'string' || domainFor(target.types.replace('./dist/esm/', 'src/').replace('.d.ts', '.ts')) !== id) {
        errors.push(`Unmapped entry ${entry}`);
      }
    }
  }

  for (const from of files) {
    if (!/\.tsx?$/.test(from)) {
      continue;
    }

    const source = ts.createSourceFile(from, readFileSync(from, 'utf8'), ts.ScriptTarget.Latest);
    const deps = new Set<string>();
    graph.set(from, deps);
    specifiers(source, (specifier, type, reexport) => {
      const bare = specifier.split('?')[0]!;
      const base = bare.startsWith('#') ? posix.join('src', bare.slice(1)) : posix.join(posix.dirname(from), bare);
      const to = [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find(f => files.has(f));

      if (!to) {
        if (!type || !bare.startsWith('@')) {
          errors.push(`${from} unresolved ${specifier}`);
        }

        return;
      }

      if (!reexport && /\/(?:index|public|sdk)\.ts$/.test(to)) {
        errors.push(`${from} imports barrel ${to}`);
      }

      if (invalidEdge({ from, to, type })) {
        errors.push(`${from} -> ${to}${type ? ' (type)' : ''}`);
      }

      if (type) {
        types++;
      } else {
        values++;
        deps.add(to);
      }
    });
  }

  const closure = (entry: string): Set<string> => {
    const seen = new Set([entry]);

    for (const file of seen) {
      for (const child of graph.get(file) ?? []) {
        seen.add(child);
      }
    }

    return seen;
  };

  for (const [root, forbidden] of [
    [
      'src/index.ts',
      /^src\/(?:importers|lighting|skeleton|physics|navigation|vfx|tilemap|rendering\/3d|audio\/(?:dsp|music)|assets\/exopack)\//,
    ],
    ['src/vfx/index.ts', /^src\/(?:rendering\/3d|vfx\/3d|lighting)\//],
    ['src/physics/shared.ts', /^src\/physics\/(?:2d|3d)\//],
    ['src/assets/formats/index.ts', /^src\/(?:importers|rendering|audio\/(?:dsp|music))\//],
  ] as const) {
    for (const file of closure(root)) {
      if (forbidden.test(file)) {
        errors.push(`${root} reaches ${file}`);
      }
    }
  }

  // A type dependency never participates in evaluation. Check the runtime graph
  // separately, without treating a declaration cycle as an initialization cycle.
  for (const [from, deps] of graph) {
    const owner = domainFor(from);

    if (!owner) {
      continue;
    }

    for (const to of deps) {
      if (owner !== domainFor(to) && closure(to).has(from)) {
        errors.push(`Cross-domain value cycle through ${from} and ${to}`);
      }
    }
  }

  console.log({ values, types, errors: errors.length });

  if (errors.length) {
    throw new Error(errors.join('\n'));
  }
};
