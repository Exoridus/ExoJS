// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { classifyHarnessFailure, formatHarnessDiagnostics, type HarnessFacts } from '../../site/scripts/smoke-diagnostics.ts';

const healthy: HarnessFacts = {
  phase: 'screenshot',
  phaseElapsedMs: 30000,
  activeExamples: 1,
  pageCrashed: false,
  pageClosed: false,
  shell: { responsive: true, frames: 30, readyState: 'complete', iframeExists: true },
  preview: { reachable: true, responsive: true, frames: 30, readyState: 'complete', canvasExists: true },
  console: [],
  pageErrors: [],
};

const withFacts = (patch: Partial<HarnessFacts>): HarnessFacts => ({ ...healthy, ...patch });

describe('smoke harness failure classification', () => {
  it.each<[string, Partial<HarnessFacts>, string]>([
    ['crashed page', { pageCrashed: true }, 'page crashed'],
    ['closed page', { pageClosed: true }, 'page crashed'],
    ['blocked shell', { shell: { ...healthy.shell, responsive: false, frames: null } }, 'shell main thread blocked'],
    ['missing iframe', { shell: { ...healthy.shell, iframeExists: false } }, 'iframe never attached'],
    ['unreachable preview', { preview: { ...healthy.preview, reachable: false, responsive: false } }, 'preview frame unreachable'],
    ['blocked preview', { preview: { ...healthy.preview, responsive: false, frames: null } }, 'preview main thread blocked'],
    ['no canvas', { preview: { ...healthy.preview, canvasExists: false } }, 'preview has no canvas'],
    ['no frames', { preview: { ...healthy.preview, frames: 0 } }, 'no frames presented'],
  ])('%s', (_name, patch, expected) => {
    expect(classifyHarnessFailure(withFacts(patch))).toBe(expected);
  });

  it('reports a healthy page as a stalled harness step', () => {
    expect(classifyHarnessFailure(healthy)).toContain('harness step stalled');
  });

  it('formats one compact line', () => {
    const line = formatHarnessDiagnostics(withFacts({ pageErrors: ['x'] }));

    expect(line).not.toContain('\n');
    expect(line).toContain('phase screenshot after 30000 ms');
    expect(line).toContain('1 page error(s)');
  });
});
