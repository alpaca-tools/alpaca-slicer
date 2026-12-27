/**
 * On Windows, with another user of the computer who really tries. CI has made one, and says who it is in
 * OTHER_USER and OTHER_PASSWORD.
 */
import { execFile, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo, Server, Socket } from 'node:net';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/server.ts';
import { isOwn } from '../src/whose.ts';
import { ASKS } from '../src/windows.ts';
import { testDoors } from './doors.ts';

const run = promisify(execFile);
const there = process.platform === 'win32' && !!process.env.OTHER_USER;

/** Hands an open connection to a second process and ends, like someone who hides where it is from. */
const HAND_OVER = `
import socket, subprocess, sys, time
port, taken = int(sys.argv[1]), len(sys.argv) > 2
if taken:
    s = socket.fromshare(bytes.fromhex(sys.stdin.readline().strip()))
    print("ok", flush=True)
    time.sleep(20)
else:
    s = socket.create_connection(("127.0.0.1", port))
    c = subprocess.Popen([sys.executable, "-c", sys.orig_argv[2], str(port), "x"], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    c.stdin.write(s.share(c.pid).hex().encode() + b"\\n")
    c.stdin.flush()
    c.stdout.readline()
`;

const { PSModulePath: _, ...env } = process.env;
const powershell = async (script: string) =>
  (await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { env }))
    .stdout;

it.runIf(process.platform === 'win32')(
  'believes no process that is younger than the connection, for it only has the number',
  { timeout: 60_000 },
  async () => {
    const said = await powershell(`
      $ErrorActionPreference = 'Stop'
      Add-Type -TypeDefinition '${ASKS}'
      $isMine = [Whose].GetMethod('IsMine', [Reflection.BindingFlags]'NonPublic, Static')
      $start = (Get-Process -Id $PID).StartTime.ToFileTimeUtc()
      foreach ($opened in ($start - 1), $start, ($start + 1)) { $isMine.Invoke($null, @([int]$PID, [long]$opened)) }`);
    expect(said.trim().split(/\s+/)).toEqual(['False', 'True', 'True']);
  },
);

describe.runIf(there)('other users of Windows', () => {
  let folder: string;
  let server: Server | undefined;
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'alpaca-users-'));
  });
  afterEach(() => {
    server?.close();
    rmSync(folder, { recursive: true, force: true });
  });
  const listening = async (it: Server) => {
    server = it;
    await new Promise<void>((resolve) => it.listen(0, '127.0.0.1', resolve));
    return (it.address() as AddressInfo).port;
  };

  it('get nothing, while the one who runs the server does', { timeout: 60_000 }, async () => {
    const world = {
      dist: null,
      studio: null,
      printers: () => [],
      status: async () => ({ state: 'ready' as const, spools: [] }),
      save: async () => ({ replaced: false }),
      start: async () => {},
    };
    const port = await listening(createApp(world, testDoors()));
    const address = `http://127.0.0.1:${port}/api/agent/hello/a-question`;
    const curl = join(process.env.SystemRoot!, 'System32/curl.exe');
    const args = ['-s', '-w', ' %{http_code}', address];
    expect((await run(curl, args)).stdout).toMatch(/proof.* 200$/);

    const said = join(folder, 'said.txt');
    await powershell(`
      $ErrorActionPreference = 'Stop'
      $password = ConvertTo-SecureString $env:OTHER_PASSWORD -AsPlainText -Force
      $who = New-Object Management.Automation.PSCredential $env:OTHER_USER, $password
      Start-Process '${curl}' -ArgumentList '-s -w " %{http_code}" ${address}' -Credential $who -WorkingDirectory C:\\ -RedirectStandardOutput '${said}' -Wait`);
    const theirs = readFileSync(said, 'utf8');
    expect(theirs).toMatch(/only works for the user who has started it.* 403$/);
    expect(theirs).not.toContain('proof');
  });

  it('can’t hide behind a process that is gone', { timeout: 60_000 }, async () => {
    const plain = createServer({ allowHalfOpen: true });
    const port = await listening(plain);
    const came = new Promise<Socket>((resolve) => plain.once('connection', resolve));
    const first = spawn('python', ['-c', HAND_OVER, String(port)], { stdio: 'ignore' });
    const gone = new Promise((resolve) => first.once('exit', resolve));
    const socket = await came;
    socket.on('error', () => {});
    await gone;
    // Somebody still has it, but nobody can say who.
    expect(socket.readableEnded).toBe(false);
    expect(await isOwn(socket)).toBe(false);
    socket.destroy();
  });
});
