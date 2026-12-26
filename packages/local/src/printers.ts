/**
 * The printers on the user's network: a JSON file with one entry each, shared with other tools and
 * read again every time, so that a changed access code works at once. The code is a secret: it goes
 * to its printer and nowhere else, never to the page.
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ConnectionOptions } from 'node:tls';

export interface Printer {
  name: string;
  host: string;
  serial: string;
  access_code: string;
  /** As its presets call it, like “Bambu Lab A1 mini”. */
  model: string;
  nozzle_mm?: number;
  plate?: string;
  /**
   * Its owner says that LAN mode and Developer Mode are on, and that prints may start from the app.
   * Nothing else switches that on, and the app still asks each time.
   */
  developer_mode?: boolean;
}

/** The first one that exists. */
const FOLDERS = ['alpaca-slicer', 'bambulab-mcp-v2', 'bambu-status-mcp'];

export function printersFile(env = process.env, home = homedir()): string {
  if (env.BAMBU_PRINTERS_FILE) return env.BAMBU_PRINTERS_FILE;
  const files = FOLDERS.map((f) => join(home, '.config', f, 'printers.json'));
  return files.find((f) => existsSync(f)) ?? files[0];
}

const SHORT: Record<string, string> = {
  a1mini: 'A1 mini',
  a1m: 'A1 mini',
  x1c: 'X1 Carbon',
  x1carbon: 'X1 Carbon',
  h2dpro: 'H2D Pro',
};

/** People write “a1mini” or “Bambu Lab X1C”. */
export function fullModel(model = ''): string {
  const plain = model.trim().replace(/^bambu\s*lab\s+/i, '');
  if (!plain) return '';
  const known = SHORT[plain.toLowerCase().replace(/[\s_-]/g, '')];
  return `Bambu Lab ${known ?? plain.replace(/^[a-z]\d\w*/, (m) => m.toUpperCase())}`;
}

export function readPrinters(file = printersFile()): Printer[] {
  if (!existsSync(file)) return [];
  let list: unknown;
  try {
    list = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`${file} can’t be read: ${(e as Error).message}`);
  }
  if (!list || typeof list !== 'object' || Array.isArray(list))
    throw new Error(`${file} should be an object with one entry for each printer.`);
  return Object.entries(list).map(([name, p]) => {
    for (const key of ['host', 'serial', 'access_code'])
      if (typeof p?.[key] !== 'string' || !p[key])
        throw new Error(`${file}: “${name}” has no “${key}”.`);
    const { host, serial, access_code, nozzle_mm, plate, developer_mode } = p;
    return {
      name,
      host,
      serial,
      access_code,
      model: fullModel(p.model),
      ...(Number(nozzle_mm) > 0 ? { nozzle_mm: Number(nozzle_mm) } : {}),
      ...(typeof plate === 'string' ? { plate } : {}),
      ...(developer_mode === true ? { developer_mode } : {}),
    };
  });
}

/** Bambu Lab's own root certificates, as Bambu Studio brings them along. */
const roots = readFileSync(new URL('../bambu-ca.pem', import.meta.url), 'utf8');

/**
 * Bambu Lab signs a certificate for each printer, with its serial number as the name. So the access
 * code only goes to the right printer, even when something else answers at its address.
 */
export const onlyThisPrinter = ({ serial }: Printer, ca = roots): ConnectionOptions => ({
  ca,
  checkServerIdentity: (_host, cert) =>
    cert.subject.CN === serial ? undefined : new Error('Another device answers at this address.'),
});
