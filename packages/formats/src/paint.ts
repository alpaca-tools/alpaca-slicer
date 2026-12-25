/**
 * The states that one painted facet uses, without the mesh. The code is read from its end, one nibble per
 * character: the low two bits are the number of splits (that many children plus one follow), a leaf's
 * state is in the high two bits, or in the next nibble plus three, or the one after that plus eighteen.
 */
export function paintStates(code: string, into = new Set<number>()): Set<number> {
  let i = code.length;
  const next = () => (i > 0 ? Number.parseInt(code[--i], 16) : Number.NaN);
  while (i > 0) {
    for (let open = 1; open > 0; open--) {
      const n = next();
      if (Number.isNaN(n)) return into;
      const splits = n & 3;
      if (splits) {
        open += splits + 1;
        continue;
      }
      let state = n >> 2;
      if (state === 3) {
        const more = next();
        state = more === 15 ? next() + 18 : more + 3;
        if (Number.isNaN(state)) return into;
      }
      into.add(state);
    }
  }
  return into;
}
