import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  findBrowser,
  flagsFor,
  openUnseen,
  screenOf,
  snapOf,
  withoutWindow,
} from '../src/browser.ts';

const dir = mkdtempSync(join(tmpdir(), 'alpaca-browsers-'));
afterAll(() => rmSync(dir, { recursive: true }));

describe('without a window', () => {
  it('is what someone wants, or what a computer without a screen needs', () => {
    expect(withoutWindow([], {}, 'darwin')).toBe(false);
    expect(withoutWindow(['--headless'], { ALPACA_HEADLESS: '0' }, 'darwin')).toBe(true);
    for (const yes of ['1', 'true', ' True '])
      expect(withoutWindow([], { ALPACA_HEADLESS: yes }, 'win32'), yes).toBe(true);
    expect(withoutWindow([], {}, 'linux', () => [])).toBe(true);
    expect(withoutWindow([], { DISPLAY: ':0' }, 'linux')).toBe(false);
    expect(withoutWindow([], { WAYLAND_DISPLAY: 'wayland-0' }, 'linux')).toBe(false);
    for (const no of ['0', 'false'])
      expect(withoutWindow([], { ALPACA_HEADLESS: no }, 'linux'), no).toBe(false);
    // What Claude puts there when its user hasn't decided.
    expect(withoutWindow([], { ALPACA_HEADLESS: `$${'{user_config.headless}'}` }, 'darwin')).toBe(
      false,
    );
  });

  it('finds a screen that nobody told it about', () => {
    const x = (folder: string) => (folder === '/tmp/.X11-unix' ? ['X1'] : []);
    expect(withoutWindow([], {}, 'linux', x)).toBe(false);
    expect(screenOf({ XDG_RUNTIME_DIR: '/run/me' }, 'linux', x)).toEqual({
      XDG_RUNTIME_DIR: '/run/me',
      DISPLAY: ':1',
    });
    const wayland = (folder: string) =>
      folder === '/run/me' ? ['bus', 'wayland-0.lock', 'wayland-0'] : [];
    expect(screenOf({ XDG_RUNTIME_DIR: '/run/me' }, 'linux', wayland)).toEqual({
      XDG_RUNTIME_DIR: '/run/me',
      WAYLAND_DISPLAY: 'wayland-0',
    });
    expect(screenOf({}, 'linux', () => [])).toBeNull();
    // What is known already stays as it is.
    expect(screenOf({ DISPLAY: ':0' }, 'linux', x)).toEqual({});
    expect(screenOf({}, 'darwin', () => [])).toEqual({});
  });

  it('uses a browser that is there', () => {
    const only = (path: string) => (p: string) => p === path;
    const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    const mine = '/Users/me/Applications/Chromium.app/Contents/MacOS/Chromium';
    expect(findBrowser({}, 'darwin', '/Users/me', () => true)).toBe(chrome);
    expect(findBrowser({}, 'darwin', '/Users/me', only(mine))).toBe(mine);
    const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
    const env = { 'ProgramFiles(x86)': 'C:\\Program Files (x86)' };
    expect(findBrowser(env, 'win32', 'C:\\me', only(edge))).toBe(edge);
    // Some programs don't pass on where Windows keeps them.
    expect(findBrowser({}, 'win32', 'C:\\me', only(edge))).toBe(edge);
    const path = { PATH: '/usr/local/bin:relative:/usr/bin' };
    expect(findBrowser(path, 'linux', '/root', only('/usr/bin/chromium'))).toBe(
      '/usr/bin/chromium',
    );
    expect(() => findBrowser(path, 'linux', '/root', () => false)).toThrow(/ALPACA_BROWSER/);
    const wanted = { ALPACA_BROWSER: '/opt/chrome' };
    expect(findBrowser(wanted, 'linux', '/root', () => true)).toBe('/opt/chrome');
    expect(() => findBrowser(wanted, 'linux', '/root', () => false)).toThrow(/\/opt\/chrome/);
    // The app counts for the program in it.
    const canary = '/Applications/Google Chrome Canary.app';
    const inside = `${canary}/Contents/MacOS/Google Chrome Canary`;
    for (const app of [canary, `${canary}/`, inside])
      expect(findBrowser({ ALPACA_BROWSER: app }, 'darwin', '/', only(inside)), app).toBe(inside);
  });

  it('gives up the sandbox only where a browser wouldn’t start with it', () => {
    expect(flagsFor('/p', 'linux', true)).toContain('--no-sandbox');
    expect(flagsFor('/p', 'linux', false)).not.toContain('--no-sandbox');
    expect(flagsFor('/p', 'darwin', true)).not.toContain('--no-sandbox');
    expect(flagsFor('/p', 'darwin', false)).toContain('--user-data-dir=/p');
  });
});

// A script takes the place of the browser, which Windows can't start like that.
describe.skipIf(process.platform === 'win32')('a browser', () => {
  const script = (name: string, text: string) => {
    const file = join(dir, name);
    writeFileSync(file, `#!${process.execPath}\n${text}`);
    chmodSync(file, 0o700);
    return file;
  };
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  it('ends when it is told to, and leaves nothing behind', async () => {
    const note = join(dir, 'started');
    const program = script(
      'stays',
      `require('node:fs').writeFileSync(${JSON.stringify(note)}, JSON.stringify([process.pid, ...process.argv.slice(2)])); setInterval(() => {}, 1000);`,
    );
    const running = await openUnseen('http://127.0.0.1:1/', program);
    const [pid, ...args] = await vi.waitFor(() => JSON.parse(readFileSync(note, 'utf8')), 10_000);
    expect(args.at(-1)).toBe('http://127.0.0.1:1/');
    const profile = args.find((a: string) => a.startsWith('--user-data-dir=')).split('=')[1];
    expect(existsSync(profile)).toBe(true);
    expect(alive(pid)).toBe(true);
    running.close();
    await running.ended;
    expect(alive(pid)).toBe(false);
    expect(existsSync(profile)).toBe(false);
  });

  it('leaves nothing behind when a helper of it writes on for a while', async () => {
    const note = join(dir, 'helped');
    const helper = `
      const { writeFileSync } = require('node:fs');
      const [profile, until] = [process.argv[1], Date.now() + 5000];
      let n = 0;
      setInterval(() => {
        try { writeFileSync(profile + '/' + n++, ''); } catch {}
        if (Date.now() > until) process.exit();
      }, 1);`;
    const program = script(
      'helped-browser',
      `const profile = process.argv.find((a) => a.startsWith('--user-data-dir=')).split('=')[1];
      const how = { detached: true, stdio: 'ignore' };
      require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(helper)}, profile], how).unref();
      const { existsSync, writeFileSync } = require('node:fs');
      writeFileSync(${JSON.stringify(note)}, profile);
      // It ends once the helper is at work.
      setInterval(() => existsSync(profile + '/9') && process.exit(), 10);`,
    );
    await (await openUnseen('x', program)).ended;
    const profile = readFileSync(note, 'utf8');
    expect(profile).toContain('alpaca-browser-');
    await vi.waitFor(() => expect(existsSync(profile)).toBe(false), 20_000);
  });

  it('takes the profile away again when a helper of it makes it anew', async () => {
    const [ready, anew] = [join(dir, 'ready'), join(dir, 'anew')];
    const helper = `
      const { existsSync, mkdirSync, writeFileSync } = require('node:fs');
      const profile = process.argv[1];
      writeFileSync(${JSON.stringify(ready)}, '');
      const look = setInterval(() => {
        if (existsSync(profile)) return;
        clearInterval(look);
        // By then, nobody waits for the browser any more.
        setTimeout(() => {
          mkdirSync(profile + '/Default', { recursive: true });
          writeFileSync(${JSON.stringify(anew)}, profile);
        }, 1000);
      }, 10);
      setTimeout(() => process.exit(), 10_000);`;
    const program = script(
      'late-browser',
      `const profile = process.argv.find((a) => a.startsWith('--user-data-dir=')).split('=')[1];
      const how = { detached: true, stdio: 'ignore' };
      require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(helper)}, profile], how).unref();
      // It ends once the helper is at work.
      setInterval(() => require('node:fs').existsSync(${JSON.stringify(ready)}) && process.exit(), 10);`,
    );
    await (await openUnseen('x', program)).ended;
    const profile = await vi.waitFor(() => {
      const made = readFileSync(anew, 'utf8');
      expect(made).toContain('alpaca-browser-');
      return made;
    }, 10_000);
    await vi.waitFor(() => expect(existsSync(profile)).toBe(false), 10_000);
  });

  it('takes away what others have left, but not what is in use', async () => {
    const before = process.env.TMPDIR;
    const tmp = join(dir, 'tmp');
    const left = { gone: 999_999_999, used: process.pid };
    for (const [name, pid] of Object.entries(left)) {
      mkdirSync(join(tmp, `alpaca-browser-${name}`), { recursive: true });
      writeFileSync(join(tmp, `alpaca-browser-${name}`, 'alpaca-owner'), String(pid));
    }
    mkdirSync(join(tmp, 'something-else'));
    // Without an owner: one that has just been made, and one that came back long ago.
    for (const name of ['new', 'old']) mkdirSync(join(tmp, `alpaca-browser-${name}`));
    const longAgo = new Date(Date.now() - 2 * 3_600_000);
    utimesSync(join(tmp, 'alpaca-browser-old'), longAgo, longAgo);
    process.env.TMPDIR = tmp;
    try {
      await (await openUnseen('x', script('ends', ''))).ended;
    } finally {
      process.env.TMPDIR = before;
      if (before === undefined) delete process.env.TMPDIR;
    }
    expect(existsSync(join(tmp, 'alpaca-browser-gone'))).toBe(false);
    expect(existsSync(join(tmp, 'alpaca-browser-used'))).toBe(true);
    expect(existsSync(join(tmp, 'alpaca-browser-old'))).toBe(false);
    expect(existsSync(join(tmp, 'alpaca-browser-new'))).toBe(true);
    expect(existsSync(join(tmp, 'something-else'))).toBe(true);
  });

  it('is known when it comes from Ubuntu’s store', () => {
    const wrapper = join(dir, 'chromium-browser');
    writeFileSync(wrapper, '#!/bin/sh\nexec /snap/bin/chromium "$@"\n');
    expect(snapOf(wrapper)).toBe('chromium');
    expect(snapOf(script('plain', ''))).toBeNull();
    expect(snapOf(join(dir, 'none'))).toBeNull();
  });

  it('says why it has ended', async () => {
    const program = script(
      'fails',
      `console.error('first'); console.error('No display.'); process.exit(3);`,
    );
    expect(await (await openUnseen('x', program)).ended).toBe('No display.');
    const quiet = script('quiet', 'process.exit(7);');
    expect(await (await openUnseen('x', quiet)).ended).toBe('It ended with 7.');
    // By a signal, the shell has something to say as well.
    const crash = `console.error('[1:FATAL:zygote] No sandbox!\\n#0 0x1'); process.kill(process.pid, 'SIGABRT'); setTimeout(() => {}, 5000);`;
    expect(await (await openUnseen('x', script('crash', crash))).ended).toBe(
      '[1:FATAL:zygote] No sandbox!',
    );
    expect(await (await openUnseen('x', join(dir, 'none'))).ended).toMatch(
      /ENOENT|No such file|not found/,
    );
  });
});
