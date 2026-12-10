import { defineConfig } from 'vitest/config';


export default defineConfig({
  test: {
    globals: true,
    testTimeout: 10000,
    // Spec files share one database and some assert global row counts: run them one at a time.
    fileParallelism: false,
    sequence: {
      sequential: true,
    },
  },
});
