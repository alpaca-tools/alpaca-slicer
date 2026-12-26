/**
 * Serves the app on this computer and gives it what a website can't have: Bambu Studio and the
 * printers. Nobody else may use that, so every request has to prove where it comes from:
 *
 *   - It only listens on this computer, and only answers to the name “localhost”. A website whose
 *     name points here gets nothing.
 *   - The page gets a password that is new with each start. No other website can read it, or send it
 *     along without the browser asking this server first, which it never allows.
 *   - No other page can put this one into a frame to trick someone into a click.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, extname, join, normalize, sep } from 'node:path';
import type { Printer } from './printers.ts';
import type { Studio } from './studio.ts';
import type { Setup, Start, Status } from './types.ts';

export interface World {
  /** The built app. */
  dist: string;
  studio: Studio | null;
  printers(): Printer[];
  status(p: Printer): Promise<Status>;
  save(
    p: Printer,
    name: string,
    bytes: Uint8Array,
    watch: { progress(percent: number): void; signal: AbortSignal },
  ): Promise<{ replaced: boolean }>;
  start(p: Printer, s: Start): Promise<void>;
}

/** What went wrong because of the request; anything else is this server's own fault. */
class Refusal extends Error {
  code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const policy = (scripts: string) =>
  [
    "default-src 'self'",
    `script-src 'self' ${scripts}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    // Models can be opened from any address.
    "connect-src 'self' blob: data: http: https:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');

/** The first two let the engine use threads. */
const HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy': policy("'wasm-unsafe-eval'"),
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

/** Clipper builds functions from text. It runs in a worker, which never gets to see the password. */
const LIVE = { 'Content-Security-Policy': policy("'wasm-unsafe-eval' 'unsafe-eval'") };
const isLive = (file: string) => /^live-worker-[\w-]+\.js$/.test(basename(file));

const FRESH = { 'Cache-Control': 'no-store' };

const FOLDER = 'alpaca-slicer-';
const DAY_MS = 24 * 60 * 60 * 1000;

/** A folder for what Bambu Studio opens. Those of earlier days have served their purpose. */
async function newFolder(): Promise<string> {
  for (const name of await readdir(tmpdir())) {
    if (!name.startsWith(FOLDER)) continue;
    const old = join(tmpdir(), name);
    const info = await stat(old).catch(() => null);
    if (info?.isDirectory() && Date.now() - info.mtimeMs > DAY_MS)
      await rm(old, { recursive: true, force: true }).catch(() => {});
  }
  return mkdtemp(join(tmpdir(), FOLDER));
}

const LARGEST = 512 * 1024 * 1024;

async function bodyOf(req: IncomingMessage, largest = LARGEST): Promise<Buffer> {
  const pieces: Buffer[] = [];
  let size = 0;
  for await (const piece of req) {
    size += piece.length;
    if (size > largest) throw new Refusal(413, 'The file is too large.');
    pieces.push(piece);
  }
  return Buffer.concat(pieces);
}

/** Sliced plates only, without a way to any other folder. */
export function plateName(name: string | null): string {
  const plain = (name ?? '').normalize('NFC');
  const wrong =
    !/^[^\\/:*?"<>|]{1,120}\.gcode\.3mf$/.test(plain) ||
    // biome-ignore lint/suspicious/noControlCharactersInRegex: those are what it looks for
    /^[.\s]|[\x00-\x1f\x7f]/.test(plain);
  if (wrong) throw new Refusal(400, `“${plain}” is not the name of a sliced plate.`);
  return plain;
}

function jobOf(body: Buffer): Start {
  let s: Partial<Start> | null = null;
  try {
    s = JSON.parse(body.toString());
  } catch {}
  const slots = Array.isArray(s?.slots) ? s.slots : [];
  const known = (n: unknown) =>
    n === -1 || n === 254 || (Number.isInteger(n) && Number(n) >= 0 && Number(n) < 16);
  if (!s || !slots.every(known) || !slots.some((n) => n >= 0))
    throw new Refusal(400, 'It isn’t clear which filament to print with.');
  return {
    file: String(s.file),
    slots,
    levelling: s.levelling !== false,
    timelapse: s.timelapse === true,
  };
}

export function createApp(world: World, token = randomBytes(24).toString('base64url')): Server {
  /** Bambu Studio reads a file when it has the time for it, so each keeps a folder of its own. */
  let folder: Promise<string> | null = null;
  let files = 0;
  /** The printer that is getting a file. */
  let saving = '';

  const printer = (name: string): Printer => {
    const p = world.printers().find((q) => q.name === name);
    if (!p) throw new Refusal(404, `There is no printer “${name}”.`);
    return p;
  };

  function guard(req: IncomingMessage) {
    const host = req.headers.host ?? '';
    const { port } = server.address() as { port: number };
    if (host !== `localhost:${port}` && host !== `127.0.0.1:${port}`)
      throw new Refusal(403, 'This server only works for this computer.');
    return `http://${host}`;
  }

  function guardApi(req: IncomingMessage, home: string) {
    const { origin } = req.headers;
    const site = req.headers['sec-fetch-site'];
    const given = Buffer.from(String(req.headers['x-alpaca-token'] ?? ''));
    const wanted = Buffer.from(token);
    if (
      (origin !== undefined && origin !== home) ||
      (site !== undefined && site !== 'same-origin') ||
      given.length !== wanted.length ||
      !timingSafeEqual(given, wanted)
    )
      throw new Refusal(403, 'Only the page from this server may do that. Reload it.');
  }

  async function api(req: IncomingMessage, res: ServerResponse, url: URL) {
    const json = (value: unknown) => {
      res.writeHead(200, { ...HEADERS, ...FRESH, 'Content-Type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    const [what, name, ...rest] = url.pathname.split('/').slice(2).map(decodeURIComponent);
    const route = `${req.method} ${[what, ...(name ? ['*'] : []), ...rest].join('/')}`;
    switch (route) {
      case 'GET setup':
        return json({
          studio: !!world.studio,
          printers: world.printers().map(({ name, model, nozzle_mm, plate, developer_mode }) => ({
            name,
            model,
            nozzle_mm,
            plate,
            takes_jobs: !!developer_mode,
          })),
        } satisfies Setup);
      case 'GET printers/*':
        return json(await world.status(printer(name)));
      case 'POST studio': {
        if (!world.studio) throw new Refusal(404, 'Bambu Studio is not on this computer.');
        const file = plateName(url.searchParams.get('name'));
        const bytes = await bodyOf(req);
        folder ??= newFolder();
        const own = join(await folder, String(++files));
        await mkdir(own);
        await writeFile(join(own, file), bytes);
        await world.studio.open(join(own, file));
        return json({ ok: true });
      }
      case 'POST printers/*/card': {
        const p = printer(name);
        const file = plateName(url.searchParams.get('name'));
        const bytes = await bodyOf(req);
        if (saving) throw new Refusal(409, `“${saving}” is still getting a file.`);
        saving = p.name;
        const gone = new AbortController();
        res.on('close', () => gone.abort());
        try {
          const { state } = await world.status(p);
          // It reads what it prints from the same card.
          if (state === 'printing' || state === 'paused')
            throw new Refusal(409, `“${p.name}” is printing. Save it there once that is done.`);
          res.writeHead(200, { ...HEADERS, ...FRESH, 'Content-Type': 'application/x-ndjson' });
          const line = (value: unknown) => res.write(`${JSON.stringify(value)}\n`);
          line({ percent: 0 });
          await world
            .save(p, file, bytes, {
              progress: (percent) => line({ percent }),
              signal: gone.signal,
            })
            .then(
              ({ replaced }) => line({ ok: true, replaced }),
              (e: Error) => line({ error: e.message }),
            );
          return res.end();
        } finally {
          saving = '';
        }
      }
      case 'POST printers/*/start': {
        const p = printer(name);
        if (!p.developer_mode)
          throw new Refusal(403, `“${p.name}” is not set up for taking jobs from here.`);
        const { file, slots, levelling, timelapse } = jobOf(await bodyOf(req, 10_000));
        const { state, locked } = await world.status(p);
        if (state !== 'ready') throw new Refusal(409, `“${p.name}” is not ready to print.`);
        if (locked)
          throw new Refusal(
            409,
            `“${p.name}” only takes jobs from Bambu Lab’s own programs. Developer Mode changes that; its display has it next to LAN mode.`,
          );
        await world.start(p, { file: plateName(file), slots, levelling, timelapse });
        return json({ ok: true });
      }
    }
    throw new Refusal(404, 'There is nothing here.');
  }

  async function page(req: IncomingMessage, res: ServerResponse, url: URL) {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new Refusal(405, 'Only for reading.');
    const path = normalize(decodeURIComponent(url.pathname));
    const file = join(world.dist, path.endsWith(sep) ? `${path}index.html` : path);
    if (!file.startsWith(world.dist + sep)) throw new Refusal(404, 'There is nothing here.');
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) throw new Refusal(404, 'There is nothing here.');
    const type = TYPES[extname(file)] ?? 'application/octet-stream';
    if (file.endsWith('index.html')) {
      const html = await readFile(file, 'utf8');
      const tag = `<meta name="alpaca-local" content="${token}" />`;
      res.writeHead(200, { ...HEADERS, ...FRESH, 'Content-Type': type });
      return res.end(html.replace('</head>', `${tag}</head>`));
    }
    const version = `"${info.size}-${Math.trunc(info.mtimeMs)}"`;
    const headers = {
      ...HEADERS,
      ...(isLive(file) ? LIVE : {}),
      ETag: version,
      'Cache-Control': 'no-cache',
    };
    if (req.headers['if-none-match'] === version) {
      res.writeHead(304, headers);
      return res.end();
    }
    res.writeHead(200, { ...headers, 'Content-Type': type, 'Content-Length': info.size });
    if (req.method === 'HEAD') return res.end();
    createReadStream(file)
      .on('error', () => res.destroy())
      .pipe(res);
  }

  const server = createServer(async (req, res) => {
    try {
      const home = guard(req);
      const url = new URL(req.url ?? '/', home);
      if (url.pathname.startsWith('/api/')) {
        guardApi(req, home);
        await api(req, res, url);
      } else await page(req, res, url);
    } catch (e) {
      const code = e instanceof Refusal ? e.code : e instanceof URIError ? 400 : 500;
      if (res.headersSent) return res.destroy();
      res.writeHead(code, { ...HEADERS, ...FRESH, 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: (e as Error).message }));
      req.resume();
    }
  });
  return server;
}
