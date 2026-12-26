/**
 * A painted facet's code is read from its end, one nibble per character: the low two bits are the number
 * of splits (that many children plus one follow), a leaf's state is in the high two bits, or in the next
 * nibble plus three, or the one after that plus eighteen.
 */
function read(code: string, leaf: (state: number) => void, split?: (nibble: string) => void) {
  let i = code.length;
  const next = () => (i > 0 ? Number.parseInt(code[--i], 16) : Number.NaN);
  while (i > 0) {
    for (let open = 1; open > 0; open--) {
      const n = next();
      if (Number.isNaN(n)) return;
      const splits = n & 3;
      if (splits) {
        open += splits + 1;
        split?.(code[i]);
        continue;
      }
      let state = n >> 2;
      if (state === 3) {
        const more = next();
        state = more === 15 ? next() + 18 : more + 3;
        if (Number.isNaN(state)) return;
      }
      leaf(state);
    }
  }
}

/** The states that one painted facet uses, without the mesh. */
export function paintStates(code: string, into = new Set<number>()): Set<number> {
  read(code, (state) => into.add(state));
  return into;
}

const hex = (n: number) => n.toString(16).toUpperCase();

/** The same facet with other states, or an empty string when no paint is left. */
export function mapPaint(code: string, to: (state: number) => number): string {
  const out: string[] = [];
  let painted = false;
  read(
    code,
    (from) => {
      const state = to(from);
      painted ||= state > 0;
      if (state < 3) out.push(hex(state << 2));
      else if (state < 18) out.push('C', hex(state - 3));
      else out.push('C', 'F', hex(state - 18));
    },
    (nibble) => out.push(nibble),
  );
  return painted ? out.reverse().join('') : '';
}
