import { existsSync, globSync, readdirSync, readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';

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
    const radiance = /const webgpuRadianceVisualTests = \[([^\]]+)\]/.exec(config)?.[1];
    const radianceRecordings = [...(radiance ?? '').matchAll(/'([^']+)'/g)].map(match => match[1]);
    expect(radianceRecordings).toEqual(['test/rendering/browser/webgpu-radiance-rooms-visual.test.ts']);
    expect(readFileSync(resolve(repoRoot, recordings[0]), 'utf8')).toContain("['interior', 'hd2d', 'vfx']");
    expect(readFileSync(resolve(repoRoot, radianceRecordings[0]), 'utf8')).toContain("captureLightingShowcase('radiance-rooms', 'webgpu')");
    const core = config.split("name: 'browser-webgpu',")[1]?.split('instances:')[0];
    expect(core).toContain('include: webgpuCoreTests');
    expect(core).toContain(
      'exclude: [...webgpuCoreExclude, ...webgpuLightingVisualTests, ...webgpuRadianceVisualTests, ...webgpuWorkloads]',
    );
    expect(config).toContain("'packages/exojs-spatial/test/**/browser/webgpu-*.test.ts'");
    expect(config).toMatch(
      /name: 'browser-webgpu-lighting-visual',[\s\S]*?include: webgpuLightingVisualTests,[\s\S]*?fileParallelism: false/,
    );
    expect(config).toMatch(
      /name: 'browser-webgpu-radiance-visual',[\s\S]*?include: webgpuRadianceVisualTests,[\s\S]*?fileParallelism: false/,
    );

    for (const spec of webgpuSpecs) {
      const visual = [...recordings, ...radianceRecordings].includes(`test/rendering/browser/${spec}`);
      const media = isMedia(spec);
      const ordinary = !visual && !media;
      expect(Number(visual) + Number(media) + Number(ordinary)).toBe(1);
    }

    expect(recordings.some(path => path.includes('spatial-lighting'))).toBe(false);
  });

  it('runs every expensive spec in the workloads project instead of Core, on its own required row', () => {
    const declaration = /const webgpuWorkloads = \[([^\]]+)\]/.exec(config)?.[1];
    const workloads = [...(declaration ?? '').matchAll(/'([^']+)'/g)].map(match => match[1]!);

    expect(workloads.length).toBeGreaterThan(0);
    expect(new Set(workloads).size).toBe(workloads.length);

    // A stale entry would drop its spec from Core without running it anywhere.
    for (const path of workloads) {
      expect(existsSync(resolve(repoRoot, path))).toBe(true);
      expect(isMedia(basename(path))).toBe(false);
    }

    expect(config).toContain("{ name: 'browser-webgpu-workloads', include: webgpuWorkloads }");

    const row = planCi({ eventName: 'push', changedFiles: [], refName: 'next' }).test.find(entry => entry.id === 'webgpu-workloads');
    expect(row).toMatchObject({ junit: true, affectedProjects: ['browser-webgpu-workloads'] });
    expect(row?.run).toContain('--row "Chromium / WebGPU Workloads" --preflight chromium-webgpu --requires webgpu-device --timeout 15');
    expect(row?.run).not.toContain('--policy informational');
  });

  it('requires the visual row and its JUnit inventory without extending Core, Media or job deadlines', () => {
    const plan = planCi({
      eventName: 'pull_request',
      changedFiles: ['test/rendering/browser/webgpu-lighting-showcases.test.ts'],
      refName: 'next',
    });
    const core = plan.test.find(entry => entry.id === 'webgpu');
    expect(core).toMatchObject({
      junit: true,
      timeoutMinutes: 35,
      affectedProjects: ['browser-webgpu', 'browser-webgpu-media'],
    });
    expect(core?.run).toContain('--row "Chromium / WebGPU Core" --preflight chromium-webgpu --requires webgpu-device --timeout 15');
    expect(core?.run).toContain(
      '--row "Chromium / WebGPU Media" --preflight chromium-webgpu --requires webgpu-device,media-frame --timeout 6',
    );
    expect(core?.run).not.toContain('lighting-visual');
    const lane = plan.test.find(entry => entry.id === 'lighting-visual');
    expect(lane).toMatchObject({
      junit: true,
      timeoutMinutes: 20,
      affectedProjects: ['browser-webgl-lighting-visual', 'browser-webgpu-lighting-visual', 'browser-webgpu-radiance-visual'],
    });
    expect(lane?.run).toContain(
      '--row "Chromium / WebGPU Lighting Visual" --preflight chromium-webgpu --requires webgpu-device --timeout 6',
    );
    expect(lane?.run).toContain('--project=browser-webgpu-lighting-visual');
    expect(lane?.run).toContain('--outputFile.junit=./test-results/webgpu-lighting-visual.junit.xml');
    expect(lane?.run).toContain(
      '--row "Chromium / WebGPU Radiance Visual" --preflight chromium-webgpu --requires webgpu-device --timeout 6',
    );
    expect(lane?.run).toContain('--project=browser-webgpu-radiance-visual');
    expect(lane?.run).toContain('--outputFile.junit=./test-results/webgpu-radiance-visual.junit.xml');
    expect(lane?.run).not.toContain('--policy informational');
  });
});

describe('Chromium WebGL2 Core / Lighting Visual project split', () => {
  it('schedules exactly the four showcase cases once and keeps workloads disjoint from Core', () => {
    const declaration = /const webglLightingVisualTests = \[([^\]]+)\]/.exec(config)?.[1];
    const recordings = [...(declaration ?? '').matchAll(/'([^']+)'/g)].map(match => match[1]);
    expect(recordings).toEqual(['test/rendering/browser/webgl2-lighting-showcases.test.ts']);
    const recordingSource = readFileSync(resolve(repoRoot, recordings[0]), 'utf8');
    expect(recordingSource).toContain("['interior', 'hd2d', 'vfx', 'radiance-rooms']");
    const core = config.split("name: 'browser-webgl-chromium',")[1]?.split('instances:')[0];
    expect(core).toContain(
      "include: ['test/rendering/browser/webgl2-*.test.ts', 'packages/exojs-spatial/test/**/browser/webgl2-*.test.ts']",
    );
    expect(core).toContain('exclude: [...configDefaults.exclude, ...webglLightingVisualTests, ...webglWorkloads]');
    expect(config).toMatch(
      /name: 'browser-webgl-lighting-visual',[\s\S]*?include: webglLightingVisualTests,[\s\S]*?fileParallelism: false/,
    );
    const chromiumProjects = [...config.matchAll(/name: 'browser-webgl(?:-chromium|-lighting-visual|-workloads)',/g)];
    expect(chromiumProjects).toHaveLength(3);

    const chromiumWorkloads = /const webglWorkloads = \[([^\]]+)\]/.exec(config)?.[1];
    const files = [...(chromiumWorkloads ?? '').matchAll(/'([^']+)'/g)].map(match => match[1]!);
    expect(files.length).toBeGreaterThan(0);
    expect(new Set(files).size).toBe(files.length);
    expect(config).toContain("{ name: 'browser-webgl-workloads', include: webglWorkloads }");

    for (const file of files) {
      expect(existsSync(resolve(repoRoot, file))).toBe(true);
      expect(file).toMatch(/^test\/rendering\/browser\/webgl2-.*\.test\.ts$/);
      expect(recordings).not.toContain(file);
    }

    expect(recordings.some(path => /spatial-lighting|shader-compile|gpu-probe/.test(path))).toBe(false);
    const firefox = config.split("name: 'browser-webgl-firefox',")[1]?.split('},')[0];
    expect(firefox).toContain(
      "include: ['test/rendering/browser/webgl2-*.test.ts', 'packages/exojs-spatial/test/**/browser/webgl2-*.test.ts']",
    );
    expect(firefox).toContain('exclude: [...configDefaults.exclude, ...firefoxWebglWorkloads]');
    const workloads = /const firefoxWebglWorkloads = \[([^\]]+)\]/.exec(config)?.[1];
    expect(workloads).toContain("'test/rendering/browser/webgl2-lighting-showcases.test.ts'");
    expect(firefox).not.toContain('webglLightingVisualTests');
  });

  it('runs the local Firefox WebGL2 projects in separate processes', () => {
    const { scripts } = JSON.parse(readFileSync(resolve(repoRoot, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(scripts['test:browser:webgl:firefox']).toBe(
      'vitest run --project=browser-webgl-firefox && pnpm test:browser:webgl:firefox:workloads',
    );
    expect(scripts['test:browser:webgl:firefox:workloads']).toBe('vitest run --project=browser-webgl-firefox-workloads');
  });

  it('keeps Firefox WebGL2 workloads in the required runner and within the Core inventory', () => {
    const declaration = /const firefoxWebglWorkloads = \[([^\]]+)\]/.exec(config)?.[1];
    const files = [...(declaration ?? '').matchAll(/'([^']+)'/g)].map(match => match[1]!);
    expect(new Set(files).size).toBe(files.length);
    expect(config).toContain("{ name: 'browser-webgl-firefox-workloads', include: firefoxWebglWorkloads }");

    const inventory = globSync(['test/rendering/browser/webgl2-*.test.ts', 'packages/exojs-spatial/test/**/browser/webgl2-*.test.ts'], {
      cwd: repoRoot,
    }).map(file => file.replaceAll('\\', '/'));
    expect(inventory).toEqual(expect.arrayContaining(files));

    const plan = planCi({ eventName: 'pull_request', changedFiles: ['vitest.config.ts'], refName: 'next' });
    const row = plan.test.find(entry => entry.id === 'firefox-workloads');
    expect(row).toMatchObject({ junit: true, affectedProjects: ['browser-webgl-firefox-workloads'] });
    expect(row?.run).toContain('--row "Firefox / WebGL2 Workloads" --preflight firefox-webgl2 --requires webgl2 --timeout 8');
    expect(row?.run).not.toContain('--policy informational');
  });

  it('requires its own row and JUnit inventory while preserving the total row budget and job deadline', () => {
    const plan = planCi({
      eventName: 'pull_request',
      changedFiles: ['test/rendering/browser/webgl2-lighting-showcases.test.ts'],
      refName: 'next',
    });
    const core = plan.test.find(entry => entry.id === 'webgl');
    expect(core).toMatchObject({
      junit: true,
      timeoutMinutes: 35,
      affectedProjects: [
        'browser-webgl-chromium',
        'browser-webgl-workloads',
        'browser-build-chromium',
        'browser-assets-chromium',
        'browser-core-chromium',
      ],
    });
    expect(core?.run).toContain('--row "Chromium / WebGL2 Core" --preflight chromium-webgl2 --requires webgl2 --timeout 9');
    expect(core?.run).toContain('--row "Chromium / WebGL2 Workloads" --preflight chromium-webgl2 --requires webgl2 --timeout 6');
    expect(core?.run).toContain('--outputFile.junit=./test-results/webgl-workloads.junit.xml');
    expect(core?.run).not.toContain('lighting-visual');
    const lane = plan.test.find(entry => entry.id === 'lighting-visual');
    expect(lane).toMatchObject({
      junit: true,
      timeoutMinutes: 20,
      affectedProjects: ['browser-webgl-lighting-visual', 'browser-webgpu-lighting-visual', 'browser-webgpu-radiance-visual'],
    });
    expect(lane?.run).toContain('--row "Chromium / WebGL2 Lighting Visual" --preflight chromium-webgl2 --requires webgl2 --timeout 6');
    expect(lane?.run).toContain('--project=browser-webgl-lighting-visual');
    expect(lane?.run).toContain('--outputFile.junit=./test-results/lighting-visual.junit.xml');

    for (const host of ['Build Output', 'Assets', 'Core Surfaces']) {
      expect(core?.run).toContain(`--row "Chromium / ${host}" --timeout 3`);
    }

    expect(lane?.run).not.toContain('--policy informational');
    const coverage = planCi({ eventName: 'push', changedFiles: ['src/rendering/Texture.ts'], refName: 'next' });
    const instrumented = coverage.test.find(entry => entry.id === 'webgl')!.run;
    expect(instrumented).toContain('--row "Chromium / WebGL2 Core" --preflight chromium-webgl2 --requires webgl2 --timeout 14');
    expect(instrumented).toContain('--row "Chromium / WebGL2 Workloads" --preflight chromium-webgl2 --requires webgl2 --timeout 8');

    for (const id of ['webgl', 'webgl-workloads']) {
      expect(instrumented).toContain(`--outputFile.junit=./test-results/${id}.junit.xml`);
      expect(instrumented).toContain(`--outputFile.blob=./test-results/webgl-blobs/${id}.json`);
      expect(instrumented).toContain(`test -s test-results/webgl-blobs/${id}.json &&`);
    }

    expect(instrumented).toContain('exit "$qualification_status") &&');
    expect(instrumented).toContain('--merge-reports=test-results/webgl-blobs --coverage --coverage.reporter=lcov');
    expect(instrumented.match(/--coverage.reporter=lcov/g)).toHaveLength(1);
    const minutes = [...instrumented.matchAll(/--timeout (\d+)/g)].reduce((sum, match) => sum + Number(match[1]), 0);
    expect(minutes).toBe(33);
  });

  it('uploads both required artifact series and includes both JUnit reports in the skip budget', () => {
    const workflow = readFileSync(resolve(repoRoot, '.github/workflows/ci.yml'), 'utf8');
    const upload = workflow.split('- name: Keep focused visual review evidence')[1]?.split('\n      - ')[0];
    expect(upload).toContain("matrix.id == 'lighting-visual'");
    expect(upload).toContain('name: visual-review-${{ matrix.id }}');
    expect(upload).toContain('include-hidden-files: true');
    const junit = workflow.split('- name: Keep the JUnit reports for the skip budget')[1]?.split('\n      #')[0];
    expect(junit).toContain('matrix.junit && !cancelled()');
    expect(junit).toContain('path: test-results/*.junit.xml');
    expect(workflow).toContain('pattern: junit-*');
  });
});
