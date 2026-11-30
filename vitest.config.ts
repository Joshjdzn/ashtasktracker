import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // each file opens its own database; on PGlite that's memory, so run files one at a time
    fileParallelism: false,
  },
});
