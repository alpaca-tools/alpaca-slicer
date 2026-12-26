import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fetchReport, startPrint } from '../src/mqtt.ts';
import { saveOnCard } from '../src/sdcard.ts';
import { fakePrinter } from './fake-printer.ts';

let fake: Awaited<ReturnType<typeof fakePrinter>>;
beforeAll(async () => {
  fake = await fakePrinter();
});
afterAll(() => fake.close());
beforeEach(() => {
  fake.files.clear();
  fake.asked.length = 0;
  fake.answer = () => [];
  fake.stopsAfter = Number.POSITIVE_INFINITY;
  fake.refuses = '';
  fake.keeps = Number.POSITIVE_INFINITY;
});

const full = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`key${i}`, i]));

describe('asking for the state', () => {
  it('waits for a full report and keeps what came before', async () => {
    fake.answer = () => [
      { print: { nozzle_temper: 30 } },
      { print: { ...full, gcode_state: 'IDLE' } },
    ];
    const report = await fetchReport(fake.printer, fake.way);
    expect(report).toMatchObject({ nozzle_temper: 30, gcode_state: 'IDLE', key24: 24 });
    expect(fake.asked).toEqual([
      { pushing: { sequence_id: '0', command: 'pushall', version: 1, push_target: 1 } },
    ]);
  });

  it('makes do with pieces when no full report comes', async () => {
    fake.answer = () => [{ print: { gcode_state: 'RUNNING' } }, { print: { mc_percent: 5 } }];
    const report = await fetchReport(fake.printer, { ...fake.way, timeout: 300 });
    expect(report).toEqual({ gcode_state: 'RUNNING', mc_percent: 5 });
  });

  it('says what is wrong in words', async () => {
    const { printer, way } = fake;
    await expect(fetchReport({ ...printer, access_code: 'old' }, way)).rejects.toThrow(
      /refuses the access code/,
    );
    await expect(fetchReport(printer, { ...way, timeout: 200 })).rejects.toThrow(/doesn’t answer/);
    await expect(fetchReport(printer, { ...way, port: 9 })).rejects.toThrow(/Is it switched on/);
  });

  it('tells nothing to another device at the same address', async () => {
    const { printer, way } = fake;
    await expect(fetchReport({ ...printer, serial: 'other' }, way)).rejects.toThrow(
      /can’t show that it is “a1”/,
    );
    // Signed by someone else than Bambu Lab
    await expect(fetchReport(printer, { ...way, ca: undefined })).rejects.toThrow(
      /can’t show that it is “a1”/,
    );
    await expect(
      saveOnCard(printer, 'a.gcode.3mf', new Uint8Array(9), {}, { ...fake.door, ca: undefined }),
    ).rejects.toThrow(/can’t show that it is “a1”/);
    expect(fake.asked).toEqual([]);
    expect(fake.files.size).toBe(0);
  });
});

describe('starting a print', () => {
  const job = { file: 'cube.gcode.3mf', slots: [2, -1, 254], levelling: true, timelapse: false };

  it('names the file, the plate and the spools', async () => {
    fake.answer = ({ print }) => [
      { print: { command: 'project_file', sequence_id: 'another', result: 'fail' } },
      { print: { command: 'project_file', sequence_id: print.sequence_id, result: 'SUCCESS' } },
    ];
    await startPrint(fake.printer, job, fake.way);
    expect(fake.asked).toMatchObject([
      {
        print: {
          command: 'project_file',
          param: 'Metadata/plate_1.gcode',
          subtask_name: 'cube',
          url: 'file:///sdcard/cube.gcode.3mf',
          use_ams: true,
          ams_mapping: [2, -1, 254],
          bed_levelling: true,
          timelapse: false,
        },
      },
    ]);
  });

  it('passes on a refusal and doesn’t take silence for a yes', async () => {
    fake.answer = ({ print }) => [
      { print: { ...print, result: 'failed', reason: 'not in LAN mode' } },
    ];
    await expect(startPrint(fake.printer, job, fake.way)).rejects.toThrow(/not in LAN mode/);
    fake.answer = () => [];
    await expect(startPrint(fake.printer, job, { ...fake.way, timeout: 300 })).rejects.toThrow(
      /didn’t confirm/,
    );
  });
});

describe('saving on the SD card', () => {
  const bytes = new Uint8Array(400_000).map((_, i) => i % 251);
  const name = 'Fräse 1.gcode.3mf';

  it('puts the whole file under its name', async () => {
    let seen: number[] = [];
    const save = () =>
      saveOnCard(fake.printer, name, bytes, { progress: (n) => seen.push(n) }, fake.door);
    expect(await save()).toEqual({ replaced: false });
    expect(seen.at(-1)).toBe(100);
    expect(seen).toEqual(seen.toSorted((a, b) => a - b));
    fake.files.set(`/${name}`, Buffer.from('from last time'));
    seen = [];
    expect(await save()).toEqual({ replaced: true });
    expect([...fake.files.keys()]).toEqual([`/${name}`]);
    expect(fake.files.get(`/${name}`)!.equals(bytes)).toBe(true);
  });

  it('leaves nothing behind when it is called off', async () => {
    fake.stopsAfter = 100_000;
    const stop = new AbortController();
    const watch = {
      signal: stop.signal,
      progress: () => fake.files.has(`/${name}.part`) && stop.abort(),
    };
    const large = new Uint8Array(20_000_000);
    await expect(saveOnCard(fake.printer, name, large, watch, fake.door)).rejects.toThrow(
      'Cancelled',
    );
    expect([...fake.files.keys()]).toEqual([]);
  });

  it('keeps the file from before when the card is full', async () => {
    const save = () => saveOnCard(fake.printer, name, bytes, {}, fake.door);
    fake.files.set(`/${name}`, Buffer.from('from last time'));
    fake.refuses = '452 Not enough space';
    await expect(save()).rejects.toThrow(/“a1”: .*Not enough space/);
    fake.refuses = '';
    fake.keeps = 1000;
    await expect(save()).rejects.toThrow(/only 1000 of 400000 bytes arrived/);
    expect([...fake.files]).toEqual([[`/${name}`, Buffer.from('from last time')]]);
  });

  it('knows a wrong access code', async () => {
    const wrong = { ...fake.printer, access_code: 'old' };
    await expect(saveOnCard(wrong, name, bytes, {}, fake.door)).rejects.toThrow(
      /refuses the access code/,
    );
  });
});
