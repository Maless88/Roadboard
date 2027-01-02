import { defineConfig } from 'vitest/config';


export default defineConfig({
  test: {
    globals: true,
    include: ['src/**/*.spec.ts', 'src/**/*.test.ts', 'test/**/*.spec.ts'],
    passWithNoTests: true,
  },
});
