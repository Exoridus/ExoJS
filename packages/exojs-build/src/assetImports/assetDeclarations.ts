import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { type AssetFileSystem, type AssetProblem, describeAsset, isAssetProblem } from './analyzeAsset.js';
import { assetPathForDeclaration, DECLARATION_HEADER, declarationPathFor, renderAssetDeclaration } from './assetImportModule.js';
import type { AssetImportFormat } from './contract.js';
import { createFormatTable } from './formatTable.js';
import { compareText } from './schemaText.js';

/**
 * Every file under `root`, root-relative with `/` separators, skipping
 * dot-directories and `node_modules`. Symbolic links are followed, each
 * directory at most once.
 */
export const listAssetFiles = (root: string): string[] => {
  const files: string[] = [];
  const visited = new Set<string>();

  const visit = (directory: string, prefix: string): void => {
    const real = realpathSync(directory);

    if (visited.has(real)) {
      return;
    }

    visited.add(real);

    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = resolve(directory, entry.name);
      const stats = entry.isSymbolicLink() && existsSync(path) ? statSync(path) : entry;

      if (stats.isDirectory()) {
        if (!entry.name.startsWith('.') && entry.name !== 'node_modules') {
          visit(path, `${prefix}${entry.name}/`);
        }
      } else if (stats.isFile()) {
        files.push(`${prefix}${entry.name}`);
      }
    }
  };

  visit(root, '');

  return files.sort(compareText);
};

const textDecoder = new TextDecoder('utf-8', { fatal: true });

/** Root-relative file access backed by the real file system. */
export const nodeAssetFileSystem = (root: string): AssetFileSystem => ({
  read: path => textDecoder.decode(readFileSync(resolve(root, path))),
  bytes: path => readFileSync(resolve(root, path)),
  exists: path => existsSync(resolve(root, path)) && statSync(resolve(root, path)).isFile(),
});

/** What {@link syncAssetDeclarations} found or changed; paths are root-relative. */
export interface AssetDeclarationReport {
  /** Declarations written (or, when checking, missing or out of date). */
  readonly changed: readonly string[];
  /** Generated declarations whose asset is gone or no longer claimed: removed (or, when checking, present). */
  readonly orphaned: readonly string[];
  /** Every declaration that is current after the run, for stripping them from build output. */
  readonly declarations: readonly string[];
  /** Root-relative files read besides the assets themselves, such as external tilesets. */
  readonly dependencies: readonly string[];
  readonly problems: readonly AssetProblem[];
}

// A checkout with core.autocrlf turns a committed LF declaration into CRLF; that is not staleness.
const readOwned = (path: string): string | undefined => {
  if (!existsSync(path)) {
    return undefined;
  }

  const text = readFileSync(path, 'utf8').replaceAll('\r\n', '\n');

  return text.startsWith(DECLARATION_HEADER) ? text : undefined;
};

/**
 * Brings the declaration beside every claimed asset under `root` up to date,
 * and removes generated declarations whose asset is gone. With `check`, writes
 * nothing and reports what would change.
 *
 * Only files that start with the generator's header are ever overwritten or
 * removed. A file that cannot be analyzed is reported and keeps its previous
 * declaration.
 */
export const syncAssetDeclarations = (root: string, formats: readonly AssetImportFormat[], check = false): AssetDeclarationReport => {
  const table = createFormatTable(formats);
  const files = listAssetFiles(root);
  const fileSystem = nodeAssetFileSystem(root);
  const changed: string[] = [];
  const orphaned: string[] = [];
  const declarations: string[] = [];
  const dependencies = new Set<string>();
  const problems: AssetProblem[] = [];
  const present = new Set(files);
  const expected = new Set<string>();

  for (const path of files) {
    if (assetPathForDeclaration(path) !== undefined) {
      continue;
    }

    const description = describeAsset(table, path, fileSystem);

    if (description === undefined) {
      continue;
    }

    const target = declarationPathFor(path);

    expected.add(target);

    if (isAssetProblem(description)) {
      problems.push(description);

      if (present.has(target)) {
        declarations.push(target);
      }

      continue;
    }

    for (const dependency of description.dependencies) {
      dependencies.add(dependency);
    }

    declarations.push(target);

    const code = renderAssetDeclaration(description);
    const absolute = resolve(root, target);
    const existing = existsSync(absolute) ? readFileSync(absolute, 'utf8').replaceAll('\r\n', '\n') : undefined;

    if (existing === code) {
      continue;
    }

    if (existing !== undefined && !existing.startsWith(DECLARATION_HEADER)) {
      problems.push({ path: target, reason: 'exists but was not generated; remove or rename it so the declaration can be written' });
      continue;
    }

    changed.push(target);

    if (!check) {
      mkdirSync(dirname(absolute), { recursive: true });
      writeFileSync(absolute, code);
    }
  }

  for (const path of files) {
    const asset = assetPathForDeclaration(path);

    if (asset === undefined || expected.has(path) || readOwned(resolve(root, path)) === undefined) {
      continue;
    }

    orphaned.push(path);

    if (!check) {
      rmSync(resolve(root, path));
    }
  }

  return { changed, orphaned, declarations, dependencies: [...dependencies].sort(compareText), problems };
};
