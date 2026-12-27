/**
 * Whose a connection is, on Windows. No program there says it, only the system does, so a PowerShell in
 * the background asks it. Getting that ready takes a second or two, an answer next to nothing.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import type { Socket } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Ends } from './whose.ts';

/**
 * Windows keeps the number of the process that has opened a connection, also when that one has long
 * ended and another holds it. Such a number gets used again, so somebody could wait until it is one of
 * the user's. That is why the process must have started before the connection, and still be there. All
 * about it comes from one handle, so it can't become another process in between.
 *
 * It answers each line with one of its own. No single quotes, because PowerShell gets it in some.
 */
export const ASKS = `
using System;
using System.Net;
using System.Runtime.InteropServices;
using System.Security.Principal;
public static class Whose {
  [DllImport("iphlpapi.dll")]
  static extern int GetExtendedTcpTable(IntPtr table, ref int size, bool sorted, int family, int kind, int zero);
  [DllImport("kernel32.dll")]
  static extern IntPtr OpenProcess(int access, bool inherit, int id);
  [DllImport("kernel32.dll")]
  static extern bool GetProcessTimes(IntPtr process, out long start, out long end, out long kernel, out long user);
  [DllImport("kernel32.dll")]
  static extern bool GetExitCodeProcess(IntPtr process, out int code);
  [DllImport("kernel32.dll")]
  static extern bool CloseHandle(IntPtr handle);
  [DllImport("advapi32.dll")]
  static extern bool OpenProcessToken(IntPtr process, int access, out IntPtr token);

  const int OPEN = 5, TOO_SMALL = 122, IPV4 = 2, WITH_TIMES = 8, HEAD = 8, ROW = 160;
  const int QUERY_LIMITED = 0x1000, TOKEN_QUERY = 8, RUNNING = 259;
  static readonly SecurityIdentifier me = WindowsIdentity.GetCurrent().User;

  static bool IsMine(int id, long opened) {
    IntPtr process = OpenProcess(QUERY_LIMITED, false, id), token = IntPtr.Zero;
    if (process == IntPtr.Zero) return false;
    try {
      long start, end, kernel, user;
      if (!GetProcessTimes(process, out start, out end, out kernel, out user) || start > opened) return false;
      int code;
      if (!GetExitCodeProcess(process, out code) || code != RUNNING) return false;
      if (!OpenProcessToken(process, TOKEN_QUERY, out token)) return false;
      using (WindowsIdentity owner = new WindowsIdentity(token)) return me.Equals(owner.User);
    } finally {
      if (token != IntPtr.Zero) CloseHandle(token);
      CloseHandle(process);
    }
  }

  static int Address(string text) { return BitConverter.ToInt32(IPAddress.Parse(text).GetAddressBytes(), 0); }
  static int Port(int raw) { return (raw & 255) << 8 | raw >> 8 & 255; }

  static bool Ask(string[] ends) {
    int from = Address(ends[0]), fromPort = int.Parse(ends[1]), to = Address(ends[2]), toPort = int.Parse(ends[3]);
    IntPtr table = IntPtr.Zero;
    int size = 0, error;
    try {
      while ((error = GetExtendedTcpTable(table, ref size, false, IPV4, WITH_TIMES, 0)) == TOO_SMALL) {
        Marshal.FreeHGlobal(table);
        table = IntPtr.Zero;
        size += 20 * ROW;
        table = Marshal.AllocHGlobal(size);
      }
      if (error != 0) throw new Exception("Windows says " + error);
      for (int i = Marshal.ReadInt32(table) - 1; i >= 0; i--) {
        IntPtr row = IntPtr.Add(table, HEAD + i * ROW);
        if (Marshal.ReadInt32(row) == OPEN
          && Marshal.ReadInt32(row, 4) == from && Port(Marshal.ReadInt32(row, 8)) == fromPort
          && Marshal.ReadInt32(row, 12) == to && Port(Marshal.ReadInt32(row, 16)) == toPort)
          return IsMine(Marshal.ReadInt32(row, 20), Marshal.ReadInt64(row, 24));
      }
      return false;
    } finally { Marshal.FreeHGlobal(table); }
  }

  public static void Run() {
    string line;
    while ((line = Console.In.ReadLine()) != null) {
      string answer;
      try { answer = Ask(line.Split()) ? "yes" : "no"; }
      catch (Exception e) { answer = "error " + e.Message; }
      Console.Out.WriteLine(answer);
      Console.Out.Flush();
    }
  }
}`;

/** The modules of a newer PowerShell, which may have started this program, don't work in the old one. */
export const surroundings = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(([name]) => name.toLowerCase() !== 'psmodulepath'),
  );

/** So long it waits for the next question before it leaves the user's memory. */
const REST_MS = 5 * 60_000;
const PATIENCE_MS = 20_000;

interface Question {
  yes(own: boolean): void;
  no(why: Error): void;
}

/** It answers in the order in which it was asked. */
class Helper {
  private open: Question[] = [];
  private child: ChildProcess;
  private timer: NodeJS.Timeout | undefined;
  private left: () => void;
  private said = '';

  constructor(left: () => void) {
    this.left = left;
    const folder = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0');
    const script = `$ErrorActionPreference = 'Stop'; Add-Type -TypeDefinition '${ASKS}'; [Whose]::Run()`;
    this.child = spawn(
      join(folder, 'powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { env: surroundings(), stdio: 'pipe', windowsHide: true },
    );
    const { stdin, stdout, stderr } = this.child;
    createInterface({ input: stdout! }).on('line', (line) => this.hear(line));
    stderr!.setEncoding('utf8').on('data', (text) => {
      this.said = (this.said + text).slice(0, 2000);
    });
    stdin!.on('error', () => {});
    this.child.on('error', (e) => this.end(e.message));
    this.child.on('close', () => {
      // Not in the answer: it may name folders of the user, and nobody knows yet who gets it.
      if (this.said) console.error(this.said.trim());
      this.end('PowerShell has ended, and this program’s log says why.');
    });
    // It ends with this program, which doesn't wait for it.
    this.child.unref();
    for (const pipe of [stdin, stdout, stderr]) (pipe as Socket).unref();
    this.wait();
  }

  private wait() {
    clearTimeout(this.timer);
    this.timer = setTimeout(
      () => this.end('PowerShell doesn’t answer.'),
      this.open.length ? PATIENCE_MS : REST_MS,
    ).unref();
  }

  private hear(line: string) {
    const question = this.open.shift();
    if (line === 'yes' || line === 'no') question?.yes(line === 'yes');
    else question?.no(new Error(line));
    this.wait();
  }

  private end(why: string) {
    clearTimeout(this.timer);
    this.left();
    this.child.kill();
    for (const { no } of this.open.splice(0)) no(new Error(why));
  }

  ask({ from, to }: Ends): Promise<boolean> {
    return new Promise((yes, no) => {
      this.open.push({ yes, no });
      if (this.open.length === 1) this.wait();
      this.child.stdin!.write(`${from.address} ${from.port} ${to.address} ${to.port}\n`);
    });
  }
}

let helper: Helper | null = null;

/** Before the first question, so that it doesn't have to wait. */
export function prepare(): Helper {
  if (helper) return helper;
  const fresh: Helper = new Helper(() => {
    if (helper === fresh) helper = null;
  });
  helper = fresh;
  return fresh;
}

export const onWindows = (ends: Ends): Promise<boolean> => prepare().ask(ends);
