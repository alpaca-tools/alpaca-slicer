/** Models that agents open, and prints that they save. Nothing else can get out or in this way. */
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import paths, { basename, dirname, join } from 'node:path';
import { Refusal } from './refusal.ts';

export const LARGEST = 512 * 1024 * 1024;

const isModel = (name: string) => /\.(3mf|stl|obj)$/i.test(name) && !name.startsWith('.');
/** These rarely hold a model, only what a printer needs. */
const isPrint = (name: string) => /\.gcode\.3mf$/i.test(name);

const infoOf = (path: string) => stat(path).catch(() => null);

/**
 * People write “~/Downloads”. A path like \\name\folder leads to another computer, and Windows would
 * introduce its user there, password and all. An agent may have it from a file, so it stays closed.
 */
export function fullPath(
  path: unknown,
  { isAbsolute, resolve, sep } = paths,
  home = homedir(),
): string {
  const text = String(path).replace(/^~(?=$|[\\/])/, () => home);
  if (!isAbsolute(text)) throw new Error(`“${path}” is not an absolute path.`);
  const full = resolve(text);
  // Companies may keep the home folder itself on a server.
  if (/^[\\/]{2}/.test(full) && !(full + sep).startsWith(resolve(home) + sep))
    throw new Error('Only files on this computer can be opened and saved, none in a network.');
  return full;
}

/** The models and prints in a folder, the newest first, for an agent that doesn't know the name. */
async function newestIn(folder: string) {
  const names = await readdir(folder).catch(() => []);
  const models = await Promise.all(
    names.filter(isModel).map(async (name) => {
      const info = await infoOf(join(folder, name));
      return { name, at: info?.isFile() ? info.mtimeMs : 0 };
    }),
  );
  const found = models
    .filter((m) => m.at)
    .sort((a, b) => b.at - a.at)
    .map((m) => m.name);
  return { models: found.filter((name) => !isPrint(name)), prints: found.filter(isPrint) };
}

/** What there is to open, if that is a folder. */
export async function lookInto(path: unknown) {
  const folder = fullPath(path);
  if (!(await infoOf(folder))?.isDirectory()) return null;
  const { models, prints } = await newestIn(folder);
  const more = models.length - 50;
  const notes = [
    models.length
      ? 'Nothing is open yet. Give the path of one of the models.'
      : 'There are no 3MF, STL or OBJ files in this folder.',
    ...(prints.length ? ['`sliced` are finished prints, which rarely hold a model.'] : []),
  ];
  return {
    folder,
    models: models.slice(0, 50),
    ...(more > 0 ? { more } : {}),
    ...(prints.length ? { sliced: prints.slice(0, 20) } : {}),
    note: notes.join(' '),
  };
}

async function modelsIn(folder: string): Promise<string> {
  const { models } = await newestIn(folder);
  if (!models.length) return `There are no 3MF, STL or OBJ files in ${folder}.`;
  const more = models.length > 20 ? ` and ${models.length - 20} more` : '';
  return `Models in ${folder}, the newest first: ${models.slice(0, 20).join(', ')}${more}.`;
}

/** The full path of a model that is there. Everything that is wrong with it goes to the agent. */
export async function modelAt(path: unknown): Promise<string> {
  const file = fullPath(path);
  const info = await infoOf(file);
  if (info?.isDirectory()) throw new Error(`This is a folder. ${await modelsIn(file)}`);
  if (!isModel(basename(file))) throw new Error('Only 3MF, STL and OBJ files can be opened.');
  if (!info?.isFile())
    throw new Error(`There is no file ${file}. ${await modelsIn(dirname(file))}`);
  if (info.size > LARGEST) throw new Error(`${basename(file)} is too large.`);
  return file;
}

export const readModel = (path: string) => readFile(path);

/** Where to save: the folder that was asked for, or else the user's downloads. */
export async function folderAt(path: unknown): Promise<string> {
  if (path === undefined) {
    const downloads = join(homedir(), 'Downloads');
    return (await infoOf(downloads))?.isDirectory() ? downloads : homedir();
  }
  const folder = fullPath(path);
  if (!(await infoOf(folder))?.isDirectory()) throw new Error(`There is no folder ${folder}.`);
  return folder;
}

/** Writes a file without ever taking the place of another one. */
export async function writeNew(folder: string, name: string, bytes: Uint8Array): Promise<string> {
  const [, stem = '', ending] =
    /^([^\\/:*?"<>|\p{Cc}]{1,120}?)((?:\.gcode)?\.3mf|\.gcode|\.stl)$/iu.exec(name) ?? [];
  if (!stem || /^[.\s]/.test(stem)) throw new Refusal(400, `“${name}” is not the name of a print.`);
  for (let n = 1; n < 1000; n++) {
    const path = join(folder, `${stem}${n > 1 ? ` ${n}` : ''}${ending}`);
    try {
      await writeFile(path, bytes, { flag: 'wx' });
      return path;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
  }
  throw new Error(`There are too many files with the name ${name}.`);
}
