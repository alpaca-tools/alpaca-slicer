import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { fullModel, printersFile, readPrinters } from '../src/printers.ts';
import { statusOf } from '../src/status.ts';
import { findStudio } from '../src/studio.ts';

const dir = mkdtempSync(join(tmpdir(), 'alpaca-test-'));
afterAll(() => rmSync(dir, { recursive: true }));
const home = () => mkdtempSync(join(dir, 'home-'));

describe('the list of printers', () => {
  const entry = { host: '10.0.0.2', serial: 'S', access_code: 'C', model: 'a1mini', note: 'hello' };
  const write = (text: string) => {
    const file = join(home(), 'printers.json');
    writeFileSync(file, text);
    return file;
  };

  it('is shared with other tools', () => {
    const own = home();
    expect(printersFile({}, own)).toBe(join(own, '.config/alpaca-slicer/printers.json'));
    mkdirSync(join(own, '.config/bambulab-mcp-v2'), { recursive: true });
    const shared = join(own, '.config/bambulab-mcp-v2/printers.json');
    writeFileSync(shared, '{}');
    expect(printersFile({}, own)).toBe(shared);
    expect(printersFile({ BAMBU_PRINTERS_FILE: '/x.json' }, own)).toBe('/x.json');
  });

  it('is read with what matters here', () => {
    const list = readPrinters(
      write(
        JSON.stringify({
          mini: { ...entry, nozzle_mm: 0.4 },
          lan: { ...entry, developer_mode: true },
        }),
      ),
    );
    expect(list).toEqual([
      {
        name: 'mini',
        host: '10.0.0.2',
        serial: 'S',
        access_code: 'C',
        model: 'Bambu Lab A1 mini',
        nozzle_mm: 0.4,
      },
      {
        name: 'lan',
        host: '10.0.0.2',
        serial: 'S',
        access_code: 'C',
        model: 'Bambu Lab A1 mini',
        developer_mode: true,
      },
    ]);
    expect(readPrinters(join(home(), 'none.json'))).toEqual([]);
    // Only a plain yes lets prints start.
    const [vague] = readPrinters(
      write(JSON.stringify({ a: { ...entry, developer_mode: 'false' } })),
    );
    expect(vague.developer_mode).toBeUndefined();
  });

  it('says what is wrong with it', () => {
    expect(() => readPrinters(write('{'))).toThrow(/printers.json can’t be read/);
    expect(() => readPrinters(write('[]'))).toThrow(/one entry for each printer/);
    const { access_code: _, ...without } = entry;
    expect(() => readPrinters(write(JSON.stringify({ a1: without })))).toThrow(
      /“a1” has no “access_code”/,
    );
  });

  it.each([
    ['A1', 'Bambu Lab A1'],
    ['a1', 'Bambu Lab A1'],
    ['a1mini', 'Bambu Lab A1 mini'],
    ['A1 Mini', 'Bambu Lab A1 mini'],
    ['Bambu Lab X1C', 'Bambu Lab X1 Carbon'],
    ['x1 carbon', 'Bambu Lab X1 Carbon'],
    ['p1s', 'Bambu Lab P1S'],
    ['h2d pro', 'Bambu Lab H2D Pro'],
    ['', ''],
  ])('knows the model behind “%s”', (said, model) => expect(fullModel(said)).toBe(model));
});

describe('the state of a printer', () => {
  const tray = (id: string, more = {}) => ({
    id,
    tray_type: 'PLA',
    tray_color: 'FEC600FF',
    ...more,
  });

  it('tells what is loaded where', () => {
    const { spools, ...rest } = statusOf({
      gcode_state: 'FINISH',
      subtask_name: 'from yesterday',
      mc_percent: 100,
      nozzle_diameter: '0.4',
      ams: {
        tray_now: '255',
        ams: [
          {
            id: '0',
            tray: [
              tray('0', {
                tray_sub_brands: 'PLA Basic',
                tray_info_idx: 'GFA00',
                tag_uid: '00AB',
                remain: 80,
              }),
              tray('1', { tray_type: '' }),
              tray('2', {
                tray_type: 'PLA-S',
                tray_color: '00000000',
                tag_uid: '0000',
                remain: 100,
              }),
            ],
          },
        ],
      },
      vt_tray: tray('254'),
    });
    expect(rest).toEqual({ state: 'ready', nozzle_mm: 0.4 });
    expect(spools).toEqual([
      {
        slot: 0,
        place: 'slot 1',
        type: 'PLA',
        name: 'PLA Basic',
        id: 'GFA00',
        color: '#FEC600',
        percent_left: 80,
      },
      { slot: 2, place: 'slot 3', type: 'PLA-S' },
    ]);
  });

  it('counts through several AMS units and knows the spool beside them', () => {
    const { spools } = statusOf({
      gcode_state: 'RUNNING',
      ams: {
        tray_now: '254',
        ams: [
          { id: 0, tray: [] },
          { id: '1', tray: [tray('3')] },
        ],
      },
      vt_tray: tray('254'),
    });
    expect(spools.map((s) => [s.slot, s.place])).toEqual([
      [7, 'AMS 2, slot 4'],
      [254, 'the spool holder'],
    ]);
  });

  it('says how far a print is and whether it takes jobs from here', () => {
    const print = { subtask_name: 'cup', mc_percent: '35', mc_remaining_time: 80 };
    expect(statusOf({ ...print, gcode_state: 'RUNNING', fun: '3EC1AFFF9CFF' })).toMatchObject({
      state: 'printing',
      job: 'cup',
      percent: 35,
      minutes_left: 80,
    });
    expect(statusOf({ gcode_state: 'PAUSE' }).state).toBe('paused');
    expect(statusOf({ gcode_state: 'SOMETHING' }).state).toBe('unknown');
    expect(statusOf({ gcode_state: 'IDLE', fun: '20000000' }).locked).toBe(true);
    expect(statusOf({ gcode_state: 'IDLE', fun: '3EC100000000' }).locked).toBe(false);
    expect(statusOf({ gcode_state: 'IDLE' }).locked).toBeUndefined();
  });
});

describe('Bambu Studio', () => {
  it('is found where it is usually installed, or where someone says', () => {
    const own = home();
    expect(findStudio({ PATH: own }, 'linux', own)).toBeNull();
    const program = join(own, 'bambu-studio');
    writeFileSync(program, '#!/bin/sh\n');
    chmodSync(program, 0o755);
    expect(findStudio({ PATH: own }, 'linux', own)).not.toBeNull();
    expect(findStudio({ BAMBU_STUDIO_PATH: program, PATH: '' }, 'linux', own)).not.toBeNull();
    expect(
      findStudio({ BAMBU_STUDIO_PATH: join(own, 'none'), PATH: own }, 'linux', own),
    ).toBeNull();
    mkdirSync(join(own, 'Applications/BambuStudio.app'), { recursive: true });
    expect(findStudio({}, 'darwin', own)).not.toBeNull();
  });
});
