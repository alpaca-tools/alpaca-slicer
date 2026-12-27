/** Builds the plate in the chat: one page that holds everything, since nothing can be loaded there. */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { rolldown } from 'rolldown';

const root = join(import.meta.dirname, '..');
const from = join(root, 'apps/web/src/plate');
const read = (file: string) => readFileSync(join(from, file), 'utf8');

export async function buildPlate(): Promise<{
  html: string;
  /** Names of the packages in there, for their licenses. */
  packages: string[];
}> {
  const bundler = await rolldown({
    input: join(from, 'main.ts'),
    platform: 'browser',
    moduleTypes: { '.woff2': 'base64' },
  });
  const { output } = await bundler.generate({ format: 'esm', codeSplitting: false, minify: true });
  await bundler.close();
  if (output.length !== 1) throw new Error('The page has to be one file.');
  const inside = output[0].moduleIds.flatMap(
    (id) => /node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(id.replaceAll('\\', '/'))?.[1] ?? [],
  );
  const script = output[0].code.replaceAll('</script', '<\\/script');
  // As functions, because the code contains things like $&.
  const html = read('index.html')
    .replace('/* style.css */', () => read('style.css'))
    .replace('/* main.ts */', () => script);
  return { html, packages: [...new Set(inside)].sort() };
}

if (process.argv[1] === import.meta.filename) {
  const { html, packages } = await buildPlate();
  writeFileSync(join(root, 'packages/local/plate.html'), html);
  const size = Math.round(html.length / 1024);
  console.log(`Built the plate for chats, ${size} KB, with ${packages.join(', ')}.`);
}
