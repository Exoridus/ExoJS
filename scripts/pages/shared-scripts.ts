import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { SiteBuildManifest } from './site-manifest.ts';

// Reviewed, location-independent scripts from the retained localized site and the
// canonical site. Unknown scripts, relative modules and early theme setup stay inline.
const classic = new Set([
  'b50224740c36bea7d0d4f8e0504e0c2f6038a4857c481c90d5279e7a1cba5087', // Astro islands
  'f7eb900f64e4b04f616336423a09b21963b9e8d64a6396487d1b922fce6b2af5', // docs
  '24bb7453685daadc1e1a59e004091b26c3e15981bcb27a7e5a14113aabfd7f50', // API
  '51e25897c36d0608a7302a78c5721a3a50bcca07b12202510072ba6bfff981d5', // guide
  '0fd55e16ce4cdf7ef64bda369c87352d6384dfe9f8210f91117e4024d2c77aa7', // contents
]);
const modules = new Set([
  '2e00ef36635188d26846e2cc99a140f8654ee63f6fcc092172aaa8844f13774d', // version notice
  '728eea52959430cd54065dca6f38a191cb4d4f71a95d093e36a91572e23d16db', // docs
  'a9c563ede0859a7932bb04f6b7a21e3c860e983e5b5c852425599767e0d88488', // API navigation
  'f8f55a35bc23fe8fe220ea5159b208decb94ef8008a8515fc71813a935a94389', // API contents
]);

const hash = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const directory = '_versions/scripts';
const documentPath = /^(?:(?:en|de)\/)?(?:api|guide)\/(?:[\w-]+\/)*index\.html$/;
const tag = (type: string, id: string) =>
  `<script${type} src="/ExoJS/${directory}/${id}.js" integrity="sha256-${Buffer.from(id, 'hex').toString('base64')}"></script>`;

/** Reverse the delivery transform before checking the original candidate manifest. */
export const scriptRestorer = (output: string) => {
  const sources = new Map<string, string>();

  return (path: string, bytes: Buffer): Buffer => {
    if (!documentPath.test(path)) {
      return bytes;
    }

    const html = bytes.toString();
    const restored = html.replace(
      /<script( type="module"|) src="\/ExoJS\/_versions\/scripts\/([a-f0-9]{64})\.js" integrity="[^"]+"><\/script>/g,
      (match, type: string, id: string) => {
        if (match !== tag(type, id) || !(type ? modules : classic).has(id)) {
          throw new Error('Unexpected shared script');
        }

        let source = sources.get(id);

        if (!source) {
          source = readFileSync(join(output, directory, `${id}.js`), 'utf8');

          if (hash(source) !== id) {
            throw new Error('Shared script integrity failure');
          }

          sources.set(id, source);
        }

        return `<script${type}>${source}</script>`;
      },
    );

    return restored === html ? bytes : Buffer.from(restored);
  };
};

/** Keep the complete static HTML and original execution order. Only the script bodies move. */
export const shareDocumentScripts = (output: string, manifest: SiteBuildManifest): number => {
  const root = manifest.channel === 'next' ? join(output, 'next') : output;
  const restore = scriptRestorer(output);
  const written = new Set<string>();
  let saved = 0;

  for (const file of manifest.files) {
    if (!documentPath.test(file.path)) {
      continue;
    }

    const path = join(root, file.path);
    const original = readFileSync(path);
    const html = original.toString();

    // Astro resolves dynamic imports relative to the script URL.
    if (/(?:component|renderer|before-hydration)-url="(?!\/ExoJS\/)/.test(html)) {
      continue;
    }

    const projected = html.replace(/<script( type="module"|)>([\s\S]*?)<\/script>/g, (match, type: string, body: string) => {
      const id = hash(body);

      if (!(type ? modules : classic).has(id)) {
        return match;
      }

      if (!written.has(id)) {
        const target = join(output, directory, `${id}.js`);

        if (!existsSync(target)) {
          mkdirSync(join(output, directory), { recursive: true });
          writeFileSync(target, body, { flag: 'wx' });
          saved -= Buffer.byteLength(body);
        }

        written.add(id);
      }

      return tag(type, id);
    });

    if (projected !== html) {
      const bytes = Buffer.from(projected);

      if (hash(original) !== file.sha256 || !restore(file.path, bytes).equals(original)) {
        throw new Error(`Cannot reconstruct original page: ${file.path}`);
      }

      writeFileSync(path, bytes);
      saved += original.length - bytes.length;
    }
  }

  return saved;
};
