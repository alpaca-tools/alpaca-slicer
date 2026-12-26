/** Finds Bambu Studio on this computer and opens files in it. */
import { execFile, spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

export interface Studio {
  open(file: string): Promise<void>;
}

const isFile = (path: string) => existsSync(path) && statSync(path).isFile();

/** Starts a program and leaves it alone. */
const start = (program: string, args: string[]) =>
  new Promise<void>((resolve, reject) => {
    const child = spawn(program, args, { detached: true, stdio: 'ignore' });
    child.on('error', () => reject(new Error('Bambu Studio could not be started.')));
    child.on('spawn', () => {
      child.unref();
      resolve();
    });
  });

/** macOS gives the file to the window that is already open. */
const openWith = (app: string, file: string) =>
  new Promise<void>((resolve, reject) => {
    execFile('open', ['-a', app, file], (error, _, words) =>
      error
        ? reject(new Error(`Bambu Studio could not open the file. ${words.trim()}`.trim()))
        : resolve(),
    );
  });

export function findStudio(
  env = process.env,
  platform = process.platform,
  home = homedir(),
): Studio | null {
  const program = (path: string): Studio => ({ open: (file) => start(path, [file]) });
  const app = (path: string): Studio => ({ open: (file) => openWith(path, file) });
  const wanted = env.BAMBU_STUDIO_PATH;
  if (wanted) {
    if (/\.app\/?$/.test(wanted) && existsSync(wanted)) return app(wanted);
    return isFile(wanted) ? program(wanted) : null;
  }
  if (platform === 'darwin') {
    const places = ['/Applications', join(home, 'Applications')];
    const found = places.map((p) => join(p, 'BambuStudio.app')).find((p) => existsSync(p));
    return found ? app(found) : null;
  }
  const places =
    platform === 'win32'
      ? [env.ProgramFiles, env['ProgramFiles(x86)']]
          .filter((p) => p !== undefined)
          .map((p) => join(p, 'Bambu Studio', 'bambu-studio.exe'))
      : [
          ...(env.PATH ?? '')
            .split(delimiter)
            .flatMap((p) => [join(p, 'bambu-studio'), join(p, 'BambuStudio')]),
          '/var/lib/flatpak/exports/bin/com.bambulab.BambuStudio',
          join(home, '.local/share/flatpak/exports/bin/com.bambulab.BambuStudio'),
        ];
  const found = places.find(isFile);
  return found ? program(found) : null;
}
