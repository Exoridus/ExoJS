import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { cp, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

const directory = dirname(fileURLToPath(import.meta.url));
const root = resolve(directory, '../..');
const output = join(root, '.workspace/spatial/site');
const command = process.argv[2] ?? 'serve';
if (command !== 'serve' && command !== 'build')
  throw new Error('Usage: node --import tsx experiments/spatial/cli.ts build|serve [--port 4178]');
await mkdir(output, { recursive: true });
const result = await build({
  absWorkingDir: root,
  entryPoints: { lab: join(directory, 'lab.ts'), native: join(directory, 'native.ts') },
  outdir: output,
  bundle: true,
  format: 'esm',
  splitting: true,
  platform: 'browser',
  target: 'es2022',
  minify: true,
  sourcemap: true,
  metafile: true,
  loader: { '.vert': 'text', '.frag': 'text', '.wgsl': 'text' },
});
for (const name of ['index.html', 'native.html', 'lab.css']) await cp(join(directory, name), join(output, name));
const hashes: Record<string, string> = {};
for (const entry of await readdir(directory)) {
  const path = join(directory, entry);
  if ((await stat(path)).isFile())
    hashes[`experiments/spatial/${entry}`] = createHash('sha256')
      .update(await readFile(path))
      .digest('hex');
}
await writeFile(
  join(output, 'build-manifest.json'),
  JSON.stringify(
    {
      revision: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
      dirty: execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim(),
      files: hashes,
      metafile: result.metafile,
    },
    null,
    2,
  ),
);
console.log(`Built experimental lab: ${relative(root, output)}`);
if (command === 'serve') {
  const flag = process.argv.indexOf('--port');
  const port = flag < 0 ? 4178 : Number(process.argv[flag + 1]);
  const mime: Record<string, string> = {
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.json': 'application/json',
    '.map': 'application/json',
  };
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      const file = resolve(output, `.${decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)}`);
      if (!file.startsWith(`${output}/`)) {
        response.writeHead(403).end();
        return;
      }
      const data = await readFile(file);
      response.writeHead(200, { 'Content-Type': mime[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' }).end(data);
    } catch {
      response.writeHead(404).end('Not found');
    }
  });
  server.listen(port, '127.0.0.1', () => console.log(`Spatial lab http://127.0.0.1:${port}`));
}
