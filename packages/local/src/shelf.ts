/**
 * Keeps the app that this program gets from the website. A browser without a window starts each time with
 * nothing, and would load it all again. With this, it also starts when the computer is offline.
 */
import { randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/** Plain names only, so that no address leads out of the folder. */
const PATH = /^(\/[\w-][\w.-]*)+$/;
const MONTH_MS = 30 * 24 * 60 * 60 * 1000;

export interface Kept {
  bytes: Buffer;
  /** What the website calls this version of it. */
  version: string | null;
}

export class Shelf {
  private folder: string;

  /** One website's files don't get mixed up with those of another. */
  constructor(site: string, folder = join(homedir(), '.cache', 'alpaca-slicer')) {
    this.folder = join(folder, new URL(site).host.replace(/[^\w.-]/g, '-'));
  }

  async get(path: string): Promise<Kept | null> {
    if (!PATH.test(path)) return null;
    const file = join(this.folder, path);
    try {
      const [bytes, version] = await Promise.all([
        readFile(file),
        readFile(`${file}.etag`, 'utf8').catch(() => null),
      ]);
      return { bytes, version };
    } catch {
      return null;
    }
  }

  /** Never fails: without a place to keep things, they are loaded again the next time. */
  async put(path: string, bytes: Uint8Array, version: string | null): Promise<void> {
    if (!PATH.test(path)) return;
    const file = join(this.folder, path);
    try {
      await mkdir(dirname(file), { recursive: true });
      // The version last: an old one next to a new file only means that it is loaded once more.
      await this.write(file, bytes);
      if (version) await this.write(`${file}.etag`, version);
      else await rm(`${file}.etag`, { force: true });
      if (path === '/index.html') await this.tidy();
    } catch {}
  }

  /** Other programs of this kind may read it meanwhile, so it takes its place all at once. */
  private async write(file: string, content: Uint8Array | string) {
    const fresh = `${file}.${randomBytes(6).toString('hex')}`;
    try {
      await writeFile(fresh, content, { mode: 0o600 });
      await rename(fresh, file);
    } catch (e) {
      await rm(fresh, { force: true });
      throw e;
    }
  }

  /** The website has a new version. What only older ones need goes after a while. */
  private async tidy() {
    const assets = join(this.folder, 'assets');
    for (const name of await readdir(assets).catch(() => [])) {
      const file = join(assets, name);
      const info = await stat(file).catch(() => null);
      if (info && Date.now() - info.mtimeMs > MONTH_MS) await rm(file, { force: true });
    }
  }
}
