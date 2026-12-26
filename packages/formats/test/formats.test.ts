import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  boxOf,
  FEATURES,
  paintOn,
  parseGcode,
  parseObj,
  parseStl,
  readThreeMf,
  seamsOf,
  splitBodies,
  volumeOf,
  weld,
  writeStl,
} from '../src/index.ts';
import { box } from './samples.ts';

const corners = (m: ReturnType<typeof box>) =>
  Float32Array.from([...m.indices].flatMap((v) => [...m.positions.subarray(v * 3, v * 3 + 3)]));

describe('meshes', () => {
  it('welds repeated corners and keeps the volume', () => {
    const m = weld(corners(box(10, 20, 30)));
    expect(m.positions.length).toBe(8 * 3);
    expect(volumeOf(m)).toBeCloseTo(6000, 3);
  });

  it('splits separate bodies, largest first', () => {
    const a = corners(box(1, 1, 1));
    const b = corners(box(5, 5, 5)).map((v) => v + 10);
    // The first body gets fewer triangles, so it comes last.
    const m = weld(Float32Array.from([...a.subarray(0, 9 * 6), ...b]));
    const bodies = splitBodies(m);
    expect(bodies.map((p) => p.mesh.indices.length / 3)).toEqual([12, 6]);
    expect([...bodies[1].facets]).toEqual([0, 1, 2, 3, 4, 5]);
    const paint = {
      color: [
        [2, '8'],
        [7, '4'],
      ] as [number, string][],
      seam: [[3, '4']] as [number, string][],
    };
    expect(paintOn(paint, bodies[0].facets)).toEqual({ color: [[1, '4']] });
    expect(paintOn(paint, bodies[1].facets)).toEqual({ color: [[2, '8']], seam: [[3, '4']] });
  });
});

describe('STL and OBJ', () => {
  it('reads back a binary STL', () => {
    const m = parseStl(writeStl(box(10, 20, 30)));
    expect(volumeOf(m)).toBeCloseTo(6000, 3);
    expect(m.indices.length / 3).toBe(12);
  });

  it('reads a binary STL whose header starts with "solid"', () => {
    expect(parseStl(writeStl(box(1, 2, 3), 'solid facet box')).indices.length).toBe(36);
  });

  it('reads an ASCII STL', () => {
    const text = `solid t\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1e1 0 0\nvertex 0 1.0E+1 0\nendloop\nendfacet\nendsolid t`;
    expect([...parseStl(strToU8(text)).positions]).toEqual([0, 0, 0, 10, 0, 0, 0, 10, 0]);
  });

  it('refuses something that is neither', () => {
    expect(() => parseStl(strToU8('hello'))).toThrow(/not a readable STL/);
  });

  it('fans OBJ polygons and resolves negative references', () => {
    const m = parseObj(strToU8('v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nf 1/1/1 2/2/1 3//1 -1\n'));
    expect([...m.indices]).toEqual([0, 1, 2, 0, 2, 3]);
  });
});

const mesh = (paint = '') => {
  const m = box(10, 20, 30);
  const vertices = [];
  for (let i = 0; i < 8; i++)
    vertices.push(
      `<vertex x="${m.positions[i * 3]}" y="${m.positions[i * 3 + 1]}" z="${m.positions[i * 3 + 2]}"/>`,
    );
  const triangles = [];
  for (let i = 0; i < 12; i++)
    triangles.push(
      `<triangle v1="${m.indices[i * 3]}" v2="${m.indices[i * 3 + 1]}" v3="${m.indices[i * 3 + 2]}"${i === 3 ? paint : ''}/>`,
    );
  return `<mesh><vertices>${vertices.join('')}</vertices><triangles>${triangles.join('\n')}</triangles></mesh>`;
};
const xmlns = 'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"';

describe('3MF', () => {
  it('reads a plain model with its unit and transform', () => {
    const file = zipSync({
      '3D/3dmodel.model': strToU8(
        `<?xml version="1.0"?><model unit="centimeter" ${xmlns}><!-- > --><resources><object id="1" name="A &amp; B" type="model">${mesh()}</object></resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 2 3 0"/></build></model>`,
      ),
    });
    const { objects, settings } = readThreeMf(file);
    expect(settings).toBeNull();
    expect(objects).toHaveLength(1);
    expect(objects[0].name).toBe('A & B');
    expect(boxOf(objects[0].parts[0].mesh, objects[0].transform)).toEqual({
      min: [20, 30, 0],
      max: [120, 230, 300],
    });
  });

  it('reads a Bambu project: parts, plates, paint and settings', () => {
    const file = zipSync({
      '_rels/.rels': strToU8(
        '<Relationships><Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>',
      ),
      '3D/3dmodel.model': strToU8(
        `<model unit="millimeter" ${xmlns} xmlns:p="x"><metadata name="Application">BambuStudio-02</metadata><resources><object id="3" type="model"><components><component p:path="/3D/Objects/o.model" objectid="1"/><component p:path="/3D/Objects/o.model" objectid="2" transform="1 0 0 0 1 0 0 0 1 0 0 5"/></components></object></resources><build><item objectid="3"/><item objectid="3" printable="0"/></build></model>`,
      ),
      '3D/Objects/o.model': strToU8(
        `<model unit="millimeter" ${xmlns}><resources><object id="1">${mesh(' paint_supports="4" paint_color="8C"')}</object><object id="2">${mesh()}</object></resources></model>`,
      ),
      'Metadata/model_settings.config': strToU8(
        '<config><object id="3"><metadata key="name" value="Cup"/><metadata key="wall_loops" value="4"/><part id="1" subtype="normal_part"><metadata key="extruder" value="2"/><metadata key="matrix" value="1"/></part><part id="2" subtype="modifier_part"><metadata key="name" value="Dense"/></part></object><plate><metadata key="plater_name" value="One"/><model_instance><metadata key="object_id" value="3"/><metadata key="instance_id" value="1"/></model_instance></plate><plate><metadata key="plater_name" value="Two"/><model_instance><metadata key="object_id" value="3"/><metadata key="instance_id" value="0"/></model_instance></plate></config>',
      ),
      'Metadata/project_settings.config': strToU8(
        '{"layer_height":"0.2","filament_colour":["#FFFFFF","#000000"]}',
      ),
    });
    const p = readThreeMf(file);
    expect(p.application).toBe('BambuStudio-02');
    expect(p.plates.map((x) => x.name)).toEqual(['One', 'Two']);
    expect(p.objects.map((o) => [o.plate, o.printable])).toEqual([
      [1, true],
      [0, false],
    ]);
    const [cup] = p.objects;
    expect(cup.name).toBe('Cup');
    expect(cup.settings).toEqual({ wall_loops: '4' });
    expect(cup.parts.map((x) => [x.name, x.type])).toEqual([
      ['Cup', 'part'],
      ['Dense', 'modifier'],
    ]);
    expect(cup.parts[0].settings).toEqual({ extruder: '2' });
    expect(cup.parts[0].paint).toEqual({ support: [[3, '4']], color: [[3, '8C']] });
    expect(cup.parts[1].matrix[14]).toBe(5);
    expect(p.settings?.filament_colour).toEqual(['#FFFFFF', '#000000']);
  });
});

describe('G-code', () => {
  const parse = (text: string) => parseGcode(strToU8(text));

  it('skips the start sequence and reads features, widths and tools', () => {
    const t = parse(
      `M83\nG1 X5 Y5 E9 ; purge\n; CHANGE_LAYER\n; Z_HEIGHT: 0.2\n; LAYER_HEIGHT: 0.2\nG1 X10 Y0 Z.2 F6000\n; FEATURE: Outer wall\n; LINE_WIDTH: 0.45\nG1 X20 E.5\nT1\nT1000\n; FEATURE: Sparse infill\nG1 X30 E.5\n; CHANGE_LAYER\n; Z_HEIGHT: 0.4\nG1 Z.4\nG1 X0 E1\n`,
    );
    expect(t.layerStart.length).toBe(3);
    expect(t.layerZ[1]).toBeCloseTo(0.4);
    const names = [...t.feature].map((f) => FEATURES[f]);
    expect(names.slice(1)).toEqual([
      'Travel',
      'Outer wall',
      'Sparse infill',
      'Travel',
      'Sparse infill',
    ]);
    expect(t.width[2]).toBeCloseTo(0.45);
    expect(t.speed[2]).toBe(100);
    expect([...t.tool.slice(1, 4)]).toEqual([0, 0, 1]);
  });

  it('turns arcs into short chords that end on the target', () => {
    const t = parse(
      ';LAYER_CHANGE\n;Z:0.2\nM83\nG1 X10 Y0 Z.2\n;TYPE:External perimeter\nG3 X-10 Y0 I-10 J0 E1\n',
    );
    expect(t.count).toBeGreaterThan(30);
    expect(t.positions[(t.count - 1) * 3]).toBe(-10);
    for (let i = 2; i < t.count; i++)
      expect(Math.hypot(t.positions[i * 3], t.positions[i * 3 + 1])).toBeCloseTo(10, 4);
    // Counter-clockwise from +x goes through +y.
    expect(t.positions[((t.count >> 1) + 1) * 3 + 1]).toBeGreaterThan(9);
  });

  it('finds the seam of each closed outer wall', () => {
    const square = (x: number) =>
      `G1 X${x} Y0 F6000\nG1 X${x + 10} Y0 E1\nG1 X${x + 10} Y10 E1\nG1 X${x} Y10 E1\nG1 X${x} Y0.3 E1\n`;
    const t = parse(
      [
        ';LAYER_CHANGE\n;Z:0.2\nM83',
        ';TYPE:Inner wall',
        square(0),
        ';TYPE:Outer wall',
        square(20),
        // One that hangs over for a while is still one wall.
        'G1 X40 Y0 F6000\nG1 X50 Y0 E1\n;TYPE:Overhang wall\nG1 X50 Y10 E1\n;TYPE:Outer wall\nG1 X40 Y10 E1\nG1 X40 Y0 E1',
        // And one that ends elsewhere has none.
        'G1 X60 Y0 F6000\nG1 X70 Y0 E1\nG1 X70 Y10 E1',
        ';LAYER_CHANGE\n;Z:0.4\n;TYPE:Outer wall\n',
        square(80),
      ].join('\n'),
    );
    const at = seamsOf(t).map((i) => [...t.positions.subarray(i * 3 - 3, i * 3 - 1)]);
    expect(at).toEqual([
      [20, 0],
      [40, 0],
      [80, 0],
    ]);
  });

  it('understands absolute extrusion', () => {
    const t = parse(';LAYER_CHANGE\n;Z:1\nM82\nG92 E0\nG1 X1 E1\nG1 X2 E1\nG1 X3 E1.5\n');
    expect([...t.feature].map((f) => f > 0)).toEqual([false, true, false, true]);
  });
});
