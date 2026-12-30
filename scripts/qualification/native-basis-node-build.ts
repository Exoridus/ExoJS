import type { Plugin } from 'esbuild';

/** Node probes supply their own worker, so they do not need a browser build URL. */
export const nodeBasisWorkerUrl: Plugin = {
  name: 'node-basis-worker-url',
  setup(build) {
    build.onResolve({ filter: /ktx2Native\.worker\.ts\?worker&url$/ }, () => ({
      path: 'data:text/javascript,export default import.meta.url',
      external: true,
    }));
  },
};
