/** Stands in for a program with a chat that shows views, like Claude. */
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { rolldown } from 'rolldown';

/** What a program with a chat allows when nobody asks for more. */
const CSP = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "media-src 'self' data:",
  "object-src 'none'",
  "connect-src 'none'",
].join('; ');

const CHAT = `
import { AppBridge, PostMessageTransport } from '@modelcontextprotocol/ext-apps/app-bridge';
const [frame, { mute, ...context }] = [document.querySelector('iframe'), window.chat];
const bridge = new AppBridge(null, { name: 'chat', version: '1' }, { serverTools: {} }, { hostContext: { ...context } });
const show = (displayMode) => {
  frame.className = context.displayMode = displayMode;
  bridge.setHostContext({ ...context });
};
bridge.oncalltool = ({ name, arguments: input }) => window.useTool(name, input ?? {});
bridge.onrequestdisplaymode = async ({ mode }) => (show(mode), { mode });
bridge.addEventListener('sizechange', ({ height }) => {
  frame.style.height = context.displayMode === 'inline' ? height + 'px' : '';
});
bridge.addEventListener('initialized', async () => {
  bridge.sendToolInput({ arguments: {} });
  if (!mute) bridge.sendToolResult(await window.useTool('show_plate', {}));
});
window.endView = () => bridge.teardownResource({});
await bridge.connect(new PostMessageTransport(frame.contentWindow, frame.contentWindow));
frame.src = 'http://view.chat.test/';
`;

const PAGE = `<!doctype html>
<meta name="viewport" content="width=device-width">
<meta name="color-scheme" content="light dark">
<style>
  body { margin: 0; padding: 12px; background: light-dark(#fff, #262624) }
  iframe { display: block; border: 0; width: 100%; color-scheme: light dark }
  .fullscreen { position: fixed; inset: 0; height: 100% }
</style>
<iframe class="inline" sandbox="allow-scripts allow-same-origin"></iframe>
<script type="module">`;

/** The page of the chat, in one file. */
export async function buildChat(): Promise<string> {
  const id = join(import.meta.dirname, 'chat.js');
  const bundler = await rolldown({
    input: id,
    platform: 'browser',
    plugins: [
      {
        name: 'chat',
        resolveId: (source) => (source === id ? id : null),
        load: (source) => (source === id ? CHAT : null),
      },
    ],
  });
  const { output } = await bundler.generate({ format: 'esm' });
  return `${PAGE}${output[0].code.replaceAll('</script', '<\\/script')}</script>`;
}

type Use = (tool: string, input: any) => unknown;

/** Opens it with the view, where the agent has just used show_plate. `use` is what the program does. */
export async function openChat(
  page: Page,
  { chat, view }: { chat: string; view: string },
  use: Use,
  how: Record<string, unknown> = {},
) {
  // Without it, a picture is still right away.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.exposeFunction('useTool', use);
  await page.addInitScript((chat) => Object.assign(window, { chat }), {
    theme: 'light',
    displayMode: 'inline',
    availableDisplayModes: ['inline', 'fullscreen'],
    ...how,
  });
  const serve = (address: string, body: string, headers = {}) =>
    page.route(address, (route) => route.fulfill({ contentType: 'text/html', body, headers }));
  await serve('http://chat.test/', chat);
  await serve('http://view.chat.test/', view, { 'content-security-policy': CSP });
  await page.goto('http://chat.test/');
  return page.frameLocator('iframe');
}
