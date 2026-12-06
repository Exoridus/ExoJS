import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

import { afterEach, describe, expect, test } from 'vitest';

import {
  copyNativeBasisNotices,
  verifyNativeBasisArtifacts,
  verifyNativeBasisBuildImports,
} from '../../scripts/lib/native-basis-artifacts';

const roots: string[] = [];

const create = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'native-basis-artifacts-'));
  roots.push(root);

  return root;
};

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('native Basis distribution admission', () => {
  test.each(['decoder.wasm', 'decoder.wasm.br', 'basis_transcoder.mjs', 'nested-basis_transcoder.js'])(
    'rejects obsolete artifact %s',
    file => {
      const root = create();
      writeFileSync(join(root, file), 'obsolete');
      expect(() => verifyNativeBasisArtifacts(root)).toThrow(/WASM binary or obsolete/);
    },
  );

  test('detects WASM magic even under a different extension', () => {
    const root = create();
    writeFileSync(join(root, 'texture.dat'), new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
    expect(() => verifyNativeBasisArtifacts(root)).toThrow(/WASM binary/);
  });

  test.each([
    'WebAssembly.instantiate(bytes)',
    'eval(source)',
    'new Function(source)',
    'Function(source)',
    'Function /* comment */ (source)',
    '(0, eval)(source)',
    "globalThis['Function'](source)",
    "importScripts('decoder.js')",
  ])('rejects forbidden JavaScript: %s', source => {
    const root = create();
    writeFileSync(join(root, 'worker.js'), source);
    expect(() => verifyNativeBasisArtifacts(root)).toThrow(/forbidden runtime dependency/);
  });

  test('accepts native JavaScript and retained license notices', () => {
    const root = create();
    writeFileSync(join(root, 'worker.js'), 'export const decode = bytes => new Uint8Array(bytes);');
    writeFileSync(join(root, 'LICENSE.txt'), 'MIT license notice');
    expect(verifyNativeBasisArtifacts(root).files).toBe(2);
  });
});

describe('native Basis artifact audit boundaries', () => {
  test.each(['decoder.JS', 'decoder.MJS', 'decoder.CJS'])('audits mixed-case JavaScript suffix %s', file => {
    const root = create();
    writeFileSync(join(root, file), 'WebAssembly.compile(bytes)');
    expect(() => verifyNativeBasisArtifacts(root)).toThrow('forbidden runtime dependency');
  });

  test.each(['decoder.js.gz', 'decoder.mjs.br', 'textures.zip', 'distribution.tar', 'data.zst'])(
    'rejects unaudited compressed artifact %s',
    file => {
      const root = create();
      writeFileSync(join(root, file), gzipSync('WebAssembly.instantiate(bytes)'));
      expect(() => verifyNativeBasisArtifacts(root)).toThrow('unaudited archive');
    },
  );

  test('detects a renamed compressed binary from its gzip header', () => {
    const root = create();
    writeFileSync(join(root, 'payload.bin'), gzipSync(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])));
    expect(() => verifyNativeBasisArtifacts(root)).toThrow('unaudited archive');
  });

  test.each([
    "import('https://example.invalid/decoder.mjs')",
    "import 'https://example.invalid/decoder.mjs'",
    "export { decode } from '//example.invalid/decoder.mjs'",
    "import('data:text/javascript,export default 0')",
    "import('unbundled-codec')",
    'import(runtimeDecoderUrl)',
    "require('remote-decoder')",
  ])('rejects unaudited module dependency %s', source => {
    const root = create();
    writeFileSync(join(root, 'worker.js'), source);
    expect(() => verifyNativeBasisArtifacts(root)).toThrow('unaudited external or dynamic import');
  });

  test('recognizes escaped JavaScript identifiers without treating comments as executable code', () => {
    const root = create();
    writeFileSync(join(root, 'worker.js'), '// WebAssembly, eval(source), new Function(source)\nexport const label = "WebAssembly";');
    expect(verifyNativeBasisArtifacts(root).files).toBe(1);
    writeFileSync(join(root, 'worker.js'), String.raw`Web\u0041ssembly.compile(bytes)`);
    expect(() => verifyNativeBasisArtifacts(root)).toThrow('forbidden runtime dependency');
  });

  test('permits the general engine WasmAssetType only in explicit distribution mode', () => {
    const root = create();
    writeFileSync(join(root, 'exo.esm.js'), 'export const WasmAssetType = bytes => WebAssembly.compile(bytes);');
    writeFileSync(join(root, 'ktx2.worker.js'), 'self.onmessage = event => self.postMessage(event.data);');
    expect(() => verifyNativeBasisArtifacts(root)).toThrow('forbidden runtime dependency');
    expect(verifyNativeBasisArtifacts(root, { javaScript: 'basis-workers' }).files).toBe(2);
    writeFileSync(join(root, 'ktx2.worker.js'), 'WebAssembly.instantiate(bytes)');
    expect(() => verifyNativeBasisArtifacts(root, { javaScript: 'basis-workers' })).toThrow('forbidden runtime dependency');
  });

  test.each(['ktx2.worker-a1B2c3D4.js', 'ktx2.worker-Ab_CD-12.mjs', 'KTX2.WORKER-A1B2C3D4.JS'])(
    'audits hashed worker %s while allowing the unrelated general engine WASM API',
    file => {
      const root = create();
      const assets = join(root, 'assets');
      mkdirSync(assets);
      writeFileSync(join(assets, 'index-XyZ123.js'), 'export const WasmAssetType = bytes => WebAssembly.compile(bytes);');
      writeFileSync(join(assets, file), 'self.onmessage = event => self.postMessage(event.data);');
      expect(verifyNativeBasisArtifacts(root, { javaScript: 'basis-workers' }).files).toBe(2);
      writeFileSync(join(assets, file), 'WebAssembly.instantiate(bytes)');
      expect(() => verifyNativeBasisArtifacts(root, { javaScript: 'basis-workers' })).toThrow('forbidden runtime dependency');
    },
  );

  test('audits helper scripts when the artifact root is the basis directory itself', () => {
    const root = join(create(), 'basis');
    mkdirSync(root);
    writeFileSync(join(root, 'helper.js'), 'WebAssembly.compile(bytes)');
    expect(() => verifyNativeBasisArtifacts(root, { javaScript: 'basis-workers' })).toThrow('forbidden runtime dependency');
  });

  test('audits every script within basis paths in distribution mode', () => {
    const root = create();
    mkdirSync(join(root, 'esm', 'assets', 'basis'), { recursive: true });
    writeFileSync(join(root, 'esm', 'assets', 'basis', 'decoder.JS'), 'Function(source)');
    expect(() => verifyNativeBasisArtifacts(root, { javaScript: 'basis-workers' })).toThrow('forbidden runtime dependency');
  });

  test.each([
    ['decoder.dat', new Uint8Array([0, 97, 115, 109])],
    ['payload.bin.gz', gzipSync(new Uint8Array([0, 97, 115, 109]))],
    ['basis_transcoder.mjs', 'obsolete'],
  ])('distribution mode still rejects the forbidden artifact %s outside basis paths', (name, bytes) => {
    const root = create();
    writeFileSync(join(root, name), bytes);
    expect(() => verifyNativeBasisArtifacts(root, { javaScript: 'basis-workers' })).toThrow(/WASM binary|unaudited archive/);
  });

  test('rejects empty artifacts and unaudited symbolic links', () => {
    const root = create();
    expect(() => verifyNativeBasisArtifacts(root)).toThrow('empty');
    writeFileSync(join(root, 'worker.js'), 'export const native = true;');
    symlinkSync(join(root, 'worker.js'), join(root, 'linked.js'));
    expect(() => verifyNativeBasisArtifacts(root)).toThrow('unaudited symlink');
  });

  test('accepts only local chunks emitted in the controlled build graph', () => {
    expect(() =>
      verifyNativeBasisBuildImports({
        'dist/worker.js': { imports: [{ path: 'dist/chunk.js' }] },
        'dist/chunk.js': { imports: [] },
      }),
    ).not.toThrow();

    for (const dependency of [
      { path: 'https://example.invalid/codec.js', external: true },
      { path: './codec.js', external: true },
      { path: './missing-chunk.js' },
    ]) {
      expect(() => verifyNativeBasisBuildImports({ 'dist/worker.js': { imports: [dependency] } })).toThrow('external or untracked');
    }
  });

  test('copies the exact root MIT license and all native LICENSE/NOTICE files', () => {
    const root = create();
    const source = join(root, 'source');
    const output = join(root, 'candidate');
    mkdirSync(join(source, 'codec'), { recursive: true });
    const license = join(root, 'LICENSE');
    const mit = readFileSync('LICENSE');
    writeFileSync(license, mit);
    writeFileSync(join(source, 'LICENSE-Basis.txt'), 'Apache license');
    writeFileSync(join(source, 'codec', 'NOTICE'), 'Retained attribution');
    writeFileSync(join(source, 'codec', 'NOTICE.txt'), 'Supplementary attribution');
    writeFileSync(join(source, 'codec', 'README.md'), 'Source and adaptation identity');
    copyNativeBasisNotices(source, output, license);
    expect(readFileSync(join(output, 'notices', 'LICENSE-ExoJS.txt'))).toEqual(mit);
    expect(readFileSync(join(output, 'notices', 'LICENSE-Basis.txt'), 'utf8')).toBe('Apache license');
    expect(readFileSync(join(output, 'notices', 'codec', 'NOTICE'), 'utf8')).toBe('Retained attribution');
    expect(readFileSync(join(output, 'notices', 'codec', 'NOTICE.txt'), 'utf8')).toBe('Supplementary attribution');
    expect(readFileSync(join(output, 'notices', 'codec', 'README.md'), 'utf8')).toBe('Source and adaptation identity');
  });
});
