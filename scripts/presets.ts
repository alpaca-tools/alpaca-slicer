/**
 * Writes OrcaSlicer's presets the way the app reads them (apps/web/src/settings/catalog.ts):
 *
 *   bambu.json     Bambu Lab's, which the app starts with
 *   index.json     the printers of all other makers, by name only
 *   <maker>.json   the presets of one of them, for when somebody chooses a printer of theirs
 *   library.json   Orca's filaments for every printer, which those build on
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

type Raw = Record<string, any>;
type Kind = 'machine' | 'process' | 'filament';
type Bundle = { version: string; model: Raw } & Record<Kind, Record<string, Raw>>;

const KINDS = ['machine', 'process', 'filament'] as const;
const LIBRARY = 'OrcaFilamentLibrary';

export const slugOf = (maker: string) =>
  maker
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

const shown = (preset: Raw) => String(preset.instantiation ?? 'true') !== 'false';
const first = (v: unknown) => String([v ?? ''].flat()[0] ?? '');

/** A preset with all that it inherits from the others of its maker. */
function whole(presets: Record<string, Raw>, name: string | undefined, depth = 0): Raw {
  const own = name ? presets[name] : undefined;
  return own && depth < 32 ? { ...whole(presets, own.inherits, depth + 1), ...own } : {};
}

// Whether a printer meets a condition of PrusaSlicer's kind. Prusa's presets say by them what they fit:
// `printer_notes=~/.*MK4S.*/ and nozzle_diameter[0]==0.4 and single_extruder_multi_material`.
export function meets(printer: Raw, condition: string): boolean {
  if (/\sor\s|\|\|/.test(condition)) throw new Error(`Can’t read the condition “${condition}”.`);
  return condition.split(/\s+and\s+/).every((part) => {
    const m = /^(!?)\s*(\w+)(?:\[(\d+)\])?\s*(?:(==|!=|=~|!~)\s*(.+))?$/.exec(part.trim());
    if (!m) throw new Error(`Can’t read the condition “${part}”.`);
    const [, not, key, index, operator, wanted] = m;
    const value = String([printer[key] ?? ''].flat()[Number(index ?? 0)] ?? '');
    if (!operator) return (value === '1') !== (not === '!');
    if (operator.includes('~')) {
      const pattern = /^\/(.*)\/$/s.exec(wanted);
      if (!pattern) throw new Error(`Can’t read the condition “${part}”.`);
      return new RegExp(pattern[1], 's').test(value) === (operator === '=~');
    }
    const plain = wanted.replace(/^"(.*)"$/, '$1');
    const same = value === plain || (plain !== '' && Number(value) === Number(plain));
    return same === (operator === '==');
  });
}

/** Why the app can't print on a printer yet, or null when it can. */
export function unsupported(printer: Raw): string | null {
  const bed = [printer.printable_area ?? []].flat().map((p) => String(p).split('x').map(Number));
  if (bed.length < 3) return 'no bed';
  if (bed.length > 8) return 'round bed';
  // The app counts from the front left corner of the bed, the engine from where the printer does.
  if (Math.min(...bed.map((p) => p[0])) || Math.min(...bed.map((p) => p[1]))) return 'other origin';
  if ([printer.nozzle_diameter].flat().length > 1) return 'several nozzles';
  if (first(printer.belt_printer) === '1') return 'belt';
  return null;
}

export function writePresets(
  profiles: string,
  out: string,
  bambuIds: Record<string, { bambu_id: string }>,
) {
  // Some files start with a mark for the order of bytes.
  const read = (path: string): Raw =>
    JSON.parse(readFileSync(join(profiles, path), 'utf8').replace(/^\uFEFF/, ''));
  const load = (maker: string, kind: Kind) => {
    const found: Record<string, Raw> = {};
    for (const { name, sub_path } of read(`${maker}.json`)[`${kind}_list`] ?? [])
      if (!found[name] && existsSync(join(profiles, maker, sub_path)))
        found[name] = read(`${maker}/${sub_path}`);
    // Some write the corners as one text.
    for (const preset of Object.values(found))
      for (const key of ['printable_area', 'bed_exclude_area'])
        if (typeof preset[key] === 'string') preset[key] = preset[key].split(/\s*,\s*/);
    return found;
  };
  const bundleOf = (maker: string): Bundle => {
    const { version, machine_model_list } = read(`${maker}.json`);
    const model: Raw = {};
    for (const { name, sub_path } of machine_model_list ?? []) {
      if (!existsSync(join(profiles, maker, sub_path))) continue;
      const { model_id, default_bed_type } = read(`${maker}/${sub_path}`);
      model[name] = { id: maker === 'BBL' ? model_id : '', bed: default_bed_type };
    }
    const [machine, process, filament] = KINDS.map((kind) => load(maker, kind));
    return { version, model, machine, process, filament };
  };
  mkdirSync(out, { recursive: true });
  const write = (name: string, value: unknown) => {
    const text = JSON.stringify(value);
    writeFileSync(join(out, `${name}.json`), text);
    return text.length / 1e6;
  };
  const library = load(LIBRARY, 'filament');

  const bambu = bundleOf('BBL');
  // The few that Bambu's build on come along, so that the app starts with one file.
  for (let missing: string[]; ; ) {
    missing = Object.values(bambu.filament)
      .map((p) => p.inherits)
      .filter((n) => n && !bambu.filament[n] && library[n]);
    if (!missing.length) break;
    for (const name of missing) bambu.filament[name] = library[name];
  }
  for (const p of Object.values(bambu.filament))
    if (bambuIds[p.filament_id]) p.filament_id = bambuIds[p.filament_id].bambu_id;
  const count = (b: Bundle, k: Kind) => Object.keys(b[k]).length;
  const size = write('bambu', bambu);
  console.log(
    `Presets ${bambu.version}: ${count(bambu, 'machine')} printers, ${count(bambu, 'process')} processes, ${count(bambu, 'filament')} filaments, ${size.toFixed(1)} MB`,
  );

  const makers: Raw = {};
  const left = new Map<string, number>();
  let total = write('library', { version: read(`${LIBRARY}.json`).version, filament: library });
  let printers = 0;
  for (const file of readdirSync(profiles).sort()) {
    const maker = file.replace(/\.json$/, '');
    if (maker === file || maker === 'BBL' || maker === LIBRARY) continue;
    if (!read(file).machine_model_list) continue;
    const bundle = bundleOf(maker);
    const all = Object.keys(bundle.machine)
      .filter((name) => shown(bundle.machine[name]))
      .map((name) => ({ name, values: whole(bundle.machine, name) }));
    for (const kind of ['process', 'filament'] as const) {
      // Said only once all are known: what one of them gets, others would inherit.
      const fitting = new Map<Raw, string[]>();
      for (const [name, preset] of Object.entries(bundle[kind])) {
        if (!shown(preset)) continue;
        const { compatible_printers, compatible_printers_condition } = whole(bundle[kind], name);
        const condition = first(compatible_printers_condition);
        if (compatible_printers?.length) continue;
        // Without a word about printers it fits all of its maker's.
        const those = all.filter(({ values }) => !condition || meets(values, condition));
        fitting.set(
          preset,
          those.map((p) => p.name),
        );
      }
      for (const [preset, printers] of fitting) preset.compatible_printers = printers;
    }
    const filaments = (preset: Raw, name: string) => {
      const usual = [preset.default_filament_profile ?? []].flat();
      const own = { ...library, ...bundle.filament };
      return usual.map((f) => whole(own, f)).filter((f) => f.compatible_printers?.includes(name));
    };
    const cold = (f: Raw) => first(f.nozzle_temperature) === '0';
    for (const { name, values } of all) {
      // The engine asks for this, and a few forgot it. It only sets a counter to zero.
      const code = `${values.before_layer_change_gcode ?? ''}\n${values.layer_change_gcode ?? ''}`;
      const relative = first(values.use_relative_e_distances) !== '0';
      if (relative && /^marlin/.test(first(values.gcode_flavor)) && !/^\s*G92 +E0/m.test(code))
        bundle.machine[name].layer_change_gcode =
          `${[values.layer_change_gcode ?? ''].flat().join('\n')}\nG92 E0`.trim();
    }
    const usable = all.filter(({ name, values }) => {
      const why =
        unsupported(values) ??
        (filaments(values, name).some(cold) ? 'no temperature' : null) ??
        (Object.keys(bundle.process).some((p) =>
          whole(bundle.process, p).compatible_printers?.includes(name),
        )
          ? null
          : 'no process');
      if (why) left.set(why, (left.get(why) ?? 0) + 1);
      return !why;
    });
    if (!usable.length) continue;
    printers += usable.length;
    const slug = slugOf(maker);
    makers[slug] = {
      name: maker,
      printers: usable.map(({ name, values }) => [
        name,
        String(values.printer_model ?? name),
        String(values.printer_variant ?? first(values.nozzle_diameter)),
      ]),
    };
    total += write(slug, bundle);
  }
  write('index', { makers });
  console.log(
    `Other makers: ${printers} printers of ${Object.keys(makers).length} makers, ${total.toFixed(1)} MB. Left out: ${[...left].map(([why, n]) => `${n} ${why}`).join(', ')}.`,
  );
}
