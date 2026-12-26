/** Puts files on a printer's SD card, over FTPS. */
import { Readable } from 'node:stream';
import { Client } from 'basic-ftp';
import { reason } from './mqtt.ts';
import { onlyThisPrinter, type Printer } from './printers.ts';

export interface Door {
  port: number;
  ca?: string;
  timeout: number;
}
const USUAL: Door = { port: 990, timeout: 20_000 };

async function visit<T>(p: Printer, door: Partial<Door>, work: (c: Client) => Promise<T>) {
  const { port, ca, timeout } = { ...USUAL, ...door };
  const client = new Client(timeout);
  try {
    await client.access({
      host: p.host,
      port,
      user: 'bblp',
      password: p.access_code,
      secure: 'implicit',
      // With the host, the connection for the data goes on with the same TLS session.
      secureOptions: { host: p.host, ...onlyThisPrinter(p, ca) },
    });
    return await work(client);
  } catch (e) {
    throw reason(e, p);
  } finally {
    client.close();
  }
}

/** The way to a file, step by step, so that progress shows and waiting has an end. */
function pieces(bytes: Uint8Array): Readable {
  const size = 64 * 1024;
  let at = 0;
  return new Readable({
    read() {
      const piece = bytes.subarray(at, at + size);
      at += size;
      this.push(piece.length ? piece : null);
    },
  });
}

interface Watch {
  progress?(percent: number): void;
  signal?: AbortSignal;
}

/**
 * Saves a file in the top folder, where the printer's display lists it. It gets its name only once
 * it is there as a whole, so that nobody prints half of it. Says if another one had that name.
 */
export async function saveOnCard(
  p: Printer,
  name: string,
  bytes: Uint8Array,
  { progress = () => {}, signal }: Watch = {},
  door: Partial<Door> = {},
): Promise<{ replaced: boolean }> {
  const part = `/${name}.part`;
  let begun = false;
  let replaced = false;
  try {
    await visit(p, door, async (client) => {
      signal?.throwIfAborted();
      signal?.addEventListener('abort', () => client.close(), { once: true });
      client.trackProgress(({ bytes: sent }) =>
        progress(Math.min(99, Math.floor((sent / bytes.length) * 100))),
      );
      begun = true;
      await client.uploadFrom(pieces(bytes), part);
      const there = await client.size(part);
      if (there !== bytes.length)
        throw new Error(`only ${there} of ${bytes.length} bytes arrived on the SD card`);
      replaced = (await client.remove(`/${name}`, true)).code < 400;
      await client.rename(part, `/${name}`);
    });
  } catch (e) {
    // The connection may be gone, so tidying up takes a new one.
    if (begun) await visit(p, door, (client) => client.remove(part, true)).catch(() => {});
    throw signal?.aborted ? new Error('Cancelled') : e;
  }
  progress(100);
  return { replaced };
}

export const removeFromCard = (p: Printer, name: string, door: Partial<Door> = {}) =>
  visit(p, door, async (client) => {
    await client.remove(`/${name}`);
  });

export const listCard = (p: Printer, door: Partial<Door> = {}) =>
  visit(p, door, async (client) =>
    (await client.list('/')).filter((f) => f.isFile).map(({ name, size }) => ({ name, size })),
  );
