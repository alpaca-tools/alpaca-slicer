/**
 * Serves the app on this computer and gives it what a website can't have: Bambu Studio and the
 * printers. Nobody else may use that, so every request has to prove where it comes from:
 *
 *   - It only answers to programs of the user who runs it. Others on the same computer reach the port,
 *     too, and could say that they are the page.
 *   - It only listens on this computer, and only answers to the name “localhost”. A website whose
 *     name points here gets nothing.
 *   - The page gets a password. No other website can read it, or send it along without the browser
 *     asking this server first, which it never allows.
 *   - No other page can put this one into a frame to trick someone into a click.
 */
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, extname, join, normalize, sep } from 'node:path';
import { agentRoutes, type Doors } from './agent-routes.ts';
import { bodyOf, FRESH, HEADERS, LIVE, same, sendJson, startLines } from './http.ts';
import type { Printer } from './printers.ts';
import { Refusal } from './refusal.ts';
import type { Kept, Shelf } from './shelf.ts';
import type { Studio } from './studio.ts';
import type { Setup, Start, Status } from './types.ts';
import { getReady, isOwn } from './whose.ts';

export interface World {
  /** The built app. Null for what the website has, so that it is never an old one. */
  dist: string | null;
  /** Where to keep what comes from the website. */
  shelf?: Shelf;
  /** Nobody sees the page. */
  headless?: boolean;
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

const isLive = (file: string) => /^live-worker-[\w-]+\.js$/.test(basename(file));

/** Files in there have a name for each version, so a page goes on with what it has after an update. */
const keeping = (path: string) => ({
  'Cache-Control': path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
});

const FOLDER = 'alpaca-slicer-';
const DAY_MS = 24 * 60 * 60 * 1000;

/** A folder for what Bambu Studio opens. Those of earlier days have served their purpose. */
export async function newFolder(): Promise<string> {
  for (const name of await readdir(tmpdir())) {
    if (!name.startsWith(FOLDER)) continue;
    const old = join(tmpdir(), name);
    const info = await stat(old).catch(() => null);
    if (info?.isDirectory() && Date.now() - info.mtimeMs > DAY_MS)
      await rm(old, { recursive: true, force: true }).catch(() => {});
  }
  return mkdtemp(join(tmpdir(), FOLDER));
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

export function createApp(world: World, doors: Doors, own = isOwn): Server {
  const { token, site } = doors;
  /** Bambu Studio reads a file when it has the time for it, so each keeps a folder of its own. */
  let folder: Promise<string> | null = null;
  let files = 0;
  /** The printer that is getting a file. */
  let saving = '';
  /** Whether a connection is the user's. It carries many requests, and stays whose it is. */
  const known = new WeakMap<Socket, Promise<boolean>>();

  const printer = (name: string): Printer => {
    const p = world.printers().find((q) => q.name === name);
    if (!p) throw new Refusal(404, `There is no printer “${name}”.`);
    return p;
  };

  async function guardUser({ socket }: IncomingMessage) {
    const answer = known.get(socket) ?? own(socket);
    known.set(socket, answer);
    // When the system didn't say, it gets asked again.
    answer.catch(() => known.delete(socket));
    if (!(await answer))
      throw new Refusal(403, 'This server only works for the user who has started it.');
  }

  function guard(req: IncomingMessage) {
    const host = req.headers.host ?? '';
    const { port } = server.address() as { port: number };
    if (host !== `localhost:${port}` && host !== `127.0.0.1:${port}`)
      throw new Refusal(403, 'This server only works for this computer.');
    return `http://${host}`;
  }

  function guardApi(req: IncomingMessage, home: string) {
    const { origin } = req.headers;
    const from = req.headers['sec-fetch-site'];
    if (
      (origin !== undefined && origin !== home) ||
      (from !== undefined && from !== 'same-origin') ||
      !same(req.headers['x-alpaca-token'], token)
    )
      throw new Refusal(403, 'Only the page from this server may do that. Reload it.');
  }

  async function api(req: IncomingMessage, res: ServerResponse, url: URL) {
    const json = (value: unknown) => sendJson(res, value);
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
          const line = startLines(res);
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
        // The page asks its user. Where it has none, the agent's program has asked, and then calls this.
        if (world.headless && !doors.agents.isRunning('print_confirmed'))
          throw new Refusal(403, 'A print only starts when the user has said yes.');
        await world.start(p, { file: plateName(file), slots, levelling, timelapse });
        return json({ ok: true });
      }
    }
    throw new Refusal(404, 'There is nothing here.');
  }

  function sendPage(res: ServerResponse, html: string) {
    const tag = [
      `<meta name="alpaca-local" content="${token}" />`,
      ...(world.headless ? ['<meta name="alpaca-headless" content="yes" />'] : []),
    ].join('');
    res.writeHead(200, { ...HEADERS, ...FRESH, 'Content-Type': TYPES['.html'] });
    res.end(html.replace('</head>', `${tag}</head>`));
  }

  const offline = () => new Refusal(502, 'The slicer can’t be loaded. Is this computer offline?');

  /** What the website has at this address, or had the last time. */
  async function siteFile(path: string): Promise<Kept> {
    const file = path === '/' ? '/index.html' : path;
    const kept = (await world.shelf?.get(file)) ?? null;
    // Its name changes with what is in it.
    if (kept && path.startsWith('/assets/')) return kept;
    const known = kept?.version;
    // Some networks swallow what is sent. A slow one may take its time, as long as something comes.
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), kept ? 8000 : 30_000);
    try {
      const answer = await fetch(`${site}${path}`, {
        headers: known ? { 'If-None-Match': known } : {},
        redirect: 'error',
        signal: stop.signal,
      }).catch(() => null);
      if (kept && (!answer || answer.status === 304 || answer.status >= 500)) return kept;
      if (!answer || answer.status >= 500) throw offline();
      if (!answer.ok) throw new Refusal(404, 'There is nothing here.');
      const chunks: Uint8Array[] = [];
      try {
        for await (const chunk of answer.body ?? []) {
          timer.refresh();
          chunks.push(chunk);
        }
      } catch {
        // There is a new version. The old file wouldn't go with the others.
        throw offline();
      }
      const bytes = Buffer.concat(chunks);
      const version = answer.headers.get('etag');
      await world.shelf?.put(file, bytes, version);
      return { bytes, version };
    } finally {
      clearTimeout(timer);
    }
  }

  /** The browser keeps what it gets and only asks if it has changed. */
  async function fromSite(req: IncomingMessage, res: ServerResponse, url: URL) {
    const start = /^\/(index\.html)?$/.test(url.pathname);
    const { bytes, version } = await siteFile(start ? '/' : url.pathname);
    if (start) return sendPage(res, bytes.toString());
    const headers = {
      ...HEADERS,
      ...(isLive(url.pathname) ? LIVE : {}),
      ...(version ? { ETag: version } : {}),
      ...keeping(url.pathname),
    };
    if (version && req.headers['if-none-match'] === version) {
      res.writeHead(304, headers);
      return res.end();
    }
    res.writeHead(200, {
      ...headers,
      'Content-Type': TYPES[extname(url.pathname)] ?? 'application/octet-stream',
      'Content-Length': bytes.length,
    });
    res.end(req.method === 'HEAD' ? undefined : bytes);
  }

  async function page(req: IncomingMessage, res: ServerResponse, url: URL) {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new Refusal(405, 'Only for reading.');
    const { dist } = world;
    if (!dist) return fromSite(req, res, url);
    const path = normalize(decodeURIComponent(url.pathname));
    const file = join(dist, path.endsWith(sep) ? `${path}index.html` : path);
    if (!file.startsWith(dist + sep)) throw new Refusal(404, 'There is nothing here.');
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) throw new Refusal(404, 'There is nothing here.');
    const type = TYPES[extname(file)] ?? 'application/octet-stream';
    if (file.endsWith('index.html')) return sendPage(res, await readFile(file, 'utf8'));
    const version = `"${info.size}-${Math.trunc(info.mtimeMs)}"`;
    const headers = {
      ...HEADERS,
      ...(isLive(file) ? LIVE : {}),
      ETag: version,
      ...keeping(url.pathname),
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
      await guardUser(req);
      const home = guard(req);
      // Put together like this, a path that starts with “//” can't name another host.
      const url = new URL(`${home}${req.url}`);
      if (url.origin !== home) throw new Refusal(400, 'That is not an address.');
      if (url.pathname.startsWith('/api/agent/')) await agentRoutes(req, res, url, doors);
      else if (url.pathname.startsWith('/api/')) {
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
  server.once('listening', getReady);
  return server;
}
