/** Optional independent qualification with the official Khronos glTF Validator; no runtime dependency is installed. */
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

interface ValidatorReport {
  readonly issues: {
    readonly numErrors: number;
    readonly numWarnings: number;
    readonly numInfos: number;
    readonly numHints: number;
    readonly truncated: boolean;
  };
}

interface KhronosValidator {
  version(): string;
  validateBytes(
    bytes: Uint8Array,
    options: {
      readonly uri: string;
      readonly maxIssues: number;
      readonly writeTimestamp: boolean;
      readonly externalResourceFunction: (uri: string) => Promise<Uint8Array>;
    },
  ): Promise<ValidatorReport>;
}

const root = resolve(import.meta.dirname, '../..');
const version = '2.0.0-dev.3.10';
const args = parseArgs({
  allowPositionals: true,
  options: {
    validator: { type: 'string', default: '.workspace/gltf-validator-tool' },
    output: { type: 'string', default: '.workspace/qualification/khronos-validator' },
  },
});
const tool = resolve(root, args.values.validator);
const output = resolve(root, args.values.output);
const require = createRequire(import.meta.url);
const validator = require(resolve(tool, 'node_modules/gltf-validator')) as KhronosValidator;

if (validator.version() !== version) {
  throw new Error(`Expected official gltf-validator@${version}; found ${validator.version()}.`);
}

const findAssets = async (directory: string): Promise<string[]> => {
  const found: string[] = [];

  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name);

    if (entry.isDirectory()) {
      found.push(...(await findAssets(path)));
    } else if (/\.gl(?:tf|b)$/i.test(entry.name)) {
      found.push(path);
    }
  }

  return found;
};

const paths =
  args.positionals.length > 0
    ? args.positionals.map(path => resolve(root, path))
    : [
        ...(await findAssets(resolve(root, 'examples/assets/models'))),
        ...(await findAssets(resolve(root, 'packages/exojs-spatial/test/gltf/fixtures'))),
      ];
const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const results: Array<{
  readonly asset: string;
  readonly sha256: string;
  readonly report: string;
  readonly issues: ValidatorReport['issues'];
  readonly externalResources: ReadonlyArray<{ readonly uri: string; readonly bytes: number; readonly sha256: string }>;
}> = [];
await mkdir(output, { recursive: true });

for (const path of paths.sort()) {
  const asset = relative(root, path).split(sep).join('/');
  const bytes = await readFile(path);
  const externalResources: Array<{ readonly uri: string; readonly bytes: number; readonly sha256: string }> = [];
  const report = await validator.validateBytes(bytes, {
    uri: asset,
    maxIssues: 0,
    writeTimestamp: false,
    externalResourceFunction: async uri => {
      const url = new URL(uri, pathToFileURL(path));

      if (url.protocol !== 'file:') {
        throw new Error(`Qualification reads local fixture dependencies only: ${uri}`);
      }

      const dependency = fileURLToPath(url);
      const local = relative(root, dependency);

      if (local === '..' || local.startsWith(`..${sep}`) || isAbsolute(local)) {
        throw new Error(`Qualification dependency leaves the repository: ${uri}`);
      }

      const data = await readFile(dependency);
      externalResources.push({ uri, bytes: data.byteLength, sha256: sha256(data) });

      return data;
    },
  });
  const reportName = `${asset.replaceAll('/', '--')}.report.json`;
  await writeFile(resolve(output, reportName), `${JSON.stringify(report, null, 2)}\n`);
  results.push({ asset, sha256: sha256(bytes), report: reportName, issues: report.issues, externalResources });
  console.info(
    `${asset}: ${report.issues.numErrors} errors, ${report.issues.numWarnings} warnings, ${report.issues.numInfos} infos, ${report.issues.numHints} hints`,
  );

  if (report.issues.numErrors > 0 || report.issues.truncated) {
    process.exitCode = 1;
  }
}

await writeFile(
  resolve(output, 'summary.json'),
  `${JSON.stringify({ validator: 'Khronos glTF Validator', version: validator.version(), results }, null, 2)}\n`,
);
