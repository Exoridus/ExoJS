import { cpSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';

import ts from 'typescript';

const wasmMagic = Buffer.from([0, 97, 115, 109]);
const archiveHeaders = [
  [0x1f, 0x8b], // gzip
  [0x50, 0x4b, 3, 4],
  [0x50, 0x4b, 5, 6],
  [0x50, 0x4b, 7, 8], // ZIP
  [0x42, 0x5a, 0x68], // bzip2
  [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0], // xz
  [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c], // 7z
  [0x52, 0x61, 0x72, 0x21], // RAR
  [0x28, 0xb5, 0x2f, 0xfd], // Zstandard
].map(bytes => Buffer.from(bytes));
const forbiddenIdentifiers = new Set(['WebAssembly', 'eval', 'Function', 'importScripts', 'emscripten_resize_heap']);
const archiveExtension = /\.(?:zip|tar|tgz|tbz2?|txz|gz|br|bz2|xz|7z|rar|jar|zst|zstd)$/i;
const obsoleteReference = /\.wasm(?:\.|$)|basis_transcoder\.(?:mjs|cjs|js)/i;

export interface NativeBasisArtifactOptions {
  /** Full engine distributions retain the unrelated general-purpose WasmAssetType API. */
  readonly javaScript?: 'all' | 'basis-workers';
}

const checkModuleSpecifier = (node: ts.Expression | undefined, name: string): void => {
  if (node === undefined || !ts.isStringLiteralLike(node) || !/^(?:\.\/|\.\.\/)/.test(node.text)) {
    throw new Error(`Native Basis JavaScript contains an unaudited external or dynamic import: ${name}`);
  }
};

const checkJavaScript = (source: string, name: string): void => {
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  const pending: ts.Node[] = [file];

  while (pending.length > 0) {
    const node = pending.pop();

    if (node === undefined) {
      break;
    }

    const forbiddenName = ts.isIdentifier(node) && forbiddenIdentifiers.has(node.text);
    const forbiddenProperty =
      ts.isElementAccessExpression(node) &&
      ts.isStringLiteralLike(node.argumentExpression) &&
      forbiddenIdentifiers.has(node.argumentExpression.text);
    const forbiddenPolicy = ts.isStringLiteralLike(node) && (node.text.includes('wasm-unsafe-eval') || obsoleteReference.test(node.text));

    if (forbiddenName || forbiddenProperty || forbiddenPolicy) {
      throw new Error(`Native Basis JavaScript contains a forbidden runtime dependency: ${name}`);
    }

    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier !== undefined) {
      checkModuleSpecifier(node.moduleSpecifier, name);
    }

    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
    ) {
      checkModuleSpecifier(node.arguments[0], name);
    }

    ts.forEachChild(node, child => {
      pending.push(child);
    });
  }
};

/**
 * Static admission for reproducible native artifacts, not a proof about arbitrary obfuscated programs.
 * Archives must be unpacked and audited separately. Renamed or encoded payloads without recognizable
 * headers cannot be classified here; bundled input provenance and runtime CSP checks remain required.
 * In basis-workers mode, general engine APIs may use WebAssembly; the texture worker must not.
 */
export const verifyNativeBasisArtifacts = (root: string, options: NativeBasisArtifactOptions = {}): { files: number; bytes: number } => {
  const javaScript = options.javaScript ?? 'all';

  if (javaScript !== 'all' && javaScript !== 'basis-workers') {
    throw new Error('Native Basis JavaScript audit scope must be all or basis-workers.');
  }

  let files = 0;
  let bytes = 0;

  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      const name = relative(root, path);

      if (entry.isSymbolicLink()) {
        throw new Error(`Native Basis artifact contains an unaudited symlink: ${name}`);
      }

      if (entry.isDirectory()) {
        visit(path);

        continue;
      }

      if (!entry.isFile()) {
        throw new Error(`Native Basis artifact contains a non-file entry: ${name}`);
      }

      const data = readFileSync(path);
      files++;
      bytes += data.length;

      if (obsoleteReference.test(name) || data.subarray(0, 4).equals(wasmMagic)) {
        throw new Error(`Native Basis artifact contains a WASM binary or obsolete reference glue: ${name}`);
      }

      if (
        archiveExtension.test(name) ||
        archiveHeaders.some(header => data.subarray(0, header.length).equals(header)) ||
        data.subarray(257, 262).toString('ascii') === 'ustar'
      ) {
        throw new Error(`Native Basis artifact contains an unaudited archive or compressed file: ${name}`);
      }

      // Vite emits the separate worker as assets/ktx2.worker-<hash>.js. Keep
      // the same strict audit when its original basis/ directory is flattened.
      const basisWorker =
        /^ktx2\.worker(?:-[a-z\d_-]+)?\.[mc]?js$/i.test(basename(name)) || /(?:^|[/\\])basis(?:[/\\])/i.test(join(basename(root), name));

      if (/\.[mc]?js$/i.test(name) && (javaScript === 'all' || basisWorker)) {
        checkJavaScript(data.toString('utf8'), name);
      }
    }
  };

  visit(root);

  if (files === 0) {
    throw new Error('Native Basis artifact tree is empty.');
  }

  return { files, bytes };
};

/** A standalone candidate may import only chunks emitted by the same controlled build. */
export const verifyNativeBasisBuildImports = (
  outputs: Readonly<Record<string, { imports: ReadonlyArray<{ path: string; external?: boolean }> }>>,
): void => {
  const emitted = new Set(Object.keys(outputs).map(path => resolve(path)));

  for (const [file, output] of Object.entries(outputs)) {
    for (const dependency of output.imports) {
      if (
        dependency.external ||
        /^[a-z][a-z\d+.-]*:/i.test(dependency.path) ||
        (!emitted.has(resolve(dependency.path)) && !emitted.has(resolve(dirname(file), dependency.path)))
      ) {
        throw new Error(`Native Basis candidate contains an external or untracked runtime import: ${file} -> ${dependency.path}`);
      }
    }
  }
};

/** Include ExoJS's MIT grant and all retained native dependency licenses and notices. */
export const copyNativeBasisNotices = (source: string, output: string, repositoryLicense: string): void => {
  const notices = join(output, 'notices');
  mkdirSync(notices, { recursive: true });
  cpSync(repositoryLicense, join(notices, 'LICENSE-ExoJS.txt'));

  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);

      if (entry.isSymbolicLink()) {
        throw new Error(`Native Basis notice source contains an unaudited symlink: ${path}`);
      }

      if (entry.isDirectory()) {
        visit(path);
      } else if (entry.isFile() && (/^(?:LICENSE|NOTICE)(?:[.-]|$)/i.test(entry.name) || entry.name === 'README.md')) {
        const destination = join(notices, relative(source, path));
        mkdirSync(dirname(destination), { recursive: true });
        cpSync(path, destination);
      }
    }
  };

  visit(source);
};
