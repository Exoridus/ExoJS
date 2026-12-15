import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { generateEnglishCompatibilityAliases, localeAliasHtml } from '../../scripts/pages/locale-aliases';
import { missingPageQuery } from '../../site/src/lib/not-found';

describe('English-only route compatibility', () => {
  it('derives safe, bounded recovery queries from missing routes, not guessed versions', () => {
    expect(missingPageQuery('/ExoJS/next/en/api/SpatialSprite/')).toBe('Spatial Sprite');
    expect(missingPageQuery('/ExoJS/v0.20.0/de/guide/getting-started/setup/')).toBe('setup');
    expect(missingPageQuery('/ExoJS/v99.99.99/')).toBe('');
    expect(missingPageQuery('/ExoJS/en/api/%E0%A4%A/')).toBe('');
    expect(missingPageQuery(`/ExoJS/en/${'a'.repeat(200)}`)).toHaveLength(100);
  });
  it('derives only existing DE aliases at the same channel base, without copying content', () => {
    const root = mkdtempSync(join(tmpdir(), 'locale-aliases-'));

    try {
      for (const route of ['en/index.html', 'en/api/sprite/index.html', 'en/benchmarks/physics/index.html']) {
        const path = join(root, route);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, 'English content only');
      }

      expect(generateEnglishCompatibilityAliases(root, '/ExoJS/next/')).toBe(3);
      const alias = readFileSync(join(root, 'de/api/sprite/index.html'), 'utf8');
      expect(alias).toContain('/ExoJS/next/en/api/sprite/');
      expect(alias).toContain('location.search+(location.hash||');
      expect(alias).not.toContain('English content only');
      expect(readFileSync(join(root, 'de/benchmarks/physics/index.html'), 'utf8')).toContain('#physics');
      expect(existsSync(join(root, 'de/api/unknown/index.html'))).toBe(false);
      expect(() => generateEnglishCompatibilityAliases(root, '/ExoJS/next/')).toThrow('English-only');
      expect(() => localeAliasHtml('//evil.example/')).toThrow('Unsafe');
      expect(() => localeAliasHtml('/ExoJS/en/', '#<script>')).toThrow('Unsafe');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
