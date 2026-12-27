/**
 * Whose program is at the other end of a connection. Every user of a computer reaches its ports, and
 * any program can claim to be a browser or the website, so only the system can tell.
 */
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import type { Socket } from 'node:net';
import { endianness, release } from 'node:os';
import { Refusal } from './refusal.ts';
import { onWindows, prepare } from './windows.ts';

export interface Ends {
  /** The program that asks. */
  from: { address: string; port: number };
  /** This server. */
  to: { address: string; port: number };
}

/** As Linux writes it: each four bytes as one number, in the order of the processor. */
function hexOf({ address, port }: Ends['from'], six: boolean): string {
  const four = Buffer.from(address.split('.').map(Number));
  if (endianness() === 'LE') four.reverse();
  // An address of the old kind that a program uses in the new way.
  const before = `${'0'.repeat(16)}${endianness() === 'LE' ? 'FFFF0000' : '0000FFFF'}`;
  const ip = `${six ? before : ''}${four.toString('hex')}`;
  return `${ip}:${port.toString(16).padStart(4, '0')}`.toUpperCase();
}

/** Whose connection it is in one of the tables of Linux. Null if it isn't in there. */
export function userIn(table: string, { from, to }: Ends, six = false): number | null {
  for (const line of table.split('\n')) {
    const [, local, remote, state, , , , user] = line.trim().split(/\s+/);
    // Only an open one: once a program has left its connection, Linux says that it is root's.
    if (state === '01' && local === hexOf(from, six) && remote === hexOf(to, six))
      return Number(user);
  }
  return null;
}

async function onLinux(ends: Ends, user: number): Promise<boolean> {
  const table = (name: string) => readFile(`/proc/net/${name}`, 'utf8');
  const owner =
    userIn(await table('tcp'), ends) ?? userIn(await table('tcp6').catch(() => ''), ends, true);
  return owner === user;
}

/** Lists only what belongs to the user. */
const onMac = ({ from, to }: Ends, user: number) =>
  new Promise<boolean>((resolve, reject) => {
    const which = `-iTCP@${from.address}:${from.port}`;
    execFile(
      '/usr/sbin/lsof',
      ['-nPw', '-a', '-u', String(user), which, '-sTCP:ESTABLISHED', '-Fn'],
      { timeout: 20_000 },
      (e, out) => {
        const line = `n${from.address}:${from.port}->${to.address}:${to.port}`;
        if (out.split('\n').includes(line)) resolve(true);
        // It ends with 1 when there is none.
        else if (!e || e.code === 1) resolve(false);
        else reject(e);
      },
    );
  });

/** Null where there is no way to tell: when a browser on Windows asks a server in WSL. */
export function wayToTell(system: string = process.platform, version = release()) {
  if (system === 'win32') return onWindows;
  if (system === 'darwin') return onMac;
  if (system === 'linux' && !/microsoft/i.test(version)) return onLinux;
  return null;
}

/** Whether the program at the other end is this user's. True where nobody can tell. */
export async function isOwn(
  { remoteAddress, remotePort, localAddress, localPort }: Socket,
  // Windows has no such numbers. There it is always about the user who runs this.
  user = process.getuid?.() ?? -1,
): Promise<boolean> {
  const tell = wayToTell();
  if (!tell) return true;
  // It has gone.
  if (!remoteAddress || !remotePort || !localAddress || !localPort) return false;
  const ends = {
    from: { address: remoteAddress, port: remotePort },
    to: { address: localAddress, port: localPort },
  };
  return tell(ends, user).catch((e: Error) => {
    throw new Refusal(500, `This server can’t find out who is asking: ${e.message}`);
  });
}

/** Where finding out needs something that takes a while to start, it starts now. */
export function getReady() {
  if (process.platform === 'win32') prepare();
}
