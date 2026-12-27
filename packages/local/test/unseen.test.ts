/** The slicer without a window, with a page that only this test plays. */
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { World } from '../src/server.ts';
import { Shelf } from '../src/shelf.ts';
import { Unseen } from '../src/unseen.ts';

let folder: string;
let site: Server;
let files: Record<string, string>;
let asked: string[];
/** The address where the connection ends halfway. */
let breaks = '';
const world = () =>
  ({
    dist: null,
    shelf: new Shelf(process.env.ALPACA_SITE!, folder),
    studio: null,
    printers: () => [],
  }) as unknown as World;

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'alpaca-unseen-'));
  files = { '/': '<html><head></head></html>', '/assets/app-1.js': 'let a;', '/sw.js': 'let b;' };
  asked = [];
  site = createServer((req, res) => {
    const text = files[req.url!];
    const etag = `"${text?.length}"`;
    const same = req.headers['if-none-match'] === etag;
    asked.push(`${req.url} ${text === undefined ? 404 : same ? 304 : 200}`);
    if (text === undefined) return void res.writeHead(404).end();
    if (req.url === breaks) {
      res.writeHead(200, { etag, 'content-length': 99 }).write(text);
      return void setTimeout(() => res.destroy(), 20);
    }
    res.writeHead(same ? 304 : 200, { etag }).end(same ? undefined : text);
  });
  await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve));
  process.env.ALPACA_SITE = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
});
afterEach(async () => {
  delete process.env.ALPACA_SITE;
  site.closeAllConnections();
  await new Promise((resolve) => site.close(resolve));
  rmSync(folder, { recursive: true });
});

/** Starts one, and has a look at what its browser would get. */
async function look(paths: string[]) {
  let done = (_: unknown) => {};
  const got = new Promise<any>((resolve) => {
    done = resolve;
  });
  const close = vi.fn();
  const unseen = new Unseen(world(), async (address) => {
    const all = [];
    for (const path of paths) {
      const answer = await fetch(new URL(path, address));
      all.push([answer.status, await answer.text()]);
    }
    done(all);
    return { ended: Promise.resolve('That was all.'), close };
  });
  const said = await unseen.call({ name: 'get_project', input: {} }).catch((e) => e.message);
  return { said, got: () => got, close, unseen };
}

describe('the slicer without a window', () => {
  it('gets the app from the website once, and tells its page that nobody sees it', async () => {
    const first = await look(['/', '/assets/app-1.js', '/sw.js', '/none.js']);
    const [page, app, worker, none] = await first.got();
    expect(page[1]).toMatch(/<meta name="alpaca-headless" content="yes" \/>/);
    expect([app[1], worker[1], none[0]]).toEqual(['let a;', 'let b;', 404]);
    asked = [];
    await (await look(['/assets/app-1.js', '/sw.js'])).got();
    // What never changes isn't even asked for.
    expect(asked).toEqual(['/ 304', '/sw.js 304']);
    files['/sw.js'] = 'let newer;';
    expect((await (await look(['/sw.js'])).got())[0][1]).toBe('let newer;');
  });

  it('starts offline once it has the app, and says so when it doesn’t', async () => {
    await (await look(['/', '/assets/app-1.js'])).got();
    await new Promise((resolve) => {
      site.closeAllConnections();
      site.close(resolve);
    });
    expect((await (await look(['/', '/assets/app-1.js'])).got()).map((a: any) => a[0])).toEqual([
      200, 200,
    ]);
    rmSync(folder, { recursive: true });
    const open = vi.fn();
    const unseen = new Unseen(world(), open);
    await expect(unseen.call({ name: 'get_project', input: {} })).rejects.toThrow(/offline/);
    expect(open).not.toHaveBeenCalled();
    site = createServer().listen(0, '127.0.0.1');
    await new Promise((resolve) => site.once('listening', resolve));
    await new Shelf('http://x.example', folder).put('/a', Buffer.from('a'), null);
  });

  it('mixes no old file with new ones when a load breaks off', async () => {
    files['/engine/a.wasm'] = 'old';
    await (await look(['/engine/a.wasm'])).got();
    files['/engine/a.wasm'] = 'newer';
    breaks = '/engine/a.wasm';
    const [[status]] = await (await look(['/engine/a.wasm'])).got();
    expect(status).toBe(502);
    breaks = '';
    expect((await (await look(['/engine/a.wasm'])).got())[0]).toEqual([200, 'newer']);
  });

  it('says why its browser is gone, or doesn’t start', async () => {
    expect((await look([])).said).toBe(
      'The browser that the slicer runs in has ended. That was all.',
    );
    const none = new Unseen(world(), async () => {
      throw new Error('There is no browser.');
    });
    await expect(none.call({ name: 'get_project', input: {} })).rejects.toThrow(
      'There is no browser.',
    );
  });
});

describe('the shelf', () => {
  it('keeps nothing outside of its folder', async () => {
    const shelf = new Shelf('https://x.example/a', folder);
    for (const path of ['/../a', '/a/../../b', '/.hidden', 'a', '/a//b', '/a b']) {
      await shelf.put(path, Buffer.from('x'), null);
      expect(await shelf.get(path), path).toBeNull();
    }
    await shelf.put('/a/b-1.js', Buffer.from('x'), '"1"');
    expect(await shelf.get('/a/b-1.js')).toEqual({ bytes: Buffer.from('x'), version: '"1"' });
    expect(await new Shelf('https://y.example', folder).get('/a/b-1.js')).toBeNull();
  });
});
