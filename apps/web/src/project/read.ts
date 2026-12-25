import { IDENTITY, type ProjectFile, parseObj, parseStl, readThreeMf } from '@alpaca/formats';

export function readModel(name: string, bytes: Uint8Array): ProjectFile {
  const ext = name.toLowerCase().replace(/^.*\./, '');
  if (ext === '3mf') return readThreeMf(bytes);
  if (ext !== 'stl' && ext !== 'obj')
    throw new Error(`“${name}” is not a 3MF, STL or OBJ file, so it can't be opened.`);
  const mesh = ext === 'stl' ? parseStl(bytes) : parseObj(bytes);
  const title = name.replace(/\.[^.]+$/, '');
  return {
    objects: [
      {
        name: title,
        parts: [{ name: title, type: 'part', mesh, matrix: IDENTITY, settings: {}, paint: {} }],
        settings: {},
        transform: IDENTITY,
        plate: 0,
        printable: true,
      },
    ],
    plates: [{ name: '', settings: {} }],
    settings: null,
    application: '',
  };
}
