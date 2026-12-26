/**
 * Asks a printer for its state and gives it a job, over MQTT with TLS. Every call connects, does
 * one exchange and leaves, so nothing stays open.
 */
import mqtt, { type IClientOptions } from 'mqtt';
import { onlyThisPrinter, type Printer } from './printers.ts';
import type { Report } from './status.ts';
import type { Start } from './types.ts';

type Message = Record<string, Record<string, unknown> | undefined>;
type Done<T> = (error: Error | null, value?: T) => void;

export interface Way {
  port: number;
  ca?: string;
  timeout: number;
}
const USUAL: Way = { port: 8883, timeout: 8000 };

/** What went wrong, in words that say what to do. */
export function reason(e: unknown, p: Printer): Error {
  const { code, message = String(e) } = e as { code?: string | number; message?: string };
  // MQTT's 4 and 5, FTP's 530
  if (code === 4 || code === 5 || code === 530)
    return new Error(
      `“${p.name}” refuses the access code. It is on the printer’s display under network settings, and changes when LAN mode is switched.`,
    );
  if (/another device/i.test(message) || /CERT|ISSUER|SIGNATURE/.test(String(code)))
    return new Error(
      `The device at ${p.host} can’t show that it is “${p.name}”, so nothing was sent to it. Has the printer’s address changed?`,
    );
  if (
    /^(ECONNREFUSED|EHOSTUNREACH|EHOSTDOWN|ENETUNREACH|ENOTFOUND|ETIMEDOUT)$/.test(String(code)) ||
    /timeout|timed out|no answer/i.test(message)
  )
    return new Error(`“${p.name}” doesn’t answer at ${p.host}. Is it switched on?`);
  return new Error(`“${p.name}”: ${message}`);
}

/** Connects, listens and sends, until a message or the end of the time brings it to a close. */
function exchange<T>(
  p: Printer,
  way: Partial<Way>,
  request: object,
  onMessage: (m: Message, done: Done<T>) => void,
  onTimeout: (done: Done<T>) => void,
): Promise<T> {
  const { port, ca, timeout } = { ...USUAL, ...way };
  return new Promise<T>((resolve, reject) => {
    let connected = false;
    let over = false;
    const client = mqtt.connect({
      protocol: 'mqtts',
      host: p.host,
      port,
      username: 'bblp',
      password: p.access_code,
      reconnectPeriod: 0,
      connectTimeout: Math.min(4000, timeout),
      ...onlyThisPrinter(p, ca),
    } as IClientOptions);
    const done: Done<T> = (error, value) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      client.end(true);
      if (error) reject(reason(error, p));
      else resolve(value as T);
    };
    const timer = setTimeout(
      () => (connected ? onTimeout(done) : done(new Error('no answer'))),
      timeout,
    );
    client.on('connect', () => {
      connected = true;
      client.subscribe(`device/${p.serial}/report`, (error) => {
        if (error) return done(error);
        client.publish(`device/${p.serial}/request`, JSON.stringify(request));
      });
    });
    client.on('message', (_topic, payload) => {
      let message: unknown;
      try {
        message = JSON.parse(payload.toString());
      } catch {
        return;
      }
      if (message && typeof message === 'object') onMessage(message as Message, done);
    });
    client.on('error', (e) => done(e));
    client.on('close', () => done(new Error('no answer')));
  });
}

/**
 * One full report. Between those, the A1 and P1 series send only what has changed, so the pieces
 * are put together until a full one comes.
 */
export function fetchReport(p: Printer, way: Partial<Way> = {}): Promise<Report> {
  const report: Report = {};
  return exchange<Report>(
    p,
    way,
    { pushing: { sequence_id: '0', command: 'pushall', version: 1, push_target: 1 } },
    ({ print }, done) => {
      if (!print || typeof print !== 'object') return;
      Object.assign(report, print);
      if (typeof print.gcode_state === 'string' && Object.keys(print).length > 20)
        done(null, report);
    },
    (done) => (report.gcode_state ? done(null, report) : done(new Error('no answer'))),
  );
}

let sequence = Date.now() % 1_000_000_000;

/**
 * Starts a file that is on the SD card. Only a printer in LAN mode with Developer Mode takes this;
 * others want commands signed by Bambu Lab's own programs.
 */
export function startPrint(p: Printer, s: Start, way: Partial<Way> = {}): Promise<void> {
  const id = String(++sequence);
  const command = 'project_file';
  return exchange<void>(
    p,
    way,
    {
      print: {
        sequence_id: id,
        command,
        // The app puts one plate into a file.
        param: 'Metadata/plate_1.gcode',
        project_id: '0',
        profile_id: '0',
        task_id: '0',
        subtask_id: '0',
        subtask_name: s.file.replace(/\.gcode\.3mf$/i, ''),
        file: s.file,
        url: `file:///sdcard/${s.file}`,
        md5: '',
        timelapse: s.timelapse,
        bed_type: 'auto',
        bed_levelling: s.levelling,
        flow_cali: false,
        vibration_cali: true,
        layer_inspect: true,
        use_ams: s.slots.some((n) => n >= 0 && n < 254),
        ams_mapping: s.slots,
      },
    },
    ({ print }, done) => {
      if (print?.command !== command || String(print.sequence_id) !== id) return;
      const result = String(print.result ?? 'success').toLowerCase();
      if (result === 'success' || result === 'ok') done(null);
      else done(new Error(`it didn’t take the job (${print.reason || result})`));
    },
    (done) =>
      done(
        new Error(
          'it was asked to print but didn’t confirm. Look at its display before trying again',
        ),
      ),
  );
}
