import { bindings, defineConfig, exports } from 'cf/config';
import * as entrypoint from './worker/index.js' with { type: 'cf-worker' };

export default defineConfig({
  worker: {
    name: 'act-cadenza',
    entrypoint,
    compatibilityDate: '2026-12-05',
    assets: {
      directory: '.',
      runWorkerFirst: ['/api/pad/*'],
    },
    env: {
      ASSETS: bindings.assets(),
      PAD_ROOMS: bindings.durableObject({
        exportName: 'PadRoom',
      }),
    },
    exports: {
      PadRoom: exports.durableObject({
        storage: 'sqlite',
      }),
    },
  },
});
