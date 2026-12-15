import { afterEach, describe, expect, test, vi } from 'vitest';

import { CHROMIUM_WEBGL2_ARGS, CHROMIUM_WEBGPU_ARGS } from '../../../scripts/ci/browser-profiles.ts';
import { getGraphicsBenchmarkOptions } from './benchmarkCommands';
import { assertNativeGraphicsAdapter, graphicsBrowserArguments, parseGraphicsBrowserProfile } from './browserProfile';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('Graphics benchmark browser profile', () => {
  test('defaults to the unchanged CI flags and rejects unknown profiles', () => {
    expect(parseGraphicsBrowserProfile(undefined)).toBe('ci');
    expect(parseGraphicsBrowserProfile('ci')).toBe('ci');
    expect(parseGraphicsBrowserProfile('native')).toBe('native');
    expect(() => parseGraphicsBrowserProfile('hardware')).toThrow('expected ci or native');
    expect(() => parseGraphicsBrowserProfile('')).toThrow('expected ci or native');
    expect(graphicsBrowserArguments('webgl2', 'ci')).toBe(CHROMIUM_WEBGL2_ARGS);
    expect(graphicsBrowserArguments('webgpu', 'ci')).toBe(CHROMIUM_WEBGPU_ARGS);
    expect(graphicsBrowserArguments('webgl2', 'native')).toEqual(['--enable-webgl']);
    expect(graphicsBrowserArguments('webgpu', 'native')).toEqual([...CHROMIUM_WEBGPU_ARGS, '--enable-webgpu-developer-features']);
    expect(() => graphicsBrowserArguments('canvas', 'ci')).toThrow('Unknown Graphics backend');
  });

  test('carries the validated environment profile into browser options', () => {
    vi.stubEnv('EXOJS_GRAPHICS_BROWSER_PROFILE', undefined);
    expect(getGraphicsBenchmarkOptions().browserProfile).toBe('ci');
    vi.stubEnv('EXOJS_GRAPHICS_BROWSER_PROFILE', 'native');
    expect(getGraphicsBenchmarkOptions().browserProfile).toBe('native');
    vi.stubEnv('EXOJS_GRAPHICS_BROWSER_PROFILE', 'automatic');
    expect(() => getGraphicsBenchmarkOptions()).toThrow('expected ci or native');
  });

  test('admits named hardware and a known vendor with a nonzero device ID', () => {
    expect(() =>
      assertNativeGraphicsAdapter({
        renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 Ti, D3D11)',
        vendor: 'Google Inc. (NVIDIA)',
      }),
    ).not.toThrow();
    expect(() =>
      assertNativeGraphicsAdapter({ vendor: 'nvidia', device: '0x2c05', description: '', isFallbackAdapter: false }),
    ).not.toThrow();
    expect(() => assertNativeGraphicsAdapter({ vendor: '0x10de', device: '0x2c05', isFallbackAdapter: false })).not.toThrow();
  });

  test.each([
    { renderer: 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)' },
    { renderer: 'llvmpipe (LLVM 20.1.2, 256 bits)' },
    { description: 'Microsoft Basic Render Driver', isFallbackAdapter: false },
    { description: 'NVIDIA GeForce RTX 5070 Ti', isFallbackAdapter: true },
    { vendor: 'nvidia', device: '0x0000', description: '' },
    { renderer: 'Unknown NVIDIA adapter' },
    { renderer: 'ANGLE', vendor: 'Google Inc.' },
    { renderer: null, vendor: null, description: null, device: null, isFallbackAdapter: null },
  ])('refuses software, fallback and unknown adapter identity: %j', identity => {
    expect(() => assertNativeGraphicsAdapter(identity)).toThrow('Native Graphics profile requires');
  });
});
