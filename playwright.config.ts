import { defineConfig } from '@playwright/test'

/**
 * Uses the locally installed Google Chrome by default (PW_CHANNEL=chrome).
 * Set PW_CHANNEL= (empty) after `npx playwright install chromium` to use
 * Playwright's bundled Chromium instead.
 */
const channel = process.env.PW_CHANNEL ?? 'chrome'

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  fullyParallel: false,
  reporter: 'list',
  use: {
    baseURL: 'http://localhost:5174',
    viewport: { width: 1440, height: 900 },
    ...(channel ? { channel } : {}),
  },
  webServer: {
    command: 'npx vite --port 5174 --strictPort',
    url: 'http://localhost:5174',
    reuseExistingServer: true,
    timeout: 60_000,
  },
})
