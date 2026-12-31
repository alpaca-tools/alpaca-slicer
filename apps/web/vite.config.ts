import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/** Threads need a page that is isolated from others. Where headers can't be set, sw.js does it. */
const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

const root = new URL('../../', import.meta.url);

/** The licenses of everything that ends up in the page, next to it. */
function licenses(): Plugin {
  const packages = [
    'react',
    'react-dom',
    'scheduler',
    'three',
    'zustand',
    'zod',
    'fflate',
    'clipper2-wasm',
    '@fontsource-variable/recursive',
  ];
  /** Their packages come without the text. */
  const kept: Record<string, string> = { 'clipper2-wasm': 'packages/live/CLIPPER2-LICENSE' };
  const read = (file: string) => readFileSync(new URL(file, root), 'utf8').trim();
  return {
    name: 'licenses',
    apply: 'build',
    generateBundle() {
      const texts = packages.map((name) => {
        const { version, license } = JSON.parse(read(`node_modules/${name}/package.json`));
        const text = read(kept[name] ?? `node_modules/${name}/LICENSE`);
        return `${name} ${version} (${license})\n\n${text}\n`;
      });
      const source = [read('NOTICE.md'), ...texts].join(`\n${'-'.repeat(80)}\n\n`);
      this.emitFile({ type: 'asset', fileName: 'licenses.txt', source });
    },
  };
}

/** Fills in what sw.js keeps: the built files as they are now, and which engine belongs to them. */
function serviceWorker(): Plugin {
  const local = (file: string) => new URL(`apps/web/${file}`, root);
  const hash = (parts: Array<string | Uint8Array>) => {
    const h = createHash('sha256');
    for (const p of parts) h.update(p);
    return h.digest('hex').slice(0, 12);
  };
  return {
    name: 'service-worker',
    apply: 'build',
    enforce: 'post',
    generateBundle: {
      order: 'post',
      handler(_, bundle) {
        const still = readdirSync(local('public')).filter((f) => /\.(png|webmanifest)$/.test(f));
        // Browsers pick one font format, and nobody needs the source maps or licenses offline.
        const built = Object.values(bundle).filter(
          (f) => !/\.(map|txt|html)$/.test(f.fileName) && f.fileName !== 'sw.js',
        );
        const files = ['./', ...built.map((f) => f.fileName), ...still];
        const source = readFileSync(local('sw.js'), 'utf8');
        const version = hash([
          source,
          ...Object.values(bundle).flatMap((f) => [
            f.fileName,
            f.type === 'chunk' ? f.code : f.source,
          ]),
        ]);
        // The presets come with the engine, and change with the script that writes them, too.
        const engine = hash(
          ['engine.lock.json', 'scripts/presets.ts'].map((f) => readFileSync(new URL(f, root))),
        );
        this.emitFile({
          type: 'asset',
          fileName: 'sw.js',
          source: source
            .replace("'__VERSION__'", JSON.stringify(version))
            .replace("'__ENGINE__'", JSON.stringify(engine))
            .replace("['__FILES__']", JSON.stringify(files)),
        });
      },
    },
  };
}

/** The picture for shared links. It needs a full address, so only a build that knows its own has one. */
function linkPreview(site = process.env.SITE_URL): Plugin {
  const url = (path: string) => new URL(path, `${site?.replace(/\/$/, '')}/`).href;
  const tag = (name: string, content: string) => ({
    tag: 'meta',
    attrs: { [name.startsWith('og:') ? 'property' : 'name']: name, content },
  });
  return {
    name: 'link-preview',
    apply: () => !!site,
    generateBundle() {
      const source = readFileSync(new URL('docs/social.png', root));
      this.emitFile({ type: 'asset', fileName: 'social.png', source });
    },
    transformIndexHtml: () => [
      tag('og:type', 'website'),
      tag('og:url', url('')),
      tag('og:title', 'Alpaca Slicer'),
      tag(
        'og:description',
        'The easy 3D-printing slicer, for you and for your agent. Click it together in your browser, or tell Claude what you want. For Bambu Lab, Prusa, Creality and many more.',
      ),
      tag('og:image', url('social.png')),
      tag('og:image:width', '1280'),
      tag('og:image:height', '640'),
      tag('twitter:card', 'summary_large_image'),
    ],
  };
}

export default defineConfig({
  // Relative, so the same build works on its own domain and in a folder.
  base: './',
  plugins: [react(), licenses(), linkPreview(), serviceWorker()],
  server: { port: 5297, strictPort: true, headers: isolation },
  // Without the headers, like GitHub Pages, so that sw.js is put to the test.
  preview: { port: 5298, strictPort: true, headers: {} },
  worker: { format: 'es' },
  build: { target: 'es2023', chunkSizeWarningLimit: 1500 },
});
