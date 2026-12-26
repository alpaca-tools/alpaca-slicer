/** Orca's string values: reading, writing and comparing them. */
import type { Config, ConfigValue, OptionDef, OptionType } from '../engine/types.ts';

const LISTS = new Set<OptionType>([
  'bools',
  'ints',
  'floats',
  'percents',
  'floatsOrPercents',
  'strings',
  'enums',
  'points',
]);
export const isList = (type: OptionType | undefined) => !!type && LISTS.has(type);

/** The type of one entry: `floats` → `float`. */
export function entryType(type: OptionType): OptionType {
  if (type === 'floatsOrPercents') return 'floatOrPercent';
  return isList(type) ? (type.slice(0, -1) as OptionType) : type;
}

export function joinStrings(list: readonly string[]): string {
  return list
    .map((s) => {
      const quote = (list.length === 1 && s === '') || /[ ;\t\\"\r\n]/.test(s);
      if (!quote) return s;
      const body = s
        .replace(/\\/g, '\\\\')
        .replace(/"/g, '\\"')
        .replace(/\n/g, '\\n')
        .replace(/\r/g, '\\r');
      return `"${body}"`;
    })
    .join(';');
}

export function splitStrings(s: string): string[] {
  if (s === '') return [];
  const out: string[] = [];
  const re = /"((?:[^"\\]|\\.)*)"|([^;]*)/y;
  while (re.lastIndex <= s.length) {
    const m = re.exec(s);
    if (!m) break;
    out.push(
      m[1] !== undefined
        ? m[1].replace(/\\(.)/g, (_, c) => ({ n: '\n', r: '\r', t: '\t' })[c as string] ?? c)
        : m[2],
    );
    const at = m.index + m[0].length;
    if (at >= s.length) break;
    re.lastIndex = at + 1;
  }
  return out;
}

export const list = (v: ConfigValue | undefined): string[] =>
  v === undefined ? [] : Array.isArray(v) ? v : [v];

/** Entry i; like Orca, a short list answers with its first entry. */
export const at = (v: ConfigValue | undefined, i = 0): string | undefined =>
  Array.isArray(v) ? (v[i] ?? v[0]) : v;

export const num = (v: ConfigValue | undefined, i = 0, fallback = 0): number => {
  const n = Number.parseFloat(at(v, i) ?? '');
  return Number.isFinite(n) ? n : fallback;
};

export const bool = (v: ConfigValue | undefined, i = 0): boolean =>
  /^(1|true)$/i.test(at(v, i) ?? '');

export const same = (a: ConfigValue | undefined, b: ConfigValue | undefined): boolean => {
  if (a === undefined || b === undefined) return a === b;
  const x = list(a);
  const y = list(b);
  return x.length === y.length && x.every((v, i) => v === y[i] || sameNumber(v, y[i]));
};

/** "0.20" and "0.2" are one value, and so are "15%" and "15.0%". */
function sameNumber(a: string, b: string): boolean {
  if (a.endsWith('%') !== b.endsWith('%') || a === '' || b === '') return false;
  const x = Number(a.replace('%', ''));
  return Number.isFinite(x) && x === Number(b.replace('%', ''));
}

export function defaultOf(def: OptionDef): ConfigValue {
  const raw = def.default ?? '';
  if (!isList(def.type)) return raw;
  if (def.type === 'strings') return splitStrings(raw);
  return raw.trim() === '' ? [] : raw.split(',').map((s) => s.trim());
}

const text = (v: unknown): string =>
  v === null || v === undefined ? '' : typeof v === 'boolean' ? (v ? '1' : '0') : String(v);

/** Brings a value from a preset or project file into the shape the schema asks for. */
export function shape(def: OptionDef | undefined, raw: unknown): ConfigValue {
  let v: ConfigValue;
  if (!def) v = Array.isArray(raw) ? raw.map(text) : text(raw);
  else if (isList(def.type)) {
    v = Array.isArray(raw) ? raw.map(text) : defaultOf({ ...def, default: text(raw) });
  } else if (Array.isArray(raw)) {
    const joins = def.type === 'string' || def.type === 'point' || def.type === 'point3';
    v = joins ? raw.map(text).join(',') : text(raw[0]);
  } else v = text(raw);
  // Presets write percentages with and without the sign.
  if (def && entryType(def.type) === 'percent') {
    const sign = (s: string) => (/^[\d.]+$/.test(s) ? `${s}%` : s);
    v = Array.isArray(v) ? v.map(sign) : sign(v);
  }
  if (def && entryType(def.type) === 'enum' && def.enumValues?.length) {
    const known = new Set([...def.enumValues, ...(def.nullable ? ['nil'] : [])]);
    const fit = (s: string) => (known.has(s) ? s : def.default);
    v = Array.isArray(v) ? v.map(fit) : fit(v);
  }
  return v;
}

/** Turns what a person or agent typed into Orca's spelling, or says what is wrong with it. */
export function parseInput(def: OptionDef, input: string | number | boolean): string {
  const t = String(input).trim();
  const name = def.fullLabel || def.label;
  const range = (n: number) => {
    if (def.min !== null && n < def.min) throw new Error(`${name} must be at least ${def.min}.`);
    if (def.max !== null && n > def.max) throw new Error(`${name} must be at most ${def.max}.`);
  };
  const number = (s: string) => {
    const n = Number(s.replace(',', '.'));
    if (s.trim() === '' || !Number.isFinite(n))
      throw new Error(`${name} needs a number, not “${t}”.`);
    return n;
  };
  switch (entryType(def.type)) {
    case 'bool': {
      if (/^(1|true|on|yes)$/i.test(t)) return '1';
      if (/^(0|false|off|no)$/i.test(t)) return '0';
      throw new Error(`${name} is on or off, not “${t}”.`);
    }
    case 'int': {
      const n = number(t);
      if (!Number.isInteger(n)) throw new Error(`${name} needs a whole number.`);
      range(n);
      return String(n);
    }
    case 'float': {
      const n = number(t.replace(/\s*(mm|mm\/s|mm\/s²|°|℃|%)$/i, ''));
      range(n);
      return String(n);
    }
    case 'percent': {
      const n = number(t.replace('%', ''));
      range(n);
      return `${n}%`;
    }
    case 'floatOrPercent': {
      const n = number(t.replace('%', '').replace(/\s*mm.*$/i, ''));
      return t.endsWith('%') ? `${n}%` : String(n);
    }
    case 'enum': {
      const values = def.enumValues ?? [];
      const plain = (s: string) => s.toLowerCase().replace(/[\s_-]+/g, '');
      const i = values.findIndex(
        (v, k) => plain(v) === plain(t) || plain(def.enumLabels?.[k] ?? '') === plain(t),
      );
      if (i < 0) throw new Error(`${name} is one of: ${values.join(', ')}.`);
      return values[i];
    }
    default:
      return String(input);
  }
}

export function pick(config: Config, keys: Iterable<string>): Config {
  const out: Config = {};
  for (const k of keys) if (config[k] !== undefined) out[k] = config[k];
  return out;
}
