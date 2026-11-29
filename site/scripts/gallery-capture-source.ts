import ts from 'typescript';

/** The public snapshot condenses imports; compare emitted code without erasing string contents. */
export const isSameCaptureSource = (authored: string, served: string): boolean => {
  const emit = (source: string): string =>
    ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, removeComments: true },
      transformers: {
        after: [
          context => file =>
            ts.visitNode(file, function visit(node: ts.Node): ts.VisitResult<ts.Node> {
              if (ts.isNamedImports(node)) {
                return ts.factory.updateNamedImports(node, ts.factory.createNodeArray(node.elements, false));
              }

              return ts.visitEachChild(node, visit, context);
            }) as ts.SourceFile,
        ],
      },
    }).outputText;

  return emit(authored) === emit(served);
};
