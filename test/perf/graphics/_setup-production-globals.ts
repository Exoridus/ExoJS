// Prebundled source modules can bypass Vite's define replacement. Keep those
// modules on the same production branches as the directly transformed source.
(globalThis as typeof globalThis & { __DEV__?: boolean; __VERSION__?: string; __REVISION__?: string }).__DEV__ = false;
(globalThis as typeof globalThis & { __VERSION__?: string }).__VERSION__ ??= '0.0.0';
(globalThis as typeof globalThis & { __REVISION__?: string }).__REVISION__ ??= 'benchmark';
