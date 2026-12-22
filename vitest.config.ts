import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    globalSetup: 'tests/database.ts',
    // All connections to the embedded Postgres share one session, so they overwrite
    // each other's unnamed prepared statements when several files run at once.
    fileParallelism: false,
    testTimeout: 15_000,
  },
})
