/** Stands in for a printer: its MQTT broker and its FTP server, both over TLS, with a certificate. */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo, Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type TLSSocket } from 'node:tls';
import mqtt from 'mqtt-packet';
import type { Printer } from '../src/printers.ts';

const SERIAL = '01TESTSERIAL';
const CODE = 'goodcode';

/** A root certificate and one that it signed, like Bambu Lab's. */
function certificates() {
  const dir = mkdtempSync(join(tmpdir(), 'alpaca-test-'));
  const at = (name: string) => join(dir, name);
  const openssl = (...args: string[]) => execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' });
  writeFileSync(
    at('ca.cnf'),
    '[v3]\nbasicConstraints=critical,CA:TRUE\n[req]\ndistinguished_name=dn\n[dn]\n',
  );
  const key = ['-newkey', 'rsa:2048', '-nodes', '-config', at('ca.cnf')];
  openssl(
    'req',
    '-x509',
    ...key,
    '-extensions',
    'v3',
    '-subj',
    '/CN=Test CA',
    '-days',
    '2',
    '-keyout',
    at('ca.key'),
    '-out',
    at('ca.pem'),
  );
  openssl('req', ...key, '-subj', `/CN=${SERIAL}`, '-keyout', at('own.key'), '-out', at('own.csr'));
  openssl(
    'x509',
    '-req',
    '-in',
    at('own.csr'),
    '-CA',
    at('ca.pem'),
    '-CAkey',
    at('ca.key'),
    '-CAcreateserial',
    '-days',
    '2',
    '-out',
    at('own.pem'),
  );
  const read = (name: string) => readFileSync(at(name), 'utf8');
  const all = { ca: read('ca.pem'), key: read('own.key'), cert: read('own.pem') };
  rmSync(dir, { recursive: true });
  return all;
}

const listen = (server: Server) =>
  new Promise<number>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });

type Message = Record<string, any>;

export async function fakePrinter() {
  const { ca, key, cert } = certificates();
  const sockets = new Set<TLSSocket>();
  const secure = (talk: (socket: TLSSocket) => void) =>
    createServer({ key, cert }, (socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket)).on('error', () => {});
      talk(socket);
    }).on('tlsClientError', () => {});

  const files = new Map<string, Buffer>();
  const asked: Message[] = [];
  const it = {
    files,
    asked,
    /** What it says to a request; nothing means that it stays silent. */
    answer: (_request: Message): Message[] => [],
    /** Reads what is sent to it only so far, then waits. */
    stopsAfter: Number.POSITIVE_INFINITY,
    /** What it says went wrong when a file has arrived. */
    refuses: '',
    /** Without a word, it keeps only so much of a file. */
    keeps: Number.POSITIVE_INFINITY,
  };

  const broker = secure((socket) => {
    const parser = mqtt.parser();
    const send = (packet: mqtt.Packet) => socket.write(mqtt.generate(packet));
    parser.on('packet', (p) => {
      if (p.cmd === 'connect') {
        const ok = p.username === 'bblp' && String(p.password) === CODE;
        send({ cmd: 'connack', returnCode: ok ? 0 : 5, sessionPresent: false });
      } else if (p.cmd === 'subscribe')
        send({ cmd: 'suback', messageId: p.messageId!, granted: [0] });
      else if (p.cmd === 'publish') {
        const request = JSON.parse(p.payload.toString());
        asked.push(request);
        for (const message of it.answer(request))
          send({
            cmd: 'publish',
            topic: `device/${SERIAL}/report`,
            payload: JSON.stringify(message),
            qos: 0,
            dup: false,
            retain: false,
          });
      }
    });
    socket.on('data', (data: Buffer) => parser.parse(data));
  });

  const ftp = secure((socket) => {
    const say = (line: string) => socket.write(`${line}\r\n`);
    let data: Promise<TLSSocket> | null = null;
    let from = '';
    const open = async () => {
      let port = 0;
      data = new Promise((resolve) => {
        const server = secure((s) => {
          server.close();
          resolve(s);
        });
        listen(server).then((n) => {
          port = n;
          say(`229 Go on (|||${port}|)`);
        });
      });
    };
    const commands: Record<string, (rest: string) => unknown> = {
      USER: () => say('331 And the password?'),
      PASS: (code) => say(code === CODE ? '230 Hello' : '530 Login incorrect.'),
      FEAT: () => say('211-Features\r\n SIZE\r\n211 End'),
      EPSV: open,
      SIZE: (path) => say(files.has(path) ? `213 ${files.get(path)!.length}` : '550 No such file'),
      DELE: (path) => say(files.delete(path) ? '250 Gone' : '550 No such file'),
      RNFR: (path) => {
        from = path;
        say(files.has(path) ? '350 And to?' : '550 No such file');
      },
      RNTO: (path) => {
        files.set(path, files.get(from)!);
        files.delete(from);
        say('250 Done');
      },
      STOR: async (path) => {
        say('150 Go on');
        const s = await data!;
        const pieces: Buffer[] = [];
        files.set(path, Buffer.alloc(0));
        s.on('data', (piece: Buffer) => {
          pieces.push(piece);
          files.set(path, Buffer.concat(pieces));
          if (files.get(path)!.length > it.stopsAfter) s.pause();
        });
        s.on('end', () => {
          files.set(path, files.get(path)!.subarray(0, it.keeps));
          say(it.refuses || '226 Got it');
        });
      },
    };
    say('220 Hello');
    let rest = '';
    socket.on('data', (piece: Buffer) => {
      const lines = (rest + piece).split('\r\n');
      rest = lines.pop()!;
      for (const line of lines) {
        const [name, ...words] = line.split(' ');
        const run = commands[name.toUpperCase()];
        if (run) run(words.join(' '));
        else say('200 Fine');
      }
    });
  });

  const [mqttPort, ftpPort] = await Promise.all([listen(broker), listen(ftp)]);
  const printer: Printer = {
    name: 'a1',
    host: '127.0.0.1',
    serial: SERIAL,
    access_code: CODE,
    model: 'Bambu Lab A1',
  };
  return Object.assign(it, {
    printer,
    way: { port: mqttPort, ca, timeout: 1500 },
    door: { port: ftpPort, ca, timeout: 1500 },
    close() {
      for (const s of sockets) s.destroy();
      broker.close();
      ftp.close();
    },
  });
}
