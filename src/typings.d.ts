// WebGl2Shader files loaded as source text by the ExoJS shader plugin. Declared here
// rather than pulled in from `@codexo/exojs-build/client` because the engine's
// own program must not depend on a package it only uses at build time.
// See `@codexo/exojs-build`.
declare module '*.vert' {
  const content: string;
  export default content;
}

declare module '*.frag' {
  const content: string;
  export default content;
}

declare module '*.wgsl' {
  const content: string;
  export default content;
}

// A real, typed AudioWorklet module (`*.worklet.ts`) bundled and inlined as a
// JS string - the AudioWorklet analogue of the shader declarations above. The
// query, not the filename, selects the transform, so the same file can also be
// imported as an ordinary module where that is wanted. See
// `@codexo/exojs-build`.
declare module '*?worklet' {
  const content: string;
  export default content;
}

// The Web Worker counterpart: a `*.worker.ts` module bundled into one
// classic-script-compatible string, ready to hand to `InlineWorker`. See
// `@codexo/exojs-build` for the transform.
declare module '*?worker' {
  const content: string;
  export default content;
}

declare module '*?worker&url' {
  const url: string;
  export default url;
}

// Build-time constants: production builds replace all three identifiers with
// literals. CONTRIBUTING.md documents the values.
declare const __DEV__: boolean;
declare const __VERSION__: string;
declare const __REVISION__: string;
