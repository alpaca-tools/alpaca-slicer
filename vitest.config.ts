import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['apps/*/test/**/*.test.ts', 'packages/*/test/**/*.test.ts'],
    // Some slice for real, or start programs, and the computer may be busy with other things.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
