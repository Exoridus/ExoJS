import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { parseApiProse, stripInlineMarkdown } from '../../site/src/lib/api-prose';

const hexToLuminance = (hex: string): number => {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map(char => char + char)
          .join('')
      : clean;
  const channels = [0, 2, 4].map(offset => {
    const value = Number.parseInt(full.slice(offset, offset + 2), 16) / 255;

    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });

  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
};

const contrastRatio = (foreground: string, background: string): number => {
  const a = hexToLuminance(foreground);
  const b = hexToLuminance(background);

  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
};

const readThemeTokens = (theme: 'dark' | 'light'): Record<string, string> => {
  const source = readFileSync(resolve('site/src/styles/tokens.scss'), 'utf8');
  const marker = `html[data-theme='${theme}'] {`;
  const start = source.indexOf(marker);
  const end = source.indexOf('\n}', start);
  const block = source.slice(start, end);
  const tokens: Record<string, string> = {};

  for (const match of block.matchAll(/(--[a-z0-9-]+):\s*(#[0-9a-f]{3,6})\s*;/gi)) {
    tokens[match[1]!] = match[2]!.toLowerCase();
  }

  return tokens;
};

describe('API prose formatter', () => {
  it('parses inline code, bold text, and safe links while rejecting unsafe URL schemes', () => {
    const input =
      'Call `await app.start(scene)` to boot. **Several applications on one page** are supported via [Guide](/guide/) and [bad](javascript:alert(1)).';
    const paragraphs = parseApiProse(input);

    expect(paragraphs).toHaveLength(2);
    expect(paragraphs[0]!.runs).toEqual([
      { kind: 'text', text: 'Call ' },
      { kind: 'code', text: 'await app.start(scene)' },
      { kind: 'text', text: ' to boot.' },
    ]);
    expect(paragraphs[1]!.runs).toEqual([
      { kind: 'strong', text: 'Several applications on one page' },
      { kind: 'text', text: ' are supported via ' },
      { kind: 'link', text: 'Guide', href: '/guide/' },
      { kind: 'text', text: ' and [bad](javascript:alert(1)).' },
    ]);
  });

  it('strips inline markdown punctuation cleanly for plain-text previews', () => {
    expect(stripInlineMarkdown('Use `app.stop()` and **care** in [docs](/guide/).')).toBe('Use app.stop() and care in docs.');
  });
});

describe('Sundial token contrast and consistency guards', () => {
  it('meets WCAG AA text contrast and 3:1 control boundary contrast in both themes', () => {
    for (const theme of ['dark', 'light'] as const) {
      const tokens = readThemeTokens(theme);
      const surfaces = [tokens['--color-bg']!, tokens['--color-surface']!, tokens['--color-surface-2']!];

      for (const name of [
        '--color-text',
        '--color-text-muted',
        '--color-text-faint',
        '--color-accent',
        '--color-running',
        '--mint',
        '--cyan',
        '--amber',
        '--sky',
        '--rose',
      ]) {
        for (const surface of surfaces) {
          expect(contrastRatio(tokens[name]!, surface)).toBeGreaterThanOrEqual(4.5);
        }
      }

      for (const surface of surfaces) {
        expect(contrastRatio(tokens['--color-control']!, surface)).toBeGreaterThanOrEqual(3);
      }

      expect(contrastRatio(tokens['--color-control']!, tokens['--color-input']!)).toBeGreaterThanOrEqual(3);
    }
  });

  it('preserves high-contrast amber focus ring on dark code grounds in both themes', () => {
    const light = readThemeTokens('light');
    const dark = readThemeTokens('dark');
    expect(contrastRatio('#ffc21c', light['--color-code-bg']!)).toBeGreaterThanOrEqual(10);
    expect(contrastRatio('#ffc21c', dark['--color-code-bg']!)).toBeGreaterThanOrEqual(10);
  });

  it('does not re-introduce undefined status custom properties or non-zero radii outside studio.css', () => {
    const checked = [
      'site/src/components/Editor.module.scss',
      'site/src/components/ProjectWorkspace.module.scss',
      'site/src/components/ParityMatrix.astro',
      'site/src/pages/tools/asset-browser/index.astro',
    ];

    for (const file of checked) {
      const text = readFileSync(resolve(file), 'utf8');
      expect(text).not.toMatch(/var\(--(?:danger|color-success|color-danger|color-warning)\b/);
      expect(text).not.toMatch(/border-radius:\s*[1-9]\d*px/);
    }
  });

  it('keeps the header theme toggle restrained without a competing solar CTA fill', () => {
    const toggleStyle = readFileSync(resolve('site/src/components/ThemeToggle.module.scss'), 'utf8');
    const toggleSource = readFileSync(resolve('site/src/components/ThemeToggle.tsx'), 'utf8');

    expect(toggleStyle).not.toMatch(/background:\s*var\(--color-sun\)/);
    expect(toggleStyle).toMatch(/box-shadow:\s*inset 0 -3px 0 var\(--color-here\)/);
    expect(toggleStyle).toMatch(/--sky/);
    expect(toggleStyle).toMatch(/--amber/);
    expect(toggleSource).toContain('aria-label="Theme selector"');
    expect(toggleSource).toContain('aria-label="Use dark theme"');
    expect(toggleSource).toContain('aria-label="Use light theme"');
  });
});
