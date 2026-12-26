/** What the server's parts share: what they send along, and how they read what comes in. */
import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { LARGEST } from './files.ts';
import { Refusal } from './refusal.ts';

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
export const HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy': policy("'wasm-unsafe-eval'"),
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

/** Clipper builds functions from text. It runs in a worker, which never gets to see the password. */
export const LIVE = {
  'Content-Security-Policy': policy("'wasm-unsafe-eval' 'unsafe-eval'"),
};

export const FRESH = { 'Cache-Control': 'no-store' };

export async function bodyOf(req: IncomingMessage, largest = LARGEST): Promise<Buffer> {
  const pieces: Buffer[] = [];
  let size = 0;
  for await (const piece of req) {
    size += piece.length;
    if (size > largest) throw new Refusal(413, 'The file is too large.');
    pieces.push(piece);
  }
  return Buffer.concat(pieces);
}

export function same(given: unknown, wanted: string): boolean {
  const a = Buffer.from(String(given ?? ''));
  const b = Buffer.from(wanted);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function sendJson(res: ServerResponse, value: unknown) {
  res.writeHead(200, { ...HEADERS, ...FRESH, 'Content-Type': 'application/json' });
  res.end(JSON.stringify(value));
}

/** An answer that goes on, one line after the other. */
export function startLines(res: ServerResponse) {
  res.writeHead(200, { ...HEADERS, ...FRESH, 'Content-Type': 'application/x-ndjson' });
  res.flushHeaders();
  return (value: unknown) => {
    if (!res.writableEnded && !res.destroyed) res.write(`${JSON.stringify(value)}\n`);
  };
}
