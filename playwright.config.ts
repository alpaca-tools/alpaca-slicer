import { defineConfig } from '@playwright/test';

/** Tests run against the production build, which gets its threads from the service worker. */
export default defineConfig({
  testDir: 'e2e',
  timeout: 90_000,
  fullyParallel: true,
  workers: 2,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  outputDir: 'test-results/e2e',
  use: {
    baseURL: 'http://localhost:5298/',
    viewport: { width: 1280, height: 800 },
    // In CI Playwright's own Chromium, here the Chrome that is installed anyway.
    ...(process.env.CI ? {} : { channel: 'chrome' }),
    launchOptions: {
      args: ['--enable-unsafe-swiftshader', '--enable-features=WebMCP,WebMCPWaitForToolsUntil'],
    },
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'npm run preview',
    url: 'http://localhost:5298/',
    reuseExistingServer: !process.env.CI,
  },
});
