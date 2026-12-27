/** What the program for agents remembers in the user's home folder. */
import { createHmac, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const HOME = join(homedir(), '.config', 'alpaca-slicer');

export interface Home {
  /** Known only to programs of this user. */
  key: string;
  /** Agents worked on the website the last time, and not in a page from this program. */
  onSite(): boolean;
  setOnSite(on: boolean): void;
}

const read = (file: string) => {
  try {
    return readFileSync(file, 'utf8').trim();
  } catch {
    return '';
  }
};

export function openHome(folder = HOME): Home {
  const keyFile = join(folder, 'agents.key');
  const siteFile = join(folder, 'agents.page');
  const write = (file: string, text: string, flag: string) => {
    try {
      mkdirSync(folder, { recursive: true });
      writeFileSync(file, text, { mode: 0o600, flag });
    } catch {
      // It may have been written meanwhile. Without any it works too, for this one program.
    }
  };
  let key = read(keyFile);
  if (key.length < 32) {
    const fresh = randomBytes(24).toString('base64url');
    // When two programs start at the same time, the first one counts. One that was cut off gets replaced.
    write(keyFile, fresh, 'wx');
    if (read(keyFile).length < 32) write(keyFile, fresh, 'w');
    key = read(keyFile) || fresh;
  }
  return {
    key,
    onSite: () => read(siteFile) === 'website',
    setOnSite: (on) => {
      const now = on ? 'website' : 'local';
      if (read(siteFile) !== now) write(siteFile, now, 'w');
    },
  };
}

/** A password for one purpose, from which nobody learns the key. */
export const derive = (key: string, purpose: string) =>
  createHmac('sha256', key).update(purpose).digest('base64url');

/** For a program that shares its page with no other one, and leaves nothing behind. */
export const ownHome = (): Home => ({
  key: randomBytes(24).toString('base64url'),
  onSite: () => false,
  setOnSite() {},
});
