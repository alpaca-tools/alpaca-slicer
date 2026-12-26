import { unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  IDENTITY,
  md5,
  type Paint,
  parseGcode,
  readThreeMf,
  type WriteInput,
  writeThreeMf,
} from '../src/index.ts';
import { box } from './samples.ts';

const at = (x: number, y: number, z: number) => [...IDENTITY.slice(0, 12), x, y, z, 1];

function project(): WriteInput {
  const mesh = box(10, 10, 10);
  const paint: Paint = { support: [[2, '4']], color: [[2, '8']] };
  const part = {
    name: 'Körper & Co',
    type: 'part' as const,
    mesh,
    matrix: at(0, 0, 1),
    settings: { extruder: '2' },
    paint,
  };
  return {
    title: 'Two <plates>',
    bed: { width: 256, depth: 256 },
    printerModelId: 'N2S',
    settings: {
      filament_colour: ['#FF0000', '#00FF00'],
      filament_type: ['PLA', 'PLA'],
      filament_is_support: ['0', '1'],
      layer_height: '0.2',
    },
    plates: [
      { name: 'First', settings: {} },
      { name: '', settings: {}, events: [{ z: 5, type: 'pause', extruder: 1, extra: 'magnet' }] },
    ],
    objects: [
      {
        name: 'One',
        parts: [
          part,
          { ...part, name: 'Mod', type: 'modifier', paint: {}, settings: { wall_loops: '4' } },
        ],
        settings: { wall_loops: '3' },
        transform: at(128, 128, 5),
        plate: 0,
        printable: true,
      },
      {
        name: 'Two',
        parts: [part],
        settings: {},
        transform: at(40, 50, 5),
        plate: 1,
        printable: false,
        layerHeights: [0, 0.2, 10, 0.1],
      },
    ],
  };
}

describe('writing 3MF', () => {
  it('reads back what it wrote', () => {
    const input = project();
    const file = readThreeMf(writeThreeMf(input));
    expect(file.settings).toEqual(input.settings);
    expect(file.plates.map((p) => p.name)).toEqual(['First', '']);
    expect(file.plates[1].events).toEqual(input.plates[1].events);
    const [one, two] = file.objects;
    expect(one.parts.map((p) => [p.name, p.type, p.settings, p.paint])).toEqual(
      input.objects[0].parts.map((p) => [p.name, p.type, p.settings, p.paint]),
    );
    expect(one.parts[0].mesh).toEqual(input.objects[0].parts[0].mesh);
    expect(one.settings).toEqual({ extruder: '1', wall_loops: '3' });
    expect(one.transform).toEqual(input.objects[0].transform);
    // The second plate lies one and a fifth beds to the right.
    expect(two).toMatchObject({ plate: 1, printable: false, layerHeights: [0, 0.2, 10, 0.1] });
    expect(two.transform[12]).toBeCloseTo(40 + 307.2);
  });

  it('adds what a printer needs for a sliced plate', () => {
    const input = project();
    const gcode = new TextEncoder().encode(
      '; HEADER_BLOCK_START\n; model label id: 77\n; CHANGE_LAYER\n; Z_HEIGHT: 0.2\nM83\nT1\n; FEATURE: Outer wall\nG1 X10 Y0 E1\n',
    );
    input.plates[0].sliced = {
      gcode,
      toolpath: parseGcode(gcode),
      stats: {
        printTimeSec: 61.9,
        filamentMm: [0, 1000],
        filamentCm3: [0, 2.4],
        filamentG: [0, 2.98],
        filamentCost: [0, 0.1],
        layers: 1,
        maxZ: 0.2,
        sliceInfo: {
          firstLayerTime: 10,
          toolpathOutside: false,
          labelObjectEnabled: true,
          supportUsed: false,
          warnings: ['1000C001', '1000C002'].map((errorCode) => ({
            level: 1,
            msg: `about ${errorCode}`,
            errorCode,
            params: [],
          })),
          layerFilaments: [],
          filamentChangeSequence: [],
        },
      },
    };
    const file = writeThreeMf(input);
    const files = unzipSync(file);
    const text = (name: string) => new TextDecoder().decode(files[name]);
    // Bambu Studio only reads the settings of G-code with a line that starts with its name.
    const [first, second, ...rest] = text('Metadata/plate_1.gcode').split('\n');
    expect(second).toMatch(/^; BambuStudio \d+\.\d+\.\d+\.\d+ compatible, made by Alpaca Slicer/);
    expect([first, ...rest].join('\n')).toBe(new TextDecoder().decode(gcode));
    expect(text('Metadata/plate_1.gcode.md5')).toBe(
      md5(files['Metadata/plate_1.gcode']).toUpperCase(),
    );
    const info = text('Metadata/slice_info.config');
    expect(info).toContain('key="prediction" value="61"');
    expect(info).toContain('<object identify_id="77" name="One"');
    expect(info).toMatch(/<filament id="2" .*type="PLA-S" color="#00FF00"/);
    expect(info).toContain('used_for_object="true" used_for_support="false"');
    expect(info).not.toContain('<filament id="1"');
    expect(info).toContain('msg="about 1000C002"');
    expect(info).not.toContain('1000C001');
    // Next to a model, Bambu Studio would slice again instead of using the G-code.
    expect(Object.keys(files).filter((f) => f.startsWith('3D/'))).toEqual(['3D/3dmodel.model']);
    expect(text('3D/3dmodel.model')).not.toContain('<object');
    expect(text('Metadata/model_settings.config')).not.toMatch(/<object|<model_instance/);
    expect(() => readThreeMf(file)).toThrow('only the finished G-code');
  });

  it('computes MD5', () => {
    const hash = (s: string) => md5(new TextEncoder().encode(s));
    expect(hash('')).toBe('d41d8cd98f00b204e9800998ecf8427e');
    expect(hash('abc')).toBe('900150983cd24fb0d6963f7d28e17f72');
    expect(hash('1234567890'.repeat(8))).toBe('57edf4a22be3c955ac49da2e2107b67a');
  });
});
