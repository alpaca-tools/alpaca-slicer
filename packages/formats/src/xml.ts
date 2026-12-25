/** A forgiving tag scanner over bytes: enough for 3MF parts and Bambu's config files, without a DOM. */
export interface Tag {
  name: string;
  closing: boolean;
  selfClosing: boolean;
  /** Attribute bytes. */
  from: number;
  to: number;
}

const decoder = new TextDecoder();

export function decodeEntities(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (_, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? Number.parseInt(e.slice(2), 16) : +e.slice(1);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    }
    return { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[e.toLowerCase()] ?? '';
  });
}

export function escapeXml(s: string): string {
  return s.replace(/[<>&"'\n\r\t]/g, (c) => {
    const named = { '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c];
    return named ?? `&#${c.charCodeAt(0)};`;
  });
}

/** Attributes by their full name, e.g. `p:path`. */
export function attributes(bytes: Uint8Array, tag: Tag): Record<string, string> {
  const out: Record<string, string> = {};
  const text = decoder.decode(bytes.subarray(tag.from, tag.to));
  const re = /([^\s=/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (let m = re.exec(text); m; m = re.exec(text)) out[m[1]] = decodeEntities(m[2] ?? m[3] ?? '');
  return out;
}

/** Finds the `>` that ends a tag, skipping quoted attribute values. */
export function tagEnd(bytes: Uint8Array, at: number): number {
  let quote = 0;
  for (let i = at; i < bytes.length; i++) {
    const c = bytes[i];
    if (quote) {
      if (c === quote) quote = 0;
    } else if (c === 34 || c === 39) quote = c;
    else if (c === 62) return i;
  }
  return bytes.length;
}

/**
 * Calls `onTag` for every element tag; `onText` gets the text after a tag up to the next one. `fast`
 * sees each tag's first bytes and may consume it itself by returning the position after it.
 */
export function scanXml(
  bytes: Uint8Array,
  onTag: (tag: Tag) => void,
  opts: {
    fast?: (at: number) => number;
    onText?: (text: string) => void;
  } = {},
): void {
  let i = 0;
  const n = bytes.length;
  while (i < n) {
    if (bytes[i] !== 60) {
      const next = bytes.indexOf(60, i);
      const end = next < 0 ? n : next;
      opts.onText?.(decodeEntities(decoder.decode(bytes.subarray(i, end))));
      i = end;
      continue;
    }
    if (opts.fast) {
      const after = opts.fast(i + 1);
      if (after > 0) {
        i = after;
        continue;
      }
    }
    const c = bytes[i + 1];
    if (c === 33 && bytes[i + 2] === 45) {
      // <!-- comment -->
      let j = i + 4;
      while (j < n && !(bytes[j] === 62 && bytes[j - 1] === 45 && bytes[j - 2] === 45)) j++;
      i = j + 1;
      continue;
    }
    const end = tagEnd(bytes, i + 1);
    if (c !== 63 && c !== 33) {
      const closing = c === 47;
      const start = closing ? i + 2 : i + 1;
      let j = start;
      while (j < end && bytes[j] > 32 && bytes[j] !== 47) j++;
      const selfClosing = bytes[end - 1] === 47;
      onTag({
        name: decoder.decode(bytes.subarray(start, j)),
        closing,
        selfClosing,
        from: j,
        to: selfClosing ? end - 1 : end,
      });
    }
    i = end + 1;
  }
}
