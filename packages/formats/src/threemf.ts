/**
 * Reads 3MF files: plain ones, and the projects of Bambu Studio, OrcaSlicer and PrusaSlicer with their
 * plates, parts, painted facets and settings.
 */
import { unzipSync } from 'fflate';
import { FloatList, IndexList, numberEnd, parseNumber } from './bytes.ts';
import { IDENTITY, type Mat4, type Mesh, multiply } from './mesh.ts';
import { PLATE_GCODE_TYPES, type PlateGcode } from './slice.ts';
import { attributes, scanXml, type Tag, tagEnd } from './xml.ts';

export type PartType = 'part' | 'negative' | 'modifier' | 'support_blocker' | 'support_enforcer';

export type PaintLayer = 'support' | 'seam' | 'color' | 'fuzzy';
/** Painted facets per layer as [triangle, code]; the codes are the ones Bambu Studio and Orca store. */
export type Paint = Partial<Record<PaintLayer, Array<[number, string]>>>;

export interface FilePart {
  name: string;
  type: PartType;
  mesh: Mesh;
  /** Part to object. */
  matrix: Mat4;
  settings: Record<string, string>;
  paint: Paint;
}

export interface FileObject {
  name: string;
  parts: FilePart[];
  settings: Record<string, string>;
  /** Object to the file's world. */
  transform: Mat4;
  /** 0-based. */
  plate: number;
  printable: boolean;
  /** Variable layer heights as [z, height, …] from the object's bottom. */
  layerHeights?: number[];
}

export interface FilePlate {
  name: string;
  settings: Record<string, string>;
  events?: PlateGcode[];
}

export interface ProjectFile {
  objects: FileObject[];
  plates: FilePlate[];
  /** The complete print configuration the project was saved with, or null for a plain model. */
  settings: Record<string, string | string[]> | null;
  application: string;
}

const PART_TYPES: Record<string, PartType> = {
  normal_part: 'part',
  negative_part: 'negative',
  modifier_part: 'modifier',
  support_blocker: 'support_blocker',
  support_enforcer: 'support_enforcer',
  // PrusaSlicer
  ModelPart: 'part',
  NegativeVolume: 'negative',
  ParameterModifier: 'modifier',
  SupportBlocker: 'support_blocker',
  SupportEnforcer: 'support_enforcer',
};

const PAINT_ATTRIBUTES: Record<string, PaintLayer> = {
  paint_supports: 'support',
  paint_seam: 'seam',
  paint_color: 'color',
  paint_fuzzy_skin: 'fuzzy',
  'slic3rpe:custom_supports': 'support',
  'slic3rpe:custom_seam': 'seam',
  'slic3rpe:mmu_segmentation': 'color',
};

const UNITS: Record<string, number> = {
  micron: 0.001,
  millimeter: 1,
  centimeter: 10,
  inch: 25.4,
  foot: 304.8,
  meter: 1000,
};

interface RawObject {
  id: string;
  name: string;
  mesh: Mesh | null;
  paint: Paint;
  components: Array<{ path: string; id: string; matrix: Mat4 }>;
}

interface RawItem {
  id: string;
  path: string;
  matrix: Mat4;
  printable: boolean;
}

interface RawModel {
  objects: Map<string, RawObject>;
  items: RawItem[];
  metadata: Record<string, string>;
}

const isSpace = (c: number) => c === 32 || c === 9 || c === 10 || c === 13;

/** 3MF writes a 4x3 matrix row by row for row vectors, which is our column-major order. */
function matrixOf(s: string | undefined, unit: number): Mat4 {
  const v = s?.trim().split(/\s+/).map(Number);
  if (v?.length !== 12 || v.some((x) => !Number.isFinite(x))) return IDENTITY.slice();
  return [
    v[0],
    v[1],
    v[2],
    0,
    v[3],
    v[4],
    v[5],
    0,
    v[6],
    v[7],
    v[8],
    0,
    v[9] * unit,
    v[10] * unit,
    v[11] * unit,
    1,
  ];
}

const VERTEX = [118, 101, 114, 116, 101, 120]; // vertex
const TRIANGLE = [116, 114, 105, 97, 110, 103, 108, 101]; // triangle

function startsWith(bytes: Uint8Array, at: number, word: number[]): boolean {
  for (let i = 0; i < word.length; i++) if (bytes[at + i] !== word[i]) return false;
  return isSpace(bytes[at + word.length]);
}

const decoder = new TextDecoder();

function readModel(bytes: Uint8Array, path: string): RawModel {
  const objects = new Map<string, RawObject>();
  const items: RawItem[] = [];
  const metadata: Record<string, string> = {};
  let unit = 1;
  let object: RawObject | null = null;
  let positions: FloatList | null = null;
  let indices: IndexList | null = null;
  let metadataName = '';

  // The two tags a file has hundreds of thousands of are read without building strings.
  const fast = (at: number): number => {
    if (positions && startsWith(bytes, at, VERTEX)) {
      const end = tagEnd(bytes, at);
      let x = 0;
      let y = 0;
      let z = 0;
      for (let i = at + 6; i < end; ) {
        const c = bytes[i];
        if (c >= 120 && c <= 122 && isSpace(bytes[i - 1])) {
          while (i < end && bytes[i] !== 34 && bytes[i] !== 39) i++;
          i++;
          while (isSpace(bytes[i])) i++;
          const v = parseNumber(bytes, i, end);
          i = numberEnd + 1;
          if (c === 120) x = v;
          else if (c === 121) y = v;
          else z = v;
        } else i++;
      }
      positions.push3(x * unit, y * unit, z * unit);
      return end + 1;
    }
    if (indices && object && startsWith(bytes, at, TRIANGLE)) {
      const end = tagEnd(bytes, at);
      const v = [0, 0, 0];
      let i = at + 8;
      while (i < end) {
        if (isSpace(bytes[i]) || bytes[i] === 47) {
          i++;
          continue;
        }
        const nameStart = i;
        while (i < end && bytes[i] !== 61) i++;
        const nameEnd = i;
        while (i < end && bytes[i] !== 34 && bytes[i] !== 39) i++;
        const quote = bytes[i++];
        const valueStart = i;
        while (i < end && bytes[i] !== quote) i++;
        const c = bytes[nameStart];
        if (nameEnd - nameStart === 2 && c === 118 && bytes[nameStart + 1] <= 51) {
          v[bytes[nameStart + 1] - 49] = parseNumber(bytes, valueStart, i);
        } else if (nameEnd - nameStart > 8 && i > valueStart) {
          const layer = PAINT_ATTRIBUTES[decoder.decode(bytes.subarray(nameStart, nameEnd)).trim()];
          if (layer) {
            object.paint[layer] ??= [];
            object.paint[layer].push([
              indices.length / 3,
              decoder.decode(bytes.subarray(valueStart, i)),
            ]);
          }
        }
        i++;
      }
      indices.push3(v[0], v[1], v[2]);
      return end + 1;
    }
    return 0;
  };

  scanXml(
    bytes,
    (tag) => {
      const name = tag.name.slice(tag.name.indexOf(':') + 1);
      if (name === 'metadata') {
        metadataName = tag.closing || tag.selfClosing ? '' : (attributes(bytes, tag).name ?? '');
        return;
      }
      if (tag.closing) {
        if (name === 'mesh' && object && positions && indices) {
          object.mesh = { positions: positions.done(), indices: indices.done() };
          positions = null;
          indices = null;
        } else if (name === 'object') object = null;
        return;
      }
      if (name === 'model') unit = UNITS[attributes(bytes, tag).unit ?? 'millimeter'] ?? 1;
      else if (name === 'object') {
        const a = attributes(bytes, tag);
        object = { id: a.id, name: a.name ?? '', mesh: null, paint: {}, components: [] };
        objects.set(a.id, object);
      } else if (name === 'mesh') {
        positions = new FloatList(4096);
        indices = new IndexList(8192);
      } else if (name === 'component' && object) {
        const a = attributes(bytes, tag);
        object.components.push({
          path: a['p:path'] ?? path,
          id: a.objectid,
          matrix: matrixOf(a.transform, unit),
        });
      } else if (name === 'item') {
        const a = attributes(bytes, tag);
        items.push({
          id: a.objectid,
          path: a['p:path'] ?? path,
          matrix: matrixOf(a.transform, unit),
          printable: a.printable !== '0',
        });
      }
    },
    {
      fast,
      onText: (text) => {
        if (metadataName) metadata[metadataName] = (metadata[metadataName] ?? '') + text;
      },
    },
  );
  return { objects, items, metadata };
}

interface ConfigPart {
  id: string;
  name: string;
  type: PartType;
  settings: Record<string, string>;
  /** PrusaSlicer names a part by its range of triangles. */
  range: [number, number] | null;
}

interface ConfigObject {
  name: string;
  settings: Record<string, string>;
  parts: ConfigPart[];
}

interface ConfigPlate extends FilePlate {
  sliced?: boolean;
  instances: Array<{ object: string; instance: number }>;
}

/** Keys that describe the file, not the print. */
const NOT_SETTINGS = new Set([
  'name',
  'matrix',
  'source_file',
  'source_object_id',
  'source_volume_id',
  'source_offset_x',
  'source_offset_y',
  'source_offset_z',
  'source_in_inches',
  'source_in_meters',
  'volume_type',
  'part_type',
  'modifier',
]);

function readConfig(bytes: Uint8Array | undefined) {
  const objects = new Map<string, ConfigObject>();
  const plates: ConfigPlate[] = [];
  if (!bytes) return { objects, plates };
  let object: ConfigObject | null = null;
  let part: ConfigPart | null = null;
  let plate: ConfigPlate | null = null;
  let instance: { object: string; instance: number } | null = null;
  const close = (name: string) => {
    if (name === 'object') object = null;
    else if (name === 'part' || name === 'volume') part = null;
    else if (name === 'plate') plate = null;
    else if (name === 'model_instance') {
      if (plate && instance) plate.instances.push(instance);
      instance = null;
    }
  };
  scanXml(bytes, (tag: Tag) => {
    if (tag.closing) return close(tag.name);
    const a = attributes(bytes, tag);
    if (tag.name === 'object') {
      object = { name: '', settings: {}, parts: [] };
      objects.set(a.id, object);
    } else if ((tag.name === 'part' || tag.name === 'volume') && object) {
      part = {
        id: a.id ?? '',
        name: '',
        type: PART_TYPES[a.subtype ?? 'normal_part'] ?? 'modifier',
        settings: {},
        range: a.firstid !== undefined ? [Number(a.firstid), Number(a.lastid)] : null,
      };
      object.parts.push(part);
    } else if (tag.name === 'plate') {
      plate = { name: '', settings: {}, instances: [] };
      plates.push(plate);
    } else if (tag.name === 'model_instance') instance = { object: '', instance: 0 };
    else if (tag.name === 'metadata' && a.key !== undefined) {
      const { key, value = '' } = a;
      if (instance) {
        if (key === 'object_id') instance.object = value;
        else if (key === 'instance_id') instance.instance = Number(value) || 0;
      } else if (plate) {
        if (key === 'plater_name') plate.name = value;
        else if (key === 'gcode_file') plate.sliced = value !== '';
        else if (!/^(plater_id|locked|.*_file)$/.test(key)) plate.settings[key] = value;
      } else if (part) {
        if (key === 'name') part.name = value;
        else if (key === 'volume_type') part.type = PART_TYPES[value] ?? part.type;
        else if (!NOT_SETTINGS.has(key)) part.settings[key] = value;
      } else if (object) {
        if (key === 'name') object.name = value;
        else if (!NOT_SETTINGS.has(key)) object.settings[key] = value;
      }
    }
    if (tag.selfClosing) close(tag.name);
  });
  return { objects, plates };
}

function readEvents(bytes: Uint8Array | undefined): Map<number, PlateGcode[]> {
  const out = new Map<number, PlateGcode[]>();
  if (!bytes) return out;
  let plate = 0;
  scanXml(bytes, (tag) => {
    if (tag.closing) return;
    const a = attributes(bytes, tag);
    if (tag.name === 'plate_info') plate = Number(a.id) - 1;
    const type = PLATE_GCODE_TYPES[Number(a.type)];
    if (tag.name !== 'layer' || !type || !(Number(a.top_z) > 0)) return;
    const list = out.get(plate) ?? [];
    out.set(plate, list);
    list.push({
      z: Number(a.top_z),
      type,
      extruder: Number(a.extruder) || 1,
      ...(a.color ? { color: a.color } : {}),
      ...(a.extra || a.gcode ? { extra: a.extra || a.gcode } : {}),
    });
  });
  return out;
}

function sliceTriangles(mesh: Mesh, paint: Paint, first: number, last: number) {
  const from = first * 3;
  const used = mesh.indices.subarray(from, (last + 1) * 3);
  const remap = new Map<number, number>();
  const positions: number[] = [];
  const indices = new Uint32Array(used.length);
  for (let i = 0; i < used.length; i++) {
    let v = remap.get(used[i]);
    if (v === undefined) {
      v = remap.size;
      remap.set(used[i], v);
      const at = used[i] * 3;
      positions.push(mesh.positions[at], mesh.positions[at + 1], mesh.positions[at + 2]);
    }
    indices[i] = v;
  }
  const own: Paint = {};
  for (const [layer, list] of Object.entries(paint) as Array<
    [PaintLayer, Array<[number, string]>]
  >) {
    const kept = list.filter(([t]) => t >= first && t <= last);
    if (kept.length) own[layer] = kept.map(([t, code]) => [t - first, code]);
  }
  return { mesh: { positions: new Float32Array(positions), indices }, paint: own };
}

export function isZip(bytes: Uint8Array): boolean {
  return bytes[0] === 0x50 && bytes[1] === 0x4b;
}

/** An expanded 3MF larger than this is refused instead of filling the browser's memory. */
const MAX_UNPACKED = 2 * 1024 ** 3;

export function readThreeMf(bytes: Uint8Array): ProjectFile {
  if (!isZip(bytes)) throw new Error('This is not a 3MF file.');
  let unpacked = 0;
  const files = unzipSync(bytes, {
    filter: (f) => {
      const wanted =
        /\.(model|config|rels)$|layer_heights_profile\.txt$|custom_gcode_per_layer\.xml$/i.test(
          f.name,
        );
      if (wanted) unpacked += f.originalSize;
      if (unpacked > MAX_UNPACKED) throw new Error('This 3MF file is too large to open.');
      return wanted;
    },
  });
  const byPath = new Map(
    Object.entries(files).map(([k, v]) => [k.replace(/^\/+/, '').toLowerCase(), v]),
  );
  const file = (path: string) => byPath.get(path.replace(/^\/+/, '').toLowerCase());

  let rootPath = '3D/3dmodel.model';
  const rels = file('_rels/.rels');
  if (rels) {
    scanXml(rels, (tag) => {
      if (tag.name !== 'Relationship') return;
      const a = attributes(rels, tag);
      if (a.Type?.endsWith('/3dmodel') && a.Target) rootPath = a.Target;
    });
  }
  const models = new Map<string, RawModel>();
  const model = (path: string): RawModel => {
    const key = path.replace(/^\/+/, '').toLowerCase();
    let m = models.get(key);
    if (!m) {
      const data = file(path);
      if (!data) throw new Error(`This 3MF file is incomplete: ${path} is missing.`);
      m = readModel(data, path);
      models.set(key, m);
    }
    return m;
  };
  const root = model(rootPath);

  const orca = readConfig(file('Metadata/model_settings.config'));
  const prusa = readConfig(file('Metadata/Slic3r_PE_model.config'));
  const plateOf = new Map<string, number>();
  orca.plates.forEach((p, i) => {
    for (const inst of p.instances) plateOf.set(`${inst.object}:${inst.instance}`, i);
  });

  const leaves = (
    path: string,
    id: string,
    matrix: Mat4,
    depth = 0,
  ): Array<{ id: string; raw: RawObject; matrix: Mat4 }> => {
    const raw = model(path).objects.get(id);
    if (!raw || depth > 16) return [];
    const own = raw.mesh?.indices.length ? [{ id, raw, matrix }] : [];
    return [
      ...own,
      ...raw.components.flatMap((c) => leaves(c.path, c.id, multiply(matrix, c.matrix), depth + 1)),
    ];
  };

  const seen = new Map<string, number>();
  const objects: FileObject[] = [];
  const origins: string[] = [];
  const items = root.items.length
    ? root.items
    : [...root.objects.keys()].map((id) => ({
        id,
        path: rootPath,
        matrix: IDENTITY.slice(),
        printable: true,
      }));
  for (const item of items) {
    const instance = seen.get(item.id) ?? 0;
    seen.set(item.id, instance + 1);
    const config = orca.objects.get(item.id) ?? prusa.objects.get(item.id);
    const raw = model(item.path).objects.get(item.id);
    const parts: FilePart[] = [];
    for (const leaf of leaves(item.path, item.id, IDENTITY)) {
      const mesh = leaf.raw.mesh!;
      const ranges = config?.parts.filter((p) => p.range) ?? [];
      if (ranges.length) {
        for (const p of ranges) {
          const [first, last] = p.range!;
          const cut = sliceTriangles(mesh, leaf.raw.paint, first, last);
          parts.push({ ...p, ...cut, matrix: leaf.matrix });
        }
        continue;
      }
      const p = config?.parts.find((c) => c.id === leaf.id);
      parts.push({
        name: p?.name || leaf.raw.name || '',
        type: p?.type ?? 'part',
        mesh,
        matrix: leaf.matrix,
        settings: { ...p?.settings },
        paint: leaf.raw.paint,
      });
    }
    if (!parts.length) continue;
    const name = config?.name || raw?.name || parts[0].name || 'Object';
    for (const p of parts) p.name ||= name;
    origins.push(item.id);
    objects.push({
      name,
      parts,
      settings: { ...config?.settings },
      transform: item.matrix,
      plate: plateOf.get(`${item.id}:${instance}`) ?? 0,
      printable: item.printable,
    });
  }
  if (!objects.length)
    throw new Error(
      orca.plates.some((p) => p.sliced)
        ? 'This file holds only the finished G-code for a printer. Open the project it was made from instead.'
        : 'This 3MF file contains no model.',
    );

  // The profiles count model objects, and an object with several instances is only one of those.
  const order = [...new Set(items.map((i) => i.id))];
  const heights = file('Metadata/layer_heights_profile.txt');
  for (const line of heights ? decoder.decode(heights).split('\n') : []) {
    const m = /^object_id=(\d+)\|(.+)$/.exec(line.trim());
    const profile = m?.[2].split(';').map(Number) ?? [];
    if (m && profile.length >= 4 && profile.every(Number.isFinite))
      objects.forEach((o, i) => {
        if (origins[i] === order[Number(m[1]) - 1]) o.layerHeights = profile;
      });
  }
  const events = readEvents(file('Metadata/custom_gcode_per_layer.xml'));

  let settings: ProjectFile['settings'] = null;
  const project = file('Metadata/project_settings.config');
  if (project) {
    try {
      const json = JSON.parse(decoder.decode(project)) as Record<string, unknown>;
      settings = {};
      for (const [k, v] of Object.entries(json)) {
        if (Array.isArray(v)) settings[k] = v.map(String);
        else if (v !== null && typeof v !== 'object') settings[k] = String(v);
      }
    } catch {
      settings = null;
    }
  }
  return {
    objects,
    plates: orca.plates.length
      ? orca.plates.map(({ name, settings: s }, i) => ({
          name,
          settings: s,
          ...(events.get(i) ? { events: events.get(i) } : {}),
        }))
      : [{ name: '', settings: {} }],
    settings,
    application: root.metadata.Application ?? '',
  };
}
