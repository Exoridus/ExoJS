/**
 * Run after building the workspace packages and syncing the site's package
 * archives. Install outside the monorepo so workspace fallback cannot hide
 * missing exports, declarations or runtime dependencies.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { apiImportExample } from '../site/src/lib/api-import';

const dir = mkdtempSync(join(tmpdir(), 'exo-guides-'));
const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const write = (file: string, value: unknown) => writeFileSync(join(dir, file), JSON.stringify(value));
const run = (tool: string, args: string[], cwd = dir) =>
  execFileSync(tool, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });

try {
  run(process.execPath, ['--import', 'tsx', 'scripts/extract-guide-snippets.ts'], process.cwd());
  const packages = 'site/public/vendor/project-packages';
  const archives = readdirSync(packages).filter(name => name.endsWith('.tgz'));

  if (!archives.includes('codexo-exojs.tgz')) {
    throw new Error('Run the site vendor:sync:exo task first.');
  }

  cpSync(packages, dir, { recursive: true });
  run('pnpm', ['pack', '--out', join(dir, 'react.tgz')], resolve('packages/exojs-react'));
  write('package.json', { name: 'guide-consumer', private: true, type: 'module' });
  run('npm', [
    'install',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    ...archives,
    'react.tgz',
    'typescript@7.1.2',
    'vite@8.3.8',
    'react@19.3.0',
    '@types/react@19.3.0',
    '@types/node@26.6.2',
  ]);
  cpSync('examples', join(dir, 'examples'), { recursive: true, filter: file => !file.endsWith(join('examples', 'assets')) });
  cpSync('.workspace/generated/guide-typecheck', join(dir, 'snippets'), { recursive: true });
  cpSync('packages/exojs-react/examples/guides', join(dir, 'react'), { recursive: true });

  run(process.execPath, ['--import', 'tsx', 'site/scripts/api-cache.ts'], process.cwd());
  const pages = read('site/.api-cache/api.json');
  const imports = Object.keys(pages).map((name, i) => {
    const page = pages[name];
    const section = page.sections[0];
    const line = section.importLine ?? section.paragraphs.join(' ').match(/import \{ .*? \} from '[^']+'/u)?.[0];

    if (!line) {
      throw new Error(`Missing import in ${name}`);
    }

    return apiImportExample(line, page.kind).replace(' }', ` as Ref${i} }`);
  });
  writeFileSync(join(dir, 'imports.ts'), imports.join(';\n'));
  const { compilerOptions } = read('packages/exojs-config/typescript/consumer.json');
  const options = { ...compilerOptions, skipLibCheck: false, types: ['@codexo/exojs-build/client', 'node'] };
  write('tsconfig.json', {
    compilerOptions: { ...options, paths: { '@examples/*': ['./examples/shared/*'] } },
    include: ['examples/**/*.ts', 'examples/**/*.tsx', 'snippets/*.ts'],
    exclude: ['examples/shared/editor-support.d.ts', 'examples/**/*.worker.ts'],
  });
  write('react.json', { compilerOptions: { ...options, jsxImportSource: 'react' }, include: ['react/**/*'] });
  write('api.json', { compilerOptions: { ...options, verbatimModuleSyntax: true }, files: ['imports.ts'] });

  for (const project of ['tsconfig.json', 'react.json', 'api.json']) {
    run(process.execPath, ['node_modules/typescript/bin/tsc', '--project', project, '--pretty', 'false']);
  }

  console.log(`Checked guide modules, examples, React and ${imports.length} API imports against installed packages.`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
