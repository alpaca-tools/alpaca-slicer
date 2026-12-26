/**
 * What the browser keeps for us, as long as it is small. People can forbid that, and then even a look at
 * it fails. In that case, it lasts as long as the page.
 */
type Kept = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function open(kind: 'localStorage' | 'sessionStorage'): Kept {
  try {
    if (globalThis[kind]) return globalThis[kind];
  } catch {
    // Not allowed.
  }
  const kept = new Map<string, string>();
  return {
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => void kept.set(key, value),
    removeItem: (key) => void kept.delete(key),
  };
}

export const inBrowser = open('localStorage');
/** Until the tab is closed. */
export const inTab = open('sessionStorage');
