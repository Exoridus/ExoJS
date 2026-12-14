import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { planCi } from '../../scripts/ci/lanes.ts';

/**
 * The WebGPU Core / Media split is a glob in `vitest.config.ts`, and a glob
 * silently stops describing the specs it was written for when a file is added
 * or renamed. This ties it back to what the specs actually do: a spec that
 * drives the browser media stack must be in the media project, and nothing
 * else may be.
 */

const repoRoot = resolve(import.meta.dirname!, '../..');
const browserDir = resolve(repoRoot, 'test/rendering/browser');
const config = readFileSync(resolve(repoRoot, 'vitest.config.ts'), 'utf8');

const mediaGlob = /const webgpuMediaTests = \['test\/rendering\/browser\/([^']+)'\]/.exec(config)?.[1];
const globToRegExp = (glob: string): RegExp => new RegExp(`^${glob.replaceAll('.', String.raw`\.`).replaceAll('*', '[^/]*')}$`);

const MEDIA_API = /captureStream|createElement\('video'\)|importExternalTexture|_videoFixture|HTMLVideoElement/;

const webgpuSpecs = readdirSync(browserDir).filter(name => /^webgpu-.*\.test\.ts$/.test(name));

describe('WebGPU Core / Media project split', () => {
  it('declares a media glob', () => {
    expect(mediaGlob).toBeDefined();
  });

  const isMedia = (name: string): boolean => globToRegExp(mediaGlob!).test(name);

  it.each(webgpuSpecs)('%s is in the project its use of media APIs calls for', name => {
    const usesMedia = MEDIA_API.test(readFileSync(resolve(browserDir, name), 'utf8'));

    expect(isMedia(name)).toBe(usesMedia);
  });

  it('keeps at least one spec in each project', () => {
    expect(webgpuSpecs.some(isMedia)).toBe(true);
    expect(webgpuSpecs.some(name => !isMedia(name))).toBe(true);
  });

  it('gives the media projects serial files and the Core projects no media glob', () => {
    expect(config).toMatch(/name: 'browser-webgpu-media',[\s\S]*?fileParallelism: false/);
    expect(config).toMatch(/name: 'browser-webgpu-firefox-media',[\s\S]*?fileParallelism: false/);
    expect(config).toContain('const webgpuCoreExclude = [...configDefaults.exclude, ...webgpuMediaTests];');
  });

  it('keeps the specs that can wedge Firefox out of its Core project and in a project of their own', () => {
    expect(config).toContain('const firefoxCoreExclude = [...webgpuCoreExclude, ...firefoxIsolatedTests];');
    expect(config).toMatch(/name: 'browser-webgpu-firefox',[\s\S]*?exclude: firefoxCoreExclude/);
    expect(config).toMatch(/name: 'browser-webgpu-firefox-isolated',[\s\S]*?include: firefoxIsolatedTests/);
  });

  it('schedules each Chromium lighting recording once while retaining native runtime contracts in Core', () => {
    const declaration = /const webgpuLightingVisualTests = \[([^\]]+)\]/.exec(config)?.[1];
    const recordings = [...(declaration ?? '').matchAll(/'([^']+)'/g)].map(match => match[1]);
    expect(recordings).toEqual(['test/rendering/browser/webgpu-lighting-showcases.test.ts']);
    const core = config.split("name: 'browser-webgpu',")[1]?.split('instances:')[0];
    expect(core).toContain('include: webgpuCoreTests');
    expect(core).toContain('exclude: [...webgpuCoreExclude, ...webgpuLightingVisualTests]');
    expect(config).toContain("'packages/exojs-spatial/test/browser/webgpu-*.test.ts'");
    expect(config).toMatch(
      /name: 'browser-webgpu-lighting-visual',[\s\S]*?include: webgpuLightingVisualTests,[\s\S]*?fileParallelism: false/,
    );

    for (const spec of webgpuSpecs) {
      const visual = recordings.includes(`test/rendering/browser/${spec}`);
      const media = isMedia(spec);
      const ordinary = !visual && !media;
      expect(Number(visual) + Number(media) + Number(ordinary)).toBe(1);
    }

    expect(recordings.some(path => path.includes('spatial-lighting'))).toBe(false);
  });

  it('requires the visual row and its JUnit inventory without extending Core, Media or job deadlines', () => {
    const plan = planCi({
      eventName: 'pull_request',
      changedFiles: ['test/rendering/browser/webgpu-lighting-showcases.test.ts'],
      refName: 'next',
    });
    const lane = plan.test.find(entry => entry.id === 'webgpu');
    expect(lane).toMatchObject({
      junit: true,
      timeoutMinutes: 35,
      affectedProjects: ['browser-webgpu', 'browser-webgpu-lighting-visual', 'browser-webgpu-media'],
    });
    expect(lane?.run).toContain('--row "Chromium / WebGPU Core" --preflight chromium-webgpu --requires webgpu-device --timeout 20');
    expect(lane?.run).toContain(
      '--row "Chromium / WebGPU Lighting Visual" --preflight chromium-webgpu --requires webgpu-device --timeout 6',
    );
    expect(lane?.run).toContain(
      '--row "Chromium / WebGPU Media" --preflight chromium-webgpu --requires webgpu-device,media-frame --timeout 6',
    );
    expect(lane?.run).toContain('--project=browser-webgpu-lighting-visual');
    expect(lane?.run).toContain('--outputFile.junit=./test-results/webgpu-lighting-visual.junit.xml');
    expect(lane?.run).not.toContain('--policy informational');
  });
});
