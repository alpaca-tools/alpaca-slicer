/**
 * Puts the engine and the presets where the app serves them from (apps/web/public).
 *
 *   npm run engine                        downloads the release pinned in engine.lock.json
 *   npm run engine -- --from <dir>        takes engine-st/, engine-mt/ and profiles.tar.gz from a directory
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { writePresets } from './presets.ts';

interface Lock {
  tag: string;
  orca: string;
  baseUrl: string;
  files: Record<string, string>;
  /** Orca's table of the ids that Bambu's printers know filaments by. */
  filamentIds: { url: string; sha256: string };
}

const root = resolve(import.meta.dirname, '..');
const lock: Lock = JSON.parse(readFileSync(join(root, 'engine.lock.json'), 'utf8'));
const out = join(root, 'apps/web/public');
const cache = join(root, 'node_modules/.cache/alpaca-engine', lock.tag);

/** Servers have bad moments, so it tries a few times. */
async function get(url: string): Promise<Uint8Array> {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(url).catch((e: Error) => e);
    if (!(response instanceof Error) && response.ok)
      return new Uint8Array(await response.arrayBuffer());
    const reason = response instanceof Error ? response.message : `HTTP ${response.status}`;
    const passing = response instanceof Error || response.status === 429 || response.status >= 500;
    if (!passing || attempt === 5) throw new Error(`${basename(url)}: ${reason}`);
    console.log(`  ${reason}, trying again`);
    await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));
  }
}

async function download(url: string, sha256: string): Promise<string> {
  const name = basename(url);
  const path = join(cache, name);
  const ok = () => createHash('sha256').update(readFileSync(path)).digest('hex') === sha256;
  if (existsSync(path) && ok()) return path;
  mkdirSync(cache, { recursive: true });
  console.log(`Downloading ${name}`);
  writeFileSync(path, await get(url));
  if (!ok()) {
    rmSync(path);
    throw new Error(`${name} doesn't match the checksum in engine.lock.json.`);
  }
  return path;
}

const unpack = (archive: string, into: string) => {
  mkdirSync(into, { recursive: true });
  execFileSync('tar', ['-xzf', archive, '-C', into]);
};

const from = process.argv.includes('--from')
  ? resolve(process.argv[process.argv.indexOf('--from') + 1])
  : null;
const work = join(root, 'node_modules/.cache/alpaca-engine/unpacked');
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });
if (from) {
  for (const v of ['st', 'mt']) {
    const dir = [join(from, `engine-${v}`, v), join(from, v)].find(existsSync);
    if (dir) execFileSync('cp', ['-R', dir, join(work, v)]);
  }
  const profiles = [join(from, 'engine-st/profiles.tar.gz'), join(from, 'profiles.tar.gz')].find(
    existsSync,
  );
  if (profiles) unpack(profiles, work);
} else {
  for (const [name, sha256] of Object.entries(lock.files))
    unpack(await download(`${lock.baseUrl}/${name}`, sha256), work);
}
const engine = join(out, 'engine');
rmSync(engine, { recursive: true, force: true });
mkdirSync(engine, { recursive: true });
for (const v of ['st', 'mt'])
  if (existsSync(join(work, v))) renameSync(join(work, v), join(engine, v));
if (existsSync(join(work, 'profiles'))) {
  const { url, sha256 } = lock.filamentIds;
  const { filaments } = JSON.parse(readFileSync(await download(url, sha256), 'utf8'));
  rmSync(join(out, 'presets'), { recursive: true, force: true });
  writePresets(join(work, 'profiles'), join(out, 'presets'), filaments);
}
const schema = [join(engine, 'st/schema.json'), join(engine, 'mt/schema.json')].find(existsSync);
if (schema) renameSync(schema, join(engine, 'schema.json'));
rmSync(join(engine, 'mt/schema.json'), { force: true });
writeFileSync(join(engine, 'tag'), from ? 'local' : lock.tag);
console.log(`Engine ${lock.tag} (OrcaSlicer ${lock.orca}) is in place.`);
