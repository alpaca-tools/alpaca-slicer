/** The website. The program for agents gets the app from there, so it never runs an old one. */
export const SITE = 'https://slicer.alpacatools.org';

/** Where the program listens, and where the website looks for it. */
export const PORT = 5296;

/**
 * Of the program for agents. It stays as it is where it was added once, while the website moves on, so
 * a newer page has to get along with an older program. Goes up when the program changes.
 */
export const VERSION = '1.1.2';

/**
 * npx goes on running the copy that it has loaded first, whatever is at the address by now. This throws
 * that copy away. Only npm 11 can do it, so this works with an older one, too. The number is what npx
 * makes of the address.
 */
export const RENEW = 'npx -y npm@11 cache npx rm bc4422875b6e18b7';

/** Whether a program of this version is behind the page. Its version is all that an old one says. */
export function isBehind(version: unknown, newest = VERSION): version is string {
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) return false;
  const [a, b] = [version, newest].map((v) => v.split('.').map(Number));
  const i = a.findIndex((n, k) => n !== b[k]);
  return i >= 0 && a[i] < b[i];
}
