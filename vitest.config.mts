import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: {
      '@core': resolve('src/core'),
      '@browser-demo': resolve('src/renderer/src/browserDemo/browserDemoApi.ts'),
      '@dev-tools/main': resolve('src/main/dev/devTools.ts'),
      '@dev-tools/ui': resolve('src/renderer/src/components/devTools.tsx'),
    },
  },
  test: {
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx', 'src/**/*.test.ts'],
    environment: 'node',
    // Hívásnapló-aranyminta (refaktor-terv 0.1, tests/golden/README.md).
    globalSetup: ['tests/golden/globalSetup.ts'],
    // A motor invariánsai minden szakasz után (refaktor-terv 3.4, src/core/engine/pipeline/invariants.ts).
    setupFiles: ['tests/golden/setup.ts', 'tests/setupInvariants.ts'],
    // Lefedettség (refaktor-terv 0.4): csak `npm run test:coverage` futtatja; a jelentés a gitignore-olt
    // coverage/ alá kerül (HTML: coverage/index.html).
    coverage: {
      provider: 'v8',
      include: ['src/core/**/*.ts'],
      exclude: ['src/core/demo/**'],
      reporter: ['text-summary', 'text', 'html', 'json-summary'],
      reportsDirectory: 'coverage',
    },
  },
})
