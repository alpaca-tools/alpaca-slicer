/** Finds the preset that somebody means by a short name, such as “A1”, “0.2 mm” or “PETG”. */

/** A preset's name without what it fits, "@BBL A1", and without words that say nothing. */
const wordsOf = (name: string): string[] =>
  name
    .replace(/\s*@.*$/, '')
    .toLowerCase()
    .split(/[\s,()]+/)
    .filter((w) => w && !/^(mm|with|layers?|height)$/.test(w));

/** "0.2", "0.20" and "0.2mm" are the same. */
const sizeOf = (word: string): number =>
  /^\d*\.?\d+(mm)?$/.test(word) ? Number.parseFloat(word) : Number.NaN;
const isSize = (word: string) => !Number.isNaN(sizeOf(word));

/** The size of the nozzle or the layers, and not the 3 of a “Kobra 3”. */
const ownSize = (words: string[]): string | undefined => {
  const before = words[words.indexOf('nozzle') - 1];
  return before && isSize(before) ? before : words.find(isSize);
};

/** What remains of a name without its nozzle or layer height. */
const kindOf = (words: string[]) => words.filter((w) => w !== ownSize(words)).join(' ');

/**
 * `now` is the preset in use. It decides when a name fits several: “A1” leaves the nozzle as it is, and
 * “0.6 nozzle” the printer. Of the filaments, plain ones come first.
 */
export function findByName(names: string[], wanted: string, now = ''): string | undefined {
  const asked = wordsOf(wanted);
  if (!asked.length) return undefined;
  const present = wordsOf(now);
  const size = sizeOf(ownSize(present) ?? '0.4');
  const onlySize = asked.every((w) => isSize(w) || w === 'nozzle');
  const hits = names.flatMap((name) => {
    const words = wordsOf(name);
    const whole = asked.filter((w) => words.some((o) => o === w || sizeOf(o) === sizeOf(w)));
    // “X1C” and “A1mini” are in no list, but part of a name without its spaces.
    const joined = words.join('');
    if (!asked.every((w) => whole.includes(w) || (!isSize(w) && joined.includes(w)))) return [];
    const own = ownSize(words);
    const plain = words.includes('generic') ? 0 : words.includes('basic') ? 1 : 2;
    const rank = [
      -whole.length,
      onlySize && kindOf(words) === kindOf(present) ? 0 : 1,
      words.length,
      own ? Math.abs(sizeOf(own) - size) : plain,
      name.length,
    ];
    return [{ name, rank }];
  });
  hits.sort((a, b) => a.rank.reduce((order, r, i) => order || r - b.rank[i], 0));
  return hits[0]?.name;
}
