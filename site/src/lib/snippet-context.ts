import ts from 'typescript';

import { readSnippetSource, snippetRegionLines } from './source-snippets';

const EXAMPLE_ONLY_MODULES = new Set(['@codexo/exojs-assets', '@examples/runtime']);

const exampleDependency = (name: string): boolean =>
  EXAMPLE_ONLY_MODULES.has(name) || name.startsWith('@examples/') || name.startsWith('@codexo/exojs-assets/');

export const requiresPlayground = (text: string): boolean =>
  /(?:vendor\/|guide-art\/)/u.test(text) ||
  ts.preProcessFile(text, true, true).importedFiles.some(({ fileName }) => exampleDependency(fileName) || fileName.startsWith('.'));

/** What a listing needs besides the lines it shows. */
export interface SnippetContext {
  /** `program` starts an application on its own, `module` is complete, `excerpt` depends on the rest of its file. */
  readonly kind: 'program' | 'module' | 'excerpt';
  /** Import statements for names the listing uses without importing them. */
  readonly imports: readonly string[];
  /** Names the listing reads that the same source file declares outside the region. */
  readonly declaredElsewhere: readonly string[];
  /** The class or function body the lines belong to, for example `PlayScene.update()`. */
  readonly enclosing: string | null;
  /** Whether the listing needs the demo media library or the example helpers, which are not on npm. */
  readonly needsExampleProject: boolean;
}

/** A Guide listing can be copied on its own only if it includes its dependencies. */
export const describeListing = (code: string, context: SnippetContext) => {
  const { kind, needsExampleProject, imports } = context;
  const local = /(?:from\s+|import\s*\(?\s*)['"]\./u.test(code);
  const assets =
    /['"`][^'"\n`]*\.(?:ldtk|tmj|tmx|tsj|glb|gltf|png|jpe?g|webp|svg|ogg|mp3|wav|flac|mp4|webm|woff2?|ttf|otf|fnt|json|aseprite|wgsl|glsl|ktx2?)(?:[?#][^'"\n`]*)?['"`]/iu.test(
      code,
    );
  const packages = [...new Set(imports.map(statement => statement.split("'")[1]))];
  let label = 'Module';

  if (kind === 'excerpt') {
    label = 'Excerpt';
  } else if (needsExampleProject || local) {
    label = 'Project file';
  } else if (assets) {
    label = 'Needs assets';
  } else if (kind === 'program') {
    label = 'Complete';
  }

  return { label, local, assets, packages };
};

/** Single-file program: enough to resolve names lexically, without reading the engine or any dependency. */
const bindSource = (fileName: string, text: string): { file: ts.SourceFile; checker: ts.TypeChecker } => {
  const file = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const host: ts.CompilerHost = {
    ...ts.createCompilerHost({}),
    fileExists: name => name === fileName,
    getSourceFile: name => (name === fileName ? file : undefined),
    readFile: () => undefined,
  };
  const program = ts.createProgram(
    [fileName],
    { noLib: true, noResolve: true, jsx: ts.JsxEmit.Preserve, target: ts.ScriptTarget.Latest },
    host,
  );

  return { file, checker: program.getTypeChecker() };
};

const importStatement = (declaration: ts.ImportDeclaration, names: ReadonlySet<string>): string => {
  const clause = declaration.importClause;
  const from = declaration.moduleSpecifier.getText().replaceAll('"', "'");
  const parts: string[] = [];

  if (clause?.name && names.has(clause.name.text)) {
    parts.push(clause.name.text);
  }

  if (clause?.namedBindings && ts.isNamespaceImport(clause.namedBindings) && names.has(clause.namedBindings.name.text)) {
    parts.push(clause.namedBindings.getText());
  }

  if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
    const specifiers = clause.namedBindings.elements.filter(element => names.has(element.name.text)).map(element => element.getText());

    if (specifiers.length > 0) {
      parts.push(`{ ${specifiers.join(', ')} }`);
    }
  }

  return `import ${clause?.phaseModifier === ts.SyntaxKind.TypeKeyword ? 'type ' : ''}${parts.join(', ')} from ${from};`;
};

const enclosingLabel = (file: ts.SourceFile, start: number, end: number): string | null => {
  const names: string[] = [];

  const visit = (node: ts.Node): void => {
    if (node.getStart(file) >= start || node.end <= end) {
      return;
    }

    if (ts.isClassDeclaration(node) && node.name) {
      names.push(node.name.text);
    } else if ((ts.isMethodDeclaration(node) || ts.isFunctionDeclaration(node)) && node.name) {
      names.push(`${node.name.getText(file)}()`);
    } else if (ts.isConstructorDeclaration(node)) {
      names.push('constructor()');
    } else if (ts.isVariableDeclaration(node) && node.initializer && ts.isArrowFunction(node.initializer)) {
      names.push(`${node.name.getText(file)}()`);
    }

    ts.forEachChild(node, visit);
  };

  ts.forEachChild(file, visit);

  return names.length > 0 ? names.join('.') : null;
};

/** Describe a region from the text of its source file. */
export const describeSnippetText = (text: string, filePath: string, region: string): SnippetContext => {
  const { first, last } = snippetRegionLines(text, filePath, region);
  const { file, checker } = bindSource(filePath, text);
  const starts = file.getLineStarts();
  const start = starts[first];
  const end = last + 1 < starts.length ? starts[last + 1] : text.length;
  const inside = (node: ts.Node): boolean => node.getStart(file) >= start && node.end <= end;
  const imported = new Map<ts.ImportDeclaration, Set<string>>();
  const elsewhere = new Set<string>();
  const modules = new Set<string>();
  let startsApplication = false;

  const reference = (node: ts.Identifier): void => {
    const symbol = ts.isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node);
    const declaration = symbol?.declarations?.find(item => item.getSourceFile() === file);

    if (!declaration || symbol?.declarations?.some(inside)) {
      return;
    }

    let owner: ts.Node = declaration;

    while (owner.parent && !ts.isImportDeclaration(owner) && !ts.isSourceFile(owner)) {
      owner = owner.parent;
    }

    if (ts.isImportDeclaration(owner)) {
      const names = imported.get(owner) ?? new Set<string>();

      imported.set(owner, names.add(node.text));
    } else if (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) {
      if (node.parent.expression.kind === ts.SyntaxKind.ThisKeyword) {
        elsewhere.add(`this.${node.text}`);
      }
    } else if (declaration.end <= start || declaration.getStart(file) >= end) {
      elsewhere.add(node.text);
    }
  };

  const visit = (node: ts.Node): void => {
    if (node.end <= start || node.getStart(file) >= end) {
      return;
    }

    if (inside(node)) {
      if (ts.isImportDeclaration(node)) {
        modules.add((node.moduleSpecifier as ts.StringLiteral).text);

        return;
      }

      if (ts.isIdentifier(node)) {
        reference(node);
      } else if (
        ts.isAwaitExpression(node) &&
        /^\w+\.start\(/u.test(node.expression.getText(file)) &&
        !ts.findAncestor(node, ts.isFunctionLike)
      ) {
        startsApplication = true;
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(file);

  for (const declaration of imported.keys()) {
    modules.add((declaration.moduleSpecifier as ts.StringLiteral).text);
  }

  const enclosing = enclosingLabel(file, start, end);
  const imports = [...imported].sort(([a], [b]) => a.pos - b.pos).map(([declaration, names]) => importStatement(declaration, names));
  const module =
    file.statements.every(inside) ||
    file.statements.some(
      statement =>
        inside(statement) &&
        ts.canHaveModifiers(statement) &&
        ts.getModifiers(statement)?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword),
    );
  const complete = startsApplication ? 'program' : 'module';

  return {
    kind: imports.length === 0 && elsewhere.size === 0 && enclosing === null && (startsApplication || module) ? complete : 'excerpt',
    imports,
    declaredElsewhere: [...elsewhere],
    enclosing,
    needsExampleProject: [...modules].some(exampleDependency),
  };
};

/** Describe a region of a file below the repository root. */
export const describeSnippet = (filePath: string, region: string): SnippetContext =>
  describeSnippetText(readSnippetSource(filePath), filePath, region);
