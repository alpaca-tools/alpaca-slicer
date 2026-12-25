/** MD5 as lower-case hex. Bambu printers check the G-code in a .gcode.3mf with it; browsers don't offer it. */
const S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
const K = Int32Array.from({ length: 64 }, (_, i) =>
  Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32),
);

export function md5(bytes: Uint8Array): string {
  const n = bytes.length;
  const tail = new Uint8Array(((n % 64) + 9 + 63) & ~63);
  tail.set(bytes.subarray(n - (n % 64)));
  tail[n % 64] = 0x80;
  const view = new DataView(tail.buffer);
  view.setUint32(tail.length - 8, (n * 8) >>> 0, true);
  view.setUint32(tail.length - 4, Math.floor(n / 2 ** 29), true);

  let [a, b, c, d] = [0x67452301, 0xefcdab89 | 0, 0x98badcfe | 0, 0x10325476];
  const w = new Int32Array(16);
  const run = (data: Uint8Array, end: number) => {
    for (let at = 0; at < end; at += 64) {
      for (let i = 0, p = at; i < 16; i++, p += 4)
        w[i] = data[p] | (data[p + 1] << 8) | (data[p + 2] << 16) | (data[p + 3] << 24);
      let [x, y, z, u] = [a, b, c, d];
      for (let i = 0; i < 64; i++) {
        const round = i >> 4;
        let f: number;
        let g: number;
        if (round === 0) {
          f = (y & z) | (~y & u);
          g = i;
        } else if (round === 1) {
          f = (u & y) | (~u & z);
          g = (5 * i + 1) & 15;
        } else if (round === 2) {
          f = y ^ z ^ u;
          g = (3 * i + 5) & 15;
        } else {
          f = z ^ (y | ~u);
          g = (7 * i) & 15;
        }
        f = (f + x + K[i] + w[g]) | 0;
        x = u;
        u = z;
        z = y;
        const s = S[round * 4 + (i & 3)];
        y = (y + ((f << s) | (f >>> (32 - s)))) | 0;
      }
      a = (a + x) | 0;
      b = (b + y) | 0;
      c = (c + z) | 0;
      d = (d + u) | 0;
    }
  };
  run(bytes, n - (n % 64));
  run(tail, tail.length);
  const out = new DataView(new ArrayBuffer(16));
  for (const [i, v] of [a, b, c, d].entries()) out.setInt32(i * 4, v, true);
  return [...new Uint8Array(out.buffer)].map((v) => v.toString(16).padStart(2, '0')).join('');
}
