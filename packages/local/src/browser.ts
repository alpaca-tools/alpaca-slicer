/**
 * Runs the slicer without a window. All the work happens in a page, so this starts a browser that is on
 * this computer anyway, where nobody sees it, and with a profile of its own that is gone afterwards.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, isAbsolute, join, posix, win32 } from 'node:path';

type Env = Record<string, string | undefined>;

/** The screens of this user in a folder. There may be one of the login, or one that is gone. */
const screensIn = (folder: string): string[] => {
  try {
    const open = readFileSync('/proc/net/unix', 'utf8').split('\n');
    return readdirSync(folder).filter((name) => {
      const path = posix.join(folder, name);
      return (
        [0, process.getuid?.()].includes(statSync(path).uid) &&
        open.some((line) => line.endsWith(` ${path}`))
      );
    });
  } catch {
    return [];
  }
};

/**
 * What a program has to know to open a window here, on top of what it knows anyway. Null when there is no
 * screen. Some programs start this one without telling it about theirs, so this looks for it itself.
 */
export function screenOf(
  env: Env = process.env,
  platform: NodeJS.Platform = process.platform,
  list = screensIn,
): Env | null {
  if (platform !== 'linux' || env.DISPLAY || env.WAYLAND_DISPLAY) return {};
  const own = env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid?.()}`;
  const wayland = list(own).find((name) => /^wayland-\d+$/.test(name));
  const x = list('/tmp/.X11-unix').find((name) => /^X\d+$/.test(name));
  if (!wayland && !x) return null;
  return {
    XDG_RUNTIME_DIR: own,
    ...(wayland ? { WAYLAND_DISPLAY: wayland } : {}),
    ...(x ? { DISPLAY: `:${x.slice(1)}` } : {}),
  };
}

/**
 * Whether to work without a window: when someone wants that, or when this computer has no screen. A plain
 * no counts as well.
 */
export function withoutWindow(
  args = process.argv.slice(2),
  env: Env = process.env,
  platform: NodeJS.Platform = process.platform,
  list = screensIn,
): boolean {
  if (args.includes('--headless')) return true;
  const wish = env.ALPACA_HEADLESS?.trim().toLowerCase();
  if (wish === '1' || wish === 'true') return true;
  if (wish === '0' || wish === 'false') return false;
  return !screenOf(env, platform, list);
}

const isFile = (path: string) => existsSync(path) && statSync(path).isFile();

/** Where browsers are that can do all that the page needs. They have the same insides. */
function places(env: Env, platform: NodeJS.Platform, home: string): string[] {
  if (platform === 'darwin')
    return ['/Applications', posix.join(home, 'Applications')].flatMap((folder) =>
      ['Google Chrome', 'Chromium', 'Microsoft Edge', 'Brave Browser'].map((name) =>
        posix.join(folder, `${name}.app`, 'Contents', 'MacOS', name),
      ),
    );
  // Not every program passes these on.
  const drive = env.SystemDrive ?? env.SYSTEMDRIVE ?? 'C:';
  if (platform === 'win32')
    return [
      env.ProgramFiles ?? `${drive}\\Program Files`,
      env['ProgramFiles(x86)'] ?? `${drive}\\Program Files (x86)`,
      env.LOCALAPPDATA,
    ]
      .filter((folder) => folder !== undefined)
      .flatMap((folder) =>
        [
          ['Google', 'Chrome', 'Application', 'chrome.exe'],
          ['Chromium', 'Application', 'chrome.exe'],
          ['Microsoft', 'Edge', 'Application', 'msedge.exe'],
          ['BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'],
        ].map((path) => win32.join(folder, ...path)),
      );
  const names = [
    'google-chrome-stable',
    'google-chrome',
    'chromium',
    'chromium-browser',
    'microsoft-edge-stable',
    'microsoft-edge',
    'brave-browser',
  ];
  const folders = (env.PATH ?? '').split(posix.delimiter).filter(isAbsolute);
  return names.flatMap((name) => [...folders, '/snap/bin'].map((f) => posix.join(f, name)));
}

/** The browser to use. Fails with what the user can do about it. */
export function findBrowser(
  env: Env = process.env,
  platform: NodeJS.Platform = process.platform,
  home = homedir(),
  there = isFile,
): string {
  const wanted = env.ALPACA_BROWSER;
  if (wanted) {
    // On a Mac, people know the app and not the program inside of it.
    const app = platform === 'darwin' && /([^/]+)\.app\/?$/.exec(wanted)?.[1];
    const program = app ? posix.join(wanted, 'Contents', 'MacOS', app) : wanted;
    if (there(program)) return program;
    throw new Error(`ALPACA_BROWSER says ${wanted}, but there is no such program.`);
  }
  const found = places(env, platform, home).find(there);
  if (found) return found;
  throw new Error(
    'Without a window, the slicer needs Chrome, Chromium, Edge or Brave on this computer, and there is none. The user can install one, or say in ALPACA_BROWSER where it is.',
  );
}

/** What to start it with. */
export function flagsFor(
  profile: string,
  platform: NodeJS.Platform = process.platform,
  root = process.getuid?.() === 0,
): string[] {
  return [
    '--headless=new',
    `--user-data-dir=${profile}`,
    '--window-size=1280,800',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-sync',
    '--disable-background-networking',
    '--disable-component-update',
    '--mute-audio',
    // A page that nobody looks at is no reason to slow down.
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    // Pictures need WebGL, also where there is no graphics card.
    '--enable-unsafe-swiftshader',
    ...(platform === 'linux'
      ? [
          // In containers, the shared memory is too small for large models.
          '--disable-dev-shm-usage',
          // Without this it refuses to start as root, which is who runs things in containers.
          ...(root ? ['--no-sandbox'] : []),
        ]
      : []),
  ];
}

/**
 * Stands between this program and the browser. When this program ends, however that happens, its line to
 * the watcher breaks, and the watcher ends the browser and takes its profile away. It is a shell, because
 * inside of an app like Claude's there is no Node.js to start. Windows ends the browser by itself.
 * What the shell itself says about the end goes nowhere, for only the browser knows why.
 */
const WATCHER = `
profile=$1; shift
exec 3<&0 4>&2 2>/dev/null
"$@" </dev/null 3<&- 2>&4 4>&- &
browser=$!
end() { kill $browser; sleep 3; kill -9 $browser; }
(while read -r _ <&3; do :; done; end) >/dev/null 4>&- &
line=$!
trap 'kill $browser' INT TERM HUP
wait $browser; code=$?
# A signal ends the waiting, but not yet the browser.
while kill -0 $browser; do wait $browser; code=$?; done
kill $line
for _ in 1 2 3 4 5 6 7 8 9 10; do rm -rf "$profile" && break; sleep 0.2; done
# Its helpers may write a while longer. The one for the network saves what it knows a moment after the
# browser has ended, and makes the folder anew when it is gone by then. So the folder is taken away
# again and again for half a minute. Nobody has to wait for that.
(for _ in $(seq 60); do sleep 0.5; rm -rf "$profile"; done) >/dev/null 3<&- 4>&- &
exit $code
`;

/** Browsers from Ubuntu's store have a temporary folder of their own. This one they share with others. */
export function snapOf(program: string): string | null {
  try {
    const real = realpathSync(program);
    if (/^\/snap\//.test(program) || real === '/usr/bin/snap') return basename(program);
    // What takes the place of the program there only starts the one from the store.
    if (statSync(real).size > 10_000) return null;
    return /\/snap\/bin\/([\w-]+)/.exec(readFileSync(real, 'utf8'))?.[1] ?? null;
  } catch {
    return null;
  }
}

const PROFILE = 'alpaca-browser-';
/** Whose folder it is: it is in use as long as that program runs. */
const OWNER = 'alpaca-owner';

const isRunning = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/** Whether a folder has been left alone for so long that nothing can still be starting in it. */
const isOld = async (path: string) => {
  const changed = (await stat(path).catch(() => null))?.mtimeMs ?? Date.now();
  return Date.now() - changed > 3_600_000;
};

/** Takes away what is left of those that were ended before they could do it themselves. */
async function tidy(folder: string) {
  for (const name of await readdir(folder).catch(() => [])) {
    if (!name.startsWith(PROFILE)) continue;
    const path = join(folder, name);
    const owner = Number(await readFile(join(path, OWNER), 'utf8').catch(() => 0));
    // It has none when it came back after it was taken away, but also for a moment when it is new.
    if (owner ? !isRunning(owner) : await isOld(path))
      await rm(path, { recursive: true, force: true }).catch(() => {});
  }
}

export interface Running {
  /** Says why, when the browser has ended by itself. */
  ended: Promise<string>;
  close(): void;
}

/** Opens an address where nobody sees it. */
export async function openUnseen(address: string, program = findBrowser()): Promise<Running> {
  const snap = process.platform === 'linux' && snapOf(program);
  const folder = snap ? join(homedir(), 'snap', snap, 'common') : tmpdir();
  if (snap) await mkdir(folder, { recursive: true });
  await tidy(folder);
  const profile = await mkdtemp(join(folder, PROFILE));
  const args = [...flagsFor(profile), address];
  const watched = process.platform !== 'win32';
  const child: ChildProcess = spawn(
    watched ? '/bin/sh' : program,
    watched ? ['-c', WATCHER, 'sh', profile, program, ...args] : args,
    { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true },
  );
  let said = '';
  child.stderr!.setEncoding('utf8').on('data', (text) => {
    said = (said + text).slice(-2000);
  });
  // It breaks when the watcher is gone, and then there is nothing left to tell it.
  child.stdin!.on('error', () => {});
  const close = () => {
    if (watched) child.stdin!.destroy();
    else child.kill();
  };
  process.once('exit', close);
  const ended = new Promise<string>((resolve) => {
    child.on('error', (e) => resolve(e.message));
    child.on('close', (code) => {
      process.off('exit', close);
      if (!watched) rm(profile, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
      const lines = said.trim().split('\n');
      const last = (lines.findLast((l) => l.includes(':FATAL:')) ?? lines.at(-1))?.slice(0, 300);
      resolve(last || `It ended with ${code}.`);
    });
  });
  if (child.pid) await writeFile(join(profile, OWNER), String(child.pid)).catch(() => {});
  return { ended, close };
}
