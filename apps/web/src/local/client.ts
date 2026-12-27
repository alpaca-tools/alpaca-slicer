/**
 * The way to the server that `npm start` runs on this computer. It knows Bambu Studio and the
 * printers. The website has none of that, so there `isLocal` is false and nothing of it shows.
 */
import type { Setup, Start, Status } from '@alpaca/local/types';

/** The server writes these into the page. */
const told = (name: string) =>
  typeof document === 'undefined'
    ? null
    : document.querySelector<HTMLMetaElement>(`meta[name="alpaca-${name}"]`)?.content;

/** New with each start. */
const token = told('local');

export const isLocal = !!token;
/** An agent works here alone, in a browser without a window. Nobody can look or click. */
export const isHeadless = !!told('headless');
export const proof: Record<string, string> = token ? { 'X-Alpaca-Token': token } : {};

async function ask(path: string, init: RequestInit = {}): Promise<Response> {
  const response = await fetch(`/api/${path}`, { ...init, headers: proof }).catch((e: Error) => {
    throw new Error(
      e.name === 'AbortError'
        ? 'Cancelled'
        : 'The server on this computer doesn’t answer. Start it again with npm start.',
    );
  });
  if (response.ok) return response;
  const { error } = await response.json().catch(() => ({ error: null }));
  throw new Error(error ?? `The server on this computer answered ${response.status}.`);
}

const post = (path: string, body: BodyInit, signal?: AbortSignal) =>
  ask(path, { method: 'POST', body, signal });

const at = (printer: string) => `printers/${encodeURIComponent(printer)}`;
const named = (path: string, file: string) => `${path}?name=${encodeURIComponent(file)}`;

export const getSetup = (): Promise<Setup> => ask('setup').then((r) => r.json());

export const getStatus = (printer: string): Promise<Status> =>
  ask(at(printer)).then((r) => r.json());

export const openInStudio = (file: string, bytes: Uint8Array) =>
  post(named('studio', file), bytes as Uint8Array<ArrayBuffer>);

export const startOn = (printer: string, job: Start) =>
  post(`${at(printer)}/start`, JSON.stringify(job));

/** An answer that goes on, one line after the other. */
export async function* linesOf(response: Response): AsyncGenerator<any> {
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let rest = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    const lines = (rest + value).split('\n');
    rest = lines.pop()!;
    for (const line of lines) if (line) yield JSON.parse(line);
  }
}

/** The server answers line by line while the file is on its way. Says if it took another's place. */
export async function saveOnCard(
  printer: string,
  file: string,
  bytes: Uint8Array,
  progress: (percent: number) => void,
  signal: AbortSignal,
): Promise<{ replaced: boolean }> {
  const body = bytes as Uint8Array<ArrayBuffer>;
  const response = await post(named(`${at(printer)}/card`, file), body, signal);
  let saved: { replaced: boolean } | null = null;
  try {
    for await (const { percent, ok, error, replaced } of linesOf(response)) {
      if (error) throw new Error(error);
      if (percent !== undefined) progress(percent);
      if (ok) saved = { replaced: !!replaced };
    }
  } catch (e) {
    throw signal.aborted ? new Error('Cancelled') : e;
  }
  if (!saved) throw new Error('The connection broke off before the file was saved.');
  return saved;
}
