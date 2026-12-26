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

/** One file with every Bambu preset, and those of Orca's filament library that they build on. */
async function writePresets(profiles: string) {
  const read = (path: string) => JSON.parse(readFileSync(join(profiles, path), 'utf8'));
  const bundle: Record<string, any> = {
    version: '',
    model: {},
    machine: {},
    process: {},
    filament: {},
  };
  const lists = { machine: 'machine_list', process: 'process_list', filament: 'filament_list' };
  const load = (vendor: string, kind: keyof typeof lists, keep: (name: string) => boolean) => {
    for (const { name, sub_path } of read(`${vendor}.json`)[lists[kind]] ?? [])
      if (keep(name) && !bundle[kind][name]) bundle[kind][name] = read(`${vendor}/${sub_path}`);
  };
  bundle.version = read('BBL.json').version;
  for (const { name, sub_path } of read('BBL.json').machine_model_list) {
    const { model_id, default_bed_type } = read(`BBL/${sub_path}`);
    bundle.model[name] = { id: model_id, bed: default_bed_type };
  }
  for (const kind of ['machine', 'process', 'filament'] as const) load('BBL', kind, () => true);
  for (let missing = new Set<string>(); ; ) {
    missing = new Set(
      Object.values<any>(bundle.filament)
        .map((p) => p.inherits)
        .filter((n) => n && !bundle.filament[n]),
    );
    const before = Object.keys(bundle.filament).length;
    if (missing.size) load('OrcaFilamentLibrary', 'filament', (n) => missing.has(n));
    if (Object.keys(bundle.filament).length === before) break;
  }
  const { url, sha256 } = lock.filamentIds;
  const { filaments } = JSON.parse(readFileSync(await download(url, sha256), 'utf8'));
  for (const p of Object.values<any>(bundle.filament))
    if (filaments[p.filament_id]) p.filament_id = filaments[p.filament_id].bambu_id;
  mkdirSync(join(out, 'presets'), { recursive: true });
  const json = JSON.stringify(bundle);
  writeFileSync(join(out, 'presets/bambu.json'), json);
  const count = (k: string) => Object.keys(bundle[k]).length;
  console.log(
    `Presets ${bundle.version}: ${count('machine')} printers, ${count('process')} processes, ${count('filament')} filaments, ${(json.length / 1e6).toFixed(1)} MB`,
  );
}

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
if (existsSync(join(work, 'profiles'))) await writePresets(join(work, 'profiles'));
const schema = [join(engine, 'st/schema.json'), join(engine, 'mt/schema.json')].find(existsSync);
if (schema) renameSync(schema, join(engine, 'schema.json'));
rmSync(join(engine, 'mt/schema.json'), { force: true });
writeFileSync(join(engine, 'tag'), from ? 'local' : lock.tag);
console.log(`Engine ${lock.tag} (OrcaSlicer ${lock.orca}) is in place.`);
