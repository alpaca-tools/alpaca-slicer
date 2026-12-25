import { type Mesh, weld } from './mesh.ts';

/** Binary STLs may start with "solid" too, so the length decides, not the first word. */
export function parseStl(bytes: Uint8Array): Mesh {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = bytes.byteLength >= 84 ? view.getUint32(80, true) : -1;
  if (count >= 0 && 84 + count * 50 <= bytes.byteLength && !looksLikeText(bytes, count)) {
    const corners = new Float32Array(count * 9);
    for (let i = 0, at = 96, n = 0; i < count; i++, at += 50) {
      for (let k = 0; k < 9; k++) corners[n++] = view.getFloat32(at + k * 4, true);
    }
    return weld(corners);
  }
  return parseAscii(new TextDecoder().decode(bytes));
}

function looksLikeText(bytes: Uint8Array, count: number): boolean {
  if (84 + count * 50 === bytes.byteLength) return false;
  const head = new TextDecoder().decode(bytes.subarray(0, 512));
  return /^\s*solid\b/.test(head) && /\bfacet\b/.test(head);
}

function parseAscii(text: string): Mesh {
  const corners: number[] = [];
  const vertex = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/g;
  for (let m = vertex.exec(text); m; m = vertex.exec(text)) corners.push(+m[1], +m[2], +m[3]);
  if (!corners.length || corners.some((v) => !Number.isFinite(v)))
    throw new Error('This is not a readable STL file.');
  return weld(new Float32Array(corners));
}

export function writeStl({ positions: p, indices: t }: Mesh, name = 'Alpaca Slicer'): Uint8Array {
  const out = new Uint8Array(84 + (t.length / 3) * 50);
  const view = new DataView(out.buffer);
  out.set(new TextEncoder().encode(name.slice(0, 79)));
  view.setUint32(80, t.length / 3, true);
  for (let i = 0, at = 84; i < t.length; i += 3, at += 50) {
    for (let k = 0; k < 3; k++) {
      const v = t[i + k] * 3;
      for (let c = 0; c < 3; c++) view.setFloat32(at + 12 + k * 12 + c * 4, p[v + c], true);
    }
  }
  return out;
}
