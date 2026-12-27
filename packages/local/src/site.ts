/** The website. The program for agents gets the app from there, so it never runs an old one. */
export const SITE = 'https://slicer.alpacatools.org';

/** Where the program listens, and where the website looks for it. */
export const PORT = 5296;

/**
 * Of the program for agents. It stays as it is where it was added once, while the website moves on, so
 * a newer page has to get along with an older program. Goes up when the program changes.
 */
export const VERSION = '1.1.0';
