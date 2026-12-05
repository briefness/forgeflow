import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 45_000,
    fileParallelism: !process.env.CI,
    poolOptions: {
      forks: {
        maxForks: process.env.CI ? 1 : 3,
      },
    },
  },
});
