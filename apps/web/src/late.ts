/**
 * Some parts of the app load only when they are needed. When the website has been updated since the page
 * was opened, the old ones may be gone from there.
 */
const MISSING =
  'A part of the slicer doesn’t load, maybe because there is a new version. Reload the page; your project stays.';

export const load = <T>(part: Promise<T>): Promise<T> =>
  part.catch(() => {
    throw new Error(MISSING);
  });

/** What went wrong in a worker. When its file didn't load, the event has no words for it. */
export const failureOf = (e: Event, otherwise: string): string =>
  e instanceof ErrorEvent ? e.message || otherwise : MISSING;
