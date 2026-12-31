/**
 * Packs the program that brings agents to the slicer, next to the built app: as an extension for the
 * Claude app, and as a package that npx runs for all others. Both hold the same files.
 */
import { spawnSync } from 'node:child_process';
import {
  globSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { zipSync } from 'fflate';
import { rolldown } from 'rolldown';
import { loadGuides } from '../packages/local/src/guides.ts';
import { toolsForEveryone } from '../packages/local/src/mcp.ts';
import { SITE, VERSION } from '../packages/local/src/site.ts';
import { buildPlate } from './build-plate.ts';

const root = join(import.meta.dirname, '..');
const dist = join(root, 'apps/web/dist');
const folder = join(root, 'node_modules/.cache/alpaca-mcp');
const NAME = 'alpaca-slicer';
const SOURCE = 'https://github.com/alpaca-tools/alpaca-slicer';

const files = new Map<string, Uint8Array>();
const add = (name: string, content: string | Uint8Array) =>
  files.set(name, typeof content === 'string' ? Buffer.from(content) : content);
const read = (path: string) => readFileSync(join(root, path));

/** All that it needs is in one file. Returns the packages in there. */
async function bundle(): Promise<string[]> {
  const bundler = await rolldown({
    input: join(root, 'packages/local/src/agent-main.ts'),
    platform: 'node',
  });
  const { output } = await bundler.generate({ format: 'esm', codeSplitting: false });
  await bundler.close();
  if (output.length !== 1) throw new Error('The program has to be one file.');
  add('server/index.js', output[0].code);
  const inside = output[0].moduleIds.flatMap(
    (id) => /node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(id.replaceAll('\\', '/'))?.[1] ?? [],
  );
  return [...new Set(inside)].sort();
}

function licenseOf(name: string): string {
  const home = `node_modules/${name}`;
  const { version, license } = JSON.parse(read(`${home}/package.json`).toString());
  const file = readdirSync(join(root, home)).find((f) => /^licen[cs]e/i.test(f));
  if (!file) throw new Error(`${name} comes without the text of its license.`);
  return `${name} ${version} (${license})\n\n${read(`${home}/${file}`).toString().trim()}\n`;
}

const about = {
  name: NAME,
  version: VERSION,
  description:
    'The easy 3D-printing slicer, for you and for your agent: Claude slices for your printer, while you watch or in the background.',
  license: 'AGPL-3.0-or-later',
  author: 'Jonathan Hornung',
  homepage: SITE,
  repository: { type: 'git', url: `git+${SOURCE}.git` },
};

const LONG = `Alpaca Slicer turns 3D models into prints, for printers of Bambu Lab, Prusa, Creality, Elegoo, Anycubic and many more. With this extension, Claude does the work: it opens models from your computer, changes settings, makes spots stronger, paints, cuts, slices and saves the result.

It works in the slicer in your browser, where you see every step, can undo it, and can go on by yourself with a few clicks. Or without a window, and you get the plate shown in the conversation.

Try: “Open the newest model in my downloads and slice it.”

The slicing happens on your computer. What Claude looks at, like names, sizes and pictures of your models, goes into your conversation.`;

// A skill with a mistake would only be missing, and nobody would notice.
await loadGuides(join(root, 'packages/local/skills'), true);
for (const file of globSync('**/*.md', { cwd: join(root, 'packages/local/skills') }))
  add(`skills/${file.replaceAll('\\', '/')}`, read(`packages/local/skills/${file}`));

const [inServer, plate] = await Promise.all([bundle(), buildPlate()]);
add('plate.html', plate.html);
const packages = [...new Set([...inServer, ...plate.packages])].sort();
add('bambu-ca.pem', read('packages/local/bambu-ca.pem'));
add('icon.png', read('packages/local/icon.png'));
add('LICENSE', read('LICENSE'));
add(
  'licenses.txt',
  [read('NOTICE.md').toString().trim(), ...packages.map(licenseOf)].join(`\n${'-'.repeat(80)}\n\n`),
);
add('README.md', `# Alpaca Slicer for agents\n\n${LONG}\n\nThe slicer: ${SITE}\nMore: ${SOURCE}\n`);
add(
  'package.json',
  JSON.stringify(
    { ...about, type: 'module', bin: 'server/index.js', engines: { node: '>=20' } },
    null,
    2,
  ),
);
add(
  'manifest.json',
  JSON.stringify(
    {
      manifest_version: '0.3',
      ...about,
      display_name: 'Alpaca Slicer',
      long_description: LONG,
      author: { name: about.author, url: 'https://alpacatools.org' },
      documentation: `${SOURCE}#add-it-to-your-agent`,
      support: `${SOURCE}/issues`,
      icon: 'icon.png',
      server: {
        type: 'node',
        entry_point: 'server/index.js',
        mcp_config: {
          command: 'node',
          // biome-ignore lint/suspicious/noTemplateCurlyInString: Claude puts its folder there
          args: ['${__dirname}/server/index.js'],
          // biome-ignore lint/suspicious/noTemplateCurlyInString: and here what the user has chosen
          env: { ALPACA_HEADLESS: '${user_config.headless}' },
        },
      },
      user_config: {
        headless: {
          type: 'boolean',
          title: 'Work without a window',
          description:
            'Claude slices in the background and shows you the plate in the conversation, instead of working in a browser tab that you can watch. This needs Chrome, Edge, Brave or Chromium.',
          default: false,
        },
      },
      tools: toolsForEveryone(),
      // Those for printers, where some are set up.
      tools_generated: true,
      keywords: [
        '3d-printing',
        'slicer',
        'bambu-lab',
        'prusa',
        'creality',
        'klipper',
        'orcaslicer',
        '3mf',
        'gcode',
        'mcp-app',
        'skills',
        'headless',
      ],
      compatibility: { platforms: ['darwin', 'win32', 'linux'], runtimes: { node: '>=20' } },
    },
    null,
    2,
  ),
);

mkdirSync(dist, { recursive: true });
writeFileSync(join(dist, `${NAME}.mcpb`), zipSync(Object.fromEntries(files), { level: 9 }));

rmSync(folder, { recursive: true, force: true });
for (const [name, bytes] of files) {
  if (name === 'manifest.json' || name === 'icon.png') continue;
  mkdirSync(dirname(join(folder, name)), { recursive: true });
  writeFileSync(join(folder, name), bytes, { mode: name === 'server/index.js' ? 0o755 : 0o644 });
}
const { status } = spawnSync('npm', ['pack', '--silent', '--pack-destination', dist], {
  cwd: folder,
  stdio: ['ignore', 'ignore', 'inherit'],
  shell: process.platform === 'win32',
});
if (status !== 0) throw new Error('npm couldn’t pack the program.');
renameSync(join(dist, `${NAME}-${VERSION}.tgz`), join(dist, `${NAME}.tgz`));
console.log(`Packed ${NAME} ${VERSION} for agents, with ${packages.join(', ')}.`);
