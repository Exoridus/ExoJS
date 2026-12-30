/// <reference types="astro/client" />

declare namespace JSX {
  type Element = import('react').ReactElement;
}

interface Window {
  __EXAMPLE_META__?: import('../../examples/shared/runtime').ExampleRuntimeMeta | null;
  __EXAMPLE_PREVIEW_ERROR_RENDERED__?: boolean;
}

declare module '*.scss?inline' {
  const content: string;
  export default content;
}

declare module '*.module.scss' {
  const classes: Record<string, string>;
  export default classes;
}

declare module '*.css?inline' {
  const content: string;
  export default content;
}

declare module 'monaco-editor/esm/vs/language/typescript/ts.worker.js' {
  export const ts: { typescript: typeof import('typescript') };
  export class TypeScriptWorker {
    constructor(context: unknown, data: unknown);
    getLanguageService(): import('typescript').LanguageService;
    getExtraLibs(): Record<string, { content: string }>;
  }
  export function initialize(factory: (context: unknown, data: unknown) => TypeScriptWorker): void;
}

declare module '*?worker' {
  const WorkerConstructor: new () => Worker;
  export default WorkerConstructor;
}

/** The site build identity the Astro config resolved; see `site/scripts/write-site-build.ts`. */
declare const __EXOJS_SITE_BUILD__: {
  readonly channel: 'stable' | 'next';
  readonly basePath: string;
  readonly sourceSha: string;
  readonly packageVersion: string;
  readonly assetProfile: string;
  readonly createdAt: string;
  readonly localTest: boolean;
};
