import { spawn } from 'node:child_process';
import { createServer, type Server, type Socket } from 'node:net';
import { endianness } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { type Ends, isOwn, userIn, wayToTell } from '../src/whose.ts';

const ends: Ends = {
  from: { address: '127.0.0.1', port: 0xbe0a },
  to: { address: '127.0.0.1', port: 0x14b0 },
};
const row = (from: string, to: string, state = '01', user = 1000) =>
  `   0: ${from} ${to} ${state} 00000000:00000000 00:00000000 00000000  ${user}        0 4711 1 0 20 4 30 10 -1`;
const table = (...rows: string[]) =>
  ['  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid', ...rows]
    .join('\n')
    .concat('\n');

describe.runIf(endianness() === 'LE')('what Linux writes about connections', () => {
  const [page, server] = ['0100007F:BE0A', '0100007F:14B0'];

  it('says whose the other end is, and not whose this one is', () => {
    const both = table(row(server, page, '01', 1000), row(page, server, '01', 1001));
    expect(userIn(both, ends)).toBe(1001);
    expect(userIn(table(row(server, page)), ends)).toBeNull();
    expect(userIn('', ends)).toBeNull();
  });

  it('tells apart who uses the same port of another address', () => {
    const other = row('0200007F:BE0A', server, '01', 1001);
    expect(userIn(table(other, row(page, server)), ends)).toBe(1000);
    expect(userIn(table(other), ends)).toBeNull();
  });

  it('believes nothing about a connection that its program has left', () => {
    for (const state of ['04', '05', '06', '08'])
      expect(userIn(table(row(page, server, state, 0)), ends), state).toBeNull();
  });

  it('knows an old address that is used in the new way', () => {
    const six = (end: string) => `0000000000000000FFFF0000${end}`;
    expect(userIn(table(row(six(page), six(server))), ends, true)).toBe(1000);
  });
});

it('knows where nobody can tell', () => {
  expect(wayToTell('linux', '6.6.87.2-microsoft-standard-WSL2')).toBeNull();
  expect(wayToTell('linux', '6.8.0-51-generic')).not.toBeNull();
  expect(wayToTell('darwin', '27.3.0')).not.toBeNull();
  expect(wayToTell('win32', '10.0.26100')).not.toBeNull();
});

describe.runIf(wayToTell())('a connection to this computer', () => {
  let server: Server;
  afterEach(() => server.close());

  /** Another program connects. */
  async function connection(): Promise<{ socket: Socket; leave(): Promise<void> }> {
    server = createServer({ allowHalfOpen: true });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    const code = `require('net').connect(${port}, '127.0.0.1').on('error', () => {})`;
    const came = new Promise<Socket>((resolve) => server.once('connection', resolve));
    const child = spawn(process.execPath, ['-e', code], { stdio: 'ignore' });
    const socket = await came;
    socket.on('error', () => {});
    const leave = async () => {
      const gone = new Promise((resolve) => child.once('exit', resolve));
      child.kill();
      await gone;
    };
    return { socket, leave };
  }

  it('is the user’s, and nobody else’s', async () => {
    const { socket, leave } = await connection();
    expect(await isOwn(socket)).toBe(true);
    // Windows has no numbers for users. There a real one tries it, in windows.test.ts.
    if (process.getuid) expect(await isOwn(socket, process.getuid() + 1)).toBe(false);
    await leave();
    socket.destroy();
  });

  it('is nobody’s once its program has left it, not even root’s', async () => {
    const { socket, leave } = await connection();
    await leave();
    expect(await isOwn(socket)).toBe(false);
    expect(await isOwn(socket, 0)).toBe(false);
    socket.destroy();
  });
});
