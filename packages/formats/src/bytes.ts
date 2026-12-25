/** Growable typed arrays and number parsing straight from bytes: a mesh or a G-code never becomes a string. */
export class FloatList {
  data: Float32Array;
  length = 0;
  constructor(capacity = 1024) {
    this.data = new Float32Array(capacity);
  }
  push3(a: number, b: number, c: number) {
    if (this.length + 3 > this.data.length) this.data = grow(this.data, Float32Array);
    this.data[this.length++] = a;
    this.data[this.length++] = b;
    this.data[this.length++] = c;
  }
  done(): Float32Array {
    return this.data.slice(0, this.length);
  }
}

export class IndexList {
  data: Uint32Array;
  length = 0;
  constructor(capacity = 1024) {
    this.data = new Uint32Array(capacity);
  }
  push3(a: number, b: number, c: number) {
    if (this.length + 3 > this.data.length) this.data = grow(this.data, Uint32Array);
    this.data[this.length++] = a;
    this.data[this.length++] = b;
    this.data[this.length++] = c;
  }
  done(): Uint32Array {
    return this.data.slice(0, this.length);
  }
}

function grow<T extends Float32Array | Uint32Array>(old: T, Type: new (n: number) => T): T {
  const next = new Type(old.length * 2);
  next.set(old as any);
  return next;
}

const POW10 = Array.from({ length: 23 }, (_, i) => 10 ** i);

/** Where the last `parseNumber` stopped. */
export let numberEnd = 0;

/** Parses a decimal number at `at`; NaN when there is none. */
export function parseNumber(bytes: Uint8Array, at: number, end: number): number {
  let i = at;
  let negative = false;
  let c = bytes[i];
  if (c === 45 || c === 43) {
    negative = c === 45;
    c = bytes[++i];
  }
  let mantissa = 0;
  let digits = 0;
  let exponent = 0;
  let any = false;
  while (i < end && c >= 48 && c <= 57) {
    if (digits < 17) {
      mantissa = mantissa * 10 + (c - 48);
      if (mantissa) digits++;
    } else exponent++;
    any = true;
    c = bytes[++i];
  }
  if (i < end && c === 46) {
    c = bytes[++i];
    while (i < end && c >= 48 && c <= 57) {
      if (digits < 17) {
        mantissa = mantissa * 10 + (c - 48);
        if (mantissa) digits++;
        exponent--;
      }
      any = true;
      c = bytes[++i];
    }
  }
  if (!any) {
    numberEnd = at;
    return Number.NaN;
  }
  if (i < end && (c === 101 || c === 69)) {
    let j = i + 1;
    let expNegative = false;
    if (bytes[j] === 45 || bytes[j] === 43) expNegative = bytes[j++] === 45;
    if (bytes[j] >= 48 && bytes[j] <= 57) {
      let e = 0;
      while (j < end && bytes[j] >= 48 && bytes[j] <= 57) e = e * 10 + (bytes[j++] - 48);
      exponent += expNegative ? -e : e;
      i = j;
    }
  }
  numberEnd = i;
  let value = mantissa;
  if (exponent < 0) value = -exponent < 23 ? value / POW10[-exponent] : value * 10 ** exponent;
  else if (exponent > 0) value *= exponent < 23 ? POW10[exponent] : 10 ** exponent;
  return negative ? -value : value;
}
