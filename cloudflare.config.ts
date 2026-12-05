import { bindings, defineConfig, exports } from 'cf/config';
import * as entrypoint from './worker/index.js' with { type: 'cf-worker' };

export default defineConfig({
  worker: {
    name: 'cadenza',
    entrypoint,
    compatibilityDate: '2026-12-05',
    domains: ['cadenza.arcueid.date'],
    workersDev: false,
    previewUrls: false,
    assets: {
      runWorkerFirst: ['/api/pad/*'],
    },
    env: {
      ASSETS: bindings.assets(),
      PAD_ROOMS: bindings.durableObject({
        worker: 'cadenza',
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
