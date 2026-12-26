/**
 * Writes projects the way Bambu Studio and OrcaSlicer store them. With sliced plates the file is a
 * `.gcode.3mf`, which Bambu printers print from. That one goes without the models: next to a model Bambu
 * Studio ignores the G-code and slices again, so what gets printed would not be what was looked at.
 */
import { strToU8, type Zippable, zipSync } from 'fflate';
import { md5 } from './md5.ts';
import type { Mat4, Mesh } from './mesh.ts';
import { PLATE_GCODE_TYPES, type PlateGcode, type SliceStats } from './slice.ts';
import type { FilePart, Paint, PaintLayer, PartType } from './threemf.ts';
import { FEATURES, type Toolpath } from './toolpath.ts';
import { escapeXml } from './xml.ts';

export interface PlateImages {
  /** 512 px, transparent */
  plate: Uint8Array;
  /** 128 px */
  small: Uint8Array;
  /** 512 px, from above */
  top: Uint8Array;
  /** 512 px, from above; each object in the colour of its id */
  pick: Uint8Array;
}

export interface WriteObject {
  name: string;
  parts: FilePart[];
  settings: Record<string, string>;
  /** Object to its plate. */
  transform: Mat4;
  plate: number;
  printable: boolean;
  layerHeights?: number[];
}

export interface WritePlate {
  name: string;
  settings: Record<string, string>;
  events?: PlateGcode[];
  images?: PlateImages;
  sliced?: { gcode: Uint8Array; toolpath: Toolpath; stats: SliceStats };
}

export interface WriteInput {
  title: string;
  objects: WriteObject[];
  plates: WritePlate[];
  settings: Record<string, string | string[]>;
  bed: { width: number; depth: number };
  printerModelId: string;
}

/** Bambu Studio asks for its own version here; OrcaSlicer 2.5 states this one for its format. */
export const COMPATIBLE_VERSION = '02.08.01.55';

/** Orca's advice to open the door of a closed printer. Bambu Studio has none like it in its files. */
const CLOSED_CHAMBER = '1000C001';
const ORCA_VERSION = '2.5.0';

const CORE = 'http://schemas.microsoft.com/3dmanufacturing/core/2015/02';
const PRODUCTION = 'http://schemas.microsoft.com/3dmanufacturing/production/2015/06';
const MODEL_REL = 'http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel';
const OBJECTS = '3D/Objects/object_1.model';
const XML = '<?xml version="1.0" encoding="UTF-8"?>\n';

const SUBTYPES: Record<PartType, string> = {
  part: 'normal_part',
  negative: 'negative_part',
  modifier: 'modifier_part',
  support_blocker: 'support_blocker',
  support_enforcer: 'support_enforcer',
};
const PAINT: Record<PaintLayer, string> = {
  support: 'paint_supports',
  seam: 'paint_seam',
  color: 'paint_color',
  fuzzy: 'paint_fuzzy_skin',
};

const num = (v: number) => String(Math.round(v * 1e6) / 1e6 || 0);
const meta = (pad: string, key: string, value: string | number | boolean) =>
  `${pad}<metadata key="${escapeXml(key)}" value="${escapeXml(String(value))}"/>\n`;
const matrix = (m: Mat4) =>
  [0, 1, 2, 4, 5, 6, 8, 9, 10, 12, 13, 14].map((i) => num(m[i])).join(' ');
const relations = (list: Array<[target: string, id: string, type: string]>) =>
  `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n${list
    .map(([target, id, type]) => ` <Relationship Target="${target}" Id="${id}" Type="${type}"/>\n`)
    .join('')}</Relationships>`;

function meshXml(id: number, mesh: Mesh, paint: Paint): string {
  const { positions: p, indices: t } = mesh;
  const extra = new Map<number, string>();
  for (const [layer, facets] of Object.entries(paint) as Array<[PaintLayer, Paint[PaintLayer]]>)
    for (const [i, code] of facets ?? [])
      extra.set(i, `${extra.get(i) ?? ''} ${PAINT[layer]}="${escapeXml(code)}"`);
  const out: string[] = [`  <object id="${id}" type="model">\n   <mesh>\n    <vertices>\n`];
  for (let i = 0; i < p.length; i += 3)
    out.push(`     <vertex x="${num(p[i])}" y="${num(p[i + 1])}" z="${num(p[i + 2])}"/>\n`);
  out.push('    </vertices>\n    <triangles>\n');
  for (let i = 0, f = 0; i < t.length; i += 3, f++)
    out.push(
      `     <triangle v1="${t[i]}" v2="${t[i + 1]}" v3="${t[i + 2]}"${extra.get(f) ?? ''}/>\n`,
    );
  out.push('    </triangles>\n   </mesh>\n  </object>\n');
  return out.join('');
}

const HEADER = strToU8('; HEADER_BLOCK_START\n');

/**
 * Adds the line without which Bambu Studio doesn't read the settings inside the G-code. It would guess
 * densities and accelerations then, and show a wrong weight and a time that is off by hours.
 */
export function signGcode(gcode: Uint8Array): Uint8Array {
  if (!HEADER.every((byte, i) => gcode[i] === byte)) return gcode;
  const line = strToU8(
    `; BambuStudio ${COMPATIBLE_VERSION} compatible, made by Alpaca Slicer with OrcaSlicer ${ORCA_VERSION}\n`,
  );
  const out = new Uint8Array(gcode.length + line.length);
  out.set(HEADER);
  out.set(line, HEADER.length);
  out.set(gcode.subarray(HEADER.length), HEADER.length + line.length);
  return out;
}

/** Bambu Studio's number for an object, also found in the G-code, so that the printer can skip it. */
export const identifyId = (index: number) => 100 + index;

/** The ids the G-code uses for its objects, sorted, in the order they were sliced. */
function labelIds(gcode: Uint8Array): number[] | null {
  const head = new TextDecoder('latin1').decode(gcode.subarray(0, 200_000));
  const m = /^; model label id: *([\d, ]+)/m.exec(head);
  return m ? m[1].split(',').map(Number) : null;
}

/** The id of every object of a sliced plate, the same in its G-code, its list and its picture. */
export function objectIds(printable: boolean[], gcode: Uint8Array): number[] {
  const labels = labelIds(gcode);
  const count = printable.filter(Boolean).length;
  let k = 0;
  return printable.map((on, i) =>
    on && labels?.length === count ? labels[k++] : identifyId(i) + (labels?.length ? 1000 : 0),
  );
}

const NOZZLE_TYPES: Record<string, number> = {
  Standard: 0,
  'High Flow': 1,
  Hybrid: 2,
  'TPU High Flow': 3,
};

const SUPPORT_TYPES: Record<string, string> = { PLA: 'PLA-S', PA: 'PA-S', ABS: 'ABS-S' };

/** What printers call a material. Support material has names of its own. */
export const printerType = (type: string, isSupport: boolean): string =>
  (isSupport && SUPPORT_TYPES[type]) || type;

function sliceInfo(input: WriteInput, index: number): string {
  const { gcode, stats, toolpath } = input.plates[index].sliced!;
  const s = input.settings;
  const at = (key: string, i = 0) => {
    const v = s[key];
    return (Array.isArray(v) ? (v[i] ?? v[0]) : v) ?? '';
  };
  const info = stats.sliceInfo;
  const pad = '    ';
  const count = stats.filamentMm.length;
  const nozzle = Number(at('nozzle_diameter')) || 0.4;
  const type = at('nozzle_volume_type') || 'Standard';
  const noTimelapse = info?.warnings.some((w) => w.msg === 'not_generate_timelapse');
  let out = `  <plate>\n${meta(pad, 'index', index + 1)}`;
  out += meta(pad, 'extruder_type', at('extruder_type') === 'Bowden' ? 1 : 0);
  out += meta(pad, 'nozzle_volume_type', NOZZLE_TYPES[type] ?? 0);
  out += meta(pad, 'printer_model_id', input.printerModelId);
  out += meta(pad, 'nozzle_diameters', nozzle);
  out += meta(pad, 'timelapse_type', noTimelapse ? -1 : Number(at('timelapse_type')) || 0);
  out += meta(pad, 'prediction', Math.trunc(stats.printTimeSec));
  out += meta(pad, 'weight', stats.filamentG.reduce((a, b) => a + b, 0).toFixed(2));
  out += meta(pad, 'first_layer_time', (info?.firstLayerTime ?? 0).toFixed(6));
  out += meta(pad, 'outside', info?.toolpathOutside ?? false);
  out += meta(pad, 'support_used', info?.supportUsed ?? false);
  out += meta(pad, 'label_object_enabled', info?.labelObjectEnabled ?? false);
  out += meta(pad, 'filament_maps', Array(Math.max(1, count)).fill(1).join(' '));
  if (info?.limitFilamentMaps?.length)
    out += meta(pad, 'limit_filament_maps', info.limitFilamentMaps.join(' '));

  const here = input.objects.filter((o) => o.plate === index);
  const ids = objectIds(
    here.map((o) => o.printable),
    gcode,
  );
  here.forEach((o, i) => {
    if (o.printable)
      out += `${pad}<object identify_id="${ids[i]}" name="${escapeXml(o.name)}" skipped="false" />\n`;
  });

  // Which filaments print the model and which the supports.
  const uses = new Set<string>();
  for (let i = 1; i < toolpath.count; i++) {
    const name = FEATURES[toolpath.feature[i]];
    if (name === 'Travel' || name === 'Prime tower') continue;
    uses.add(`${toolpath.tool[i]}${name.startsWith('Support') ? 's' : 'o'}`);
    if (uses.size >= count * 2) break;
  }
  for (let f = 0; f < count; f++) {
    if (!(stats.filamentMm[f] > 0)) continue;
    const kind = printerType(at('filament_type', f), at('filament_is_support', f) === '1');
    out +=
      `${pad}<filament id="${f + 1}" tray_info_idx="${escapeXml(at('filament_ids', f))}"` +
      ` type="${escapeXml(kind)}" color="${escapeXml(at('filament_colour', f))}"` +
      ` used_m="${(stats.filamentMm[f] / 1000).toFixed(2)}" used_g="${(stats.filamentG[f] ?? 0).toFixed(2)}"` +
      ` group_id="0" nozzle_diameter="${nozzle.toFixed(2)}" volume_type="${type}"` +
      ` used_for_object="${uses.has(`${f}o`)}" used_for_support="${uses.has(`${f}s`)}"/>\n`;
  }
  for (const w of info?.warnings ?? [])
    if (w.errorCode !== CLOSED_CHAMBER)
      out += `${pad}<warning msg="${escapeXml(w.msg)}" level="${w.level}" error_code ="${escapeXml(w.errorCode)}"  />\n`;
  out += `${pad}<nozzle id="0" extruder_id="1" nozzle_diameter="${nozzle}" volume_type="${type}"/>\n`;
  if (info?.layerFilaments.length) {
    out += `${pad}<layer_filament_lists>\n`;
    for (const l of info.layerFilaments)
      out += `${pad}  <layer_filament_list filament_list="${l.filaments.join(' ')}" layer_ranges="${l.ranges.map((r) => r.join(' ')).join(',')}" />\n`;
    out += `${pad}</layer_filament_lists>\n`;
  }
  return `${out}  </plate>\n`;
}

function firstLayerJson(input: WriteInput, plate: WritePlate, index: number): string | null {
  const stats = plate.sliced?.stats;
  const box = stats?.sliceInfo?.firstLayerBBox;
  if (!stats || !box) return null;
  const used = stats.filamentMm.flatMap((mm, i) => (mm > 0 ? [i] : []));
  const colors = [input.settings.filament_colour ?? []].flat();
  return JSON.stringify({
    bbox_all: box.bboxAll,
    bbox_objects: box.objects.map((o) => ({
      area: o.area,
      bbox: o.bbox,
      id: o.wipeTower ? index + 1000 : (o.id ?? 0),
      layer_height: o.layerHeight,
      name: o.name,
    })),
    bed_type: box.bedType,
    filament_colors: used.map((i) => colors[i] ?? '#FFFFFF'),
    filament_ids: used,
    first_extruder: box.firstExtruder,
    first_layer_time: box.firstLayerTime,
    is_seq_print: [input.settings.print_sequence].flat()[0] === 'by object',
    nozzle_diameter: box.nozzleDiameter,
    version: 2,
  });
}

function eventsXml(plates: WritePlate[], filaments: number): string | null {
  if (!plates.some((p) => p.events?.length)) return null;
  const mode = filaments > 1 ? 'MultiAsSingle' : 'SingleExtruder';
  const list = plates.map((p, i) => {
    const layers = (p.events ?? []).map(
      (e) =>
        `<layer top_z="${num(e.z)}" type="${PLATE_GCODE_TYPES.indexOf(e.type)}" extruder="${e.extruder ?? 1}" color="${escapeXml(e.color ?? '')}" extra="${escapeXml(e.extra ?? '')}" gcode="${escapeXml(e.type === 'custom' ? (e.extra ?? '') : '')}"/>\n`,
    );
    return `<plate>\n<plate_info id="${i + 1}"/>\n${layers.join('')}<mode value="${mode}"/>\n</plate>\n`;
  });
  return `${XML}<custom_gcodes_per_layer>\n${list.join('')}</custom_gcodes_per_layer>\n`;
}

export function writeThreeMf(input: WriteInput): Uint8Array {
  const { plates, bed } = input;
  const objects = plates.some((p) => p.sliced) ? [] : input.objects;
  const files: Zippable = {};
  const put = (path: string, text: string) => {
    files[path] = strToU8(text);
  };
  const columns = Math.ceil(Math.sqrt(plates.length));
  const origin = (i: number) => [
    (i % columns) * bed.width * 1.2,
    -Math.floor(i / columns) * bed.depth * 1.2,
  ];

  const meshIds = new Map<Mesh, Map<Paint, number>>();
  const meshes: string[] = [];
  const meshId = (p: FilePart) => {
    const byPaint = meshIds.get(p.mesh) ?? new Map<Paint, number>();
    meshIds.set(p.mesh, byPaint);
    let id = byPaint.get(p.paint);
    if (id === undefined) {
      id = meshes.length + 1;
      byPaint.set(p.paint, id);
      meshes.push(meshXml(id, p.mesh, p.paint));
    }
    return id;
  };

  const resources: string[] = [];
  const build: string[] = [];
  const config: string[] = [];
  const parts = objects.map((o) => o.parts.map(meshId));
  objects.forEach((o, i) => {
    // Numbers above the meshes', because Bambu Studio keeps both in one list.
    const id = meshes.length + 1 + i;
    const [x, y] = origin(o.plate);
    const world = o.transform.slice();
    world[12] += x;
    world[13] += y;
    resources.push(
      `  <object id="${id}" type="model">\n   <components>\n${o.parts
        .map(
          (p, k) =>
            `    <component p:path="/${OBJECTS}" objectid="${parts[i][k]}" transform="${matrix(p.matrix)}"/>\n`,
        )
        .join('')}   </components>\n  </object>\n`,
    );
    build.push(
      `  <item objectid="${id}" transform="${matrix(world)}" printable="${o.printable ? 1 : 0}"/>\n`,
    );
    config.push(`  <object id="${id}">\n${meta('    ', 'name', o.name)}`);
    for (const [k, v] of Object.entries({ extruder: '1', ...o.settings }))
      config.push(meta('    ', k, v));
    o.parts.forEach((p, k) => {
      config.push(`    <part id="${parts[i][k]}" subtype="${SUBTYPES[p.type]}">\n`);
      config.push(meta('      ', 'name', p.name));
      // Row by row, unlike everywhere else in the format.
      const m = p.matrix;
      const rows = [0, 1, 2, 3].flatMap((r) => [0, 1, 2, 3].map((c) => num(m[c * 4 + r])));
      config.push(meta('      ', 'matrix', rows.join(' ')));
      for (const [key, v] of Object.entries(p.settings)) config.push(meta('      ', key, v));
      config.push('    </part>\n');
    });
    config.push('  </object>\n');
  });

  plates.forEach((p, i) => {
    config.push(
      `  <plate>\n${meta('    ', 'plater_id', i + 1)}${meta('    ', 'plater_name', p.name)}${meta('    ', 'locked', false)}`,
    );
    for (const [k, v] of Object.entries(p.settings)) config.push(meta('    ', k, v));
    if (p.sliced) config.push(meta('    ', 'gcode_file', `Metadata/plate_${i + 1}.gcode`));
    if (p.images) {
      config.push(meta('    ', 'thumbnail_file', `Metadata/plate_${i + 1}.png`));
      config.push(meta('    ', 'thumbnail_no_light_file', `Metadata/plate_no_light_${i + 1}.png`));
      config.push(meta('    ', 'top_file', `Metadata/top_${i + 1}.png`));
      config.push(meta('    ', 'pick_file', `Metadata/pick_${i + 1}.png`));
    }
    const box = firstLayerJson(input, p, i);
    if (box) {
      put(`Metadata/plate_${i + 1}.json`, box);
      config.push(meta('    ', 'pattern_bbox_file', `Metadata/plate_${i + 1}.json`));
    }
    objects.forEach((o, k) => {
      if (o.plate !== i) return;
      config.push(
        `    <model_instance>\n${meta('      ', 'object_id', meshes.length + 1 + k)}${meta('      ', 'instance_id', 0)}${meta('      ', 'identify_id', identifyId(k))}    </model_instance>\n`,
      );
    });
    config.push('  </plate>\n');
  });

  const head = `${XML}<model unit="millimeter" xml:lang="en-US" xmlns="${CORE}" xmlns:BambuStudio="http://schemas.bambulab.com/package/2021" xmlns:p="${PRODUCTION}" requiredextensions="p">\n`;
  const info = (name: string, value: string) =>
    ` <metadata name="${name}">${escapeXml(value)}</metadata>\n`;
  put(
    '[Content_Types].xml',
    `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">\n <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>\n <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>\n <Default Extension="png" ContentType="image/png"/>\n <Default Extension="gcode" ContentType="text/x.gcode"/>\n</Types>`,
  );
  const cover = plates[0]?.images;
  put(
    '_rels/.rels',
    relations([
      ['/3D/3dmodel.model', 'rel-1', MODEL_REL],
      ...(cover
        ? ([
            [
              '/Metadata/plate_1.png',
              'rel-2',
              'http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail',
            ],
            [
              '/Metadata/plate_1.png',
              'rel-4',
              'http://schemas.bambulab.com/package/2021/cover-thumbnail-middle',
            ],
            [
              '/Metadata/plate_1_small.png',
              'rel-5',
              'http://schemas.bambulab.com/package/2021/cover-thumbnail-small',
            ],
          ] as Array<[string, string, string]>)
        : []),
    ]),
  );
  put(
    '3D/3dmodel.model',
    `${head}${info('Application', `BambuStudio-${COMPATIBLE_VERSION}`)}${info('BambuStudio:3mfVersion', '1')}${info('OrcaSlicer', ORCA_VERSION)}${info('Title', input.title)} <resources>\n${resources.join('')} </resources>\n <build>\n${build.join('')} </build>\n</model>\n`,
  );
  if (meshes.length) {
    put('3D/_rels/3dmodel.model.rels', relations([[`/${OBJECTS}`, 'rel-1', MODEL_REL]]));
    put(OBJECTS, `${head} <resources>\n${meshes.join('')} </resources>\n <build/>\n</model>\n`);
  }
  put('Metadata/model_settings.config', `${XML}<config>\n${config.join('')}</config>\n`);
  put('Metadata/project_settings.config', JSON.stringify(input.settings, null, 4));
  const heights = objects.flatMap((o, i) =>
    o.layerHeights?.length
      ? [`object_id=${i + 1}|${o.layerHeights.map((v) => v.toFixed(6)).join(';')}`]
      : [],
  );
  if (heights.length) put('Metadata/layer_heights_profile.txt', `${heights.join('\n')}\n`);
  const events = eventsXml(plates, [input.settings.filament_colour ?? []].flat().length);
  if (events) put('Metadata/custom_gcode_per_layer.xml', events);

  plates.forEach((p, i) => {
    const png = (name: string, data: Uint8Array) => {
      files[`Metadata/${name}.png`] = [data, { level: 0 }];
    };
    if (p.images) {
      png(`plate_${i + 1}`, p.images.plate);
      png(`plate_${i + 1}_small`, p.images.small);
      png(`plate_no_light_${i + 1}`, p.images.plate);
      png(`top_${i + 1}`, p.images.top);
      png(`pick_${i + 1}`, p.images.pick);
    }
    if (p.sliced) {
      const gcode = signGcode(p.sliced.gcode);
      files[`Metadata/plate_${i + 1}.gcode`] = gcode;
      put(`Metadata/plate_${i + 1}.gcode.md5`, md5(gcode).toUpperCase());
    }
  });
  const sliced = plates.flatMap((p, i) => (p.sliced ? [i] : []));
  if (sliced.length)
    put(
      'Metadata/_rels/model_settings.config.rels',
      relations(
        sliced.map((i, k) => [
          `/Metadata/plate_${i + 1}.gcode`,
          `rel-${k + 1}`,
          'http://schemas.bambulab.com/package/2021/gcode',
        ]),
      ),
    );
  put(
    'Metadata/slice_info.config',
    `${XML}<config>\n  <header>\n    <header_item key="X-BBL-Client-Type" value="slicer"/>\n    <header_item key="X-BBL-Client-Version" value="${COMPATIBLE_VERSION}"/>\n  </header>\n${sliced.map((i) => sliceInfo(input, i)).join('')}</config>\n`,
  );
  if (sliced.length)
    put(
      'Metadata/filament_sequence.json',
      JSON.stringify(
        Object.fromEntries(
          sliced.map((i) => {
            const s = plates[i].sliced!.stats.sliceInfo;
            return [
              `plate_${i + 1}`,
              {
                nozzle_sequence: s?.nozzleChangeSequence ?? [],
                optimal_assignment: s?.optimalAssignment ?? [],
                sequence: (s?.filamentChangeSequence ?? []).map((f) => f + 1),
              },
            ];
          }),
        ),
      ),
    );
  return zipSync(files, { level: 6, mtime: new Date() });
}
