import type { Mesh } from './mesh.ts';

/** Reads vertices and faces; polygons are fanned. Materials, normals and texture coordinates are skipped. */
export function parseObj(bytes: Uint8Array): Mesh {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const raw of new TextDecoder()
    .decode(bytes)
    .replace(/\\\r?\n/g, ' ')
    .split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('v ')) {
      const [, x, y, z] = line.split(/\s+/);
      positions.push(+x, +y, +z);
    } else if (line.startsWith('f ')) {
      const count = positions.length / 3;
      const face = line
        .split(/\s+/)
        .slice(1)
        .map((ref) => {
          const n = Number.parseInt(ref, 10);
          return n < 0 ? count + n : n - 1;
        });
      if (face.some((v) => !(v >= 0 && v < count)))
        throw new Error('This OBJ file has a broken face.');
      for (let k = 2; k < face.length; k++) indices.push(face[0], face[k - 1], face[k]);
    }
  }
  if (!indices.length) throw new Error('This OBJ file has no faces.');
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices) };
}
