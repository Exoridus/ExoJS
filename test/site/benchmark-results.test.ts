// @vitest-environment node
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { release, resultsFor } from '../../site/src/lib/benchmark-results';

describe('published website comparisons', () => {
  it('pins the public release independently of the development package version', () => {
    expect(release.engineVersion).toBe('0.23.1');
    // Reproduce the release writer's whitespace before checking the published file digest.
    const snapshot: unknown = JSON.parse(readFileSync('site/src/data/benchmarks-0.23.1.json', 'utf8'));
    const published = `${JSON.stringify(snapshot, null, 2)}\n`;
    expect(createHash('sha256').update(published).digest('hex')).toBe('910e8ceba5266fbca1aea3a6e5680f6da6e8803310d14220526ec9aa2cc707f7');
  });
  it('only compares measured peers at matching loads and sorts by actual CPU time', () => {
    const result = [resultsFor('webgl2'), resultsFor('webgpu'), resultsFor('cpu')];
    expect(result.map(cards => cards.length)).toEqual([2, 3, 3]);
    expect(result[0].some(card => card.scenario === 'scrolling-world')).toBe(false);
    expect(result.flat().flatMap(card => card.rows)).toHaveLength(27);

    for (const card of result.flat()) {
      const names = card.rows.map(row => row.name);
      expect(names).toContain('ExoJS');
      expect(names).not.toContain('Excalibur');
      expect(new Set(names).size).toBe(names.length);
      expect(names.length).toBeGreaterThan(1);
      expect(new Set(card.rows.map(row => row.unit)).size).toBe(1);
      const times = card.rows.map(row => row.median);
      expect(times).toEqual([...times].sort((a, b) => a - b));
    }
  });
});
