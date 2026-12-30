import { createHash } from 'node:crypto';
import { defineConfig } from '@playwright/test';

/** Each checkout has a port of its own, so that tests in one never run against the build of another. */
const own = createHash('sha256')
  .update(import.meta.dirname)
  .digest()
  .readUInt16BE();
const port = Number(process.env.E2E_PORT) || 20_000 + (own % 10_000);
const baseURL = `http://localhost:${port}/`;

/** Tests run against the production build, which gets its threads from the service worker. */
export default defineConfig({
  testDir: 'e2e',
  timeout: 90_000,
  fullyParallel: true,
  workers: 2,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  outputDir: 'test-results/e2e',
  use: {
    baseURL,
    viewport: { width: 1280, height: 800 },
    // In CI Playwright's own Chromium, here the Chrome that is installed anyway.
    ...(process.env.CI ? {} : { channel: 'chrome' }),
    launchOptions: {
      args: ['--enable-unsafe-swiftshader', '--enable-features=WebMCP,WebMCPWaitForToolsUntil'],
    },
    trace: 'retain-on-failure',
  },
  webServer: {
    // In the workspace itself: on the way through another npm script, the port would get lost.
    command: `npm run preview -w @alpaca/web -- --port ${port}`,
    url: baseURL,
    // What answers there already may be an older build.
    reuseExistingServer: false,
  },
});
