import { defineConfig } from 'vitest/config'

export default defineConfig(async () => {
  const { default: vue } = await import('@vitejs/plugin-vue')

  return {
    test: {
      reporters: ['verbose'],
      testTimeout: 10_000,
      projects: [
        {
          test: {
            name: 'node',
            environment: 'node',
            include: ['tests/unit/**/*.test.ts', 'tests/integration/**/*.test.ts'],
          },
        },
        {
          plugins: [vue()],
          test: {
            name: 'renderer',
            environment: 'happy-dom',
            include: ['tests/renderer/**/*.test.ts'],
          },
        },
      ],
    },
  }
})
